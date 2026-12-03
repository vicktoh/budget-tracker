import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { QueuedOperation } from "@/lib/offline/types";

const state = vi.hoisted(() => ({
  online: true,
  operations: [] as unknown[],
  pending: 0,
  failed: 0,
}));
const processQueue = vi.hoisted(() => vi.fn());
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));

vi.mock("sonner", () => ({ toast }));
vi.mock("@/lib/supabase", () => ({ supabase: {} }));
vi.mock("@/lib/offline/sync-engine", () => ({ processQueue }));
vi.mock("@/lib/offline/use-online-status", () => ({ useOnlineStatus: () => state.online }));
vi.mock("@/lib/offline/use-sync-queue", () => ({
  useSyncQueue: () => ({
    operations: state.operations,
    pending: state.pending,
    failed: state.failed,
    loaded: true,
  }),
}));

import { OfflineStatusBanner } from "@/components/offline/offline-status-banner";
import { OfflineDataNotice } from "@/components/offline/offline-data-notice";
import { PendingSyncCard } from "@/components/offline/pending-sync-card";
import { SyncManager } from "@/components/offline/sync-manager";
import { InstallPrompt } from "@/components/offline/install-prompt";
import { configure as configureRtl } from "@testing-library/react";

// Under a fully parallel suite run, async UI updates can exceed RTL's 1s default.
configureRtl({ asyncUtilTimeout: 5000 });

beforeEach(() => {
  state.online = true;
  state.operations = [];
  state.pending = 0;
  state.failed = 0;
  processQueue.mockReset().mockResolvedValue({ synced: 0, failed: 0 });
  toast.success.mockReset();
  toast.error.mockReset();
  localStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("OfflineStatusBanner", () => {
  it("is hidden when online with an empty queue", () => {
    const { container } = render(<OfflineStatusBanner online pending={0} failed={0} />);
    expect(container).toBeEmptyDOMElement();
  });

  it.each([
    [false, 0, 0, "You're offline. Funding and expenditure entries you submit are saved"],
    [false, 1, 0, "You're offline. 1 entry is saved on this device"],
    [false, 3, 0, "You're offline. 3 entries are saved on this device"],
    [true, 0, 1, "1 entry couldn't sync."],
    [true, 0, 2, "2 entries couldn't sync."],
    [true, 1, 0, "Syncing 1 pending entry…"],
    [true, 2, 1, "Syncing 2 pending entries… 1 need attention."],
  ])("online=%s pending=%s failed=%s", (online, pending, failed, text) => {
    render(<OfflineStatusBanner online={online} pending={pending} failed={failed} />);
    expect(screen.getByRole("status")).toHaveTextContent(text);
  });
});

describe("OfflineDataNotice", () => {
  it("only renders when a cache timestamp is present", () => {
    const { container, rerender } = render(<OfflineDataNotice cachedAt={null} />);
    expect(container).toBeEmptyDOMElement();
    rerender(<OfflineDataNotice cachedAt="2026-11-01T10:00:00Z" />);
    expect(screen.getByRole("status")).toHaveTextContent("Showing data saved on this device");
  });
});

function op(overrides: Partial<QueuedOperation>): QueuedOperation {
  return {
    id: "op1",
    seq: 1,
    enteredBy: "u1",
    label: "REF-1",
    createdAt: "2026-11-01T00:00:00Z",
    status: "pending",
    attempts: 0,
    kind: "funding.create",
    payload: { transaction_date: "2026-10-01", amount: 1500 },
    ...overrides,
  } as QueuedOperation;
}

describe("PendingSyncCard", () => {
  it("renders nothing when no operations match the domain", () => {
    state.operations = [op({ kind: "expenditure.create" })];
    const { container } = render(<PendingSyncCard domain="funding" />);
    expect(container).toBeEmptyDOMElement();
  });

  it("lists queued operations in sequence with their status", () => {
    state.operations = [
      op({ id: "b", seq: 2, label: "", kind: "funding.update", status: "failed", lastError: "Duplicate voucher" }),
      op({ id: "a", seq: 1, label: "REF-A", status: "syncing" }),
      op({ id: "c", seq: 3, label: "REF-C" }),
      op({ id: "x", seq: 0, kind: "expenditure.create", label: "EXP" }),
    ];
    render(<PendingSyncCard domain="funding" />);
    expect(screen.getByText("Waiting to sync")).toBeInTheDocument();
    const items = screen.getAllByRole("listitem");
    expect(items).toHaveLength(3);
    expect(items[0]).toHaveTextContent("REF-A");
    expect(items[0]).toHaveTextContent("Syncing");
    expect(items[1]).toHaveTextContent("— (edit)");
    expect(items[1]).toHaveTextContent("Duplicate voucher");
    expect(items[1]).toHaveTextContent("Failed");
    expect(items[2]).toHaveTextContent("Pending");
    expect(screen.queryByText("EXP")).toBeNull();
  });
});

describe("SyncManager", () => {
  it("renders nothing and does not sync when idle", () => {
    const { container } = render(<SyncManager />);
    expect(container).toBeEmptyDOMElement();
    expect(processQueue).not.toHaveBeenCalled();
  });

  it("drains the queue and toasts results", async () => {
    state.pending = 2;
    processQueue.mockResolvedValueOnce({ synced: 2, failed: 1 });
    render(<SyncManager />);
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Synced 2 offline entries."));
    expect(toast.error).toHaveBeenCalledWith("1 offline entry couldn't sync. Review and resubmit.");
    expect(screen.getByRole("status")).toHaveTextContent("Syncing 2 pending entries");
  });

  it("uses singular/plural wording and retries on an interval", async () => {
    vi.useFakeTimers();
    state.pending = 1;
    processQueue.mockResolvedValueOnce({ synced: 1, failed: 2 });
    render(<SyncManager />);
    await act(async () => {
      await Promise.resolve();
    });
    expect(toast.success).toHaveBeenCalledWith("Synced 1 offline entry.");
    expect(toast.error).toHaveBeenCalledWith("2 offline entries couldn't sync. Review and resubmit.");
    await act(async () => {
      vi.advanceTimersByTime(30_000);
    });
    expect(processQueue).toHaveBeenCalledTimes(2);
  });

  it("shows the offline banner when disconnected", () => {
    state.online = false;
    render(<SyncManager />);
    expect(screen.getByRole("status")).toHaveTextContent("You're offline.");
  });
});

describe("InstallPrompt", () => {
  function fireInstallPrompt(outcome: "accepted" | "dismissed") {
    const event = new Event("beforeinstallprompt", { cancelable: true }) as Event & {
      prompt: () => Promise<void>;
      userChoice: Promise<{ outcome: string }>;
    };
    event.prompt = vi.fn().mockResolvedValue(undefined);
    event.userChoice = Promise.resolve({ outcome });
    act(() => {
      window.dispatchEvent(event);
    });
    return event;
  }

  it("appears on beforeinstallprompt and installs on accept", async () => {
    render(<InstallPrompt />);
    expect(screen.queryByText("Install this app")).toBeNull();
    const event = fireInstallPrompt("accepted");
    expect(event.defaultPrevented).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Install" }));
    await waitFor(() => expect(screen.queryByText("Install this app")).toBeNull());
    expect(event.prompt).toHaveBeenCalled();
  });

  it("hides after a dismissed install choice and when installed", async () => {
    render(<InstallPrompt />);
    fireInstallPrompt("dismissed");
    fireEvent.click(screen.getByRole("button", { name: "Install" }));
    await waitFor(() => expect(screen.queryByText("Install this app")).toBeNull());
    fireInstallPrompt("dismissed");
    expect(screen.getByText("Install this app")).toBeInTheDocument();
    act(() => {
      window.dispatchEvent(new Event("appinstalled"));
    });
    expect(screen.queryByText("Install this app")).toBeNull();
  });

  it("remembers a dismissal", () => {
    const { unmount } = render(<InstallPrompt />);
    fireInstallPrompt("dismissed");
    fireEvent.click(screen.getByRole("button", { name: "Dismiss install prompt" }));
    expect(screen.queryByText("Install this app")).toBeNull();
    expect(localStorage.getItem("khff-install-dismissed")).toBe("1");
    unmount();
    render(<InstallPrompt />);
    fireInstallPrompt("dismissed");
    expect(screen.queryByText("Install this app")).toBeNull();
  });

  it("stays hidden in standalone mode", () => {
    const original = window.matchMedia;
    window.matchMedia = ((q: string) => ({ matches: true, media: q })) as unknown as typeof window.matchMedia;
    render(<InstallPrompt />);
    fireInstallPrompt("dismissed");
    expect(screen.queryByText("Install this app")).toBeNull();
    window.matchMedia = original;
  });
});
