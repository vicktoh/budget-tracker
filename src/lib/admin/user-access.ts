import type { AppRole } from "@/lib/auth-types";
import type { MembershipRoleSlug } from "@/lib/db/types";

export type UserAccessPayload = {
  funding_mda_ids: string[];
  expenditure_mda_ids: string[];
  /** MDAs the user may see but not enter data for (MDA Viewer). */
  view_mda_ids?: string[];
  mda_id: string | null;
  facility_ids: string[];
};

export type MembershipInput = {
  mda_id: string;
  membership_role: MembershipRoleSlug;
};

type MdaGrants = Pick<
  UserAccessPayload,
  "funding_mda_ids" | "expenditure_mda_ids" | "view_mda_ids"
>;

// Statewide Viewers (reviewer) see every MDA via their role, so only mda_user
// carries per-MDA grants: submitter grants and/or view-only grants.
const MDA_SCOPED_ROLES = new Set<AppRole>(["mda_user"]);

export function isMdaScopedRole(role: AppRole): boolean {
  return MDA_SCOPED_ROLES.has(role);
}

export function parseStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return Array.from(
    new Set(value.filter((id): id is string => typeof id === "string")),
  );
}

function hasAnyMdaGrant(access: MdaGrants) {
  return (
    access.funding_mda_ids.length > 0 ||
    access.expenditure_mda_ids.length > 0 ||
    (access.view_mda_ids?.length ?? 0) > 0
  );
}

export const MDA_GRANT_REQUIRED_MESSAGE =
  "MDA users need funding-entry access, expenditure-entry access, or view-only access to at least one MDA.";

export function validateUserAccess(
  role: AppRole,
  access: UserAccessPayload,
): string | null {
  if (role === "facility_user") {
    if (!access.mda_id) return "Facility users require a reporting MDA.";
    if (access.facility_ids.length === 0) {
      return "Facility users require at least one facility.";
    }
  }
  if (isMdaScopedRole(role) && !hasAnyMdaGrant(access)) {
    return MDA_GRANT_REQUIRED_MESSAGE;
  }
  return null;
}

/**
 * View-only grants for MDAs the user can already submit for are dropped:
 * a submitter sees the MDA anyway.
 */
export function viewOnlyMdaIds(access: MdaGrants): string[] {
  const submits = new Set([...access.funding_mda_ids, ...access.expenditure_mda_ids]);
  return Array.from(new Set(access.view_mda_ids ?? [])).filter((id) => !submits.has(id));
}

export function buildMembershipRows(
  userId: string,
  role: AppRole,
  access: MdaGrants,
): Array<MembershipInput & { user_id: string }> {
  if (!isMdaScopedRole(role)) return [];

  return [
    ...access.funding_mda_ids.map((mda_id) => ({
      user_id: userId,
      mda_id,
      membership_role: "funding_submitter" as const,
    })),
    ...access.expenditure_mda_ids.map((mda_id) => ({
      user_id: userId,
      mda_id,
      membership_role: "expenditure_submitter" as const,
    })),
    ...viewOnlyMdaIds(access).map((mda_id) => ({
      user_id: userId,
      mda_id,
      membership_role: "viewer" as const,
    })),
  ];
}

export function grantsFromMemberships(
  memberships: Array<{ mda_id: string; membership_role: MembershipRoleSlug }>,
): Required<MdaGrants> {
  const funding_mda_ids: string[] = [];
  const expenditure_mda_ids: string[] = [];
  const view_mda_ids: string[] = [];

  for (const membership of memberships) {
    if (membership.membership_role === "funding_submitter") {
      funding_mda_ids.push(membership.mda_id);
    } else if (membership.membership_role === "expenditure_submitter") {
      expenditure_mda_ids.push(membership.mda_id);
    } else if (membership.membership_role === "viewer") {
      view_mda_ids.push(membership.mda_id);
    }
  }

  return {
    funding_mda_ids: Array.from(new Set(funding_mda_ids)),
    expenditure_mda_ids: Array.from(new Set(expenditure_mda_ids)),
    view_mda_ids: Array.from(new Set(view_mda_ids)),
  };
}

/** An MDA user whose only grants are view-only (shown as "MDA Viewer"). */
export function isViewOnlyGrantSet(
  role: AppRole,
  memberships: Array<{ membership_role: MembershipRoleSlug }>,
): boolean {
  return (
    role === "mda_user" &&
    memberships.length > 0 &&
    memberships.every((membership) => membership.membership_role === "viewer")
  );
}
