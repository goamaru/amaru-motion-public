/** Only Google Workspace accounts on this domain may sign in. */
export const ALLOWED_EMAIL_DOMAIN = "goamaru.com";

/**
 * Domain allowlist for sign-in. Compares the part after the last "@"
 * exactly against ALLOWED_EMAIL_DOMAIN — endsWith() would let
 * lookalike domains (e.g. evilgoamaru.com) through.
 */
export function isAllowedSignInEmail(email: string | null | undefined): boolean {
  if (!email) return false;
  const normalized = email.trim().toLowerCase();
  const at = normalized.lastIndexOf("@");
  if (at <= 0 || at === normalized.length - 1) return false;
  return normalized.slice(at + 1) === ALLOWED_EMAIL_DOMAIN;
}
