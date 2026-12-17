import { query } from "@/lib/db";

export interface GoogleAccountTokens {
  access_token: string;
  refresh_token: string;
  expires_at: number;
  /** The permissions granted at the last sign-in, space separated. */
  scope: string | null;
}

const TOKENS_TTL_MS = 30_000;

interface CacheEntry {
  value: GoogleAccountTokens | null;
  expiresAt: number;
  inFlight?: Promise<GoogleAccountTokens | null>;
}

/**
 * Keyed by user. The previous single-value cache meant the first mailbox to
 * warm it answered for everyone afterwards, which is the same cross-account
 * leak as the unscoped query it fronted.
 */
const cache = new Map<string, CacheEntry>();

/** Read the Google credentials belonging to one user, and only that user. */
export async function readGoogleAccountTokens(
  userId: string
): Promise<GoogleAccountTokens | null> {
  const now = Date.now();
  const cached = cache.get(userId);

  if (cached && cached.expiresAt > now) return cached.value;
  if (cached?.inFlight) return cached.inFlight;

  const inFlight = query<GoogleAccountTokens>(
    `SELECT access_token, refresh_token, expires_at, scope
     FROM accounts
     WHERE "userId" = $1
       AND provider = 'google'
     LIMIT 1`,
    [userId]
  )
    .then((rows) => {
      const value = rows[0] ?? null;
      cache.set(userId, {
        value,
        // A user with no linked account is worth remembering briefly too,
        // otherwise every request re-queries for a row that is not there.
        expiresAt: Date.now() + TOKENS_TTL_MS,
      });
      return value;
    })
    .catch((error) => {
      cache.delete(userId);
      throw error;
    });

  cache.set(userId, {
    value: cached?.value ?? null,
    expiresAt: 0,
    inFlight,
  });
  return inFlight;
}

/**
 * Store a refreshed access token against one account.
 *
 * The unscoped `UPDATE accounts SET access_token = ... WHERE provider =
 * 'google'` this replaces wrote one user's freshly refreshed token over every
 * other user's row, so a second account would be broken by the first's normal
 * token refresh.
 */
export async function writeGoogleAccessToken(
  userId: string,
  accessToken: string,
  expiresAt: number
): Promise<void> {
  await query(
    `UPDATE accounts
     SET access_token = $1, expires_at = $2
     WHERE "userId" = $3
       AND provider = 'google'`,
    [accessToken, expiresAt, userId]
  );
  invalidateGoogleAccountTokens(userId);
}

/** Drop cached credentials — for one user, or for everyone after a sign-in. */
export function invalidateGoogleAccountTokens(userId?: string): void {
  if (userId) {
    cache.delete(userId);
    return;
  }
  cache.clear();
}
