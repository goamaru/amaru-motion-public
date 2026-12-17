import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ query: vi.fn(), list: vi.fn(), crm: vi.fn(), google: vi.fn() }));
vi.mock("@/lib/db", () => ({ query: m.query, pool: {} }));
vi.mock("@/lib/schema-setup", () => ({ schemaSetup: () => async () => {} }));
vi.mock("@/lib/google-gmail", () => ({ listMessagesByFolder: m.list }));
vi.mock("@/lib/crm/store/search-people", () => ({ findSearchCandidates: m.crm }));
vi.mock("@/lib/google-contacts", () => ({ searchGoogleContacts: m.google }));
import { fullestName, searchEmailContacts } from "@/lib/email-contacts";

/** A conversation row as the mailbox search lists it. */
const thread = (id: string, from: string, to: string, date: string) => ({
  id, threadId: id, from, to, date, subject: "Hello", snippet: "", isRead: true,
});
const ME = "Arturo Natella <arturo@example.test>";
const crmPerson = (name: string, email: string, lastOutboundAt: string | null, lastContactAt = lastOutboundAt) => ({
  name, emails: [email], matched: ["brian"], lastOutboundAt, lastContactAt,
});
const shown = async (typed: string, limit = 12) =>
  (await searchEmailContacts(typed, limit)).map((s) => `${s.displayName ?? ""} <${s.email}>`.trim());

beforeEach(() => {
  vi.clearAllMocks();
  m.query.mockResolvedValue([]);
  m.list.mockResolvedValue({ messages: [] });
  m.crm.mockResolvedValue([]);
  m.google.mockResolvedValue([]);
});

describe("suggesting people for the To box", () => {
  it("names someone by the fullest name their mail used, not just the latest", async () => {
    m.list.mockResolvedValue({
      messages: [
        thread("t1", "Brian <bmallory@example.test>", ME, "2026-06-30T12:00:00Z"),
        thread("t2", ME, "Brian Maddox <bmallory@example.test>", "2026-06-11T12:00:00Z"),
      ],
    });
    expect(await shown("brian")).toEqual(["Brian Maddox <bmallory@example.test>"]);
  });

  it("puts people you write to ahead of people who only turn up in your mail", async () => {
    m.list.mockResolvedValue({
      messages: [thread("t1", "Brian Eastman <beisen@example.test>", ME, "2026-10-20T12:00:00Z")],
    });
    m.crm.mockResolvedValue([crmPerson("Brian Ortiz", "bortiz@example.test", "2026-06-30T12:00:00Z")]);
    expect(await shown("brian")).toEqual([
      "Brian Ortiz <bortiz@example.test>",
      "Brian Eastman <beisen@example.test>",
    ]);
  });

  it("among people you write to, puts whoever you were in touch with last first", async () => {
    m.crm.mockResolvedValue([
      crmPerson("Brian Ortiz", "bortiz@example.test", "2026-06-30T12:00:00Z"),
      crmPerson("Brian Park", "bpark@example.test", "2026-10-05T12:00:00Z"),
    ]);
    expect(await shown("brian")).toEqual(["Brian Park <bpark@example.test>", "Brian Ortiz <bortiz@example.test>"]);
  });

  it("puts a whole-word match ahead of a name that only starts with what was typed", async () => {
    m.crm.mockResolvedValue([
      crmPerson("Brianne Marlow", "bmarlow@example.test", "2026-10-20T12:00:00Z"),
      crmPerson("Brian Ortiz", "bortiz@example.test", "2026-06-30T12:00:00Z"),
    ]);
    expect(await shown("brian")).toEqual(["Brian Ortiz <bortiz@example.test>", "Brianne Marlow <bmarlow@example.test>"]);
  });

  it("leaves out newsletters and no-reply addresses", async () => {
    m.list.mockResolvedValue({
      messages: [
        thread("t1", "Brian Siegel via LinkedIn <newsletters-noreply@linkedin.com>", ME, "2026-10-21T12:00:00Z"),
        thread("t2", "Brian Bot <no-reply@example.test>", ME, "2026-10-21T12:00:00Z"),
        thread("t3", "Brian Eastman <beisen@example.test>", ME, "2026-10-20T12:00:00Z"),
      ],
    });
    expect(await shown("brian")).toEqual(["Brian Eastman <beisen@example.test>"]);
  });

  it("finds people only your Google contacts know, as people you write to", async () => {
    m.google.mockResolvedValue([
      { name: "Brian Maddox", names: ["Brian Maddox"], emails: ["bmallory@example.test"] },
    ]);
    m.list.mockResolvedValue({
      messages: [thread("t1", "Brian Eastman <beisen@example.test>", ME, "2026-10-20T12:00:00Z")],
    });
    const suggestions = await searchEmailContacts("brian", 12);
    expect(suggestions.map((s) => [s.displayName, s.source])).toEqual([
      ["Brian Maddox", "contact"],
      ["Brian Eastman", "mailbox"],
    ]);
    expect(m.google).toHaveBeenCalledWith(["brian"]);
  });

  it("only suggests people every typed word fits", async () => {
    m.crm.mockResolvedValue([
      crmPerson("Brian Maddox", "bmallory@example.test", "2026-06-30T12:00:00Z"),
      crmPerson("Brian Ortiz", "bortiz@example.test", "2026-10-05T12:00:00Z"),
    ]);
    expect(await shown("brian mal")).toEqual(["Brian Maddox <bmallory@example.test>"]);
  });

  it("keeps an address you saved from Motion as the editable entry", async () => {
    m.query.mockResolvedValue([
      {
        normalized_email: "bortiz@example.test", email: "bortiz@example.test", display_name: "Brian Ortiz",
        use_count: 3, last_used_at: "2026-09-01T12:00:00Z", source: "recent", rank: 2, source_priority: 0,
      },
    ]);
    m.crm.mockResolvedValue([crmPerson("Brian Ortiz", "bortiz@example.test", "2026-06-30T12:00:00Z")]);
    const suggestions = await searchEmailContacts("brian", 12);
    expect(suggestions.map((s) => [s.email, s.source])).toEqual([["bortiz@example.test", "recent"]]);
  });

  it("still suggests from your mail when the CRM or Google contacts fail", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    m.crm.mockRejectedValue(new Error("pool exhausted"));
    m.google.mockRejectedValue(new Error("People API off"));
    m.list.mockResolvedValue({
      messages: [thread("t1", "Brian Eastman <beisen@example.test>", ME, "2026-10-20T12:00:00Z")],
    });
    expect(await shown("brian")).toEqual(["Brian Eastman <beisen@example.test>"]);
  });

  it("counts a name match ahead of a match in the address's domain", async () => {
    m.list.mockResolvedValue({
      messages: [
        thread("t1", "Ana Lopez <alopez@crestmoor.edu>", ME, "2026-10-21T12:00:00Z"),
        thread("t2", "Eduardo Ruiz <eruiz@example.test>", ME, "2026-10-01T12:00:00Z"),
      ],
    });
    expect(await shown("edu")).toEqual(["Eduardo Ruiz <eruiz@example.test>", "Ana Lopez <alopez@crestmoor.edu>"]);
  });

  it("doesn't ask the CRM or Google contacts about two letters", async () => {
    await searchEmailContacts("br", 12);
    expect(m.crm).not.toHaveBeenCalled();
    expect(m.google).not.toHaveBeenCalled();
  });

  it("waits for the CRM while your mail is still answering", async () => {
    vi.useFakeTimers();
    try {
      m.list.mockImplementation(() => new Promise((resolve) => setTimeout(() => resolve({ messages: [] }), 2500)));
      m.crm.mockImplementation(
        () => new Promise((resolve) => setTimeout(() => resolve([crmPerson("Brian Ortiz", "bortiz@example.test", "2026-06-30T12:00:00Z")]), 2000)),
      );
      const pending = shown("brian");
      await vi.advanceTimersByTimeAsync(2600);
      expect(await pending).toEqual(["Brian Ortiz <bortiz@example.test>"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("returns no more than asked for", async () => {
    m.crm.mockResolvedValue(
      Array.from({ length: 15 }, (_, i) =>
        crmPerson(`Brian ${String.fromCharCode(65 + i)}son`, `b${i}@example.test`, `2026-10-${String(i + 1).padStart(2, "0")}T12:00:00Z`),
      ),
    );
    expect(await shown("brian", 12)).toHaveLength(12);
  });
});

describe("fullestName", () => {
  it("prefers more of someone's name, without a service's note", () => {
    expect(fullestName(["Brian", "Brian Maddox (via Google Docs)"], "bmallory@example.test")).toBe("Brian Maddox");
  });

  it("prefers First Last to Last, First", () => {
    expect(fullestName(["Maddox, Brian", "Brian Maddox"], "bmallory@example.test")).toBe("Brian Maddox");
  });

  it("drops a tagline after a bar", () => {
    expect(fullestName(["Brian Maddox | Acme Corp", "Brian"], "bmallory@example.test")).toBe("Brian Maddox");
  });

  it("keeps a name that has Via in it", () => {
    expect(fullestName(["Maria Via Lopez"], "mvia@example.test")).toBe("Maria Via Lopez");
  });

  it("skips names that are only the address", () => {
    expect(fullestName(["brian.worrell", "brian.worrell@example.test"], "brian.worrell@example.test")).toBeNull();
  });
});
