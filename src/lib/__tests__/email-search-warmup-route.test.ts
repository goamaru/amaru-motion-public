import { format } from "node:util";
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ session: vi.fn(), tokens: vi.fn(), other: vi.fn(), saved: vi.fn() }));
vi.mock("@/lib/auth", () => ({ auth: m.session }));
// Google's People API and the stored sign-in are external; the rest stays real.
vi.mock("googleapis", () => ({
  google: {
    auth: { OAuth2: class { setCredentials() {} on() { return this; } } },
    people: () => ({ otherContacts: { search: m.other }, people: { searchContacts: m.saved } }),
  },
}));
vi.mock("@/lib/google-account-tokens", () => ({
  readGoogleAccountTokens: m.tokens, writeGoogleAccessToken: vi.fn(),
}));

async function load() {
  vi.resetModules();
  return import("@/app/api/email/search-warmup/route");
}

const signIn = (...scopes: string[]) => ({
  access_token: "access-a", refresh_token: "refresh-a", expires_at: 2_000_000_000,
  scope: ["openid", "https://www.googleapis.com/auth/gmail.modify", ...scopes].join(" "),
});
const asked = (search: typeof m.other) => search.mock.calls.map(([params]) => (params as { query: string }).query);

beforeEach(() => {
  vi.clearAllMocks();
  m.session.mockResolvedValue({ user: { id: "user-arturo", email: "arthur@goamaru.com" } });
  m.tokens.mockResolvedValue(signIn(
    "https://www.googleapis.com/auth/contacts.other.readonly",
    "https://www.googleapis.com/auth/contacts.readonly",
  ));
  m.other.mockResolvedValue({ status: 200, data: {} });
  m.saved.mockResolvedValue({ status: 200, data: {} });
});

describe("POST /api/email/search-warmup", () => {
  it("readies the signed-in person's contact lists with an empty search each", async () => {
    const { POST } = await load();

    const response = await POST();

    expect(response.status).toBe(204);
    expect(m.tokens).toHaveBeenCalledWith("user-arturo");
    expect(asked(m.other)).toEqual([""]);
    expect(asked(m.saved)).toEqual([""]);
  });

  it("answers the same when Google fails, which only the logs need to know", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    m.other.mockRejectedValue(new Error("People API has not been used in project 1234 before or it is disabled."));
    const { POST } = await load();

    expect((await POST()).status).toBe(204);
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it("logs what went wrong, but not the request a Google error carries", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    m.other.mockRejectedValue(Object.assign(new Error("invalid_grant"), {
      status: 400,
      config: { data: new URLSearchParams({ refresh_token: "1//refresh-arturo", grant_type: "refresh_token" }) },
    }));
    const { POST } = await load();

    await POST();

    const logged = warn.mock.calls.map((call) => format(...call)).join("\n");
    expect(logged).toContain("invalid_grant");
    expect(logged).not.toContain("1//refresh-arturo");
    warn.mockRestore();
  });

  it("asks Google nothing for someone who isn't signed in", async () => {
    m.session.mockResolvedValue(null);
    const { POST } = await load();

    expect((await POST()).status).toBe(401);
    expect(m.other).not.toHaveBeenCalled();
    expect(m.saved).not.toHaveBeenCalled();
  });
});
