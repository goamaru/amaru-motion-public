import { AsyncLocalStorage } from "node:async_hooks";

/**
 * Background work — the outbox worker, cron routines — runs with no cookies,
 * so there is no session to read. Such callers name their user explicitly and
 * everything they invoke inherits it through the async context.
 */
const backgroundUser = new AsyncLocalStorage<string>();

/** Run background work on behalf of a specific user. */
export function runAsUser<T>(userId: string, work: () => Promise<T>): Promise<T> {
  const trimmed = userId.trim();
  if (!trimmed) {
    return Promise.reject(
      new Error("runAsUser requires a user id — background work cannot be anonymous.")
    );
  }
  return backgroundUser.run(trimmed, work);
}

/**
 * The user whose Google account the current work acts on.
 *
 * This exists because every Google credential lookup used to be
 * `WHERE provider = 'google' LIMIT 1` — whichever row Postgres happened to
 * return. With one account that reads the right mailbox by luck; with two it
 * reads a stranger's. Resolution fails closed: work that cannot name its user
 * gets an error rather than an arbitrary mailbox.
 */
export async function requireActingUserId(): Promise<string> {
  const background = backgroundUser.getStore();
  if (background) return background;

  let userId: string | undefined;
  try {
    /* Imported here rather than at module scope so that pulling in this file
       does not drag NextAuth — and through it `next/server` — into every
       module that touches Gmail or Calendar. Background callers return above
       and never load it at all. */
    const { auth } = await import("@/lib/auth");
    const session = await auth();
    userId = session?.user?.id;
  } catch {
    // Outside a request scope there is no session to read. That is not
    // permission to fall back to someone else's account.
  }

  if (!userId) {
    const bypassed = await devBypassUserId();
    if (bypassed) return bypassed;

    throw new Error(
      "No signed-in user for this request. Background work must run inside runAsUser()."
    );
  }
  return userId;
}

/**
 * DEV_BYPASS_AUTH lets a developer run the app without signing in, which
 * leaves no session to resolve. Never active in production, and it declines to
 * guess once the local database holds more than one account — the ambiguity
 * that made the original `LIMIT 1` lookup unsafe in the first place.
 */
async function devBypassUserId(): Promise<string | null> {
  if (
    process.env.DEV_BYPASS_AUTH !== "true" ||
    process.env.NODE_ENV === "production"
  ) {
    return null;
  }

  const { query } = await import("@/lib/db");
  const users = await query<{ id: string }>(`SELECT id FROM users LIMIT 2`);
  if (users.length > 1) {
    throw new Error(
      "DEV_BYPASS_AUTH cannot choose a mailbox: this database holds more than one account. Sign in normally instead."
    );
  }
  return users[0]?.id ?? null;
}
