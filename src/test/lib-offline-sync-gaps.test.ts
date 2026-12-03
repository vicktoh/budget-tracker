import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { TypedSupabaseClient } from "@/lib/supabase/client";

const store = vi.hoisted(() => {
  const map = new Map<string, { id: string; [k: string]: unknown }>();
  return {
    map,
    getAllOperations: vi.fn(async () => [...map.values()]),
    putOperation: vi.fn(async (op: { id: string }) => {
      map.set(op.id, op);
    }),
    deleteOperation: vi.fn(async (id: string) => {
      map.delete(id);
    }),
    getCachedData: vi.fn(),
    putCachedData: vi.fn(async () => undefined),
  };
});

const dbMocks = vi.hoisted(() => ({
  insertFundingEntry: vi.fn(),
  updateFundingEntry: vi.fn(),
  insertExpenditureEntry: vi.fn(),
  updateExpenditureEntry: vi.fn(),
}));

vi.mock("@/lib/offline/idb", () => store);
vi.mock("@/lib/db/funding-entries", () => ({
  insertFundingEntry: dbMocks.insertFundingEntry,
  updateFundingEntry: dbMocks.updateFundingEntry,
}));
vi.mock("@/lib/db/expenditure-entries", () => ({
  insertExpenditureEntry: dbMocks.insertExpenditureEntry,
  updateExpenditureEntry: dbMocks.updateExpenditureEntry,
}));

import {
  discardOperation,
  enqueueOperation,
  processQueue,
  retryOperation,
  subscribeToQueue,
} from "@/lib/offline/sync-engine";
import { readThroughCache } from "@/lib/offline/data-cache";
import { useOnlineStatus } from "@/lib/offline/use-online-status";
import { useSyncQueue } from "@/lib/offline/use-sync-queue";
import { operationDomain, type QueuedOperation } from "@/lib/offline/types";

const CLIENT = {} as TypedSupabaseClient;

function seed(partial: Partial<QueuedOperation> & { id: string; kind: QueuedOperation["kind"] }) {
  const op = {
    seq: store.map.size + 1,
    payload: { voucher_ref_no: "V1", reference_no: "R1" },
    enteredBy: "u1",
    label: partial.id,
    createdAt: "2026-01-01T00:00:00.000Z",
    status: "pending",
    attempts: 0,
    ...partial,
  };
  store.map.set(op.id, op);
  return op as unknown as QueuedOperation;
}

beforeEach(() => {
  store.map.clear();
  vi.clearAllMocks();
});

describe("sync engine: discard / retry", () => {
  it("discards an operation and notifies subscribers", async () => {
    seed({ id: "a", kind: "funding.create" });
    const listener = vi.fn();
    const unsubscribe = subscribeToQueue(listener);
    await discardOperation("a");
    expect(store.map.has("a")).toBe(false);
    expect(listener).toHaveBeenCalledTimes(1);
    unsubscribe();
    await discardOperation("a");
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("resets a failed operation to pending and clears its error", async () => {
    seed({ id: "a", kind: "funding.create", status: "failed", lastError: "boom" } as never);
    await retryOperation("a");
    expect(store.map.get("a")).toMatchObject({ status: "pending", lastError: undefined });
  });

  it("does nothing when retrying an unknown id", async () => {
    await retryOperation("missing");
    expect(store.putOperation).not.toHaveBeenCalled();
  });

  it("labels expenditure operations with their voucher reference", async () => {
    const op = await enqueueOperation({
      kind: "expenditure.create",
      payload: { voucher_ref_no: "PV-9" } as never,
      enteredBy: "u1",
    });
    expect(op.label).toBe("PV-9");
    expect(operationDomain(op)).toBe("expenditure");
  });
});

describe("sync engine: replay of update kinds", () => {
  it("routes update operations to the update helpers with the target id", async () => {
    seed({ id: "f", kind: "funding.update", targetEntryId: "fe-1" } as never);
    seed({ id: "e", kind: "expenditure.update", targetEntryId: "ee-1" } as never);
    seed({ id: "x", kind: "expenditure.create" });

    const result = await processQueue(CLIENT);
    expect(result).toEqual({ synced: 3, failed: 0, remaining: 0 });
    expect(dbMocks.updateFundingEntry).toHaveBeenCalledWith(CLIENT, "fe-1", expect.anything());
    expect(dbMocks.updateExpenditureEntry).toHaveBeenCalledWith(CLIENT, "ee-1", expect.anything());
    expect(dbMocks.insertExpenditureEntry).toHaveBeenCalledWith(CLIENT, expect.anything(), "u1");
  });

  it("fails update operations that have no target entry id", async () => {
    seed({ id: "f", kind: "funding.update" });
    seed({ id: "e", kind: "expenditure.update" });
    const result = await processQueue(CLIENT);
    expect(result.synced).toBe(0);
    expect(store.map.get("f")).toMatchObject({ lastError: "Missing target entry id." });
    expect(store.map.get("e")).toMatchObject({ lastError: "Missing target entry id." });
  });

  it("rewrites a published-quarter error into a permanent lock message", async () => {
    seed({ id: "a", kind: "funding.create" });
    dbMocks.insertFundingEntry.mockRejectedValueOnce({
      code: "P0001",
      message: "Quarter Q3 FY2026 has been published",
    });
    await processQueue(CLIENT);
    expect(String(store.map.get("a")?.lastError)).toMatch(/permanently locked/);
  });

  it("reports remaining count without draining when there is no client", async () => {
    seed({ id: "a", kind: "funding.create" });
    expect(await processQueue(null)).toEqual({ synced: 0, failed: 0, remaining: 1 });
  });
});

describe("readThroughCache error descriptions", () => {
  it("describes a non-Error object and a primitive in the fallback warning", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    store.getCachedData.mockResolvedValue({ key: "k", data: [1], cachedAt: "t" });

    await readThroughCache("k", () => Promise.reject({ code: "PGRST" }));
    expect(warn.mock.calls[0][0]).toContain('{"code":"PGRST"}');

    await readThroughCache("k", () => Promise.reject("offline"));
    expect(warn.mock.calls[1][0]).toContain("offline");

    const circular: Record<string, unknown> = {};
    circular.self = circular;
    await readThroughCache("k", () => Promise.reject(circular));
    expect(warn.mock.calls[2][0]).toContain("Unknown live-read error");
    warn.mockRestore();
  });

  it("rethrows when the cache read itself fails", async () => {
    store.getCachedData.mockRejectedValue(new Error("idb gone"));
    await expect(readThroughCache("k", () => Promise.reject(new Error("net")))).rejects.toThrow("net");
  });
});

describe("offline hooks", () => {
  it("useOnlineStatus follows online/offline events", () => {
    const { result } = renderHook(() => useOnlineStatus());
    expect(result.current).toBe(navigator.onLine);
    act(() => {
      window.dispatchEvent(new Event("offline"));
    });
    expect(result.current).toBe(false);
    act(() => {
      window.dispatchEvent(new Event("online"));
    });
    expect(result.current).toBe(true);
  });

  it("useSyncQueue loads operations and counts pending / failed", async () => {
    seed({ id: "a", kind: "funding.create" });
    seed({ id: "b", kind: "funding.create", status: "failed" } as never);
    const { result } = renderHook(() => useSyncQueue());
    await waitFor(() => expect(result.current.loaded).toBe(true));
    expect(result.current.operations).toHaveLength(2);
    expect(result.current.pending).toBe(1);
    expect(result.current.failed).toBe(1);
  });

  it("useSyncQueue marks loaded even when the queue read fails", async () => {
    store.getAllOperations.mockRejectedValueOnce(new Error("no idb"));
    const { result } = renderHook(() => useSyncQueue());
    await waitFor(() => expect(result.current.loaded).toBe(true));
    expect(result.current.operations).toEqual([]);
  });
});
