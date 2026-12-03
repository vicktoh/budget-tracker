/** Minutes of inactivity before a signed-in user is signed out. 0 turns it off. */
export function idleTimeoutMinutes(raw = process.env.NEXT_PUBLIC_IDLE_TIMEOUT_MINUTES): number {
  if (raw === undefined || raw.trim() === "") return 30;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : 30;
}

export const LAST_ACTIVITY_KEY = "khff-last-activity";

/** True when the last recorded activity is older than the timeout. */
export function isIdle(lastActivity: number, now: number, minutes: number): boolean {
  if (minutes <= 0) return false;
  return now - lastActivity >= minutes * 60_000;
}
