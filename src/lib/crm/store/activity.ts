import { z } from "zod";
import { withCrmRead, withCrmTransaction } from "./transaction";
import { CrmError } from "../types";
import { recordKind, type RecordKind } from "./records";
import { FOR_GOOD_SQL } from "../followups";
export interface TimelineItem {
  id: string;
  kind: string;
  at: string;
  title: string;
  body: string | null;
  external_id: string | null;
  conversation_id: string | null;
  deal_id: string | null;
  people: Array<{ id: string; name: string }>;
  /** An email of a conversation closed for good (D36): no reminders will come
   * of it until he asks for them again. Never set on anything else. */
  no_reminders: boolean;
}
export async function timeline(
  input: {
    kind?: RecordKind;
    id?: string;
    channel?: string;
    period?: string;
    cursor?: string;
    limit?: number;
  } = {},
) {
  if (input.kind) recordKind.parse(input.kind);
  if (input.id) z.uuid().parse(input.id);
  if (!!input.kind !== !!input.id)
    throw new CrmError("A timeline scope needs a record type and ID.");
  const period = z
    .enum(["history", "upcoming"])
    .default("history")
    .parse(input.period);
  const channel = z
    .enum([
      "email",
      "linkedin",
      "text",
      "meeting",
      "note",
      "call",
      "other",
      "fireflies",
      "stage",
    ])
    .optional()
    .parse(input.channel);
  const cursor = input.cursor
    ? z
        .strictObject({ at: z.iso.datetime(), id: z.string().max(120) })
        .parse(JSON.parse(Buffer.from(input.cursor, "base64url").toString()))
    : null;
  return withCrmRead(async (c, u) => {
    const peopleScope =
      input.kind === "people"
        ? "p.id=$2"
        : input.kind === "companies"
          ? "p.company_id=$2"
          : "EXISTS(SELECT 1 FROM crm_deal_people dp WHERE dp.user_id=p.user_id AND dp.person_id=p.id AND dp.deal_id=$2)";
    const relevant = `SELECT p.id FROM crm_people p WHERE p.user_id=$1 AND p.archived_at IS NULL AND ${peopleScope}`;
    const scoped = (join: string) =>
      !input.id
        ? "true"
        : `EXISTS(SELECT 1 FROM ${join} j WHERE j.user_id=x.user_id AND j.${join === "crm_conversation_people" ? "conversation_id" : join === "crm_meeting_people" ? "meeting_id" : "activity_id"}=x.id AND j.person_id IN (${relevant}))`;
    const conversationWhere =
      input.kind === "deals"
        ? "x.deal_id=$2"
        : scoped("crm_conversation_people");
    const activityWhere =
      input.kind === "deals"
        ? "x.deal_id=$2"
        : input.kind === "companies"
          ? `(x.company_id=$2 OR ${scoped("crm_activity_people")})`
          : scoped("crm_activity_people");
    // A shared person does not pull other deals' messages or meetings onto a deal.
    const meetingWhere =
      input.kind === "deals" ? "x.deal_id=$2" : scoped("crm_meeting_people");
    const people = (join: string, col: string) =>
      `COALESCE((SELECT jsonb_agg(jsonb_build_object('id',p.id,'name',p.name)) FROM ${join} j JOIN crm_people p ON p.user_id=j.user_id AND p.id=j.person_id WHERE j.user_id=x.user_id AND j.${col}=x.id AND p.archived_at IS NULL),'[]'::jsonb)`;
    // A stage by its name in Settings, or its code once Settings no longer
    // has it.
    const stageName = (key: string) =>
      `COALESCE((SELECT st->>'label' FROM crm_settings s,jsonb_array_elements(s.stages) st WHERE s.user_id=e.user_id AND st->>'key'=${key} LIMIT 1),${key})`;
    // Hand moves saved before they went without a reason say "Moved by you"
    // as their reason too; it's said once.
    const moved = `CASE WHEN e.changed_by='ai' THEN 'Moved by AI' ELSE 'Moved by you' END||COALESCE(': '||NULLIF(e.reason,'Moved by you'),'')`;
    const sql = `WITH entries AS (
   SELECT 'message:'||m.id::text AS id,m.channel AS kind,m.sent_at AS at,m.subject AS title,COALESCE(m.body_text,x.ai_summary) AS body,m.external_id,x.id AS conversation_id,x.deal_id,${people("crm_conversation_people", "conversation_id")} AS people,COALESCE(x.closed_at IS NOT NULL AND x.closed_reason IN (${FOR_GOOD_SQL}),false) AS no_reminders FROM crm_messages m JOIN crm_conversations x ON x.user_id=m.user_id AND x.id=m.conversation_id WHERE m.user_id=$1 AND NOT x.hidden AND x.archived_at IS NULL AND m.source_available AND m.excluded_reason IS NULL AND ${conversationWhere}
   UNION ALL SELECT 'meeting:'||x.id::text,'meeting',x.starts_at,x.title,CASE WHEN x.status='cancelled' THEN 'Cancelled' ELSE x.prep_summary END,x.google_event_id,NULL::uuid,x.deal_id,${people("crm_meeting_people", "meeting_id")},false FROM crm_meetings x WHERE x.user_id=$1 AND ${period === "upcoming" ? "x.eligible AND x.status<>'cancelled' AND" : ""} EXISTS(SELECT 1 FROM crm_meeting_people mp JOIN crm_people p ON p.user_id=mp.user_id AND p.id=mp.person_id WHERE mp.user_id=x.user_id AND mp.meeting_id=x.id AND NOT p.hidden AND p.archived_at IS NULL) AND ${meetingWhere}
   UNION ALL SELECT 'activity:'||x.id::text,x.kind,x.occurred_at,x.kind,x.body,x.external_id,NULL::uuid,x.deal_id,${people("crm_activity_people", "activity_id")},false FROM crm_activities x WHERE x.user_id=$1 AND ${activityWhere}
   UNION ALL SELECT 'stage:'||e.id::text,'stage',e.created_at,d.name,${stageName("e.from_stage")}||' → '||${stageName("e.to_stage")}||' · '||${moved},NULL::text,e.conversation_id,e.deal_id,COALESCE((SELECT jsonb_agg(jsonb_build_object('id',p.id,'name',p.name)) FROM crm_deal_people dp JOIN crm_people p ON p.user_id=dp.user_id AND p.id=dp.person_id WHERE dp.user_id=e.user_id AND dp.deal_id=e.deal_id AND p.archived_at IS NULL),'[]'::jsonb),false FROM crm_deal_stage_events e JOIN crm_deals d ON d.user_id=e.user_id AND d.id=e.deal_id WHERE e.user_id=$1 AND d.archived_at IS NULL AND ${!input.id ? "true" : input.kind === "deals" ? "e.deal_id=$2" : input.kind === "companies" ? "d.company_id=$2" : "EXISTS(SELECT 1 FROM crm_deal_people dp WHERE dp.user_id=e.user_id AND dp.deal_id=e.deal_id AND dp.person_id=$2)"}
  ),filtered AS (SELECT * FROM entries WHERE ($3::text IS NULL OR kind=$3) AND ${period === "upcoming" ? "id LIKE 'meeting:%' AND at>now()" : "at<=now()"})`;
    const args: unknown[] = [u, input.id ?? null, channel ?? null];
    // $2 is used only for scoped requests, so declare its type in the universal filter.
    const typed = sql.replace(
      "m.user_id=$1 AND NOT x.hidden AND x.archived_at IS NULL AND m.source_available",
      "m.user_id=$1 AND ($2::uuid IS NULL OR true) AND NOT x.hidden AND x.archived_at IS NULL AND m.source_available",
    );
    const total = Number(
      (await c.query(typed + " SELECT count(*) FROM filtered", args)).rows[0]
        .count,
    );
    args.push(
      cursor?.at ?? null,
      cursor?.id ?? null,
      Math.min(200, input.limit ?? 50) + 1,
    );
    // Filter before counting/paginating: future recurring meetings must not
    // consume the first history page. Upcoming meetings run nearest-first.
    const direction = period === "upcoming" ? "ASC" : "DESC";
    const comparison = period === "upcoming" ? ">" : "<";
    const rows = (
      await c.query<TimelineItem>(
        typed +
          ` SELECT * FROM filtered WHERE ($4::timestamptz IS NULL OR (at,id)${comparison}($4::timestamptz,$5::text)) ORDER BY at ${direction},id ${direction} LIMIT $6`,
        args,
      )
    ).rows;
    const limit = Math.min(200, input.limit ?? 50),
      items = rows.slice(0, limit),
      last = items.at(-1);
    return {
      items,
      total,
      nextCursor:
        rows.length > limit && last
          ? Buffer.from(
              JSON.stringify({
                at: new Date(last.at).toISOString(),
                id: last.id,
              }),
            ).toString("base64url")
          : null,
    };
  });
}
export const activitySchema = z.strictObject({
  kind: z.enum(["note", "call", "meeting", "text", "other", "fireflies"]),
  occurred_at: z.iso.datetime().optional(),
  body_text: z.string().trim().min(1).max(30000),
  person_ids: z.array(z.uuid()).max(100),
  company_id: z.uuid().nullable().optional(),
  deal_id: z.uuid().nullable().optional(),
  external_id: z.string().max(300).optional(),
  source: z.enum(["manual", "fireflies"]).optional(),
});
export async function logActivity(input: unknown) {
  const v = activitySchema.parse(input);
  return withCrmTransaction(async (c, u) => {
    if (!v.person_ids.length && !v.deal_id && !v.company_id)
      throw new CrmError("Choose a person or deal for this activity.");
    if (v.kind === "fireflies" && (!v.external_id || v.source !== "fireflies"))
      throw new CrmError("Fireflies notes need their source ID.");
    const row = (
      await c.query(
        "INSERT INTO crm_activities(user_id,kind,occurred_at,body,deal_id,external_id,source,company_id) VALUES($1,$2,COALESCE($3::timestamptz,now()),$4,$5,$6,$7,$8) ON CONFLICT(user_id,source,external_id) DO UPDATE SET body=EXCLUDED.body RETURNING *",
        [
          u,
          v.kind,
          v.occurred_at ?? null,
          v.body_text,
          v.deal_id ?? null,
          v.external_id ?? null,
          v.source ?? "manual",
          v.company_id ?? null,
        ],
      )
    ).rows[0];
    await c.query(
      "INSERT INTO crm_activity_people(user_id,activity_id,person_id) SELECT $1,$2,id FROM unnest($3::uuid[]) id ON CONFLICT DO NOTHING",
      [u, row.id, v.person_ids],
    );
    return row;
  });
}
/** Who has this address, deleted or not: a deleted person's card offers to
 * bring them back. */
export async function identifyEmail(email: string) {
  return withCrmRead(
    async (c, u) =>
      (
        await c.query(
          "SELECT p.id,p.name,p.company_id,p.archived_at FROM crm_people p JOIN crm_person_identities i ON i.user_id=p.user_id AND i.person_id=p.id WHERE p.user_id=$1 AND i.kind='email' AND i.value=$2",
          [u, email],
        )
      ).rows[0] ?? null,
  );
}
