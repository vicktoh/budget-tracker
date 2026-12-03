import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { QueuedOperation } from "@/lib/offline/types";

/**
 * Minimal in-memory stand-in for the IndexedDB API surface idb.ts uses:
 * open (with upgrade), transaction, objectStore put/get/getAll/delete, and the
 * request/transaction event callbacks. Callbacks fire asynchronously, after
 * the module has had a chance to assign its handlers.
 */
function createFakeIndexedDb(options: { failOpen?: boolean; failTx?: boolean } = {}) {
  const stores = new Map<string, Map<string, unknown>>();
  const keyPaths = new Map<string, string>();
  const created: string[] = [];

  function request<T>(compute: () => T) {
    const req: {
      result?: T;
      error: Error | null;
      onsuccess: (() => void) | null;
      onerror: (() => void) | null;
    } = { error: null, onsuccess: null, onerror: null };
    setTimeout(() => {
      req.result = compute();
      req.onsuccess?.();
    }, 0);
    return req;
  }

  const db = {
    objectStoreNames: { contains: (name: string) => stores.has(name) },
    createObjectStore: (name: string, opts: { keyPath: string }) => {
      created.push(name);
      stores.set(name, new Map());
      keyPaths.set(name, opts.keyPath);
    },
    transaction: (name: string, mode: string) => {
      const tx: {
        mode: string;
        error: Error | null;
        oncomplete: (() => void) | null;
        onerror: (() => void) | null;
        onabort: (() => void) | null;
        objectStore: (n: string) => unknown;
      } = {
        mode,
        error: null,
        oncomplete: null,
        onerror: null,
        onabort: null,
        objectStore: (storeName: string) => {
          const store = stores.get(storeName)!;
          const keyPath = keyPaths.get(storeName)!;
          return {
            put: (value: Record<string, string>) => {
              store.set(value[keyPath], value);
            },
            delete: (key: string) => {
              store.delete(key);
            },
            get: (key: string) => request(() => store.get(key)),
            getAll: () => request(() => [...store.values()]),
          };
        },
      };
      expect(stores.has(name)).toBe(true);
      setTimeout(() => {
        if (options.failTx) {
          tx.error = new Error("tx failed");
          tx.onerror?.();
        } else {
          tx.oncomplete?.();
        }
      }, 0);
      return tx;
    },
  };

  const open = vi.fn((_name: string, _version: number) => {
    const req: {
      result: typeof db;
      error: Error | null;
      onupgradeneeded: (() => void) | null;
      onsuccess: (() => void) | null;
      onerror: (() => void) | null;
    } = { result: db, error: null, onupgradeneeded: null, onsuccess: null, onerror: null };
    setTimeout(() => {
      if (options.failOpen) {
        req.error = new Error("open failed");
        req.onerror?.();
        return;
      }
      req.onupgradeneeded?.();
      req.onsuccess?.();
    }, 0);
    return req;
  });

  return { open, stores, created };
}

function op(id: string, status: QueuedOperation["status"] = "pending"): QueuedOperation {
  return {
    id,
    seq: 1,
    kind: "funding.create",
    payload: {} as never,
    enteredBy: "u1",
    label: id,
    createdAt: "2026-01-01T00:00:00.000Z",
    status,
    attempts: 0,
  } as QueuedOperation;
}

async function loadModule() {
  vi.resetModules();
  return import("@/lib/offline/idb");
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("idb without IndexedDB", () => {
  beforeEach(() => {
    vi.stubGlobal("indexedDB", undefined);
  });

  it("reports storage unavailable and degrades to empty reads", async () => {
    const idb = await loadModule();
    expect(idb.isOfflineStorageAvailable()).toBe(false);
    expect(await idb.getAllOperations()).toEqual([]);
    expect(await idb.getReference("k")).toBeNull();
    expect(await idb.getCachedData("k")).toBeNull();
  });

  it("returns the record without persisting for reference and data writes", async () => {
    const idb = await loadModule();
    const ref = await idb.putReference("mdas", [1]);
    expect(ref).toMatchObject({ key: "mdas", data: [1] });
    expect(typeof ref.cachedAt).toBe("string");
    const cached = await idb.putCachedData("entries", { a: 1 });
    expect(cached).toMatchObject({ key: "entries", data: { a: 1 } });
  });

  it("rejects queue writes because the outbox cannot be persisted", async () => {
    const idb = await loadModule();
    await expect(idb.putOperation(op("a"))).rejects.toThrow("IndexedDB is not available.");
    await expect(idb.deleteOperation("a")).rejects.toThrow("IndexedDB is not available.");
  });
});

describe("idb with IndexedDB", () => {
  it("creates all three stores on upgrade and opens the database once", async () => {
    const fake = createFakeIndexedDb();
    vi.stubGlobal("indexedDB", fake);
    const idb = await loadModule();
    expect(idb.isOfflineStorageAvailable()).toBe(true);

    await idb.putOperation(op("a"));
    await idb.putOperation(op("b"));
    expect(fake.open).toHaveBeenCalledTimes(1);
    expect(fake.open).toHaveBeenCalledWith("khff-offline", 2);
    expect(fake.created).toEqual(["sync_queue", "reference_cache", "data_cache"]);
  });

  it("puts, lists and deletes queued operations", async () => {
    vi.stubGlobal("indexedDB", createFakeIndexedDb());
    const idb = await loadModule();
    await idb.putOperation(op("a"));
    await idb.putOperation(op("b", "failed"));
    expect((await idb.getAllOperations()).map((o) => o.id)).toEqual(["a", "b"]);

    await idb.deleteOperation("a");
    expect((await idb.getAllOperations()).map((o) => o.id)).toEqual(["b"]);
  });

  it("clears only failed operations", async () => {
    vi.stubGlobal("indexedDB", createFakeIndexedDb());
    const idb = await loadModule();
    await idb.putOperation(op("a", "pending"));
    await idb.putOperation(op("b", "failed"));
    await idb.putOperation(op("c", "failed"));
    await idb.clearFailedOperations();
    expect((await idb.getAllOperations()).map((o) => o.id)).toEqual(["a"]);
  });

  it("round-trips reference and data cache records in separate stores", async () => {
    const fake = createFakeIndexedDb();
    vi.stubGlobal("indexedDB", fake);
    const idb = await loadModule();
    await idb.putReference("mdas", [{ id: "m1" }]);
    await idb.putCachedData("mdas", { other: true });

    expect((await idb.getReference("mdas"))?.data).toEqual([{ id: "m1" }]);
    expect((await idb.getCachedData("mdas"))?.data).toEqual({ other: true });
    expect(await idb.getReference("missing")).toBeNull();
    expect(await idb.getCachedData("missing")).toBeNull();
    expect(fake.stores.get("reference_cache")?.size).toBe(1);
    expect(fake.stores.get("data_cache")?.size).toBe(1);
  });

  it("propagates an open failure", async () => {
    vi.stubGlobal("indexedDB", createFakeIndexedDb({ failOpen: true }));
    const idb = await loadModule();
    await expect(idb.getAllOperations()).rejects.toThrow("open failed");
  });

  it("propagates a transaction failure on write", async () => {
    vi.stubGlobal("indexedDB", createFakeIndexedDb({ failTx: true }));
    const idb = await loadModule();
    await expect(idb.putOperation(op("a"))).rejects.toThrow("tx failed");
  });
});
