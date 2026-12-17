"use client";

import { GOOGLE_REAUTH_CODE } from "./google-reauth";

/** True when a parsed JSON error body asks the client to reconnect Google. */
export function isReauthPayload(data: unknown): boolean {
  return (
    !!data &&
    typeof data === "object" &&
    (data as { code?: unknown }).code === GOOGLE_REAUTH_CODE
  );
}

/**
 * Send the user through Google re-consent, returning them to the current page
 * afterward. Mirrors the email view's reconnect handler so every surface
 * (calendar, etc.) drives the same `/login?google_reauth=1` flow.
 */
export async function redirectToGoogleReconnect(): Promise<void> {
  if (typeof window === "undefined") return;

  let authOrigin: string | null = null;
  try {
    const res = await fetch("/api/auth/providers");
    const providers = res.ok ? await res.json() : null;
    const callbackUrl = providers?.google?.callbackUrl as string | undefined;
    authOrigin = callbackUrl ? new URL(callbackUrl).origin : null;
  } catch {
    authOrigin = null;
  }

  const current = new URL(window.location.href);
  const returnTo = `${current.pathname}${current.search}${current.hash}` || "/";
  const reauthUrl = new URL("/login", authOrigin ?? current.origin);
  reauthUrl.searchParams.set("google_reauth", "1");
  reauthUrl.searchParams.set("returnTo", returnTo);

  window.location.assign(reauthUrl.toString());
}
