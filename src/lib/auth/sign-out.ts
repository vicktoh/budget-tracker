import { clearCachedStores, getAllOperations } from "@/lib/offline/idb";

/**
 * Service-worker caches that hold page and API responses fetched while
 * signed in. The precache (app shell, static assets) holds nothing personal
 * and is kept so the app still opens offline.
 */
export async function clearRuntimeCaches(): Promise<void> {
  if (typeof caches === "undefined") return;
  const names = await caches.keys();
  await Promise.all(
    names.filter((name) => !name.includes("precache")).map((name) => caches.delete(name)),
  );
}

/** Number of offline entries not yet sent to the server. */
export async function pendingSyncCount(): Promise<number> {
  try {
    const ops = await getAllOperations();
    return ops.length;
  } catch {
    return 0;
  }
}

/** Clear everything this device cached for the signed-in user. Never throws. */
export async function clearLocalUserData(): Promise<void> {
  await Promise.allSettled([clearCachedStores(), clearRuntimeCaches()]);
}
