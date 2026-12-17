"use client";

import { useSyncExternalStore } from "react";

export const EMAIL_TEXT_SIZE_KEY = "amaru-email-text-size-v1";
export const DEFAULT_EMAIL_TEXT_SIZE = 15;
export const MIN_EMAIL_TEXT_SIZE = 12;
export const MAX_EMAIL_TEXT_SIZE = 20;
const CHANGE_EVENT = "amaru-email-text-size-change";
let sessionSize = DEFAULT_EMAIL_TEXT_SIZE;
let sessionOverride: number | null = null;

function readSize() {
  if (sessionOverride !== null) return sessionOverride;
  try {
    const saved = Number(window.localStorage.getItem(EMAIL_TEXT_SIZE_KEY));
    return Number.isInteger(saved) && saved >= MIN_EMAIL_TEXT_SIZE && saved <= MAX_EMAIL_TEXT_SIZE
      ? saved : DEFAULT_EMAIL_TEXT_SIZE;
  } catch {
    return sessionSize;
  }
}

function subscribe(onChange: () => void) {
  const onStorage = (event: StorageEvent) => {
    if (event.key === EMAIL_TEXT_SIZE_KEY || event.key === null) onChange();
  };
  window.addEventListener("storage", onStorage);
  window.addEventListener(CHANGE_EVENT, onChange);
  return () => {
    window.removeEventListener("storage", onStorage);
    window.removeEventListener(CHANGE_EVENT, onChange);
  };
}

function setSize(value: number) {
  if (!Number.isFinite(value)) return;
  sessionSize = Math.max(MIN_EMAIL_TEXT_SIZE, Math.min(MAX_EMAIL_TEXT_SIZE, Math.round(value)));
  try {
    window.localStorage.setItem(EMAIL_TEXT_SIZE_KEY, String(sessionSize));
    sessionOverride = null;
  } catch {
    // Storage can be readable but unwritable, such as when its quota is full.
    sessionOverride = sessionSize;
  }
  window.dispatchEvent(new Event(CHANGE_EVENT));
}

export function useEmailTextSize() {
  const size = useSyncExternalStore(subscribe, readSize, () => DEFAULT_EMAIL_TEXT_SIZE);
  return [size, setSize] as const;
}
