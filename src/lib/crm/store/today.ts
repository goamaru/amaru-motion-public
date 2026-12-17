import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { PoolClient } from "pg";
import { withCrmRead, withCrmTransaction } from "./transaction";
import { keepDeleted } from "./ingest";
import { keepNoAction } from "./pitches";
import {
  deriveFollowup,
  isNextDayCard,
  latestTouch,
  sortHolds,
  theyWroteLast,
} from "../followups";
import { followupContext } from "../followup-context";
import { dayInNewYork, addDays, nextBusinessDay } from "../dates";
import { compareTodayRows, conversationStanding } from "../obligations";
import { foldUpcomingMeetings, type UpcomingMeeting } from "../upcoming";
import { WAIT_FROM_OWN_AUTO_REPLY_SQL } from "../auto-replies";
import {
  syncHealth,
  syncHealthInput,
  type SyncHealthInput,
} from "../sync-health";
import {
  CrmError,
  todayBuckets,
  type Conversation,
  type TodayPerson,
  type TodayRow,
  type CrmSettings,
} from "../types";
// A meeting recap is answered once you email an attendee after the meeting.
// Open recaps are joined to the last email you sent each person, found in one
// pass; checking each recap against every attendee's conversations took half
// a second on every load.
const ANSWERED_RECAPS = `crm_followup_actions a JOIN crm_meetings mt ON mt.user_id=a.user_id AND mt.id=a.meeting_id JOIN crm_meeting_people mp ON mp.user_id=mt.user_id AND mp.meeting_id=mt.id JOIN (SELECT cp.person_id,max(m.sent_at) AS sent_at FROM crm_messages m JOIN crm_conversation_people cp ON cp.user_id=m.user_id AND cp.conversation_id=m.conversation_id JOIN crm_person_identities i ON i.user_id=cp.user_id AND i.person_id=cp.person_id AND i.kind='email' AND i.value=ANY(m.to_values) WHERE m.user_id=$1 AND m.direction='out' AND m.message_kind='human' AND m.source_available AND m.excluded_reason IS NULL GROUP BY cp.person_id) s ON s.person_id=mp.person_id AND s.sent_at>mt.ends_at WHERE a.user_id=$1 AND a.status='open'`;
// The people on a card, over `p`: each with the company they are with (none
// once it is deleted), by name so a card's lead person is the same on every
// load. Conversations and meeting recaps draw them the same way.
const CARD_PEOPLE = `jsonb_agg(jsonb_build_object('id',p.id,'name',p.name,'company',(SELECT jsonb_build_object('id',co.id,'name',co.name) FROM crm_companies co WHERE co.user_id=p.user_id AND co.id=p.company_id AND co.archived_at IS NULL)) ORDER BY p.name,p.id)`;
// Someone only the introduction reader made (D38): found by the sync, with
// no address, phone or LinkedIn. Not contacted yet lists people he has, so
// such a person isn't on it, and a company isn't taken off it for having one.
const readerMade = (p: string) =>
  `(${p}.source='sync' AND NOT EXISTS(SELECT 1 FROM crm_person_identities i WHERE i.user_id=${p}.user_id AND i.person_id=${p}.id))`;
// Who is in each card and their drafts: for the cards, not for counting them.
const CARD_DETAIL = `COALESCE((SELECT ${CARD_PEOPLE} FROM crm_conversation_people cp JOIN crm_people p ON p.user_id=cp.user_id AND p.id=cp.person_id WHERE cp.user_id=x.user_id AND cp.conversation_id=x.id AND p.archived_at IS NULL),'[]') AS people
 ,ARRAY(SELECT DISTINCT d FROM crm_conversation_people cp JOIN crm_people p ON p.user_id=cp.user_id AND p.id=cp.person_id CROSS JOIN unnest(p.draft_ids) d WHERE cp.user_id=x.user_id AND cp.conversation_id=x.id AND NOT p.hidden AND p.archived_at IS NULL) AS draft_ids`;
async function readToday(
  c: PoolClient,
  u: string,
  now: Date,
  cards: boolean,
) {
  const config = (
    await c.query<CrmSettings>(
      "SELECT * FROM crm_settings WHERE user_id=$1",
      [u],
    )
  ).rows[0];
  // Each conversation's next meeting and planned reach-out come from one
  // grouped pass each, joined on. Looking them up conversation by conversation
  // scanned every follow-up action and every attendee's meetings for each of
  // thousands of conversations: a second on every Today load.
  // Who is in each conversation comes from one grouped pass too. Someone you
  // hid or never track keeps their conversations off Today, deleted or not.
  // Otherwise a deleted person just drops out: a conversation goes once all
  // of its people are deleted. Time away read off the user's own auto-reply
  // is marked, so it counts for nothing.
  const conversations = (
    await c.query<Conversation & { draft_ids: string[] }>(
      `SELECT x.*,soon.meeting_end,soon.meeting_id,resume.resume_due,${WAIT_FROM_OWN_AUTO_REPLY_SQL} AS wait_from_own_auto_reply,
 ${cards ? CARD_DETAIL : "'[]'::jsonb AS people,'{}'::text[] AS draft_ids"}
 FROM crm_conversations x
 LEFT JOIN (SELECT DISTINCT ON (cp.conversation_id) cp.conversation_id,pm.ends_at AS meeting_end,pm.meeting_id FROM (SELECT DISTINCT ON (mp.person_id) mp.person_id,m.ends_at,m.id AS meeting_id FROM crm_meetings m JOIN crm_meeting_people mp ON mp.user_id=m.user_id AND mp.meeting_id=m.id WHERE m.user_id=$1 AND m.eligible AND m.ends_at>$2::timestamptz ORDER BY mp.person_id,m.ends_at,m.id) pm JOIN crm_conversation_people cp ON cp.user_id=$1 AND cp.person_id=pm.person_id ORDER BY cp.conversation_id,pm.ends_at,pm.meeting_id) soon ON soon.conversation_id=x.id
 LEFT JOIN (SELECT conversation_id,min(due_on)::text AS resume_due FROM crm_followup_actions WHERE user_id=$1 AND status='open' AND conversation_id IS NOT NULL GROUP BY conversation_id) resume ON resume.conversation_id=x.id
 LEFT JOIN (SELECT cp.conversation_id,bool_or(p.archived_at IS NULL) AS live,bool_or(p.hidden_reason IN ('never_track','user')) AS vetoed FROM crm_conversation_people cp JOIN crm_people p ON p.user_id=cp.user_id AND p.id=cp.person_id WHERE cp.user_id=$1 GROUP BY cp.conversation_id) who ON who.conversation_id=x.id
 WHERE x.user_id=$1 AND x.archived_at IS NULL AND (who.conversation_id IS NULL OR (who.live AND NOT COALESCE(who.vetoed,false)))`,
      [u, now.toISOString()],
    )
  ).rows;
  // The meetings conversations wait on, for Upcoming's one line per meeting:
  // its title, time and who's in it. Counting only needs which meeting. It
  // names whoever's conversations it counts: people not sorted yet are
  // hidden but count, while someone you never track or hid is left out of
  // both, as Today leaves out their conversations.
  const waitedOn = [
    ...new Set(conversations.flatMap((x) => (x.meeting_id ? [x.meeting_id] : []))),
  ];
  const meetings =
    cards && waitedOn.length
      ? (
          await c.query<UpcomingMeeting>(
            `SELECT m.id,m.title,m.starts_at,m.ends_at,COALESCE((SELECT ${CARD_PEOPLE} FROM crm_meeting_people mp JOIN crm_people p ON p.user_id=mp.user_id AND p.id=mp.person_id WHERE mp.user_id=m.user_id AND mp.meeting_id=m.id AND p.archived_at IS NULL AND (p.hidden_reason IS NULL OR p.hidden_reason NOT IN ('never_track','user'))),'[]') AS people FROM crm_meetings m WHERE m.user_id=$1 AND m.id=ANY($2::uuid[])`,
            [u, waitedOn],
          )
        ).rows
      : [];
  const recaps = (
    await c.query<{
      id: string;
      title: string;
      due_on: string;
      starts_at: string;
      ends_at: string;
      people: TodayPerson[];
    }>(
      `SELECT a.id,m.title,a.due_on::text,m.starts_at,m.ends_at,COALESCE((SELECT ${CARD_PEOPLE} FROM crm_meeting_people mp JOIN crm_people p ON p.user_id=mp.user_id AND p.id=mp.person_id WHERE mp.user_id=m.user_id AND mp.meeting_id=m.id AND NOT p.hidden AND p.archived_at IS NULL),'[]') AS people FROM crm_followup_actions a JOIN crm_meetings m ON m.user_id=a.user_id AND m.id=a.meeting_id WHERE a.user_id=$1 AND a.status='open' AND m.eligible AND m.ends_at<=$2::timestamptz`,
      [u, now.toISOString()],
    )
  ).rows;
  const uncontacted = (
    await c.query<{
      id: string;
      name: string;
      kind: "person" | "company";
      priority: string | null;
      draft_ids: string[];
    }>(
      `SELECT id,name,'person' AS kind,priority,draft_ids FROM crm_people p WHERE user_id=$1 AND NOT hidden AND archived_at IS NULL AND last_contact_at IS NULL AND NOT ${readerMade("p")} AND NOT EXISTS(SELECT 1 FROM crm_meeting_people mp JOIN crm_meetings m ON m.user_id=mp.user_id AND m.id=mp.meeting_id WHERE mp.user_id=p.user_id AND mp.person_id=p.id AND m.eligible AND m.ends_at<=$2::timestamptz) AND NOT EXISTS(SELECT 1 FROM crm_activity_people ap JOIN crm_activities a ON a.user_id=ap.user_id AND a.id=ap.activity_id WHERE ap.user_id=p.user_id AND ap.person_id=p.id AND a.kind IN ('call','meeting','note','fireflies')) AND NOT EXISTS(SELECT 1 FROM crm_conversation_people cp JOIN crm_conversations x ON x.user_id=cp.user_id AND x.id=cp.conversation_id WHERE cp.user_id=p.user_id AND cp.person_id=p.id AND x.message_count>0) UNION ALL SELECT id,name,'company' AS kind,priority,'{}'::text[] AS draft_ids FROM crm_companies c WHERE user_id=$1 AND source IN ('manual','import') AND archived_at IS NULL AND NOT EXISTS(SELECT 1 FROM crm_activities a WHERE a.user_id=c.user_id AND a.company_id=c.id) AND NOT EXISTS(SELECT 1 FROM crm_people p WHERE p.user_id=c.user_id AND p.company_id=c.id AND p.archived_at IS NULL AND NOT ${readerMade("p")})`,
      [u, now.toISOString()],
    )
  ).rows;
  // When Gmail was last read, for the Today screen's "Synced" line, and how
  // each sync step went, for its note when sync needs attention. The menu's
  // counts (`cards: false`, polled every minute) never show them: no query.
  const sync = cards
    ? ((
        await c.query<Record<string, unknown>>(
          "SELECT gmail_last_sync_at,calendar_last_sync_at,drafts_refreshed_at,gmail_retry_after,last_run_at,last_run_report FROM crm_sync_state WHERE user_id=$1",
          [u],
        )
      ).rows[0] ?? null)
    : null;
  const health = cards ? syncHealthInput(config ?? null, sync) : null;
  return {
    config,
    conversations,
    meetings,
    recaps,
    uncontacted,
    syncedAt: health?.gmail_last_sync_at ?? null,
    health,
  };
}
/** Loads without the owner's write lock; writes only when a recap was answered. */
async function todayData(now: Date, cards: boolean) {
  const snapshot = await withCrmRead(async (c, u) => {
    const needsWrite = (
      await c.query<{ needs_write: boolean }>(
        `SELECT NOT EXISTS(SELECT 1 FROM crm_settings WHERE user_id=$1) OR EXISTS(SELECT 1 FROM ${ANSWERED_RECAPS}) AS needs_write`,
        [u],
      )
    ).rows[0].needs_write;
    return needsWrite ? null : readToday(c, u, now, cards);
  });
  if (snapshot) return snapshot;
  // Rare: first use, or a recap answered since the last load. Recap completion
  // and due transitions must work with source sync paused.
  return withCrmTransaction(async (c, u) => {
    await c.query(
      "INSERT INTO crm_settings(user_id) VALUES($1) ON CONFLICT DO NOTHING",
      [u],
    );
    await c.query(
      `UPDATE crm_followup_actions SET status='done',completed_at=now() WHERE user_id=$1 AND id IN (SELECT a.id FROM ${ANSWERED_RECAPS})`,
      [u],
    );
    return readToday(c, u, now, cards);
  });
}
/** `cards: false` leaves out who is in each conversation and their drafts, and
 * Gmail's sync time: enough to place every row in its bucket, for counting. */
export async function todayRows(
  now = new Date(),
  cards = true,
): Promise<TodayRow[]> {
  return (await todayRowsWithSync(now, cards)).rows;
}
/** The rows, the meetings they wait on, when Gmail last synced and how sync
 * is doing (none of the last three for `cards: false`): one read supplies
 * them all. */
async function todayRowsWithSync(
  now: Date,
  cards: boolean,
): Promise<{
  rows: TodayRow[];
  meetings: Map<string, UpcomingMeeting>;
  syncedAt: string | null;
  health: SyncHealthInput | null;
}> {
  const data = await todayData(now, cards);
  const day = dayInNewYork(now);
  const rows: TodayRow[] = [];
  for (const conversation of data.conversations) {
    const state = deriveFollowup(
      conversation,
      day,
      data.config.rhythm_days,
      data.config.gone_quiet_days,
      now,
    );
    if (state.bucket)
      rows.push({
        ...waitingOn(conversation),
        reminder_if_replied: reminderIfReplied(conversation, day, data.config, now),
        ...state,
        id: conversation.id,
        kind: "conversation",
        title: conversation.subject || conversation.ai_label || "Conversation",
        channel: conversation.channel,
        external_id: conversation.external_id,
        last_message_at: conversation.last_message_at,
        last_inbound_at: conversation.last_inbound_at,
        // Why it's due and the day it came due; neither while it isn't due.
        ...conversationStanding(conversation, state, day),
        people: conversation.people,
        // Waiting on a meeting: which one, so Upcoming lists it once.
        ...(state.reason === "Meeting scheduled" && conversation.meeting_id
          ? { meeting_id: conversation.meeting_id }
          : {}),
        // A reply the user confirmed needs no sorting before its reminder, and
        // a conversation waiting to be sorted again keeps its last answer.
        not_sorted:
          state.state === "needs_review" ||
          (!sortHolds(conversation) && !state.user_confirmed),
        ...(state.bucket === "needs_review"
          ? { activity_at: lastExchange(conversation) }
          : {}),
        context: followupContext(conversation, state, now),
        draft_ids: conversation.draft_ids,
        deal_id: conversation.deal_id,
      });
  }
  for (const recap of data.recaps) {
    const endedOn = dayInNewYork(recap.ends_at);
    // Historical imports are relationship history, not hundreds of new tasks.
    // Keep deliberate snoozes visible even after the automatic 14-day window.
    const rescheduled = recap.due_on > nextBusinessDay(endedOn);
    const dueNow = recap.due_on <= day;
    if (recap.people.length && (endedOn >= addDays(day, -14) || rescheduled))
      rows.push({
        id: recap.id,
        kind: "meeting",
        title: recap.title,
        people: recap.people,
        // A recap is a follow-up (Arturo, Oct 22): it waits under Upcoming
        // until its day, the next business day after the meeting unless he
        // moved it, then it is due.
        state: "waiting",
        bucket: dueNow ? "follow_up" : "coming_up",
        due_on: recap.due_on,
        // Due, it came due on that day: a recap you moved is a reminder you
        // set; one on its own day is a follow-up.
        ...(dueNow
          ? {
              due_reason: rescheduled ? "reminder" : "nudge",
              came_due_on: recap.due_on,
            }
          : {}),
        nudge_number: 0,
        reason: "Suggested meeting recap",
        meeting: {
          starts_at: new Date(recap.starts_at).toISOString(),
          ends_at: new Date(recap.ends_at).toISOString(),
        },
        context: {
          elapsed: `Meeting on ${endedOn}`,
          summary: null,
          why: "Suggested from your calendar. Review the meeting before deciding whether a recap is useful; no outstanding commitment has been confirmed.",
        },
      });
  }
  for (const record of data.uncontacted)
    rows.push({
      id: record.id,
      kind: record.kind,
      title: record.name,
      state: "none",
      bucket: null,
      due_on: null,
      nudge_number: 0,
      reason: "Not contacted yet",
      priority: record.priority,
      draft_ids: record.draft_ids,
    });
  rows.sort(compareTodayRows(day));
  return {
    rows,
    meetings: new Map(
      data.meetings.map((meeting) => [
        meeting.id,
        {
          ...meeting,
          starts_at: new Date(meeting.starts_at).toISOString(),
          ends_at: new Date(meeting.ends_at).toISOString(),
        },
      ]),
    ),
    syncedAt: data.syncedAt,
    health: data.health,
  };
}
/** The reminder a reply sent right now would get, from the same rules, so a
 * card can say it the moment Send is pressed. */
function reminderIfReplied(
  conversation: Conversation,
  day: string,
  config: CrmSettings,
  now: Date,
): string | null {
  const at = now.toISOString();
  const next = deriveFollowup(
    {
      ...conversation,
      // A reply sent from Motion reopens the conversation, replaces a snooze
      // and answers any planned reach-out. The count already restarts when
      // they write back.
      closed_at: null,
      snoozed_until: null,
      snoozed_at: null,
      resume_due: null,
      last_outbound_at: at,
      reply_confirmed_at: at,
      human_outbound_count: conversation.human_outbound_count + 1,
    },
    day,
    config.rhythm_days,
    config.gone_quiet_days,
    now,
  );
  return next.state === "waiting" && next.bucket ? next.due_on : null;
}
/** The latest message from either side: what dates a Needs review card. */
function lastExchange(conversation: Conversation) {
  return [conversation.last_inbound_at, latestTouch(conversation)]
    .filter((value): value is string => !!value)
    .map((value) => new Date(value).toISOString())
    .sort()
    .at(-1);
}
/** Ten minutes covers the gap between Gmail's own time for a sent email and
 * the moment Motion confirmed the reply without reading Gmail. */
const SAVED_REPLY_SLACK_MS = 10 * 60_000;
/** The user's latest reach-out, when nothing has come back since: the card
 * then reads "Waiting on …". */
function waitingOn(conversation: Conversation) {
  const touch = latestTouch(conversation),
    inbound = conversation.last_inbound_at;
  if (!touch || (inbound && Date.parse(inbound) >= Date.parse(touch)))
    return {
      replied_at: null,
      replied_another_way: false,
      reply_saved: false,
    };
  const elsewhere =
    !!conversation.replied_elsewhere_at &&
    Date.parse(conversation.replied_elsewhere_at) >= Date.parse(touch);
  return {
    replied_at: new Date(touch).toISOString(),
    replied_another_way: elsewhere,
    // The email itself is on the person's record, not just the confirmation.
    reply_saved:
      !elsewhere &&
      !!conversation.last_outbound_at &&
      Date.parse(conversation.last_outbound_at) >=
        Date.parse(touch) - SAVED_REPLY_SLACK_MS,
  };
}
function pageOf(
  all: TodayRow[],
  input: { bucket?: string; offset?: number; later?: boolean } = {},
  now = new Date(),
) {
  const horizon = addDays(dayInNewYork(now), 14),
    // Needs review holds the past 14 days; a record still lists older ones.
    reviewSince = addDays(dayInNewYork(now), -14),
    laterRows = all.filter(
      (r) => r.bucket === "coming_up" && r.due_on! > horizon,
    );
  const rows = all.filter((r) =>
    r.bucket === "coming_up"
      ? r.due_on! <= horizon
      : r.bucket !== "needs_review" ||
        !r.activity_at ||
        dayInNewYork(r.activity_at) >= reviewSince,
  );
  const counts = {
    your_move: 0,
    follow_up: 0,
    coming_up: 0,
    needs_review: 0,
    not_contacted: 0,
  };
  for (const row of rows) counts[row.bucket ?? "not_contacted"]++;
  const selected = input.bucket
      ? (input.later && input.bucket === "coming_up" ? laterRows : rows).filter(
          (row) => (row.bucket ?? "not_contacted") === input.bucket,
        )
      : rows,
    offset = Math.max(0, input.offset ?? 0);
  return {
    items: selected.slice(offset, offset + 50),
    total: selected.length,
    counts,
    laterCount: laterRows.length,
    nextOffset: offset + 50 < selected.length ? offset + 50 : null,
  };
}
/** Every row, and the lines Today pages and counts: Upcoming lists each
 * meeting ahead once, for all the conversations waiting on it. */
async function todayLines(now: Date, cards: boolean) {
  const { rows, meetings, syncedAt, health } = await todayRowsWithSync(now, cards);
  return { rows, lines: foldUpcomingMeetings(rows, meetings), syncedAt, health };
}
export async function todayPage(
  input: { bucket?: string; offset?: number; later?: boolean } = {},
  now = new Date(),
) {
  return pageOf((await todayLines(now, true)).lines, input, now);
}
/** Every row and each bucket's count from one Today computation, for Home.
 * A second load per briefing would repeat the whole rebuild. */
export async function todayWithCounts(now = new Date()) {
  const { rows, lines } = await todayLines(now, true);
  return { rows, counts: pageOf(lines, {}, now).counts };
}
/** How many rows each bucket holds, for the workspace menu: the same rules as
 * Today, without building the cards. */
export async function todayCounts(now = new Date()) {
  return pageOf((await todayLines(now, false)).lines, {}, now).counts;
}
/** Every bucket's first page from one Today computation, for the Today screen. */
export async function todayOverview(now = new Date()) {
  const { rows: all, lines, syncedAt, health } = await todayLines(now, true);
  const nextDay = nextBusinessDay(dayInNewYork(now));
  return {
    buckets: Object.fromEntries(
      todayBuckets.map((bucket) => [bucket, pageOf(lines, { bucket }, now)]),
    ),
    counts: pageOf(lines, {}, now).counts,
    // Upcoming's cards, wherever they fall in its pages: everyone with a
    // meeting ahead dates all their conversations by it, so a busy calendar
    // can fill the first pages with meetings.
    next_day: {
      day: nextDay,
      items: all
        .filter((row) => row.bucket === "coming_up" && isNextDayCard(row, nextDay))
        .slice(0, 50),
    },
    synced_at: syncedAt,
    // A plain note when sync needs attention (Google signed out, a step
    // failing, the AI budget spent), with what to do; nothing when it's fine.
    sync: health ? syncHealth(health, now) : null,
  };
}
const actionSchema = z.strictObject({
  kind: z.enum(["conversation", "meeting"]),
  id: z.uuid(),
  action: z.enum([
    "snooze",
    "done",
    "not_interested",
    "handled",
    // No more reminders for this email, even if they write again (D36).
    "no_action",
    "reopen",
    "hide",
    // "I replied another way": a booking link, a new thread or a call.
    "replied_elsewhere",
  ]),
  until: z.iso.date().optional(),
});
export async function followupAction(input: unknown) {
  const value = actionSchema.parse(input);
  return withCrmTransaction(async (c, u) => {
    if (
      value.action === "snooze" &&
      (!value.until || value.until <= dayInNewYork())
    )
      throw new CrmError("Choose a future snooze date.");
    const table =
      value.kind === "meeting" ? "crm_followup_actions" : "crm_conversations";
    const before = (
      await c.query(
        `SELECT * FROM ${table} WHERE user_id=$1 AND id=$2 FOR UPDATE`,
        [u, value.id],
      )
    ).rows[0];
    if (!before) throw new CrmError("Follow-up not found.", 404);
    const actions =
      value.kind === "conversation"
        ? (
            await c.query(
              "SELECT id,status,due_on::text,completed_at FROM crm_followup_actions WHERE user_id=$1 AND conversation_id=$2 AND status='open' FOR UPDATE",
              [u, value.id],
            )
          ).rows
        : [];
    if (value.kind === "meeting") {
      if (!["done", "handled", "snooze", "reopen"].includes(value.action))
        throw new CrmError("That action is unavailable for a meeting recap.");
      const rows = await c.query(
        "UPDATE crm_followup_actions SET status=CASE WHEN $3 IN ('done','handled') THEN 'done' ELSE 'open' END,completed_at=CASE WHEN $3 IN ('done','handled') THEN now() ELSE NULL END,due_on=COALESCE($4::date,due_on),updated_at=now() WHERE user_id=$1 AND id=$2 RETURNING id",
        [u, value.id, value.action, value.until ?? null],
      );
      if (!rows.rowCount) throw new CrmError("Follow-up not found.", 404);
    } else {
      if (value.action === "no_action") {
        if (before.channel !== "email")
          throw new CrmError("That action is unavailable for this conversation.");
        // Their answer to something he sent always shows: nothing to stop.
        if (!theyWroteLast(before))
          throw new CrmError(
            "You wrote last in this conversation, so their answer will still show. Use Done to stop reminders.",
            409,
          );
      }
      const rows = await c.query(
        `UPDATE crm_conversations SET snoozed_until=CASE WHEN $3='snooze' THEN $4::date WHEN $3 IN ('reopen','replied_elsewhere') THEN NULL ELSE snoozed_until END,snoozed_at=CASE WHEN $3='snooze' THEN now() WHEN $3='replied_elsewhere' THEN NULL ELSE snoozed_at END,closed_at=CASE WHEN $3 IN ('done','not_interested','handled','no_action') THEN now() WHEN $3 IN ('reopen','replied_elsewhere') THEN NULL ELSE closed_at END,closed_reason=CASE WHEN $3 IN ('done','not_interested','handled','no_action') THEN $3 WHEN $3 IN ('reopen','replied_elsewhere') THEN NULL ELSE closed_reason END,replied_elsewhere_at=CASE WHEN $3='replied_elsewhere' THEN now() ELSE replied_elsewhere_at END,reply_confirmed_at=CASE WHEN $3='replied_elsewhere' THEN now() ELSE reply_confirmed_at END,hidden=CASE WHEN $3='hide' THEN true ELSE hidden END,hidden_by_user=CASE WHEN $3='hide' THEN true ELSE hidden_by_user END,revision=revision+1,updated_at=now() WHERE user_id=$1 AND id=$2 RETURNING id`,
        [u, value.id, value.action, value.until ?? null],
      );
      if (!rows.rowCount) throw new CrmError("Conversation not found.", 404);
      // Remind me again on a conversation Delete closed: its older emails are
      // still in Trash, and must not close it again at the next mail check.
      if (
        value.action === "reopen" &&
        before.closed_at &&
        before.closed_reason === "deleted"
      )
        await keepDeleted(c, u, value.id);
      // Remind me again on an email he said needs no action: the cold-pitch
      // filter (D35) still counts it as his, as it does a snooze he took back.
      if (
        value.action === "reopen" &&
        before.closed_at &&
        before.closed_reason === "no_action"
      )
        await keepNoAction(c, u, value.id);
      // Replying another way answers any planned reach-out, as an email would.
      if (
        [
          "done",
          "handled",
          "not_interested",
          "no_action",
          "replied_elsewhere",
        ].includes(value.action)
      )
        await c.query(
          "UPDATE crm_followup_actions SET status='done',completed_at=now() WHERE user_id=$1 AND conversation_id=$2 AND status='open'",
          [u, value.id],
        );
      if (value.action === "snooze")
        await c.query(
          "UPDATE crm_followup_actions SET due_on=$3 WHERE user_id=$1 AND conversation_id=$2 AND status='open'",
          [u, value.id, value.until],
        );
    }
    const after = (
      await c.query(
        `SELECT revision FROM ${table} WHERE user_id=$1 AND id=$2`,
        [u, value.id],
      )
    ).rows[0];
    const undoId = randomUUID();
    await c.query(
      "INSERT INTO crm_action_receipts(user_id,action_key,action,result) VALUES($1,$2,'followup_undo',$3)",
      [
        u,
        undoId,
        JSON.stringify({
          kind: value.kind,
          id: value.id,
          before,
          actions,
          expected_revision: after.revision,
        }),
      ],
    );
    return { ok: true, undo_id: undoId };
  });
}

export async function undoFollowup(id: string) {
  z.uuid().parse(id);
  return withCrmTransaction(async (c, u) => {
    const saved = (
      await c.query(
        "SELECT result FROM crm_action_receipts WHERE user_id=$1 AND action_key=$2 AND action='followup_undo' FOR UPDATE",
        [u, id],
      )
    ).rows[0];
    if (!saved) throw new CrmError("Undo not found.", 404);
    const data = saved.result;
    if (data.undone) return { ok: true, replayed: true };
    const table =
        data.kind === "meeting" ? "crm_followup_actions" : "crm_conversations",
      row = (
        await c.query(
          `SELECT revision FROM ${table} WHERE user_id=$1 AND id=$2 FOR UPDATE`,
          [u, data.id],
        )
      ).rows[0];
    if (!row || row.revision !== data.expected_revision)
      throw new CrmError(
        "This follow-up changed since that action. Review the current record instead.",
        409,
      );
    const b = data.before;
    if (data.kind === "meeting")
      await c.query(
        "UPDATE crm_followup_actions SET status=$3,due_on=$4,completed_at=$5 WHERE user_id=$1 AND id=$2",
        [u, data.id, b.status, b.due_on, b.completed_at],
      );
    else {
      await c.query(
        "UPDATE crm_conversations SET snoozed_until=$3,snoozed_at=$4,closed_at=$5,closed_reason=$6,hidden=$7,hidden_by_user=$8,replied_elsewhere_at=$9,reply_confirmed_at=$10,revision=revision+1,updated_at=now() WHERE user_id=$1 AND id=$2",
        [
          u,
          data.id,
          b.snoozed_until,
          b.snoozed_at,
          b.closed_at,
          b.closed_reason,
          b.hidden,
          b.hidden_by_user,
          // Receipts saved before these columns existed held no value for them.
          b.replied_elsewhere_at ?? null,
          b.reply_confirmed_at ?? null,
        ],
      );
      for (const a of data.actions)
        await c.query(
          "UPDATE crm_followup_actions SET status=$3,due_on=$4,completed_at=$5 WHERE user_id=$1 AND id=$2",
          [u, a.id, a.status, a.due_on, a.completed_at],
        );
    }
    await c.query(
      "UPDATE crm_action_receipts SET result=result||'{\"undone\":true}'::jsonb WHERE user_id=$1 AND action_key=$2",
      [u, id],
    );
    return { ok: true };
  });
}
