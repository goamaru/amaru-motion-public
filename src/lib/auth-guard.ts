import { auth } from "@/lib/auth";
import { runAsUser } from "@/lib/acting-user";

const isDevBypass =
  process.env.DEV_BYPASS_AUTH === "true" && process.env.NODE_ENV !== "production";

/**
 * Shared auth guard for API routes.
 * Returns a 401 Response if the request is unauthorized, or null if authorized.
 * Respects DEV_BYPASS_AUTH in non-production environments.
 */
export async function requireAuth(): Promise<Response | null> {
  if (isDevBypass) return null;
  const session = await auth();
  if (!session?.user) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }
  return null;
}

/** Arturo's address, the one his onboarding emails sign with. */
const DEFAULT_OWNER_EMAIL = "arturo@goamaru.com";

/** Motion's owner: MOTION_OWNER_EMAIL when it is set, else Arturo. Lowercased. */
export function motionOwnerEmail(): string {
  return (process.env.MOTION_OWNER_EMAIL?.trim() || DEFAULT_OWNER_EMAIL).toLowerCase();
}

export function isMotionOwner(email: string | null | undefined): boolean {
  const address = email?.trim().toLowerCase();
  return Boolean(address) && address === motionOwnerEmail();
}

/**
 * requireAuth for what only Motion's owner may open, such as the draft
 * comparison (S23): 401 when signed out, 403 for anyone else. The answer
 * names no address.
 */
export async function requireOwner(): Promise<Response | null> {
  if (isDevBypass) return null;
  const session = await auth();
  if (!session?.user) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }
  if (!isMotionOwner(session.user.email)) {
    return Response.json({ error: "Only Motion's owner can open this." }, { status: 403 });
  }
  return null;
}

/**
 * requireAuth for routes that do several database steps as the user: one
 * session lookup, then everything inside resolves the user without asking
 * again. Each lookup reads the sessions table on the same small pool.
 */
export async function withAuthenticatedUser(
  work: () => Promise<Response>
): Promise<Response> {
  if (isDevBypass) return work();
  const session = await auth();
  if (!session?.user) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }
  return session.user.id ? runAsUser(session.user.id, work) : work();
}
