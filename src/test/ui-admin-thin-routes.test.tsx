import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AdminAopActivitiesRoute } from "@/routes/admin-aop-activities";
import { AdminApprovedBudgetsRoute } from "@/routes/admin-approved-budgets";
import { AdminReferenceDataRoute } from "@/routes/admin-reference-data";
import { AdminReferenceRequestsRoute } from "@/routes/admin-reference-requests";
import { adminProfile, renderWithAuth } from "@/test/helpers/ui";
import { configure as configureRtl } from "@testing-library/react";

// Under a fully parallel suite run, async UI updates can exceed RTL's 1s default.
configureRtl({ asyncUtilTimeout: 5000 });

const supabaseState = vi.hoisted(() => ({
  configured: true,
  client: { auth: { getSession: async () => ({ data: { session: null } }) } } as unknown,
}));
vi.mock("@/lib/supabase", () => ({
  get hasSupabaseConfig() {
    return supabaseState.configured;
  },
  get supabase() {
    return supabaseState.configured ? supabaseState.client : null;
  },
}));

// The managers are covered by their own suites; here we only check wiring.
vi.mock("@/components/admin/reference-data-manager", () => ({
  ReferenceDataManager: ({ client }: { client: unknown }) => (
    <div data-testid="manager">reference-data:{client ? "client" : "none"}</div>
  ),
}));
vi.mock("@/components/admin/approved-budgets-manager", () => ({
  ApprovedBudgetsManager: () => <div data-testid="manager">budgets</div>,
}));
vi.mock("@/components/admin/aop-activities-manager", () => ({
  AopActivitiesManager: () => <div data-testid="manager">aop</div>,
}));
vi.mock("@/components/reference/reference-requests-list", () => ({
  ReferenceRequestsList: (props: { mode: string; currentUserId: string }) => (
    <div data-testid="manager">
      requests:{props.mode}:{props.currentUserId}
    </div>
  ),
}));

afterEach(() => {
  cleanup();
  supabaseState.configured = true;
});

const simpleRoutes = [
  ["reference data", AdminReferenceDataRoute, "Reference data", "reference-data:client"],
  ["approved budgets", AdminApprovedBudgetsRoute, "Approved budgets", "budgets"],
  ["AOP activities", AdminAopActivitiesRoute, "AOP activities", "aop"],
] as const;

describe.each(simpleRoutes)("admin %s route", (_name, Route, heading, managerText) => {
  it("renders the manager when Supabase is configured", () => {
    render(<Route />);
    expect(screen.getByRole("heading", { name: heading })).toBeInTheDocument();
    expect(screen.getByTestId("manager")).toHaveTextContent(managerText);
    expect(screen.queryByText("Supabase is not configured")).toBeNull();
  });

  it("warns instead of rendering the manager without Supabase", () => {
    supabaseState.configured = false;
    render(<Route />);
    expect(screen.getByText("Supabase is not configured")).toBeInTheDocument();
    expect(screen.queryByTestId("manager")).toBeNull();
  });
});

describe("AdminReferenceRequestsRoute", () => {
  it("passes admin mode and the current user to the queue", () => {
    renderWithAuth(<AdminReferenceRequestsRoute />, {
      profile: { ...adminProfile(), id: "admin-7" },
    });
    expect(screen.getByTestId("manager")).toHaveTextContent("requests:admin:admin-7");
  });

  it("shows a loading header while the profile loads", () => {
    renderWithAuth(<AdminReferenceRequestsRoute />, { profile: null, loading: true });
    expect(screen.getByText("Loading your review queue…")).toBeInTheDocument();
    expect(screen.queryByTestId("manager")).toBeNull();
  });

  it("warns without Supabase", () => {
    supabaseState.configured = false;
    renderWithAuth(<AdminReferenceRequestsRoute />);
    expect(screen.getByText("Supabase is not configured")).toBeInTheDocument();
    expect(screen.queryByTestId("manager")).toBeNull();
  });
});
