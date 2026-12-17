import { beforeEach, describe, expect, it, vi } from "vitest";

const { createEvent, deleteEvent, query } = vi.hoisted(() => ({
  createEvent: vi.fn(),
  deleteEvent: vi.fn(),
  query: vi.fn(),
}));

vi.mock("@/lib/google-calendar", () => ({ createEvent, deleteEvent }));
vi.mock("@/lib/db", () => ({ query }));
vi.mock("@/lib/acting-user", () => ({
  requireActingUserId: vi.fn().mockResolvedValue("user-1"),
}));
vi.mock("@/lib/hold-ownership", () => ({
  ensureHoldOwnership: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/lib/hold-discovery-schema", () => ({
  ensureHoldDiscoveryColumns: vi.fn().mockResolvedValue(undefined),
}));

import {
  calendarEventIdsForProposedTime,
  createCalendarHold,
  HoldValidationError,
  listHoldsForReply,
} from "@/lib/hold-manager";
import { runReplay } from "@/lib/draft-replay";
import type { Hold } from "@/lib/types";
import { ensureHoldDiscoveryColumns } from "@/lib/hold-discovery-schema";

/**
 * Runs a SELECT's WHERE clause over rows as Postgres would, newest first, so a
 * test can check which holds a query finds rather than how its SQL reads. It
 * knows only what listHoldsForReply writes: AND, OR, brackets, lower(column)
 * and = <= > against $n or a quoted word.
 */
function selectWhere<Row extends object>(sql: string, params: unknown[], rows: Row[]): Row[] {
  const tokens = sql.slice(sql.indexOf("WHERE") + 5, sql.indexOf("ORDER BY")).match(/\$\d+|'[^']*'|lower\(\w+\)|<=|>=|[=<>()]|\w+/g) ?? [];
  const matches = (row: Row): boolean => {
    let at = 0;
    const value = (token: string): unknown => {
      if (token.startsWith("$")) return params[Number(token.slice(1)) - 1];
      if (token.startsWith("'")) return token.slice(1, -1);
      const lower = /^lower\((\w+)\)$/.exec(token);
      const cell = (row as Record<string, unknown>)[lower ? lower[1] : token];
      return lower && typeof cell === "string" ? cell.toLowerCase() : cell;
    };
    const compare = (): boolean => {
      if (tokens[at] === "(") {
        at++;
        const inner = either();
        at++;
        return inner;
      }
      const [left, op, right] = [value(tokens[at]), tokens[at + 1], value(tokens[at + 2])];
      at += 3;
      if (left == null || right == null) return false;
      const [a, b] = [left, right].map((side) => (/^\d{4}-\d\d-\d\dT/.test(String(side)) ? Date.parse(String(side)) : String(side)));
      return op === "=" ? a === b : op === "<=" ? a <= b : op === ">=" ? a >= b : op === "<" ? a < b : a > b;
    };
    const both = (): boolean => {
      let result = compare();
      while (tokens[at] === "AND") { at++; result = compare() && result; }
      return result;
    };
    const either = (): boolean => {
      let result = both();
      while (tokens[at] === "OR") { at++; result = both() || result; }
      return result;
    };
    return either();
  };
  const created = (row: Row) => Date.parse(String((row as Record<string, unknown>).created_at));
  return rows.filter(matches).sort((a, b) => created(b) - created(a));
}

beforeEach(() => {
  createEvent.mockReset();
  deleteEvent.mockReset();
  query.mockReset();
  vi.mocked(ensureHoldDiscoveryColumns).mockClear();
  deleteEvent.mockResolvedValue(undefined);
});

describe("createCalendarHold", () => {
  it("marks the ledger declined and releases events when Stop arrives during the insert", async () => {
    const controller = new AbortController();
    createEvent.mockResolvedValue({ id: "google-1" });
    query.mockImplementationOnce(async () => { controller.abort(); return [{ id: "hold-stopped" }]; });
    await expect(createCalendarHold({
      prospect_name: "Maya",
      proposed_times: [{ start: "2026-11-02T16:30:00Z", end: "2026-11-02T17:30:00Z" }],
    }, controller.signal)).rejects.toThrow();
    expect(query).toHaveBeenLastCalledWith(expect.stringContaining("status = 'declined'"), ["hold-stopped", "user-1"]);
    expect(deleteEvent).toHaveBeenCalledWith("google-1");
  });
  it("rolls back created events if writing is stopped during calendar creation", async () => {
    const controller = new AbortController();
    createEvent.mockImplementationOnce(async () => { controller.abort(); return { id: "created-before-stop" }; });
    await expect(createCalendarHold({
      prospect_name: "Maya", meeting_mode: "in_person",
      proposed_times: [{ start: "2026-11-02T16:30:00Z", end: "2026-11-02T17:30:00Z" }],
    }, controller.signal)).rejects.toThrow();
    expect(deleteEvent).toHaveBeenCalledWith("created-before-stop");
    expect(query).not.toHaveBeenCalled();
    expect(createEvent).toHaveBeenCalledTimes(1);
  });
  it("creates tentative opaque Google events before saving the ledger row", async () => {
    createEvent.mockResolvedValue({ id: "google-1" });
    query.mockResolvedValue([
      {
        id: "hold-1",
        prospect_name: "Jane",
        proposed_times: [],
        google_event_ids: ["google-1"],
        status: "pending",
      },
    ]);

    const hold = await createCalendarHold({
      prospect_name: "Jane",
      proposed_times: [
        {
          start: "2026-07-20T14:00:00-04:00",
          end: "2026-07-20T14:30:00-04:00",
        },
      ],
    });

    expect(createEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        summary: "⏳ HOLD: Jane",
        status: "tentative",
        transparency: "opaque",
        start: { dateTime: "2026-07-20T18:00:00.000Z" },
        end: { dateTime: "2026-07-20T18:30:00.000Z" },
      })
    );
    expect(query).toHaveBeenCalledAfter(createEvent);
    expect(deleteEvent).not.toHaveBeenCalled();
    expect(hold.id).toBe("hold-1");
  });

  it("creates a linked three-event protection set for an in-person option", async () => {
    createEvent
      .mockResolvedValueOnce({ id: "travel-to" })
      .mockResolvedValueOnce({ id: "meeting" })
      .mockResolvedValueOnce({ id: "travel-from" });
    query.mockResolvedValue([
      {
        id: "hold-in-person",
        prospect_name: "Jane",
        proposed_times: [],
        google_event_ids: ["travel-to", "meeting", "travel-from"],
        status: "pending",
      },
    ]);

    await createCalendarHold({
      prospect_name: "Jane",
      meeting_mode: "in_person",
      proposed_times: [
        {
          start: "2026-07-20T14:00:00-04:00",
          end: "2026-07-20T14:30:00-04:00",
        },
      ],
    });

    expect(createEvent).toHaveBeenCalledTimes(3);
    expect(createEvent).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        summary: "🚗 TRAVEL TO: Jane",
        start: { dateTime: "2026-07-20T17:00:00.000Z" },
        end: { dateTime: "2026-07-20T18:00:00.000Z" },
        transparency: "opaque",
      })
    );
    expect(createEvent).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        summary: "⏳ IN PERSON HOLD: Jane",
        start: { dateTime: "2026-07-20T18:00:00.000Z" },
        end: { dateTime: "2026-07-20T19:00:00.000Z" },
      })
    );
    expect(createEvent).toHaveBeenNthCalledWith(
      3,
      expect.objectContaining({
        summary: "🚗 TRAVEL FROM: Jane",
        start: { dateTime: "2026-07-20T19:00:00.000Z" },
        end: { dateTime: "2026-07-20T20:00:00.000Z" },
      })
    );

    const insertValues = query.mock.calls.at(-1)?.[1] as unknown[];
    expect(insertValues[4]).toEqual(["travel-to", "meeting", "travel-from"]);
    const savedTimes = JSON.parse(insertValues[3] as string);
    expect(savedTimes[0]).toMatchObject({
      start: "2026-07-20T18:00:00.000Z",
      end: "2026-07-20T18:30:00.000Z",
      google_event_id: "meeting",
      calendar_event_ids: ["travel-to", "meeting", "travel-from"],
      meeting_mode: "in_person",
      protected_start: "2026-07-20T17:00:00.000Z",
      protected_end: "2026-07-20T20:00:00.000Z",
    });
  });

  it("reads grouped event IDs and falls back for legacy hold slots", () => {
    expect(
      calendarEventIdsForProposedTime({
        start: "2026-07-20T18:00:00Z",
        end: "2026-07-20T18:30:00Z",
        google_event_id: "meeting",
        calendar_event_ids: ["travel-to", "meeting", "travel-from"],
      })
    ).toEqual(["travel-to", "meeting", "travel-from"]);
    expect(
      calendarEventIdsForProposedTime({
        start: "2026-07-20T18:00:00Z",
        end: "2026-07-20T18:30:00Z",
        google_event_id: "legacy-event",
      })
    ).toEqual(["legacy-event"]);
  });

  it("rolls back earlier calendar events if a later event fails", async () => {
    createEvent
      .mockResolvedValueOnce({ id: "google-1" })
      .mockRejectedValueOnce(new Error("calendar rejected the event"));

    await expect(
      createCalendarHold({
        prospect_name: "Jane",
        proposed_times: [
          { start: "2026-07-20T18:00:00Z", end: "2026-07-20T18:30:00Z" },
          { start: "2026-07-21T18:00:00Z", end: "2026-07-21T18:30:00Z" },
        ],
      })
    ).rejects.toThrow("calendar rejected the event");

    expect(deleteEvent).toHaveBeenCalledWith("google-1");
    expect(query).not.toHaveBeenCalled();
  });

  it("rolls back calendar events if the ledger insert fails", async () => {
    createEvent.mockResolvedValue({ id: "google-1" });
    query.mockRejectedValue(new Error("database unavailable"));

    await expect(
      createCalendarHold({
        prospect_name: "Jane",
        proposed_times: [
          { start: "2026-07-20T18:00:00Z", end: "2026-07-20T18:30:00Z" },
        ],
      })
    ).rejects.toThrow("database unavailable");
    expect(deleteEvent).toHaveBeenCalledWith("google-1");
  });

  it("rejects invalid times before calling Google Calendar", async () => {
    await expect(
      createCalendarHold({
        prospect_name: "Jane",
        proposed_times: [
          { start: "2026-07-20T18:30:00Z", end: "2026-07-20T18:00:00Z" },
        ],
      })
    ).rejects.toBeInstanceOf(HoldValidationError);
    expect(createEvent).not.toHaveBeenCalled();
  });

  it("rejects unsupported in-person meeting lengths before writing events", async () => {
    await expect(
      createCalendarHold({
        prospect_name: "Jane",
        meeting_mode: "in_person",
        proposed_times: [
          { start: "2026-07-20T18:00:00Z", end: "2026-07-20T18:20:00Z" },
        ],
      })
    ).rejects.toBeInstanceOf(HoldValidationError);
    expect(createEvent).not.toHaveBeenCalled();
  });
});

describe("holds record their email thread", () => {
  const slot = { start: "2026-11-02T16:30:00Z", end: "2026-11-02T17:00:00Z" };
  it("records the email thread and subject on holds made from a draft", async () => {
    createEvent.mockResolvedValue({ id: "google-1" });
    query.mockResolvedValue([{ id: "hold-1" }]);
    await createCalendarHold({
      prospect_name: "Dana",
      proposed_times: [slot],
      source_thread_id: " thread-123 ",
      source_subject: " Lunch next week? ",
    });
    const [sql, params] = query.mock.calls[0];
    expect(sql).toContain("source_thread_id");
    expect(sql).toContain("source_subject");
    expect(params).toContain("thread-123");
    expect(params).toContain("Lunch next week?");
  });
  it("cuts the subject to 300 characters and stores blanks as null", async () => {
    createEvent.mockResolvedValue({ id: "google-1" });
    query.mockResolvedValue([{ id: "hold-1" }]);
    await createCalendarHold({
      prospect_name: "Dana",
      proposed_times: [slot],
      source_thread_id: "   ",
      source_subject: "x".repeat(400),
    });
    const params = query.mock.calls[0][1] as unknown[];
    expect(params).toContain("x".repeat(300));
    expect(params).not.toContain("x".repeat(301));
    expect(params).not.toContain("   ");
    expect(params.filter((p) => p === null).length).toBeGreaterThan(0);
  });
  it("never writes source_message_id, so writing again on the same email can't collide", async () => {
    createEvent.mockResolvedValue({ id: "google-1" });
    query.mockResolvedValue([{ id: "hold-1" }]);
    await createCalendarHold({ prospect_name: "Dana", proposed_times: [slot], source_thread_id: "t" });
    expect(query.mock.calls[0][0]).not.toContain("source_message_id");
  });
  it("a replay's dry-run hold carries the prepared source fields", async () => {
    const hold = await runReplay({ asOf: new Date("2026-12-01T12:00:00Z") }, () =>
      createCalendarHold({
        prospect_name: "Dana",
        proposed_times: [slot],
        source_thread_id: " t-1 ",
        source_subject: "   ",
      })
    );
    expect(hold.source_thread_id).toBe("t-1");
    expect(hold.source_subject).toBeNull();
    expect(query).not.toHaveBeenCalled();
  });
});

describe("listHoldsForReply", () => {
  it("returns nothing when neither a thread nor an email is given", async () => {
    expect(await listHoldsForReply({})).toEqual([]);
    expect(query).not.toHaveBeenCalled();
  });
  it("finds pending holds by thread or by the person's email", async () => {
    query.mockResolvedValue([{ id: "h1" }]);
    const holds = await listHoldsForReply({ threadId: "thread-123", email: " Dana@Example.org " });
    expect(holds).toEqual([{ id: "h1" }]);
    expect(ensureHoldDiscoveryColumns).toHaveBeenCalled();
    const [sql, params] = query.mock.calls[0];
    expect(sql).toContain("status = 'pending'");
    expect(sql).toContain("user_id");
    expect(sql).toContain("ORDER BY created_at DESC");
    expect(sql).toContain("LIMIT 20");
    expect(params).toContain("user-1");
    expect(params).toContain("thread-123");
    expect(params).toContain("dana@example.org");
  });
  it("uses only the match it was given", async () => {
    query.mockResolvedValue([]);
    await listHoldsForReply({ email: "dana@example.org" });
    const [sql, params] = query.mock.calls[0];
    expect(sql).not.toContain("source_thread_id =");
    expect(params).toEqual(["user-1", "dana@example.org"]);
  });
  it("in a replay, finds holds made by then that were still pending then", async () => {
    query.mockResolvedValue([]);
    const asOf = new Date("2026-12-01T12:00:00Z");
    await runReplay({ asOf }, () => listHoldsForReply({ threadId: "thread-123" }));
    const [sql, params] = query.mock.calls[0];
    expect(sql).toContain("created_at <= $3 AND (status = 'pending' OR updated_at > $3)");
    expect(params).toEqual(["user-1", "thread-123", asOf.toISOString()]);
  });
  it("in a replay, leaves out a hold released before then and keeps one confirmed after", async () => {
    const asOf = new Date("2026-12-01T12:00:00Z");
    const row = (id: string, extra: Partial<Hold>): Hold => ({
      id, user_id: "user-1", prospect_name: "D", prospect_email: null, proposed_times: [], status: "pending",
      confirmed_time: null, google_event_ids: [], outreach_channel: null, message_draft: null, expires_at: null,
      created_at: "2026-11-20T00:00:00Z", updated_at: "2026-11-20T00:00:00Z", source_thread_id: "thread-123", ...extra,
    });
    const rows = [
      row("released-before", { status: "declined", updated_at: "2026-11-25T00:00:00Z" }),
      row("confirmed-after", { status: "confirmed", updated_at: "2026-12-03T00:00:00Z" }),
      row("pending", { created_at: "2026-11-28T00:00:00Z", updated_at: "2026-11-28T00:00:00Z" }),
      row("made-after", { created_at: "2026-12-02T00:00:00Z", updated_at: "2026-12-02T00:00:00Z" }),
      row("someone-else", { user_id: "user-2" }),
    ];
    query.mockImplementation(async (sql: string, params: unknown[]) => selectWhere(sql, params, rows));

    const out = await runReplay({ asOf }, () => listHoldsForReply({ threadId: "thread-123" }));

    expect(out.map((hold) => hold.id)).toEqual(["pending", "confirmed-after"]);
  });
  it("in a made-up replay, uses the case's holds", async () => {
    const mk = (id: string, extra: Partial<Hold>): Hold => ({
      id, prospect_name: "D", prospect_email: null, proposed_times: [], status: "pending",
      confirmed_time: null, google_event_ids: [], outreach_channel: null, message_draft: null,
      expires_at: null, created_at: "2026-11-01T00:00:00Z", updated_at: "2026-11-01T00:00:00Z", ...extra,
    });
    const holds = [
      mk("old", { source_thread_id: "t1", created_at: "2026-11-01T00:00:00Z" }),
      mk("new", { prospect_email: "Dana@Example.org", created_at: "2026-11-05T00:00:00Z" }),
      mk("done", { source_thread_id: "t1", status: "confirmed" }),
      mk("other", { source_thread_id: "t2" }),
    ];
    const out = await runReplay({ asOf: new Date("2026-12-01T00:00:00Z"), holds }, () =>
      listHoldsForReply({ threadId: "t1", email: "dana@example.org" })
    );
    expect(out.map((h) => h.id)).toEqual(["new", "old"]);
    expect(query).not.toHaveBeenCalled();
    expect(ensureHoldDiscoveryColumns).not.toHaveBeenCalled();
  });
});
