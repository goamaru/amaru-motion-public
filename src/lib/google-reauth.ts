/**
 * Pure (framework-free) Google re-auth predicates. Safe to import from client
 * components, route handlers, and tests alike — it pulls in no `next/server`.
 * The matching response helper lives in `google-reauth-response.ts`.
 */

/**
 * Shared signal both the API and the UI agree on: when a response carries this
 * `code`, the client routes the user into the "Reconnect Google" flow
 * (`/login?google_reauth=1`). Keep in sync with the client checks in
 * `email-inbox.tsx` / `calendar-today.tsx`.
 */
export const GOOGLE_REAUTH_CODE = "GOOGLE_REAUTH_REQUIRED";

/**
 * True when a Google failure means the stored OAuth *grant itself* is dead —
 * the refresh token has expired or been revoked, or no account is linked — so
 * the only fix is to re-consent. This is what Google returns as `invalid_grant`
 * / "Token has been expired or revoked" during a token refresh.
 *
 * Distinct from {@link isGoogleScopeError}, which means the grant is alive but
 * lacks a scope. Both are remedied by Reconnect, so callers usually check both.
 */
export function isGoogleReauthError(error: unknown): boolean {
  if (!error) return false;
  const e = error as {
    message?: unknown;
    code?: unknown;
    error?: unknown;
    response?: { data?: { error?: unknown; error_description?: unknown } };
  };
  const haystack = [
    typeof e.message === "string" ? e.message : "",
    typeof e.code === "string" ? e.code : "",
    typeof e.error === "string" ? e.error : "",
    typeof e.response?.data?.error === "string" ? e.response.data.error : "",
    typeof e.response?.data?.error_description === "string"
      ? e.response.data.error_description
      : "",
  ]
    .join(" ")
    .toLowerCase();

  return (
    haystack.includes("invalid_grant") ||
    haystack.includes("token has been expired or revoked") ||
    haystack.includes("invalid_rapt") ||
    haystack.includes("refreshaccesstokenerror") ||
    haystack.includes("no refresh token") ||
    haystack.includes("no google account linked") ||
    // The stored refresh token was minted by a different OAuth client id
    // (credentials were rotated out from under it). Only a fresh sign-in can
    // replace it, so treat it exactly like a dead grant.
    haystack.includes("unauthorized_client") ||
    // Wrong or stale client secret. The user cannot fix the server config,
    // but the reconnect screen beats a raw 500 and its copy names the fix.
    haystack.includes("invalid_client")
  );
}

/**
 * True when Google rejects a call for *insufficient scope* — the grant is valid
 * but the user needs to re-consent to widen permissions (e.g. Gmail write).
 * (Centralized here from `app/api/email/actions/route.ts` so every Google route
 * can reuse it.)
 */
export function isGoogleScopeError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return error.message
    .toLowerCase()
    .includes("insufficient authentication scopes");
}

/** True for either flavor of "your Google connection needs re-consent". */
export function needsGoogleReconnect(error: unknown): boolean {
  return isGoogleReauthError(error) || isGoogleScopeError(error);
}
