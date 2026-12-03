import { describe, expect, it } from "vitest";
import { formatMdaLabel, summarizeUserAccess, type AdminUserRecord } from "@/lib/admin/users";

function user(overrides: Partial<AdminUserRecord>): AdminUserRecord {
  return { id: "u", email: "u@e.org", full_name: null, role: "mda_user", memberships: [], facility_assignments: [], ...overrides };
}

const facility = (mda_abbreviation: string | null, mda_name = "Hospitals Management Board") => ({
  facility_id: "f",
  facility_name: "F",
  mda_id: "m",
  mda_name,
  mda_abbreviation,
});

describe("formatMdaLabel", () => {
  it("prefixes the abbreviation when present", () => {
    expect(formatMdaLabel("Ministry of Health", "SMOH")).toBe("SMOH — Ministry of Health");
    expect(formatMdaLabel("Ministry of Health", null)).toBe("Ministry of Health");
  });
});

describe("summarizeUserAccess", () => {
  it("summarises admins and reviewers by role", () => {
    expect(summarizeUserAccess(user({ role: "admin" }))).toBe("Global access");
    expect(summarizeUserAccess(user({ role: "reviewer" }))).toBe("Reviews all MDAs");
  });

  it("counts facilities with the MDA abbreviation, name or fallback", () => {
    expect(summarizeUserAccess(user({ role: "facility_user" }))).toBe("No facilities assigned");
    expect(summarizeUserAccess(user({ role: "facility_user", facility_assignments: [facility("HMB")] }))).toBe("1 facility · HMB");
    expect(
      summarizeUserAccess(user({ role: "facility_user", facility_assignments: [facility(null), facility(null)] })),
    ).toBe("2 facilities · Hospitals Management Board");
  });

  it("summarises MDA grants by kind with de-duplicated counts", () => {
    const m = (mda_id: string, membership_role: "funding_submitter" | "expenditure_submitter" | "viewer") => ({
      mda_id,
      membership_role,
      mda_name: mda_id,
      mda_abbreviation: null,
    });
    expect(
      summarizeUserAccess(
        user({ memberships: [m("a", "funding_submitter"), m("a", "funding_submitter"), m("b", "expenditure_submitter"), m("c", "viewer"), m("d", "viewer")] }),
      ),
    ).toBe("Funding ×1 · Expenditure ×1 · View only ×2");
    expect(summarizeUserAccess(user({ memberships: [m("c", "viewer")] }))).toBe("View only ×1");
    expect(summarizeUserAccess(user({}))).toBe("No MDA grants");
  });
});
