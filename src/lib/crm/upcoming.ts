import type { TodayPerson, TodayRow } from "./types";

/** A meeting ahead, as Upcoming's line for it says it. */
export interface UpcomingMeeting {
  id: string;
  title: string;
  starts_at: string;
  ends_at: string;
  /** Who's in it, by name. */
  people: TodayPerson[];
}

const waitsOnMeeting = (row: TodayRow) =>
  row.bucket === "coming_up" && row.reason === "Meeting scheduled" && !!row.meeting_id;

/**
 * Today's rows with Upcoming's meetings folded in. Everyone in a meeting has
 * all their conversations dated by it, so a busy calendar filled Upcoming with
 * the same few meetings again and again. Upcoming lists each meeting once
 * instead, saying who's in it and how many conversations wait on it, and
 * counts it once. On each day the meetings come first, by the time they start;
 * every other row keeps its place. A meeting known only by its id, as when
 * Today is only being counted, still folds, without a title or people.
 */
export function foldUpcomingMeetings(
  rows: TodayRow[],
  meetings: ReadonlyMap<string, UpcomingMeeting>,
): TodayRow[] {
  const lines = new Map<string, TodayRow>();
  const folded: TodayRow[] = [];
  for (const row of rows) {
    if (!waitsOnMeeting(row)) {
      folded.push(row);
      continue;
    }
    const meetingId = row.meeting_id!;
    const line = lines.get(meetingId);
    if (line) {
      line.conversations_waiting! += 1;
      continue;
    }
    const meeting = meetings.get(meetingId);
    const made: TodayRow = {
      id: meetingId,
      kind: "upcoming_meeting",
      title: meeting?.title ?? "Meeting",
      state: "scheduled",
      bucket: "coming_up",
      due_on: row.due_on,
      nudge_number: 0,
      reason: "Meeting scheduled",
      people: meeting?.people ?? [],
      ...(meeting
        ? { meeting: { starts_at: meeting.starts_at, ends_at: meeting.ends_at } }
        : {}),
      conversations_waiting: 1,
      draft_ids: [],
    };
    lines.set(meetingId, made);
    folded.push(made);
  }
  // Upcoming's rows, in the places they hold, reordered so each day's
  // meetings come first, by their start; the sort is stable.
  const places = folded.flatMap((row, index) => (row.bucket === "coming_up" ? [index] : []));
  const upcoming = places
    .map((index) => folded[index])
    .sort(
      (a, b) =>
        (a.due_on ?? "9999").localeCompare(b.due_on ?? "9999") ||
        meetingRank(a) - meetingRank(b) ||
        (a.kind === "upcoming_meeting" && b.kind === "upcoming_meeting"
          ? (a.meeting?.starts_at ?? "").localeCompare(b.meeting?.starts_at ?? "")
          : 0),
    );
  places.forEach((index, at) => (folded[index] = upcoming[at]));
  return folded;
}

const meetingRank = (row: TodayRow) => (row.kind === "upcoming_meeting" ? 0 : 1);
