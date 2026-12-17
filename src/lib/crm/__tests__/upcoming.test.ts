import { describe, expect, it } from "vitest";
import { foldUpcomingMeetings, type UpcomingMeeting } from "../upcoming";
import type { TodayRow } from "../types";

/* Everyone you have a meeting with has all their conversations dated by that
   meeting, so Upcoming lists each meeting once: who's in it, and how many
   conversations wait on it. */

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const kit = { id: id(1), name: "Kit Ray" };
const lee = { id: id(2), name: "Lee Wu" };

function row(n: number, patch: Partial<TodayRow> = {}): TodayRow {
  return {
    id: id(100 + n),
    kind: "conversation",
    title: `Conversation ${n}`,
    state: "scheduled",
    bucket: "coming_up",
    due_on: "2026-10-23",
    nudge_number: 0,
    reason: "Meeting scheduled",
    people: [kit],
    draft_ids: [],
    ...patch,
  };
}

const coaching: UpcomingMeeting = {
  id: id(900),
  title: "Coaching session",
  starts_at: "2026-10-23T14:30:00.000Z",
  ends_at: "2026-10-23T15:30:00.000Z",
  people: [kit],
};
const cafe: UpcomingMeeting = {
  id: id(901),
  title: "Career Cafe",
  starts_at: "2026-10-23T13:00:00.000Z",
  ends_at: "2026-10-23T14:00:00.000Z",
  people: [lee, kit],
};
const meetings = new Map([coaching, cafe].map((m) => [m.id, m]));

describe("folding Upcoming's meetings", () => {
  it("lists each meeting once, with who's in it and how many conversations wait on it", () => {
    const rows = [
      row(1, { meeting_id: coaching.id }),
      row(2, { meeting_id: coaching.id }),
      row(3, { meeting_id: coaching.id }),
    ];
    expect(foldUpcomingMeetings(rows, meetings)).toEqual([
      {
        id: coaching.id,
        kind: "upcoming_meeting",
        title: "Coaching session",
        state: "scheduled",
        bucket: "coming_up",
        due_on: "2026-10-23",
        nudge_number: 0,
        reason: "Meeting scheduled",
        people: [kit],
        meeting: { starts_at: coaching.starts_at, ends_at: coaching.ends_at },
        conversations_waiting: 3,
        draft_ids: [],
      },
    ]);
  });

  it("puts a day's meetings first, by the time they start, and keeps every other row in its order", () => {
    const due = (n: number, title: string) =>
      row(n, { title, reason: "Follow-up 1 of 3", state: "waiting", meeting_id: undefined });
    const rows = [
      row(1, { meeting_id: coaching.id }),
      due(2, "A follow-up that day"),
      row(3, { meeting_id: cafe.id }),
      row(4, { meeting_id: coaching.id }),
      due(5, "A second follow-up that day"),
      due(6, "Next day's follow-up"),
    ];
    rows[5].due_on = "2026-10-26";
    const lines = foldUpcomingMeetings(rows, meetings);
    expect(lines.map((line) => line.title)).toEqual([
      // Career Cafe starts at 9:00, before the 10:30 coaching session.
      "Career Cafe",
      "Coaching session",
      "A follow-up that day",
      "A second follow-up that day",
      "Next day's follow-up",
    ]);
    expect(lines.find((line) => line.id === coaching.id)?.conversations_waiting).toBe(2);
    expect(lines.find((line) => line.id === cafe.id)?.conversations_waiting).toBe(1);
  });

  it("leaves the other queues and their order alone", () => {
    const rows: TodayRow[] = [
      row(1, { bucket: "your_move", state: "your_move", reason: "A human reply needs your response" }),
      row(2, { meeting_id: coaching.id }),
      row(3, { bucket: "follow_up", state: "waiting", reason: "Follow-up 1 of 3" }),
    ];
    const lines = foldUpcomingMeetings(rows, meetings);
    expect(lines.map((line) => line.id)).toEqual([rows[0].id, coaching.id, rows[2].id]);
  });

  it("still counts a meeting once when only its id is known", () => {
    // Counting for the menu reads no meeting details.
    const lines = foldUpcomingMeetings(
      [row(1, { meeting_id: coaching.id }), row(2, { meeting_id: coaching.id })],
      new Map(),
    );
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ id: coaching.id, kind: "upcoming_meeting", conversations_waiting: 2, people: [] });
  });

  it("keeps a meeting conversation it can't place as its own row", () => {
    const loose = row(1, { meeting_id: undefined });
    expect(foldUpcomingMeetings([loose], meetings)).toEqual([loose]);
  });
});
