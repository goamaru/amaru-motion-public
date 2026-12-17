import { beforeEach, describe, expect, it, vi } from "vitest";

const query = vi.fn();
vi.mock("@/lib/db", () => ({ query }));

async function loadTokens() {
  vi.resetModules();
  return import("@/lib/google-account-tokens");
}

function tokenRow(overrides: Record<string, unknown> = {}) {
  return {
    access_token: "access-a",
    refresh_token: "refresh-a",
    expires_at: 2_000_000_000,
    ...overrides,
  };
}

beforeEach(() => {
  query.mockReset();
  query.mockResolvedValue([]);
});

/** The SQL and params of the nth call, for asserting scoping. */
function callArgs(index: number): { sql: string; params: unknown[] } {
  const [sql, params] = query.mock.calls[index] as [string, unknown[]];
  return { sql, params };
}

describe("readGoogleAccountTokens", () => {
  it("reads only the tokens belonging to the acting user", async () => {
    query.mockResolvedValue([tokenRow()]);
    const { readGoogleAccountTokens } = await loadTokens();

    await readGoogleAccountTokens("user-arturo");

    const { sql, params } = callArgs(0);
    expect(sql).toMatch(/"userId"\s*=\s*\$1/);
    expect(params).toContain("user-arturo");
  });

  it("also reads which Google permissions the user granted", async () => {
    query.mockResolvedValue([tokenRow({ scope: "openid email" })]);
    const { readGoogleAccountTokens } = await loadTokens();

    await readGoogleAccountTokens("user-arturo");

    expect(callArgs(0).sql).toMatch(/SELECT[^]*\bscope\b[^]*FROM accounts/);
  });

  it("returns nothing when that user has never linked Google", async () => {
    query.mockResolvedValue([]);
    const { readGoogleAccountTokens } = await loadTokens();

    expect(await readGoogleAccountTokens("user-new")).toBeNull();
  });

  /* The regression this whole change exists to prevent: one process-wide cache
     entry used to answer for whoever asked next. */
  it("never serves one user's tokens to another", async () => {
    const { readGoogleAccountTokens } = await loadTokens();

    query.mockResolvedValue([tokenRow({ access_token: "access-a" })]);
    const first = await readGoogleAccountTokens("user-a");

    query.mockResolvedValue([tokenRow({ access_token: "access-b" })]);
    const second = await readGoogleAccountTokens("user-b");

    expect(first?.access_token).toBe("access-a");
    expect(second?.access_token).toBe("access-b");
  });

  it("serves a repeat read for the same user from cache", async () => {
    query.mockResolvedValue([tokenRow()]);
    const { readGoogleAccountTokens } = await loadTokens();

    await readGoogleAccountTokens("user-a");
    await readGoogleAccountTokens("user-a");

    expect(query).toHaveBeenCalledTimes(1);
  });
});

describe("writeGoogleAccessToken", () => {
  it("refreshes only the acting user's row, never every Google account", async () => {
    const { writeGoogleAccessToken } = await loadTokens();

    await writeGoogleAccessToken("user-arturo", "fresh-access", 1_900_000_000);

    const { sql, params } = callArgs(0);
    expect(sql).toMatch(/"userId"\s*=\s*\$/);
    expect(params).toContain("user-arturo");
  });

  it("drops the cached token for that user so the next read sees the new one", async () => {
    const { readGoogleAccountTokens, writeGoogleAccessToken } = await loadTokens();

    query.mockResolvedValue([tokenRow({ access_token: "stale" })]);
    await readGoogleAccountTokens("user-a");

    await writeGoogleAccessToken("user-a", "fresh", 1_900_000_000);

    query.mockResolvedValue([tokenRow({ access_token: "fresh" })]);
    expect((await readGoogleAccountTokens("user-a"))?.access_token).toBe("fresh");
  });

  it("leaves another user's cached token untouched", async () => {
    const { readGoogleAccountTokens, writeGoogleAccessToken } = await loadTokens();

    query.mockResolvedValue([tokenRow({ access_token: "access-b" })]);
    await readGoogleAccountTokens("user-b");

    await writeGoogleAccessToken("user-a", "fresh", 1_900_000_000);

    const callsBefore = query.mock.calls.length;
    await readGoogleAccountTokens("user-b");
    expect(query).toHaveBeenCalledTimes(callsBefore);
  });
});

describe("invalidateGoogleAccountTokens", () => {
  it("clears every user when no user is named, as a sign-in must", async () => {
    const { invalidateGoogleAccountTokens, readGoogleAccountTokens } =
      await loadTokens();

    query.mockResolvedValue([tokenRow()]);
    await readGoogleAccountTokens("user-a");
    await readGoogleAccountTokens("user-b");
    const callsBefore = query.mock.calls.length;

    invalidateGoogleAccountTokens();

    await readGoogleAccountTokens("user-a");
    await readGoogleAccountTokens("user-b");
    expect(query.mock.calls.length).toBe(callsBefore + 2);
  });
});
