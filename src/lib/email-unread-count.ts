"use client";

import { useSyncExternalStore } from "react";

/* Gmail's inbox unread figure, published by the Email workspace and shown on
   the phone bottom bar. Null until Email has asked Gmail: the bar shows no
   number rather than a guess. Kept outside React state so the bar, which can
   mount after Email (a window turned phone-sized), still gets the last figure. */
let count: number | null = null;
const listeners = new Set<() => void>();

export function publishEmailUnreadCount(next: number | null) {
  if (next === count) return;
  count = next;
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useEmailUnreadCount() {
  return useSyncExternalStore(subscribe, () => count, () => null);
}
