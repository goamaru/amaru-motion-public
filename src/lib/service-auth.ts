import { timingSafeEqual } from "node:crypto";
import { runAsUser } from "./acting-user";

function getProvidedAgentKey(req: Request): string | null {
  const headerKey = req.headers.get("x-motion-agent-key")?.trim();
  if (headerKey) return headerKey;

  const authHeader = req.headers.get("authorization")?.trim();
  if (authHeader?.toLowerCase().startsWith("bearer ")) {
    return authHeader.slice(7).trim();
  }

  return null;
}

function secureCompare(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);

  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

export async function requireAgentAuth(req: Request): Promise<Response | null> {
  const expectedKey = process.env.MOTION_AGENT_KEY?.trim();
  if (!expectedKey) {
    return Response.json(
      { error: "Agent bridge unavailable. Set MOTION_AGENT_KEY on the Motion server." },
      { status: 503 }
    );
  }

  const providedKey = getProvidedAgentKey(req);
  if (!providedKey || !secureCompare(providedKey, expectedKey)) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }

  return null;
}

/**
 * The current bridge is for one explicitly configured Motion owner. A service
 * key authenticates the agent; it must never let request data choose whose
 * Google account is used. Multi-user agents need distinct credential bindings.
 */
export async function withAgentUser(
  req: Request,
  work: () => Promise<Response>
): Promise<Response> {
  const authError = await requireAgentAuth(req);
  if (authError) return authError;

  const userId = process.env.MOTION_AGENT_USER_ID?.trim();
  if (!userId) {
    return Response.json(
      { error: "Agent bridge unavailable. Set MOTION_AGENT_USER_ID on the Motion server." },
      { status: 503 }
    );
  }

  return runAsUser(userId, work);
}
