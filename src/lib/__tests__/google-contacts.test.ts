import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type TokenListener = (tokens: { access_token?: string; expiry_date?: number }) => unknown;
const m = vi.hoisted(() => ({
  other: vi.fn(),
  saved: vi.fn(),
  tokens: vi.fn(),
  saveToken: vi.fn(),
  credentials: vi.fn(),
  tokenListeners: [] as TokenListener[],
}));
// The People API is the external part; everything Motion does with it stays real.
vi.mock("googleapis", () => ({
  google: {
    auth: {
      OAuth2: class {
        setCredentials = m.credentials;
        on(event: string, listener: TokenListener) {
          if (event === "tokens") m.tokenListeners.push(listener);
          return this;
        }
      },
    },
    people: () => ({ otherContacts: { search: m.other }, people: { searchContacts: m.saved } }),
  },
}));
vi.mock("@/lib/google-account-tokens", () => ({
  readGoogleAccountTokens: m.tokens,
  writeGoogleAccessToken: m.saveToken,
}));
vi.mock("@/lib/acting-user", () => ({ requireActingUserId: async () => "user-arturo" }));

async function load() {
  vi.resetModules();
  return import("@/lib/google-contacts");
}

const OTHER = "https://www.googleapis.com/auth/contacts.other.readonly";
const SAVED = "https://www.googleapis.com/auth/contacts.readonly";
const grant = (...scopes: string[]) => ({
  access_token: "access-a",
  refresh_token: "refresh-a",
  expires_at: 2_000_000_000,
  scope: ["openid", "https://www.googleapis.com/auth/gmail.modify", ...scopes].join(" "),
});

/** A person as the People API returns one for readMask=names,emailAddresses. */
function person(id: string, names: string[], emails: string[], primaryName = 0) {
  const source = { type: "OTHER_CONTACT", id };
  return {
    resourceName: `otherContacts/${id}`,
    etag: `%EgUBAi43PRoEAQIFByIMR0xCc0ZqT1lOSjg9`,
    ...(names.length > 0
      ? {
          names: names.map((displayName, index) => {
            const [givenName, ...rest] = displayName.split(" ");
            return {
              metadata: { primary: index === primaryName, source },
              displayName,
              familyName: rest.join(" "),
              givenName,
              displayNameLastFirst: `${rest.join(" ")}, ${givenName}`,
              unstructuredName: displayName,
            };
          }),
        }
      : {}),
    ...(emails.length > 0
      ? { emailAddresses: emails.map((value, index) => ({ metadata: { primary: index === 0, source }, value })) }
      : {}),
  };
}
const found = (...people: object[]) => ({ status: 200, data: { results: people.map((p) => ({ person: p })) } });
/** Google leaves `results` out when nothing matches, as for a warm-up. */
const nothing = { status: 200, data: {} };

const nicole = person("c1", ["Nicole O'Hale"], ["nicole.ohale@harbor.org"]);
const askedFor = (search: typeof m.other) =>
  search.mock.calls.map(([params]) => (params as { query: string }).query);

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "info").mockImplementation(() => {});
  m.tokenListeners.length = 0;
  m.tokens.mockResolvedValue(grant(OTHER, SAVED));
  m.other.mockResolvedValue(nothing);
  m.saved.mockResolvedValue(nothing);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("searchGoogleContacts", () => {
  it("warms each contact list up with an empty search, then asks it each query", async () => {
    const { searchGoogleContacts } = await load();

    await searchGoogleContacts(["nicole", "ohal"]);

    for (const search of [m.other, m.saved]) {
      expect(search).toHaveBeenNthCalledWith(1, expect.objectContaining({ query: "", readMask: "names,emailAddresses" }));
      expect(askedFor(search).slice(1).sort()).toEqual(["nicole", "ohal"]);
      for (const [params] of search.mock.calls) {
        expect(params).toMatchObject({ readMask: "names,emailAddresses" });
      }
    }
  });

  it("returns the people found, saved contacts first, by their main name with every name and address", async () => {
    m.saved.mockImplementation(async ({ query }: { query: string }) =>
      query === "ohal" ? found(person("p1", ["Kate O'Hale", "Kathryn O'Hale"], ["kok@harbor.org", "kate@home.net"], 1)) : nothing,
    );
    m.other.mockImplementation(async ({ query }: { query: string }) => (query === "ohal" ? found(nicole) : nothing));
    const { searchGoogleContacts } = await load();

    expect(await searchGoogleContacts(["ohal"])).toEqual([
      {
        name: "Kathryn O'Hale",
        names: ["Kate O'Hale", "Kathryn O'Hale"],
        emails: ["kok@harbor.org", "kate@home.net"],
      },
      { name: "Nicole O'Hale", names: ["Nicole O'Hale"], emails: ["nicole.ohale@harbor.org"] },
    ]);
  });

  it("knows someone Google has no name for by their address, and skips anyone without one", async () => {
    m.other.mockImplementation(async ({ query }: { query: string }) =>
      query === "ohal" ? found(person("c3", [], ["ohale.r@bayview.edu"]), person("c4", ["Ola Ohale"], [])) : nothing,
    );
    const { searchGoogleContacts } = await load();

    expect(await searchGoogleContacts(["ohal"])).toEqual([
      { name: "ohale.r@bayview.edu", names: [], emails: ["ohale.r@bayview.edu"] },
    ]);
  });

  it("warms a list up again only once five minutes have passed", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-10-22T15:00:00Z"));
    const { searchGoogleContacts } = await load();

    await searchGoogleContacts(["ohal"]);
    vi.setSystemTime(new Date("2026-10-22T15:04:59Z"));
    await searchGoogleContacts(["nicole"]);
    vi.setSystemTime(new Date("2026-10-22T15:05:01Z"));
    await searchGoogleContacts(["kathryn"]);

    expect(askedFor(m.other)).toEqual(["", "ohal", "nicole", "", "kathryn"]);
  });

  it("tries a failed warm-up again on the next search", async () => {
    m.other.mockRejectedValueOnce(new Error("socket hang up"));
    const { searchGoogleContacts } = await load();

    await expect(searchGoogleContacts(["ohal"])).rejects.toThrow("socket hang up");
    await searchGoogleContacts(["ohal"]);

    expect(askedFor(m.other)).toEqual(["", "", "ohal"]);
  });

  it("asks only the lists the person's Google grant covers", async () => {
    m.tokens.mockResolvedValue(grant(OTHER));
    m.other.mockImplementation(async ({ query }: { query: string }) => (query === "ohal" ? found(nicole) : nothing));
    const { searchGoogleContacts } = await load();

    expect((await searchGoogleContacts(["ohal"])).map((c) => c.name)).toEqual(["Nicole O'Hale"]);
    expect(m.saved).not.toHaveBeenCalled();
  });

  it.each([
    ["contacts haven't been allowed yet", grant()],
    ["the grant's permissions aren't known", { ...grant(), scope: null }],
    ["no Google account is linked", null],
  ])("asks Google nothing when %s", async (_, tokens) => {
    m.tokens.mockResolvedValue(tokens);
    const { searchGoogleContacts } = await load();

    expect(await searchGoogleContacts(["ohal"])).toEqual([]);
    expect(m.other).not.toHaveBeenCalled();
    expect(m.saved).not.toHaveBeenCalled();
  });

  it("signs in to Google as the user and keeps a refreshed access token", async () => {
    const { searchGoogleContacts } = await load();

    await searchGoogleContacts(["ohal"]);
    expect(m.credentials).toHaveBeenCalledWith({
      access_token: "access-a",
      refresh_token: "refresh-a",
      expiry_date: 2_000_000_000_000,
    });
    await Promise.all(m.tokenListeners.map((listener) => listener({ access_token: "access-b", expiry_date: 1_900_000_000_000 })));

    expect(m.saveToken).toHaveBeenCalledWith("user-arturo", "access-b", 1_900_000_000);
  });

  it("only logs a refreshed token it couldn't keep, rather than failing the request", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    m.saveToken.mockRejectedValue(new Error("timeout exceeded when trying to connect"));
    const { searchGoogleContacts } = await load();

    await searchGoogleContacts(["ohal"]);
    const saved = m.tokenListeners.map((listener) => listener({ access_token: "access-b", expiry_date: 1_900_000_000_000 }));

    await expect(Promise.all(saved)).resolves.toBeDefined();
    expect(warn).toHaveBeenCalled();
  });
});

describe("warmGoogleContactSearch", () => {
  it("warms every list the grant covers without searching, and the next search needn't", async () => {
    const { searchGoogleContacts, warmGoogleContactSearch } = await load();

    await warmGoogleContactSearch();
    expect(askedFor(m.other)).toEqual([""]);
    expect(askedFor(m.saved)).toEqual([""]);

    await searchGoogleContacts(["ohal"]);
    expect(askedFor(m.other)).toEqual(["", "ohal"]);
  });

  it("does nothing until contacts are allowed", async () => {
    m.tokens.mockResolvedValue(grant());
    const { warmGoogleContactSearch } = await load();

    await warmGoogleContactSearch();

    expect(m.other).not.toHaveBeenCalled();
    expect(m.saved).not.toHaveBeenCalled();
  });
});
