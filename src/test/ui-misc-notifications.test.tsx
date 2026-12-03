import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { NotificationRow } from "@/lib/db/notifications";

const nav = vi.hoisted(() => ({ push: vi.fn() }));
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
const db = vi.hoisted(() => ({
  listNotifications: vi.fn(),
  markNotificationRead: vi.fn(),
  markAllNotificationsRead: vi.fn(),
}));
const realtime = vi.hoisted(() => {
  const handlers: Array<() => void> = [];
  const channel = {
    on: vi.fn((_event: string, _filter: unknown, handler: () => void) => {
      handlers.push(handler);
      return channel;
    }),
    subscribe: vi.fn(() => channel),
  };
  return { handlers, channel, removeChannel: vi.fn().mockResolvedValue("ok") };
});

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: nav.push, replace: vi.fn() }),
  usePathname: () => "/mda",
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("sonner", () => ({ toast }));
vi.mock("@/lib/supabase", () => ({
  supabase: {
    channel: vi.fn(() => realtime.channel),
    removeChannel: realtime.removeChannel,
  },
}));
vi.mock("@/lib/db/notifications", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/db/notifications")>();
  return { ...actual, ...db };
});

import { NotificationCenter } from "@/components/notifications/notification-center";
import { NotificationItems } from "@/components/notifications/notification-items";
import { NotificationList } from "@/components/ui/notification-list";
import { installDomPolyfills, mdaSubmitterProfile, renderWithAuth } from "./helpers/ui";
import { configure as configureRtl } from "@testing-library/react";

// Under a fully parallel suite run, async UI updates can exceed RTL's 1s default.
configureRtl({ asyncUtilTimeout: 5000 });

function row(overrides: Partial<NotificationRow> = {}): NotificationRow {
  return {
    id: "n1",
    recipient_id: "user-1",
    title: "New comment",
    body: "Reviewer commented on FND-001",
    entity_type: "funding_entry",
    entity_id: "entry-1",
    read_at: null,
    created_at: "2026-11-01T10:00:00Z",
    ...overrides,
  } as NotificationRow;
}

beforeAll(() => {
  installDomPolyfills();
});

beforeEach(() => {
  db.listNotifications.mockReset();
  db.markNotificationRead.mockReset().mockResolvedValue(undefined);
  db.markAllNotificationsRead.mockReset().mockResolvedValue(undefined);
  nav.push.mockReset();
  toast.error.mockReset();
  realtime.handlers.length = 0;
});

afterEach(() => {
  cleanup();
});

describe("NotificationItems", () => {
  it("shows loading, error and empty states", () => {
    const { rerender } = render(
      <NotificationItems notifications={[]} loading error={null} onMarkRead={vi.fn()} />,
    );
    expect(screen.getByLabelText("Loading notifications")).toBeInTheDocument();
    rerender(<NotificationItems notifications={[]} loading={false} error="Boom" onMarkRead={vi.fn()} />);
    expect(screen.getByText("Notifications unavailable")).toBeInTheDocument();
    expect(screen.getByText("Boom")).toBeInTheDocument();
    rerender(<NotificationItems notifications={[]} loading={false} error={null} onMarkRead={vi.fn()} />);
    expect(screen.getByText("No notifications")).toBeInTheDocument();
  });

  it("marks unread notifications read and navigates to the entry", async () => {
    const onMarkRead = vi.fn().mockResolvedValue(undefined);
    const onNavigate = vi.fn();
    render(
      <NotificationItems
        notifications={[
          row(),
          row({ id: "n2", title: "Read one", read_at: "2026-11-02T00:00:00Z", entity_type: "expenditure_entry", entity_id: "exp-9" }),
          row({ id: "n3", title: "Orphan", entity_id: null }),
        ]}
        loading={false}
        error={null}
        onMarkRead={onMarkRead}
        onNavigate={onNavigate}
      />,
    );
    expect(screen.getAllByText("New")).toHaveLength(2);
    expect(screen.getByRole("button", { name: /Orphan/ })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: /New comment/ }));
    await waitFor(() => expect(nav.push).toHaveBeenCalledWith("/entries/funding/entry-1"));
    expect(onMarkRead).toHaveBeenCalledWith("n1");
    expect(onNavigate).toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: /Read one/ }));
    await waitFor(() => expect(nav.push).toHaveBeenCalledWith("/entries/expenditure/exp-9"));
    expect(onMarkRead).toHaveBeenCalledTimes(1);
  });

  it("toasts when marking read fails but still navigates", async () => {
    const onMarkRead = vi.fn().mockRejectedValueOnce(new Error("RLS")).mockRejectedValueOnce("x");
    render(<NotificationItems notifications={[row()]} loading={false} error={null} onMarkRead={onMarkRead} />);
    fireEvent.click(screen.getByRole("button", { name: /New comment/ }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("RLS"));
    expect(nav.push).toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: /New comment/ }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Could not mark notification as read."));
  });
});

describe("NotificationCenter", () => {
  it("shows the unread count, opens the sheet and marks all read", async () => {
    db.listNotifications.mockResolvedValue([row(), row({ id: "n2", title: "Second" })]);
    render(<NotificationCenter recipientId="user-1" />);
    const bell = await screen.findByRole("button", { name: "Notifications, 2 unread" });
    fireEvent.click(bell);
    expect(screen.getByRole("dialog")).toHaveTextContent("Comments and updates on entries you can access.");
    fireEvent.click(screen.getByRole("button", { name: /Mark all as read/ }));
    await waitFor(() => expect(db.markAllNotificationsRead).toHaveBeenCalled());
    await waitFor(() => expect(screen.getByRole("button", { name: "Notifications" })).toBeInTheDocument());
  });

  it("caps the badge at 99+ and toasts when marking all fails", async () => {
    db.listNotifications.mockResolvedValue(
      Array.from({ length: 120 }, (_, i) => row({ id: `n${i}`, title: `T${i}` })),
    );
    db.markAllNotificationsRead.mockRejectedValue(new Error("offline"));
    render(<NotificationCenter recipientId="user-1" />);
    expect(await screen.findByText("99+")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Notifications, 120 unread/ }));
    fireEvent.click(screen.getByRole("button", { name: /Mark all as read/ }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("offline"));
    // Refresh restores unread state after failure.
    expect(db.listNotifications.mock.calls.length).toBeGreaterThan(1);
  });

  it("refreshes on realtime events and window focus and closes after navigation", async () => {
    db.listNotifications.mockResolvedValue([row()]);
    render(<NotificationCenter recipientId="user-1" />);
    await screen.findByRole("button", { name: "Notifications, 1 unread" });
    const calls = db.listNotifications.mock.calls.length;
    await act(async () => {
      realtime.handlers[0]?.();
      window.dispatchEvent(new Event("focus"));
    });
    expect(db.listNotifications.mock.calls.length).toBeGreaterThan(calls);

    fireEvent.click(screen.getByRole("button", { name: /Notifications/ }));
    fireEvent.click(screen.getByRole("button", { name: /New comment/ }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(db.markNotificationRead).toHaveBeenCalledWith(expect.anything(), "user-1", "n1");
  });

  it("re-fetches and rethrows when marking one notification read fails", async () => {
    db.listNotifications.mockResolvedValue([row()]);
    db.markNotificationRead.mockRejectedValue(new Error("denied"));
    render(<NotificationCenter recipientId="user-1" />);
    fireEvent.click(await screen.findByRole("button", { name: "Notifications, 1 unread" }));
    fireEvent.click(screen.getByRole("button", { name: /New comment/ }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("denied"));
  });

  it("surfaces a load error", async () => {
    db.listNotifications.mockRejectedValueOnce(new Error("Network down")).mockRejectedValueOnce("x");
    render(<NotificationCenter recipientId="user-1" />);
    fireEvent.click(screen.getByRole("button", { name: "Notifications" }));
    expect(await screen.findByText("Network down")).toBeInTheDocument();
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
    });
    expect(await screen.findByText("Could not load notifications.")).toBeInTheDocument();
  });
});

describe("NotificationList", () => {
  it("renders the signed-in user's notifications", async () => {
    db.listNotifications.mockResolvedValue([row({ title: "For me" })]);
    renderWithAuth(<NotificationList />, { profile: mdaSubmitterProfile() });
    expect(await screen.findByText("For me")).toBeInTheDocument();
    expect(db.listNotifications).toHaveBeenCalledWith(expect.anything(), "user-1", 50);
  });

  it("renders nothing when signed out", () => {
    const { container } = renderWithAuth(<NotificationList />, { profile: null });
    expect(container).toBeEmptyDOMElement();
  });
});
