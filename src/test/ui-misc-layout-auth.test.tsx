import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppProfile } from "@/lib/auth-types";

const nav = vi.hoisted(() => ({ pathname: "/mda" }));
const auth = vi.hoisted(() => {
  let listener: ((event: string, session: unknown) => void) | null = null;
  return {
    getSession: vi.fn(),
    unsubscribe: vi.fn(),
    onAuthStateChange: vi.fn((cb: (event: string, session: unknown) => void) => {
      listener = cb;
      return { data: { subscription: { unsubscribe: auth.unsubscribe } } };
    }),
    emit: (event: string, session: unknown) => listener?.(event, session),
  };
});
const loadProfileForUser = vi.hoisted(() => vi.fn());

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => nav.pathname,
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("next/image", () => ({
  default: ({ alt }: { alt: string }) => <span role="img" aria-label={alt} />,
}));
vi.mock("@/lib/supabase", () => ({
  hasSupabaseConfig: true,
  supabase: {
    auth: { getSession: auth.getSession, onAuthStateChange: auth.onAuthStateChange },
  },
}));
vi.mock("@/lib/db/memberships", () => ({ loadProfileForUser }));
// Out of scope for this suite (owned elsewhere); stub so AppShell can render.
vi.mock("@/components/layout/top-header", () => ({
  TopHeader: ({ profile }: { profile: AppProfile }) => <header>Header for {profile.full_name}</header>,
}));
vi.mock("@/components/offline/install-prompt", () => ({ InstallPrompt: () => null }));
vi.mock("@/components/offline/sync-manager", () => ({ SyncManager: () => null }));

import { AuthProvider, useAuth } from "@/components/auth/auth-provider";
import { Providers } from "@/components/providers";
import { AppShell } from "@/components/layout/app-shell";
import { AppSidebar } from "@/components/layout/app-sidebar";
import { MobileNav } from "@/components/layout/mobile-nav";
import {
  adminProfile,
  installDomPolyfills,
  makeProfile,
  makeUser,
  mdaSubmitterProfile,
  mdaViewerProfile,
  renderWithAuth,
} from "./helpers/ui";
import { configure as configureRtl } from "@testing-library/react";

// Under a fully parallel suite run, async UI updates can exceed RTL's 1s default.
configureRtl({ asyncUtilTimeout: 5000 });

beforeAll(() => {
  installDomPolyfills();
});

beforeEach(() => {
  nav.pathname = "/mda";
  auth.getSession.mockReset();
  auth.unsubscribe.mockReset();
  loadProfileForUser.mockReset();
});

afterEach(() => {
  cleanup();
});

function AuthProbe() {
  const { user, profile, loading } = useAuth();
  if (loading) return <p>loading</p>;
  return (
    <p>
      user={user?.id ?? "none"} role={profile?.role ?? "none"} name={profile?.full_name ?? "none"}
    </p>
  );
}

describe("AuthProvider", () => {
  it("uses the initial state without touching Supabase", () => {
    render(
      <AuthProvider initialState={{ user: makeUser("u9"), profile: adminProfile(), loading: true }}>
        <AuthProbe />
      </AuthProvider>,
    );
    expect(screen.getByText(/user=u9 role=admin/)).toBeInTheDocument();
    expect(auth.getSession).not.toHaveBeenCalled();
  });

  it("loads the session and profile", async () => {
    auth.getSession.mockResolvedValue({ data: { session: { user: makeUser("u1") } } });
    loadProfileForUser.mockResolvedValue(makeProfile("reviewer", { full_name: "Rev" }));
    const { unmount } = render(
      <AuthProvider>
        <AuthProbe />
      </AuthProvider>,
    );
    expect(screen.getByText("loading")).toBeInTheDocument();
    expect(await screen.findByText(/user=u1 role=reviewer name=Rev/)).toBeInTheDocument();
    unmount();
    expect(auth.unsubscribe).toHaveBeenCalled();
  });

  it("signs out to an empty state when there is no session or the session read fails", async () => {
    auth.getSession.mockResolvedValueOnce({ data: { session: null } });
    const { unmount } = render(
      <AuthProvider>
        <AuthProbe />
      </AuthProvider>,
    );
    expect(await screen.findByText(/user=none role=none/)).toBeInTheDocument();
    unmount();

    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    auth.getSession.mockRejectedValueOnce(new Error("storage blocked"));
    render(
      <AuthProvider>
        <AuthProbe />
      </AuthProvider>,
    );
    expect(await screen.findByText(/user=none role=none/)).toBeInTheDocument();
    expect(err).toHaveBeenCalledWith("Failed to read Supabase session:", expect.any(Error));
    err.mockRestore();
  });

  it("falls back to a minimal MDA profile when loading the profile fails", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    auth.getSession.mockResolvedValue({ data: { session: { user: makeUser("u2", "amina@example.gov.ng") } } });
    loadProfileForUser.mockRejectedValue(new Error("RLS"));
    render(
      <AuthProvider>
        <AuthProbe />
      </AuthProvider>,
    );
    expect(await screen.findByText(/user=u2 role=mda_user name=amina/)).toBeInTheDocument();
    err.mockRestore();
  });

  it("reacts to auth changes but ignores token refreshes", async () => {
    auth.getSession.mockResolvedValue({ data: { session: null } });
    loadProfileForUser.mockResolvedValue(makeProfile("admin", { full_name: "Ada" }));
    render(
      <AuthProvider>
        <AuthProbe />
      </AuthProvider>,
    );
    await screen.findByText(/user=none/);
    await act(async () => {
      auth.emit("TOKEN_REFRESHED", { user: makeUser("u3") });
    });
    expect(loadProfileForUser).not.toHaveBeenCalled();
    await act(async () => {
      auth.emit("SIGNED_IN", { user: makeUser("u3") });
    });
    expect(await screen.findByText(/user=u3 role=admin name=Ada/)).toBeInTheDocument();
  });

  it("useAuth throws outside the provider", () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(() => render(<AuthProbe />)).toThrow(/within AuthProvider/);
    err.mockRestore();
  });

  it("Providers wraps children in auth and a toaster", async () => {
    auth.getSession.mockResolvedValue({ data: { session: null } });
    render(
      <Providers>
        <AuthProbe />
      </Providers>,
    );
    expect(await screen.findByText(/user=none/)).toBeInTheDocument();
  });
});

describe("AppSidebar and navigation", () => {
  it("shows admin sections, marks the active route and collapses", () => {
    nav.pathname = "/admin/users";
    const onCollapsedChange = vi.fn();
    const { rerender } = render(
      <AppSidebar collapsed={false} profile={adminProfile()} onCollapsedChange={onCollapsedChange} />,
    );
    expect(screen.getByRole("complementary", { name: "Primary navigation" })).toBeInTheDocument();
    const usersLink = screen.getAllByRole("link").find((a) => a.getAttribute("href") === "/admin/users");
    expect(usersLink).toHaveAttribute("aria-current", "page");
    const homeLink = screen.getAllByRole("link").find((a) => a.getAttribute("href") === "/admin");
    expect(homeLink).not.toHaveAttribute("aria-current");
    expect(screen.getByText("Kano Health Financing")).toBeInTheDocument();
    expect(screen.getByText("Quarterly entries close end of each quarter.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Collapse sidebar" }));
    expect(onCollapsedChange).toHaveBeenCalledWith(true);

    rerender(<AppSidebar collapsed profile={adminProfile()} onCollapsedChange={onCollapsedChange} />);
    expect(screen.queryByText("Kano Health Financing")).toBeNull();
    expect(screen.getByText("FY 2026 reporting cycle")).toHaveAttribute("role", "tooltip");
    fireEvent.click(screen.getByRole("button", { name: "Expand sidebar" }));
    expect(onCollapsedChange).toHaveBeenLastCalledWith(false);
  });

  it("hides admin-only items from MDA users and viewers", () => {
    const { unmount } = render(
      <AppSidebar collapsed={false} profile={mdaSubmitterProfile()} onCollapsedChange={vi.fn()} />,
    );
    const hrefs = screen.getAllByRole("link").map((a) => a.getAttribute("href"));
    expect(hrefs).toContain("/mda");
    expect(hrefs).not.toContain("/admin/users");
    unmount();
    render(<AppSidebar collapsed={false} profile={mdaViewerProfile()} onCollapsedChange={vi.fn()} />);
    expect(screen.getAllByRole("link").map((a) => a.getAttribute("href"))).not.toContain("/admin/users");
  });

  it("MobileNav opens a drawer and closes it when a link is followed", () => {
    render(<MobileNav profile={adminProfile()} />);
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Open navigation menu" }));
    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveTextContent("FY 2026 reporting cycle");
    const link = dialog.querySelector("a[href='/admin']") as HTMLAnchorElement;
    link.addEventListener("click", (e) => e.preventDefault());
    fireEvent.click(link);
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("AppShell", () => {
  it("renders nothing when signed out", () => {
    const { container } = renderWithAuth(<AppShell>child</AppShell>, { profile: null });
    expect(container).toBeEmptyDOMElement();
  });

  it("renders the sidebar, header and content for a signed-in profile", async () => {
    renderWithAuth(<AppShell>Page body</AppShell>, {
      profile: makeProfile("admin", { full_name: "Ada Admin" }),
    });
    expect(screen.getByText("Page body")).toBeInTheDocument();
    expect(screen.getByText("Header for Ada Admin")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Collapse sidebar" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Expand sidebar" })).toBeInTheDocument());
  });
});
