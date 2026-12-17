import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { PoolClient } from "pg";
import { withCrmRead, withCrmTransaction } from "./transaction";
import { resolvePersonInTransaction } from "./people";
// intro-reads imports showOnMap from here: neither uses the other at load.
import { readingState } from "./intro-reads";
import { dayInNewYork, isDay } from "../dates";
import {
  INTRO_STAGES,
  effectiveStage,
  introStatus,
  stageRank,
  type IntroStage,
  type IntroStatus,
} from "../intro-status";
import { CrmError } from "../types";

/** One end of a line: someone in the CRM, or a name typed for someone new. */
export const personChoice = z.union([
  z.strictObject({ id: z.uuid() }),
  z.strictObject({ name: z.string().trim().min(1).max(300) }),
]);
const linkCreate = z.strictObject({
  kind: z.enum(["intro", "knows"]),
  from: personChoice,
  to: personChoice,
  stage: z.enum(INTRO_STAGES).optional(),
  note: z.string().trim().max(140).optional(),
});

export interface MapPerson {
  id: string;
  name: string;
  company_name: string | null;
  name_only: boolean;
}
export interface MapLink {
  id: string;
  kind: "intro" | "knows";
  from: string;
  to: string;
  stage: IntroStage | null;
  offered_on: string | null;
  introduced_on: string | null;
  met_on: string | null;
  thanked: "yes" | "no" | null;
  note: string | null;
  source: "user" | "ai";
  thread_id: string | null; // Gmail thread of the conversation it was found in
  created_at: string;
  status: IntroStatus | null; // null on a knows line
  /** The stage the status implies (see effectiveStage); null on a knows line. */
  effective_stage: IntroStage | null;
}
export interface MapData {
  people: MapPerson[];
  links: MapLink[];
  reading: { state: "off" | "running" | "done"; left: number };
}

/** Shows people in People. by "user": anyone but Never track. by "ai": only people hidden as 'unclassified' or 'personal' whose 'hidden' isn't in locked_fields. */
export async function showOnMap(
  c: PoolClient,
  u: string,
  personIds: string[],
  by: "user" | "ai",
): Promise<void> {
  await c.query(
    `UPDATE crm_people SET hidden=false,hidden_reason=NULL,updated_at=now()
      WHERE user_id=$1 AND id=ANY($2::uuid[]) AND archived_at IS NULL AND hidden
        AND ${by === "user" ? "hidden_reason IS DISTINCT FROM 'never_track'" : "hidden_reason IN ('unclassified','personal') AND NOT('hidden'=ANY(locked_fields))"}`,
    [u, personIds],
  );
}

/** {id}: an active person not on Never track, else CrmError 404 / 409 ("Motion doesn't track this person."). {name}: a new person with only that name. */
export async function findOrAddPerson(
  c: PoolClient,
  u: string,
  choice: z.infer<typeof personChoice>,
): Promise<string> {
  if ("id" in choice) {
    const found = (
      await c.query<{ id: string; hidden_reason: string | null }>(
        "SELECT id,hidden_reason FROM crm_people WHERE user_id=$1 AND id=$2 AND archived_at IS NULL",
        [u, choice.id],
      )
    ).rows[0];
    if (!found) throw new CrmError("Person not found.", 404);
    if (found.hidden_reason === "never_track")
      throw new CrmError("Motion doesn't track this person.", 409);
    return found.id;
  }
  const added = await resolvePersonInTransaction(
    c,
    u,
    { name: choice.name, identities: [], source: "manual" },
    { sameName: "new" },
  );
  if (added.status !== "created")
    throw new Error(
      `Adding ${JSON.stringify(choice.name)} gave ${added.status}.`,
    );
  return added.person.id;
}

/**
 * Add on the Map: an introduction (from = who introduces, to = whom) or a
 * knows line, by hand. The same line twice is one line. One still on the
 * map moves forward when it is added at a stage past the one it reads as
 * (see effectiveStage), that stage dated today when it has no day;
 * otherwise it is left as it is. One taken off comes back with what was
 * given now. Either way the answer is the line, so the screen can show it.
 */
export async function addLink(input: unknown): Promise<{ link_id: string }> {
  const v = linkCreate.parse(input);
  return withCrmTransaction(async (c, u) => {
    let from = await findOrAddPerson(c, u, v.from);
    let to = await findOrAddPerson(c, u, v.to);
    if (from === to) throw new CrmError("Pick two different people.", 400);
    // A knows line has no direction: smaller id first.
    if (v.kind === "knows" && to < from) [from, to] = [to, from];
    const stage = v.kind === "intro" ? (v.stage ?? "offered") : null;
    const today = dayInNewYork();
    const values = [
      stage,
      stage === "offered" || stage === "asked" || stage === "asking"
        ? today
        : null,
      stage === "introduced" ? today : null,
      stage === "met" ? today : null,
      v.note || null,
    ];
    const existing = (
      await c.query<{ id: string; removed_at: Date | null }>(
        "SELECT id,removed_at FROM crm_person_links WHERE user_id=$1 AND kind=$2 AND from_person_id=$3 AND to_person_id=$4 FOR UPDATE",
        [u, v.kind, from, to],
      )
    ).rows[0];
    if (existing && !existing.removed_at) {
      const reads = stage && (await effectiveStageOf(c, u, existing.id));
      if (stage && reads && stageRank(stage) > stageRank(reads)) {
        const dated =
          stage === "met"
            ? "met_on"
            : stage === "introduced"
              ? "introduced_on"
              : "offered_on";
        // No day yet (for Met, none that has come): today.
        const none =
          stage === "met"
            ? `${dated} IS NULL OR ${dated}>$4::date`
            : `${dated} IS NULL`;
        await c.query(
          `UPDATE crm_person_links SET stage=$3,${dated}=CASE WHEN ${none} THEN $4::date ELSE ${dated} END,updated_at=now()
            WHERE user_id=$1 AND id=$2`,
          [u, existing.id, stage, today],
        );
      }
      // Someone he had hidden shows again, as on a first add: the map
      // leaves out a line with a person he hid.
      await showOnMap(c, u, [from, to], "user");
      return { link_id: existing.id };
    }
    // Adding doesn't pin the line (stage_set_at stays null), so what Motion
    // knows from email and meetings still moves it on.
    const linkId = existing
      ? (
          await c.query<{ id: string }>(
            `UPDATE crm_person_links SET stage=$3,offered_on=$4,introduced_on=$5,met_on=$6,note=$7,
                stage_set_at=NULL,thanked=NULL,thanked_on=NULL,source='user',source_conversation_id=NULL,
                removed_at=NULL,updated_at=now()
              WHERE user_id=$1 AND id=$2 RETURNING id`,
            [u, existing.id, ...values],
          )
        ).rows[0].id
      : (
          await c.query<{ id: string }>(
            `INSERT INTO crm_person_links(user_id,kind,from_person_id,to_person_id,stage,offered_on,introduced_on,met_on,note,source)
              VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'user') RETURNING id`,
            [u, v.kind, from, to, ...values],
          )
        ).rows[0].id;
    await showOnMap(c, u, [from, to], "user");
    return { link_id: linkId };
  });
}

interface LinkRow {
  id: string;
  kind: "intro" | "knows";
  from_person_id: string;
  to_person_id: string;
  stage: IntroStage | null;
  offered_on: string | null;
  introduced_on: string | null;
  met_on: string | null;
  thanked: "yes" | "no" | null;
  thanked_on: string | null;
  note: string | null;
  source: "user" | "ai";
  thread_id: string | null;
  created_at: Date;
  met_at: Date | null;
  contact_at: Date | null;
  thanks_at: Date | null;
  introducer_in_meeting: boolean;
}

/**
 * What Motion knows of each introduction, per live link `l` picked by
 * `which`:
 * - floor_at: nothing before the offer counts, nor anything Motion already
 *   knew when he last moved the stage back by hand.
 * - met_at: the first meeting with the person introduced that ended (one he
 *   accepted, not cancelled), or the first call or meeting logged with them,
 *   or, on a line he marked Met, the start of the day he gave once it has
 *   come: an email to the introducer later that day is the thank-you. Marked
 *   Met with no day and nothing else to date it: the day the line was added.
 * - contact_at: met_at, or the first real email with the person introduced.
 * - thanks_at: his first real email after met_at that was sent to the
 *   introducer: one of their addresses is on its To or Cc. An email to
 *   someone else on a thread the introducer is in doesn't count.
 * - introducer_in_meeting: the introducer was in one of those meetings.
 */
const linkFacts = (which: string) => `
SELECT l.id,l.kind,l.from_person_id,l.to_person_id,l.stage,l.offered_on,l.introduced_on,l.met_on,
       l.thanked,l.thanked_on,l.note,l.source,x.external_id AS thread_id,l.created_at,
       met.met_at,contact.contact_at,thanks.thanks_at,
       coalesce(meeting.introducer_in_meeting,false) AS introducer_in_meeting
  FROM crm_person_links l
  LEFT JOIN crm_conversations x ON x.user_id=l.user_id AND x.id=l.source_conversation_id
  CROSS JOIN LATERAL (
    SELECT greatest(coalesce((l.offered_on::timestamp) AT TIME ZONE 'America/New_York','-infinity'::timestamptz),
                    coalesce(l.stage_set_at,'-infinity'::timestamptz)) AS floor_at
  ) floor
  CROSS JOIN LATERAL (
    SELECT min(m.ends_at) AS ends_at,
           bool_or(EXISTS(SELECT 1 FROM crm_meeting_people ip
                           WHERE ip.user_id=m.user_id AND ip.meeting_id=m.id AND ip.person_id=l.from_person_id)) AS introducer_in_meeting
      FROM crm_meetings m
      JOIN crm_meeting_people mp ON mp.user_id=m.user_id AND mp.meeting_id=m.id
     WHERE l.kind='intro' AND m.user_id=l.user_id AND mp.person_id=l.to_person_id
       AND m.eligible AND m.status<>'cancelled' AND m.ends_at<=now() AND m.ends_at>=floor.floor_at
  ) meeting
  CROSS JOIN LATERAL (
    SELECT min(a.occurred_at) AS occurred_at
      FROM crm_activities a
      JOIN crm_activity_people ap ON ap.user_id=a.user_id AND ap.activity_id=a.id
     WHERE l.kind='intro' AND a.user_id=l.user_id AND ap.person_id=l.to_person_id
       AND a.kind IN ('meeting','call','fireflies') AND a.occurred_at<=now() AND a.occurred_at>=floor.floor_at
  ) activity
  CROSS JOIN LATERAL (
    SELECT CASE WHEN l.stage='met' THEN (l.met_on::timestamp) AT TIME ZONE 'America/New_York' END AS day_at
  ) marked
  CROSS JOIN LATERAL (
    SELECT coalesce(
             least(meeting.ends_at,activity.occurred_at,CASE WHEN marked.day_at<=now() THEN marked.day_at END),
             CASE WHEN l.stage='met' AND l.met_on IS NULL
                  THEN ((l.created_at AT TIME ZONE 'America/New_York')::date::timestamp) AT TIME ZONE 'America/New_York'
             END) AS met_at
  ) met
  CROSS JOIN LATERAL (
    SELECT least(met.met_at,
                 (SELECT min(msg.sent_at)
                    FROM crm_messages msg
                    JOIN crm_conversation_people cp ON cp.user_id=msg.user_id AND cp.conversation_id=msg.conversation_id
                   WHERE l.kind='intro' AND msg.user_id=l.user_id AND cp.person_id=l.to_person_id
                     AND msg.message_kind='human' AND msg.sent_at>=floor.floor_at)) AS contact_at
  ) contact
  CROSS JOIN LATERAL (
    SELECT min(msg.sent_at) AS thanks_at
      FROM crm_messages msg
      JOIN crm_conversation_people cp ON cp.user_id=msg.user_id AND cp.conversation_id=msg.conversation_id
      JOIN crm_person_identities i ON i.user_id=cp.user_id AND i.person_id=cp.person_id
                                  AND i.kind='email' AND i.value=ANY(msg.to_values)
     WHERE l.kind='intro' AND msg.user_id=l.user_id AND cp.person_id=l.from_person_id
       AND msg.direction='out' AND msg.message_kind='human' AND msg.sent_at>met.met_at
  ) thanks
 WHERE l.user_id=$1 AND l.removed_at IS NULL AND ${which}
 ORDER BY l.created_at,l.id`;

/** A person a line may show: still in the CRM, not on Never track and not
 * hidden by him. Someone hidden as personal or not sorted yet shows: the map
 * itself puts those in People. The line is kept either way, so it comes back
 * when he tracks or shows the person again. */
const shownOnMap = (column: string) =>
  `EXISTS(SELECT 1 FROM crm_people p WHERE p.user_id=l.user_id AND p.id=l.${column} AND p.archived_at IS NULL
           AND p.hidden_reason IS DISTINCT FROM 'never_track' AND p.hidden_reason IS DISTINCT FROM 'user'
           AND NOT (p.hidden AND 'hidden'=ANY(p.locked_fields)))`;
/** Each live line whose two people may both show. */
const MAP_LINKS = linkFacts(
  `${shownOnMap("from_person_id")} AND ${shownOnMap("to_person_id")}`,
);
/** One live line, whoever its people are. */
const ONE_LINK = linkFacts("l.id=$2");

const iso = (at: Date | null) => (at ? at.toISOString() : null);

/** An introduction's status as the map shows it, from what Motion knows. */
function statusOf(r: LinkRow & { stage: IntroStage }): IntroStatus {
  return introStatus({
    stage: r.stage,
    offeredOn: r.offered_on,
    introducedOn: r.introduced_on,
    // A Met day that hasn't come isn't the day they met.
    metOn: r.met_on && r.met_on <= dayInNewYork() ? r.met_on : null,
    thanked: r.thanked,
    thankedOn: r.thanked_on,
    metAt: iso(r.met_at),
    contactAt: iso(r.contact_at),
    thanksAt: iso(r.thanks_at),
    introducerInMeeting: r.introducer_in_meeting,
  });
}

/** The stage a live introduction reads as now, worked out as the map works
 * it out, so a change by hand is judged here and not by what a browser says. */
async function effectiveStageOf(
  c: PoolClient,
  u: string,
  id: string,
): Promise<IntroStage | null> {
  const r = (await c.query<LinkRow>(ONE_LINK, [u, id])).rows[0];
  return r?.kind === "intro" && r.stage
    ? effectiveStage(r.stage, statusOf({ ...r, stage: r.stage }))
    : null;
}

/** The Map: every line on it, and the people those lines touch. */
export async function mapData(): Promise<MapData> {
  return withCrmRead(async (c, u) => {
    const rows = (await c.query<LinkRow>(MAP_LINKS, [u])).rows;
    const links: MapLink[] = rows.map((r) => {
      const status =
        r.kind === "intro" && r.stage
          ? statusOf({ ...r, stage: r.stage })
          : null;
      return {
        id: r.id,
        kind: r.kind,
        from: r.from_person_id,
        to: r.to_person_id,
        stage: r.stage,
        offered_on: r.offered_on,
        introduced_on: r.introduced_on,
        met_on: r.met_on,
        thanked: r.thanked,
        note: r.note,
        source: r.source,
        thread_id: r.thread_id,
        created_at: r.created_at.toISOString(),
        status,
        effective_stage: status && r.stage ? effectiveStage(r.stage, status) : null,
      };
    });
    const ids = [...new Set(links.flatMap((l) => [l.from, l.to]))];
    const people = ids.length
      ? (
          await c.query<MapPerson>(
            `SELECT p.id,p.name,
                    (SELECT name FROM crm_companies co WHERE co.user_id=p.user_id AND co.id=p.company_id) AS company_name,
                    NOT EXISTS(SELECT 1 FROM crm_person_identities i WHERE i.user_id=p.user_id AND i.person_id=p.id) AS name_only
               FROM crm_people p WHERE p.user_id=$1 AND p.id=ANY($2::uuid[]) ORDER BY p.name,p.id`,
            [u, ids],
          )
        ).rows
      : [];
    // Off until he presses Start, then how many reads are left.
    return { people, links, reading: await readingState(c, u) };
  });
}

const day = z.string().refine(isDay, "Use a day like 2026-11-19.");
const linkEdit = z.strictObject({
  stage: z.enum(INTRO_STAGES).optional(),
  offered_on: day.nullable().optional(),
  introduced_on: day.nullable().optional(),
  met_on: day.nullable().optional(),
  thanked: z.enum(["yes", "no"]).nullable().optional(),
  note: z.string().trim().max(140).nullable().optional(),
});

/**
 * Change a line by hand. Only moving the stage back pins it: what Motion
 * already knew then stops counting until something later happens. "Back" is
 * judged against the stage the line reads as (see effectiveStage), which is
 * worked out here. A stage moved forward, a date or a thanked mark sets
 * nothing aside.
 */
export async function editLink(
  id: string,
  input: unknown,
): Promise<{ ok: true }> {
  z.uuid().parse(id);
  const v = linkEdit.parse(input);
  if (!Object.values(v).some((x) => x !== undefined))
    throw new CrmError("Give something to change.", 400);
  return withCrmTransaction(async (c, u) => {
    const row = (
      await c.query<{
        kind: "intro" | "knows";
        stage: IntroStage | null;
        introduced_on: string | null;
        met_on: string | null;
      }>(
        "SELECT kind,stage,introduced_on,met_on FROM crm_person_links WHERE user_id=$1 AND id=$2 AND removed_at IS NULL FOR UPDATE",
        [u, id],
      )
    ).rows[0];
    if (!row) throw new CrmError("That line isn't on the map.", 404);
    const intro = row.kind === "intro";
    const dated =
      v.stage !== undefined ||
      v.offered_on !== undefined ||
      v.introduced_on !== undefined ||
      v.met_on !== undefined;
    if (!intro && (dated || v.thanked !== undefined))
      throw new CrmError("A knows line has no stage or dates.", 400);
    if (intro && v.note !== undefined)
      throw new CrmError("An introduction has no note.", 400);
    const today = dayInNewYork();
    const effective = dated ? await effectiveStageOf(c, u, id) : null;
    // Each column once: what he gave wins over what a stage change implies.
    const changes = new Map<string, unknown>();
    let pin = false;
    if (v.stage !== undefined && effective) {
      changes.set("stage", v.stage);
      if (stageRank(v.stage) < stageRank(effective)) {
        // Moved back: it holds against what Motion knew, and the days of the
        // stages he took back go with them. So does a thank-you he marked by
        // hand, which belonged to the Met he took back; one given with this
        // change is set below and wins.
        pin = true;
        if (stageRank(v.stage) < stageRank("met")) {
          changes.set("met_on", null);
          changes.set("thanked", null);
          changes.set("thanked_on", null);
        }
        if (stageRank(v.stage) < stageRank("introduced"))
          changes.set("introduced_on", null);
      }
      // A stage the line doesn't read as yet is dated today when it has no
      // day (for Met, none that has come). One it already reads as keeps
      // its days as they are.
      if (v.stage !== effective) {
        if (v.stage === "met" && !(row.met_on && row.met_on <= today))
          changes.set("met_on", today);
        if (v.stage === "introduced" && !row.introduced_on)
          changes.set("introduced_on", today);
      }
    }
    if (v.offered_on !== undefined) changes.set("offered_on", v.offered_on);
    if (v.introduced_on !== undefined)
      changes.set("introduced_on", v.introduced_on);
    if (v.met_on !== undefined) changes.set("met_on", v.met_on);
    // A Met day given on a line that reads as Met from a meeting Motion
    // found: the line is his now, so the day he gave counts.
    if (v.met_on && v.stage === undefined && effective === "met")
      changes.set("stage", "met");
    if (v.thanked !== undefined) {
      changes.set("thanked", v.thanked);
      changes.set("thanked_on", v.thanked === "yes" ? today : null);
    }
    if (v.note !== undefined) changes.set("note", v.note || null);
    const args: unknown[] = [u, id];
    const sets = [...changes].map(([column, value]) => {
      args.push(value);
      return `${column}=$${args.length}`;
    });
    if (pin) sets.push("stage_set_at=now()");
    await c.query(
      `UPDATE crm_person_links SET ${sets.join(",")},updated_at=now() WHERE user_id=$1 AND id=$2`,
      args,
    );
    return { ok: true };
  });
}

const linkRemove = z.union([
  z.strictObject({ ids: z.array(z.uuid()).min(1).max(200) }),
  z.strictObject({ person_id: z.uuid() }),
]);

/** Take lines off the map: the ones named, or every one touching a person. Undo brings them back. */
export async function removeLinks(
  input: unknown,
): Promise<{ undo_id: string; removed: number }> {
  const v = linkRemove.parse(input);
  return withCrmTransaction(async (c, u) => {
    const ids = (
      "ids" in v
        ? await c.query<{ id: string }>(
            "UPDATE crm_person_links SET removed_at=now(),updated_at=now() WHERE user_id=$1 AND id=ANY($2::uuid[]) AND removed_at IS NULL RETURNING id",
            [u, v.ids],
          )
        : await c.query<{ id: string }>(
            "UPDATE crm_person_links SET removed_at=now(),updated_at=now() WHERE user_id=$1 AND removed_at IS NULL AND (from_person_id=$2 OR to_person_id=$2) RETURNING id",
            [u, v.person_id],
          )
    ).rows.map((r) => r.id);
    const undoId = randomUUID();
    await c.query(
      "INSERT INTO crm_action_receipts(user_id,action_key,action,result) VALUES($1,$2,'map_remove_undo',$3)",
      [u, undoId, JSON.stringify({ ids })],
    );
    return { undo_id: undoId, removed: ids.length };
  });
}

/** Bring back what removeLinks took off. Twice is safe. */
export async function undoRemoveLinks(
  undoId: string,
): Promise<{ ok: true; replayed?: true }> {
  z.uuid().parse(undoId);
  return withCrmTransaction(async (c, u) => {
    const saved = (
      await c.query<{ result: { ids: string[]; undone?: boolean } }>(
        "SELECT result FROM crm_action_receipts WHERE user_id=$1 AND action_key=$2 AND action='map_remove_undo' FOR UPDATE",
        [u, undoId],
      )
    ).rows[0];
    if (!saved) throw new CrmError("Undo not found.", 404);
    if (saved.result.undone) return { ok: true, replayed: true };
    await c.query(
      "UPDATE crm_person_links SET removed_at=NULL,updated_at=now() WHERE user_id=$1 AND id=ANY($2::uuid[])",
      [u, saved.result.ids],
    );
    await c.query(
      `UPDATE crm_action_receipts SET result=result||'{"undone":true}'::jsonb,updated_at=now() WHERE user_id=$1 AND action_key=$2`,
      [u, undoId],
    );
    return { ok: true };
  });
}

interface MergeLink {
  id: string;
  kind: "intro" | "knows";
  from_person_id: string;
  to_person_id: string;
  stage: IntroStage | null;
  offered_on: string | null;
  introduced_on: string | null;
  met_on: string | null;
  stage_set_at: Date | null;
  thanked: "yes" | "no" | null;
  thanked_on: string | null;
  note: string | null;
  source: "user" | "ai";
  source_conversation_id: string | null;
  removed_at: Date | null;
  found_names: string[];
}
const MERGE_LINK_COLUMNS =
  "id,kind,from_person_id,to_person_id,stage,offered_on,introduced_on,met_on,stage_set_at,thanked,thanked_on,note,source,source_conversation_id,removed_at,found_names";

/** Whether one of two lines carries a stage he set back by hand that the other doesn't (or set later). */
function pinDecides(moved: MergeLink, there: MergeLink): boolean {
  return (
    (moved.stage_set_at?.getTime() ?? null) !==
    (there.stage_set_at?.getTime() ?? null)
  );
}

/** Of two lines that become one: a stage he set back by hand (the later), else the further stage, else the one already there. */
function collapseWinner(moved: MergeLink, there: MergeLink): MergeLink {
  const a = moved.stage_set_at?.getTime() ?? null;
  const b = there.stage_set_at?.getTime() ?? null;
  if (a !== b) {
    if (a === null) return there;
    if (b === null) return moved;
    return a > b ? moved : there;
  }
  const rank = (l: MergeLink) => (l.stage ? stageRank(l.stage) : -1);
  if (rank(moved) !== rank(there))
    return rank(moved) > rank(there) ? moved : there;
  return there;
}

/**
 * Merging two people: every line touching removeId, on the map or taken off,
 * moves to keepId. One that would join keepId to themselves goes; one that
 * becomes the same line as another collapses into it. In a collapse:
 * - One of the two was taken off the map: the live one stands as it is, and
 *   takes only the names the other was found under. What he removed never
 *   brings a stage or a date back.
 * - Otherwise collapseWinner picks the line kept. It takes the earlier of
 *   each date, unless it won by a stage he set back: then its own dates
 *   stand, and the other fills in only a day it lacks for a stage it has
 *   reached (never one he took back).
 */
export async function mergePersonLinks(
  c: PoolClient,
  u: string,
  keepId: string,
  removeId: string,
): Promise<void> {
  const moving = (
    await c.query<MergeLink>(
      `SELECT ${MERGE_LINK_COLUMNS} FROM crm_person_links
        WHERE user_id=$1 AND (from_person_id=$2 OR to_person_id=$2) ORDER BY id FOR UPDATE`,
      [u, removeId],
    )
  ).rows;
  for (const link of moving) {
    let from = link.from_person_id === removeId ? keepId : link.from_person_id;
    let to = link.to_person_id === removeId ? keepId : link.to_person_id;
    if (from === to) {
      await c.query("DELETE FROM crm_person_links WHERE user_id=$1 AND id=$2", [
        u,
        link.id,
      ]);
      continue;
    }
    // A knows line has no direction: smaller id first.
    if (link.kind === "knows" && to < from) [from, to] = [to, from];
    const there = (
      await c.query<MergeLink>(
        `SELECT ${MERGE_LINK_COLUMNS} FROM crm_person_links
          WHERE user_id=$1 AND kind=$2 AND from_person_id=$3 AND to_person_id=$4 FOR UPDATE`,
        [u, link.kind, from, to],
      )
    ).rows[0];
    if (!there) {
      await c.query(
        "UPDATE crm_person_links SET from_person_id=$3,to_person_id=$4,updated_at=now() WHERE user_id=$1 AND id=$2",
        [u, link.id, from, to],
      );
      continue;
    }
    const oneRemoved = !link.removed_at !== !there.removed_at;
    const winner = oneRemoved
      ? link.removed_at
        ? there
        : link
      : collapseWinner(link, there);
    const loser = winner === link ? there : link;
    // The loser goes first: it holds the ends the winner is moving to.
    await c.query("DELETE FROM crm_person_links WHERE user_id=$1 AND id=$2", [
      u,
      loser.id,
    ]);
    const foundNames = `found_names=ARRAY(SELECT DISTINCT n FROM unnest(found_names||$5::text[]) AS n ORDER BY n)`;
    if (oneRemoved) {
      await c.query(
        `UPDATE crm_person_links SET from_person_id=$3,to_person_id=$4,${foundNames},updated_at=now()
          WHERE user_id=$1 AND id=$2`,
        [u, winner.id, from, to, loser.found_names],
      );
      continue;
    }
    const pinned = pinDecides(link, there);
    const reached = (stage: IntroStage) =>
      !!winner.stage && stageRank(winner.stage) >= stageRank(stage);
    const date = (
      column: "offered_on" | "introduced_on" | "met_on",
      stage: IntroStage,
    ) => {
      const [mine, theirs] = [winner[column], loser[column]];
      if (pinned) return mine ?? (reached(stage) ? theirs : null);
      return mine && theirs ? (mine < theirs ? mine : theirs) : (mine ?? theirs);
    };
    await c.query(
      `UPDATE crm_person_links SET from_person_id=$3,to_person_id=$4,${foundNames},
          offered_on=$6::date,introduced_on=$7::date,met_on=$14::date,
          thanked=CASE WHEN thanked IS NULL THEN $8 ELSE thanked END,
          thanked_on=CASE WHEN thanked IS NULL THEN $9::date ELSE thanked_on END,
          note=coalesce(note,$10),source_conversation_id=coalesce(source_conversation_id,$11::uuid),
          source=CASE WHEN $12='user' THEN 'user' ELSE source END,
          removed_at=CASE WHEN $13 THEN removed_at END,
          updated_at=now()
        WHERE user_id=$1 AND id=$2`,
      [
        u,
        winner.id,
        from,
        to,
        loser.found_names,
        date("offered_on", "asked"),
        date("introduced_on", "introduced"),
        loser.thanked,
        loser.thanked_on,
        loser.note,
        loser.source_conversation_id,
        loser.source,
        loser.removed_at !== null,
        date("met_on", "met"),
      ],
    );
  }
}
