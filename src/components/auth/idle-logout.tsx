"use client";

import * as React from "react";
import { toast } from "sonner";
import { supabase } from "@/lib/supabase";
import { clearLocalUserData } from "@/lib/auth/sign-out";
import { LAST_ACTIVITY_KEY, idleTimeoutMinutes, isIdle } from "@/lib/auth/idle-timeout";

const ACTIVITY_EVENTS = ["pointerdown", "keydown", "scroll", "touchstart"] as const;

function readLastActivity(): number {
  const raw = Number(window.localStorage.getItem(LAST_ACTIVITY_KEY));
  return Number.isFinite(raw) && raw > 0 ? raw : Date.now();
}

/**
 * Signs the user out after a period with no input. Activity is shared
 * between tabs through localStorage, so working in one tab keeps the others
 * signed in. Unsynced offline entries are kept on the device.
 */
export function IdleLogout() {
  React.useEffect(() => {
    const minutes = idleTimeoutMinutes();
    if (minutes <= 0 || !supabase) return;
    const client = supabase;

    let lastWrite = 0;
    const markActive = () => {
      const now = Date.now();
      // Throttle writes: once every 15 seconds is plenty.
      if (now - lastWrite < 15_000) return;
      lastWrite = now;
      window.localStorage.setItem(LAST_ACTIVITY_KEY, String(now));
    };
    window.localStorage.setItem(LAST_ACTIVITY_KEY, String(Date.now()));
    for (const event of ACTIVITY_EVENTS) {
      window.addEventListener(event, markActive, { passive: true });
    }

    let signingOut = false;
    const check = async () => {
      if (signingOut || !isIdle(readLastActivity(), Date.now(), minutes)) return;
      signingOut = true;
      await clearLocalUserData();
      await client.auth.signOut();
      toast.info(`Signed out after ${minutes} minutes without activity.`);
    };
    const timer = window.setInterval(() => void check(), 30_000);
    const onVisible = () => {
      if (document.visibilityState === "visible") void check();
    };
    document.addEventListener("visibilitychange", onVisible);

    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
      for (const event of ACTIVITY_EVENTS) {
        window.removeEventListener(event, markActive);
      }
    };
  }, []);

  return null;
}
