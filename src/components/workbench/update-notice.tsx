"use client";

import { useEffect, useState } from "react";

const CHECK_EVERY_MS = 10 * 60_000;
const CHECK_GAP_MS = 60_000;

/**
 * True once another build of Motion is live than the one this window is running.
 *
 * The app is one page: moving between Home, Email and the CRM loads nothing new, so an open window, or the phone's
 * home-screen app, would keep its old code through every deploy. A phone with no signal even opens on the page it
 * saved last time. So this asks /api/version which build is live: as the app opens, every ten minutes while it is in
 * view, and whenever the window comes back. Both sides read the stamp next.config.ts writes into every build, so they
 * differ only when the builds do. A failed check says nothing; the next one asks again. A build with no stamp (a
 * laptop's) never asks.
 */
export function useUpdateReady(): boolean {
  const [ready, setReady] = useState(false);

  useEffect(() => {
    const own = process.env.NEXT_PUBLIC_MOTION_BUILD;
    if (ready || !own) return;
    let lastAsked = -Infinity;
    let closed = false;

    const check = async () => {
      if (document.visibilityState !== "visible") return;
      // A tab switch fires both visibilitychange and focus, and clicks back in can come in a run.
      if (Date.now() - lastAsked < CHECK_GAP_MS) return;
      lastAsked = Date.now();
      try {
        const response = await fetch("/api/version", { cache: "no-store" });
        if (!response.ok) return;
        const id: unknown = (await response.json())?.id;
        if (closed || typeof id !== "string" || !id) return;
        if (id !== own) setReady(true);
      } catch {
        // Offline, or the server was busy.
      }
    };
    const ask = () => { void check(); };

    ask();
    const interval = window.setInterval(ask, CHECK_EVERY_MS);
    window.addEventListener("focus", ask);
    document.addEventListener("visibilitychange", ask);
    return () => {
      closed = true;
      window.clearInterval(interval);
      window.removeEventListener("focus", ask);
      document.removeEventListener("visibilitychange", ask);
    };
  }, [ready]);

  return ready;
}

/** The line that says so. Reloading is left to the user: it would take a half-written reply with it. */
export function UpdateNotice() {
  return (
    <div role="status" className="motion-update">
      <span>Motion has been updated.</span>
      <button type="button" onClick={() => window.location.reload()}>Reload</button>
    </div>
  );
}
