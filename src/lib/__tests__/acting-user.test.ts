import { beforeEach, describe, expect, it, vi } from "vitest";

const auth = vi.fn();
const query = vi.fn();
vi.mock("@/lib/auth", () => ({ auth }));
vi.mock("@/lib/db", () => ({ query }));

async function loadActingUser() {
  vi.resetModules();
  return import("@/lib/acting-user");
}

beforeEach(() => {
  auth.mockReset();
  query.mockReset().mockResolvedValue([]);
  delete process.env.DEV_BYPASS_AUTH;
});

describe("requireActingUserId", () => {
  it("identifies the signed-in user behind a request", async () => {
    auth.mockResolvedValue({ user: { id: "user-arturo" } });
    const { requireActingUserId } = await loadActingUser();

    expect(await requireActingUserId()).toBe("user-arturo");
  });

  /* Fail closed. A caller that cannot name its user must not fall through to
     "whichever Google account the database returns first". */
  it("refuses to act when no session identifies a user", async () => {
    auth.mockResolvedValue(null);
    const { requireActingUserId } = await loadActingUser();

    await expect(requireActingUserId()).rejects.toThrow(/no signed-in user/i);
  });

  it("refuses to act when the session carries no user id", async () => {
    auth.mockResolvedValue({ user: { email: "arturo@goamaru.com" } });
    const { requireActingUserId } = await loadActingUser();

    await expect(requireActingUserId()).rejects.toThrow(/no signed-in user/i);
  });

  it("treats a session lookup failure as unidentified rather than trusted", async () => {
    auth.mockRejectedValue(new Error("no request scope"));
    const { requireActingUserId } = await loadActingUser();

    await expect(requireActingUserId()).rejects.toThrow(/no signed-in user/i);
  });
});

/* DEV_BYPASS_AUTH lets a developer run the app without signing in, so there is
   no session to resolve. It stays a development-only affordance and still
   refuses to guess when the choice of account is ambiguous. */
describe("development sign-in bypass", () => {
  it("acts as the sole local account when the bypass is on", async () => {
    process.env.DEV_BYPASS_AUTH = "true";
    auth.mockResolvedValue(null);
    query.mockResolvedValue([{ id: "user-local" }]);
    const { requireActingUserId } = await loadActingUser();

    expect(await requireActingUserId()).toBe("user-local");
  });

  it("still refuses when the local database holds more than one account", async () => {
    process.env.DEV_BYPASS_AUTH = "true";
    auth.mockResolvedValue(null);
    query.mockResolvedValue([{ id: "user-a" }, { id: "user-b" }]);
    const { requireActingUserId } = await loadActingUser();

    await expect(requireActingUserId()).rejects.toThrow(/more than one account/i);
  });

  it("is ignored unless the bypass is switched on", async () => {
    auth.mockResolvedValue(null);
    query.mockResolvedValue([{ id: "user-local" }]);
    const { requireActingUserId } = await loadActingUser();

    await expect(requireActingUserId()).rejects.toThrow(/no signed-in user/i);
  });
});

describe("runAsUser", () => {
  it("names the user for background work that has no session", async () => {
    auth.mockResolvedValue(null);
    const { requireActingUserId, runAsUser } = await loadActingUser();

    const seen = await runAsUser("user-queued", () => requireActingUserId());

    expect(seen).toBe("user-queued");
    expect(auth).not.toHaveBeenCalled();
  });

  it("keeps concurrent background users apart", async () => {
    auth.mockResolvedValue(null);
    const { requireActingUserId, runAsUser } = await loadActingUser();

    const [first, second] = await Promise.all([
      runAsUser("user-a", async () => {
        await new Promise((resolve) => setTimeout(resolve, 5));
        return requireActingUserId();
      }),
      runAsUser("user-b", () => requireActingUserId()),
    ]);

    expect(first).toBe("user-a");
    expect(second).toBe("user-b");
  });

  it("does not leak a background user to work outside its scope", async () => {
    auth.mockResolvedValue({ user: { id: "user-session" } });
    const { requireActingUserId, runAsUser } = await loadActingUser();

    await runAsUser("user-background", () => requireActingUserId());

    expect(await requireActingUserId()).toBe("user-session");
  });
});
