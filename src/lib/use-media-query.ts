"use client";

import { useCallback, useSyncExternalStore } from "react";

/** The app's phone width. Below it Email switches to its phone layout and the
 * shell trades its footer for the bottom bar. */
export const PHONE_QUERY = "(max-width: 600px)";

export function useMediaQuery(query: string) {
  const subscribe = useCallback(
    (onChange: () => void) => {
      if (typeof window.matchMedia !== "function") return () => {};
      const list = window.matchMedia(query);
      list.addEventListener("change", onChange);
      return () => list.removeEventListener("change", onChange);
    },
    [query],
  );
  return useSyncExternalStore(
    subscribe,
    () => typeof window.matchMedia === "function" && window.matchMedia(query).matches,
    () => false,
  );
}

export function usePhoneWidth() {
  return useMediaQuery(PHONE_QUERY);
}
