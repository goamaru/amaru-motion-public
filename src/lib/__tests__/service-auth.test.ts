import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { requireActingUserId, runAsUser } from "@/lib/acting-user";
import { withAgentUser } from "@/lib/service-auth";

const { auth } = vi.hoisted(() => ({ auth: vi.fn() }));
vi.mock("@/lib/auth", () => ({ auth }));

function request(headers: Record<string, string> = {}) {
  return new Request("https://motion.example/api/agent/tools", { headers });
}

beforeEach(() => {
  vi.stubEnv("MOTION_AGENT_KEY", "test-agent-secret");
  vi.stubEnv("MOTION_AGENT_USER_ID", "owner-a");
  vi.stubEnv("DEV_BYPASS_AUTH", "false");
  auth.mockReset().mockResolvedValue({ user: { id: "cookie-user" } });
});
afterEach(() => vi.unstubAllEnvs());

describe("agent acting-user boundary", () => {
  it.each<Record<string, string>>([{}, { "x-motion-agent-key": "wrong" }])("rejects unauthenticated work", async (headers) => {
    const work = vi.fn();
    const response = await withAgentUser(request(headers), work);
    expect(response.status).toBe(401);
    expect(work).not.toHaveBeenCalled();
  });

  it.each(["MOTION_AGENT_KEY", "MOTION_AGENT_USER_ID"])("fails closed when %s is not configured", async (name) => {
    vi.stubEnv(name, "  ");
    const work = vi.fn();
    const response = await withAgentUser(request({ "x-motion-agent-key": "test-agent-secret" }), work);
    expect(response.status).toBe(503);
    expect(work).not.toHaveBeenCalled();
  });

  it.each<Record<string, string>>([
    { "x-motion-agent-key": "test-agent-secret" },
    { authorization: "Bearer test-agent-secret" },
  ])("runs downstream work as the server-configured owner", async (headers) => {
    const response = await withAgentUser(request(headers), async () => {
      await Promise.resolve();
      return Response.json({ user: await requireActingUserId() });
    });
    expect(await response.json()).toEqual({ user: "owner-a" });
    expect(auth).not.toHaveBeenCalled();
  });

  it("ignores a supplied user header and restores the surrounding request identity", async () => {
    await runAsUser("surrounding-user", async () => {
      const response = await withAgentUser(request({
        "x-motion-agent-key": "test-agent-secret",
        "x-motion-user-id": "victim",
      }), async () => Response.json({ user: await requireActingUserId() }));
      expect(await response.json()).toEqual({ user: "owner-a" });
      expect(await requireActingUserId()).toBe("surrounding-user");
    });
    expect(await requireActingUserId()).toBe("cookie-user");
  });

  it("does not leave the agent identity behind when a handler fails", async () => {
    await expect(withAgentUser(request({ "x-motion-agent-key": "test-agent-secret" }), async () => {
      expect(await requireActingUserId()).toBe("owner-a");
      throw new Error("tool failed");
    })).rejects.toThrow("tool failed");
    expect(await requireActingUserId()).toBe("cookie-user");
  });
});
