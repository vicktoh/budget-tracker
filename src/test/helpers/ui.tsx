/**
 * Shared helpers for UI behaviour tests (src/test/ui-*.test.tsx).
 *
 * - `installDomPolyfills()` adds the browser APIs jsdom lacks that Radix,
 *   cmdk and recharts touch (ResizeObserver, matchMedia, pointer capture,
 *   scrollIntoView, IntersectionObserver).
 * - Profile factories build AppProfile values for role-gated UI.
 * - `renderWithAuth()` renders inside AuthProvider with a fixed initialState,
 *   so no Supabase session lookup happens.
 */
import * as React from "react";
import { render, type RenderOptions } from "@testing-library/react";
import type { User } from "@supabase/supabase-js";
import { AuthProvider } from "@/components/auth/auth-provider";
import type { AppProfile, AppRole, MdaMembership } from "@/lib/auth-types";

export function installDomPolyfills() {
  const g = globalThis as unknown as Record<string, unknown>;
  if (!g.ResizeObserver) {
    g.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  }
  if (!g.IntersectionObserver) {
    g.IntersectionObserver = class {
      root = null;
      rootMargin = "";
      thresholds = [];
      observe() {}
      unobserve() {}
      disconnect() {}
      takeRecords() {
        return [];
      }
    };
  }
  if (typeof window !== "undefined") {
    if (!window.matchMedia) {
      window.matchMedia = ((query: string) => ({
        matches: false,
        media: query,
        onchange: null,
        addListener() {},
        removeListener() {},
        addEventListener() {},
        removeEventListener() {},
        dispatchEvent() {
          return false;
        },
      })) as typeof window.matchMedia;
    }
    const proto = window.HTMLElement.prototype as unknown as Record<string, unknown>;
    if (!proto.scrollIntoView) proto.scrollIntoView = function () {};
    if (!proto.hasPointerCapture) proto.hasPointerCapture = () => false;
    if (!proto.releasePointerCapture) proto.releasePointerCapture = () => {};
    if (!proto.setPointerCapture) proto.setPointerCapture = () => {};
  }
}

export function makeUser(id = "user-1", email = "user@example.gov.ng"): User {
  return {
    id,
    email,
    app_metadata: {},
    user_metadata: {},
    aud: "authenticated",
    created_at: "2026-01-01T00:00:00Z",
  } as User;
}

export function membership(
  mdaId: string,
  role: MdaMembership["membership_role"] = "expenditure_submitter",
  name = `MDA ${mdaId}`,
  abbreviation: string | null = mdaId.toUpperCase(),
): MdaMembership {
  return {
    id: `m-${mdaId}-${role}`,
    mda_id: mdaId,
    membership_role: role,
    mdas: { id: mdaId, name, abbreviation },
  };
}

export function makeProfile(
  role: AppRole,
  overrides: Partial<AppProfile> = {},
): AppProfile {
  return {
    id: "user-1",
    full_name: "Test User",
    role,
    memberships: [],
    facilityAssignments: [],
    ...overrides,
  };
}

export const adminProfile = () => makeProfile("admin");
export const reviewerProfile = () => makeProfile("reviewer");
export const mdaSubmitterProfile = (mdaId = "mda-a") =>
  makeProfile("mda_user", {
    memberships: [
      membership(mdaId, "funding_submitter"),
      membership(mdaId, "expenditure_submitter"),
    ],
  });
export const mdaViewerProfile = (mdaId = "mda-a") =>
  makeProfile("mda_user", { memberships: [membership(mdaId, "viewer")] });

export function renderWithAuth(
  ui: React.ReactElement,
  {
    profile = adminProfile(),
    user = makeUser(profile?.id ?? "user-1"),
    loading = false,
    ...options
  }: {
    profile?: AppProfile | null;
    user?: User | null;
    loading?: boolean;
  } & Omit<RenderOptions, "wrapper"> = {},
) {
  const state = { user: profile ? user : null, profile, loading };
  return render(ui, {
    wrapper: ({ children }) => (
      <AuthProvider initialState={state}>{children}</AuthProvider>
    ),
    ...options,
  });
}

/** Resolve pending promises/effects. */
export async function flush() {
  await new Promise((resolve) => setTimeout(resolve, 0));
}
