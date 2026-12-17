import { describe, expect, it, vi } from "vitest";

// The made-up calendars are read by the real calendar code inside a replay:
// never Google, and never the database.
vi.mock("@/lib/settings", () => ({
  getSetting: vi.fn(async (_key: string, fallback: string) => fallback),
  setSetting: vi.fn(),
}));
vi.mock("@/lib/db", () => ({
  query: vi.fn(async () => {
    throw new Error("The database is never reached here");
  }),
  pool: {},
}));
vi.mock("@/lib/acting-user", () => ({
  requireActingUserId: vi.fn(async () => {
    throw new Error("Google is never reached in a replay");
  }),
}));
vi.mock("googleapis", () => ({
  google: {
    calendar: () => {
      throw new Error("Google is never reached in a replay");
    },
    auth: { OAuth2: class {} },
  },
}));

import { runReplay } from "@/lib/draft-replay";
import { checkTheirTimes } from "@/lib/draft-writer/their-times";
import { SAMPLE_CASES, type SampleCase } from "@/lib/draft-writer/sample-cases";
import { extractEmail, splitAddressHeader } from "@/lib/email-addresses";
import { canDraftFromThread } from "@/lib/email-writing-context";
import { checkHoldAvailability, HoldAvailabilityChanged } from "@/lib/hold-availability";
import { suggestCalendarHolds } from "@/lib/hold-suggestions";

const TZ = "America/New_York";
// Wednesday, Dec 9, 2026 at 3:00 PM Eastern.
const AS_OF = "2026-12-09T20:00:00.000Z";

// One case for each row of §6, with what Motion should do in it.
const EXPECTED: Record<string, SampleCase["expect"]> = {
  "send-times": "offer",
  "their-time-free": "accept",
  "their-time-busy": "offer",
  "their-time-outside": "offer",
  "picks-held-time": "confirm_held",
  "move-meeting": "offer",
  "none-work": "offer",
  lunch: "offer",
  "notes-decline": "plain",
  "notes-other": "offer",
  introduction: "offer",
  invitation: "invitation",
  "no-meeting": "plain",
  "full-calendar": "link_only",
};

const byId = (id: string): SampleCase => {
  const sample = SAMPLE_CASES.find((candidate) => candidate.id === id);
  if (!sample) throw new Error(`No made-up case ${id}`);
  return sample;
};
const addressesIn = (header: string | undefined) => splitAddressHeader(header ?? "").map(extractEmail);

/** A meeting on a December day in Eastern standard time. */
function slot(day: string, time: string, minutes: number) {
  const start = new Date(`${day}T${time}:00-05:00`);
  return { start: start.toISOString(), end: new Date(start.getTime() + minutes * 60_000).toISOString() };
}

const inReplay = <T>(sample: SampleCase, work: () => Promise<T>) =>
  runReplay({ asOf: new Date(sample.asOf), calendar: sample.calendar, holds: sample.holds }, work);

async function isOpen(sample: SampleCase, time: { start: string; end: string }): Promise<boolean> {
  try {
    await inReplay(sample, () => checkHoldAvailability({ prospect_name: "Them", proposed_times: [time], meeting_mode: "zoom" }));
    return true;
  } catch (error) {
    if (error instanceof HoldAvailabilityChanged) return false;
    throw error;
  }
}

describe("the made-up cases", () => {
  it("covers every row of the scheduling table once, with invented addresses and answerable emails", () => {
    expect(SAMPLE_CASES).toHaveLength(14);
    expect(new Set(SAMPLE_CASES.map((sample) => sample.id)).size).toBe(14);
    expect(new Set(SAMPLE_CASES.map((sample) => sample.row)).size).toBe(14);
    expect(Object.fromEntries(SAMPLE_CASES.map((sample) => [sample.id, sample.expect]))).toEqual(EXPECTED);

    for (const sample of SAMPLE_CASES) {
      expect(sample.asOf).toBe(AS_OF);
      expect(sample.title.trim()).not.toBe("");
      expect(sample.row.trim()).not.toBe("");
      const asOf = Date.parse(sample.asOf);

      const addresses = [
        ...sample.thread.flatMap((message) => [
          ...addressesIn(message.from),
          ...addressesIn(message.to),
          ...addressesIn(message.cc),
        ]),
        ...(sample.holds ?? []).map((hold) => hold.prospect_email ?? ""),
      ];
      expect(addresses.length).toBeGreaterThan(1);
      for (const address of addresses) expect(address).toMatch(/^[^@\s]+@example\.org$/);

      // The email he answers is in the thread, someone else's, and can be drafted from.
      const replyingTo = sample.thread.find((message) => message.id === sample.replyingToId);
      expect(replyingTo).toBeDefined();
      expect(replyingTo?.labels).not.toContain("SENT");
      expect(replyingTo?.labels).not.toContain("DRAFT");
      expect(canDraftFromThread({ mode: "reply", replyingTo })).toBe(true);

      // One thread, oldest first, all of it written by then.
      const dates = sample.thread.map((message) => Date.parse(message.date));
      expect(dates.every((date, index) => !Number.isNaN(date) && date <= asOf && (index === 0 || date >= dates[index - 1]))).toBe(true);
      expect(new Set(sample.thread.map((message) => message.threadId)).size).toBe(1);

      // Every event was on his calendar by then.
      expect(sample.calendar.length).toBeGreaterThan(0);
      for (const event of sample.calendar) {
        expect(Date.parse(event.created ?? "")).toBeLessThan(asOf);
      }
    }
  });

  it("names the one time to check where Motion takes their time or points to a held one", () => {
    expect(Object.fromEntries(SAMPLE_CASES.flatMap((sample) => (sample.expectStart ? [[sample.id, sample.expectStart]] : [])))).toEqual({
      // Tuesday, Dec 15 at 2:00 PM Eastern: the time Priya named, free on his calendar.
      "their-time-free": "2026-12-15T19:00:00.000Z",
      // Wednesday, Dec 16 at 10:00 AM Eastern: the held time Sam picked.
      "picks-held-time": "2026-12-16T15:00:00.000Z",
    });
    expect(byId("their-time-free").expectStart).toBe(slot("2026-12-15", "14:00", 30).start);
    expect(byId("picks-held-time").holds?.[0].proposed_times.map((time) => time.start)).toContain(byId("picks-held-time").expectStart);
  });

  it("gives the cases after his offer Motion's holds, each with its event on his calendar", () => {
    expect(SAMPLE_CASES.filter((sample) => sample.holds?.length).map((sample) => sample.id).sort()).toEqual([
      "none-work",
      "picks-held-time",
    ]);
    for (const id of ["picks-held-time", "none-work"]) {
      const sample = byId(id);
      const replyingTo = sample.thread.find((message) => message.id === sample.replyingToId);
      expect(sample.holds).toHaveLength(1);
      for (const hold of sample.holds ?? []) {
        expect(hold).toMatchObject({
          status: "pending",
          source_thread_id: replyingTo?.threadId,
          prospect_email: extractEmail(replyingTo?.from ?? ""),
        });
        expect(Date.parse(hold.created_at)).toBeLessThan(Date.parse(sample.asOf));
        expect(hold.proposed_times).toHaveLength(3);
        for (const time of hold.proposed_times) {
          const event = sample.calendar.find(
            (candidate) =>
              candidate.summary === `⏳ HOLD: ${hold.prospect_name}` &&
              Date.parse(candidate.start?.dateTime ?? "") === Date.parse(time.start) &&
              Date.parse(candidate.end?.dateTime ?? "") === Date.parse(time.end)
          );
          expect(event?.status).toBe("tentative");
          expect(hold.google_event_ids).toContain(event?.id);
        }
      }
    }
    expect(byId("picks-held-time").holds?.[0].proposed_times.map((time) => time.start)).toContain(
      slot("2026-12-16", "10:00", 30).start
    );
  });
});

describe("the made-up calendars, read the way the writers read them", () => {
  it("leaves Tuesday at 2 open in one case and booked in the other", async () => {
    for (const minutes of [30, 45, 60]) {
      expect(await isOpen(byId("their-time-free"), slot("2026-12-15", "14:00", minutes))).toBe(true);
      expect(await isOpen(byId("their-time-busy"), slot("2026-12-15", "14:00", minutes))).toBe(false);
    }
    // Booked 9 to 5.
    expect(await isOpen(byId("their-time-busy"), slot("2026-12-15", "09:00", 30))).toBe(false);
    expect(await isOpen(byId("their-time-busy"), slot("2026-12-15", "16:30", 30))).toBe(false);
  });

  it("holds Wednesday at 10 for them, so their pick is a held time", async () => {
    const sample = byId("picks-held-time");
    const [check] = await inReplay(sample, () =>
      checkTheirTimes({
        proposed: [{ date: "2026-12-16", time: "10:00" }],
        durationMinutes: 30,
        meetingMode: "zoom",
        meal: null,
        timeZone: TZ,
        now: new Date(sample.asOf),
        heldForThem: sample.holds ?? [],
      })
    );
    expect(check.status).toBe("held_for_them");
  });

  it("keeps the times he offered held, so new times avoid them", async () => {
    const sample = byId("none-work");
    const offered = sample.holds?.[0].proposed_times ?? [];
    for (const time of offered) expect(await isOpen(sample, time)).toBe(false);
    const found = await inReplay(sample, () =>
      suggestCalendarHolds({ count: 3, durationMinutes: 30, distinctDaysOnly: true, timeZone: TZ })
    );
    expect(found).toHaveLength(3);
    expect(found.filter((time) => offered.some((held) => Date.parse(held.start) === Date.parse(time.start)))).toEqual([]);
  });

  it("has the Thursday call they want to move", async () => {
    expect(await isOpen(byId("move-meeting"), slot("2026-12-10", "11:00", 30))).toBe(false);
  });

  it("has no open time on any business day through Jan 8 when the calendar is full", async () => {
    for (const minutes of [30, 60]) {
      const found = await inReplay(byId("full-calendar"), () =>
        suggestCalendarHolds({
          dateFrom: "2026-12-10",
          dateTo: "2027-01-08",
          count: 3,
          durationMinutes: minutes,
          distinctDaysOnly: true,
          timeZone: TZ,
        })
      );
      expect(found).toEqual([]);
    }
  });

  it.each(["send-times", "their-time-free", "their-time-outside", "move-meeting", "notes-decline", "notes-other", "introduction", "invitation", "no-meeting"])(
    "leaves %s open on three days of the usual offer window",
    async (id) => {
      const found = await inReplay(byId(id), () =>
        suggestCalendarHolds({ count: 3, durationMinutes: 60, distinctDaysOnly: true, timeZone: TZ })
      );
      expect(found).toHaveLength(3);
    }
  );

  it("leaves lunches open next week, with an hour of travel on each side", async () => {
    const found = await inReplay(byId("lunch"), () =>
      suggestCalendarHolds({
        dateFrom: "2026-12-14",
        dateTo: "2026-12-18",
        count: 3,
        durationMinutes: 60,
        distinctDaysOnly: true,
        meetingMode: "in_person",
        startTimes: ["12:00", "12:30", "13:00"],
        timeZone: TZ,
      })
    );
    expect(found).toHaveLength(3);
  });
});
