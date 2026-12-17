import { z } from "zod";
import type { PoolClient } from "pg";
import { withCrmRead, withCrmTransaction } from "./transaction";
import { settings } from "./settings";
import {
  INVOICE_COLUMNS,
  WORK_COLUMNS,
  toInvoice,
  toWork,
  type InvoiceRow,
  type WorkRow,
} from "./billing";
import { summarizeBilling } from "../billing/summary";
import { keepPitches } from "./pitches";
import { dayInNewYork } from "../dates";
import { GROUP_SIZE } from "../email-people";
import { CrmError, type BoardBilling, type Deal, type Stage } from "../types";
/** A deal `d` that still collects email, given its owner's settings `s`: one
 * in an open stage, or an ongoing one in a won stage. */
export const COLLECTS_EMAIL =
  "EXISTS(SELECT 1 FROM jsonb_array_elements(s.stages) st WHERE st->>'key'=d.stage AND (st->>'kind'='open' OR (st->>'kind'='won' AND d.pricing='ongoing')))";
/** Whether `person` was taken off `deal` by hand, for `owner` (each SQL).
 * Only a hand puts them back on it, and until then it isn't their email's
 * deal, not even as their company's. */
export const takenOff = (owner: string, deal: string, person: string) =>
  `EXISTS(SELECT 1 FROM crm_deal_removed_people r WHERE r.user_id=${owner} AND r.deal_id=${deal} AND r.person_id=${person})`;
/** How many people Motion keeps for conversation or meeting `id`, for
 * `owner` (each SQL): what makes it a group (D39). */
export const peopleOn = (
  on: "conversation" | "meeting",
  owner: string,
  id: string,
) =>
  `(SELECT count(*) FROM crm_${on}_people g WHERE g.user_id=${owner} AND g.${on}_id=${id})`;
/** Conversation or meeting `id`, for `owner`, isn't a group: Motion keeps
 * at most GROUP_SIZE people for it (each SQL). A group's people join no
 * deal on their own, though the email or meeting itself can go on one
 * (D39). */
export const notGroup = (
  on: "conversation" | "meeting",
  owner: string,
  id: string,
) => `${peopleOn(on, owner, id)}<=${GROUP_SIZE}`;
/** The people of conversation $2 join deal $3 as 'involved', for owner $1:
 * all but those taken off it by hand, and none from a group email (D39). */
export const JOIN_DEAL_PEOPLE = `INSERT INTO crm_deal_people(user_id,deal_id,person_id,role) SELECT cp.user_id,$3,cp.person_id,'involved' FROM crm_conversation_people cp WHERE cp.user_id=$1 AND cp.conversation_id=$2 AND NOT ${takenOff("cp.user_id", "$3::uuid", "cp.person_id")} AND ${notGroup("conversation", "$1", "$2")} ON CONFLICT DO NOTHING`;
/** Someone on conversation or meeting `id`, for `owner`, is on a deal other
 * than `deal` that isn't deleted, whatever its stage (each SQL). "On a deal"
 * is being in its people: someone taken off it by hand isn't. Such an email
 * or meeting is that deal's as much as this one's, so a new deal leaves it
 * where it is (D39). */
const onAnotherDeal = (
  on: "conversation" | "meeting",
  owner: string,
  id: string,
  deal: string,
) =>
  `EXISTS(SELECT 1 FROM crm_${on}_people op JOIN crm_deal_people dp ON dp.user_id=op.user_id AND dp.person_id=op.person_id JOIN crm_deals o ON o.user_id=dp.user_id AND o.id=dp.deal_id WHERE op.user_id=${owner} AND op.${on}_id=${id} AND o.id<>${deal} AND o.archived_at IS NULL)`;
/** Who a deal `r` is for, as columns for a list or the board: its company's
 * name, and for a deal with no company, the first three people it is with. */
export const dealWho = (r: string) =>
  `(SELECT name FROM crm_companies c WHERE c.user_id=${r}.user_id AND c.id=${r}.company_id) AS company_name,CASE WHEN ${r}.company_id IS NULL THEN (SELECT jsonb_agg(jsonb_build_object('id',x.id,'name',x.name) ORDER BY lower(x.name),x.id) FROM (SELECT p.id,p.name FROM crm_deal_people dp JOIN crm_people p ON p.user_id=dp.user_id AND p.id=dp.person_id WHERE dp.user_id=${r}.user_id AND dp.deal_id=${r}.id AND p.archived_at IS NULL ORDER BY lower(p.name),p.id LIMIT 3) x) END AS people`;
export async function dealCandidates(
  c: PoolClient,
  u: string,
  conversationId: string,
  scope: "conversation" | "meeting" = "conversation",
) {
  const relation =
    scope === "meeting" ? "crm_meeting_people" : "crm_conversation_people";
  const column = scope === "meeting" ? "meeting_id" : "conversation_id";
  const direct = (
    await c.query<Deal>(
      `SELECT DISTINCT d.* FROM crm_deals d JOIN crm_deal_people dp ON dp.user_id=d.user_id AND dp.deal_id=d.id JOIN ${relation} cp ON cp.user_id=dp.user_id AND cp.person_id=dp.person_id JOIN crm_settings s ON s.user_id=d.user_id WHERE d.user_id=$1 AND cp.${column}=$2 AND d.archived_at IS NULL AND ${COLLECTS_EMAIL}`,
      [u, conversationId],
    )
  ).rows;
  if (direct.length) return direct;
  return (
    await c.query<Deal>(
      `SELECT DISTINCT d.* FROM crm_deals d JOIN crm_people p ON p.user_id=d.user_id AND p.company_id=d.company_id JOIN ${relation} cp ON cp.user_id=p.user_id AND cp.person_id=p.id JOIN crm_settings s ON s.user_id=d.user_id WHERE d.user_id=$1 AND cp.${column}=$2 AND d.archived_at IS NULL AND ${COLLECTS_EMAIL} AND NOT ${takenOff("d.user_id", "d.id", "p.id")}`,
      [u, conversationId],
    )
  ).rows;
}
/** The deals meeting `meetingId` can go on: dealCandidates', but a meeting
 * that started before a deal was made is that deal's only as its older email
 * is: someone at it is on the deal, and nobody at it is on another deal that
 * isn't deleted, at any stage (D39). */
export async function meetingCandidates(
  c: PoolClient,
  u: string,
  meetingId: string,
): Promise<Deal[]> {
  const candidates = await dealCandidates(c, u, meetingId, "meeting");
  if (!candidates.length) return candidates;
  const kept = new Set(
    (
      await c.query<{ id: string }>(
        `SELECT d.id FROM crm_deals d JOIN crm_meetings m ON m.user_id=d.user_id AND m.id=$2 WHERE d.user_id=$1 AND d.id=ANY($3::uuid[]) AND (m.starts_at>=d.created_at OR (EXISTS(SELECT 1 FROM crm_meeting_people mp JOIN crm_deal_people dp ON dp.user_id=mp.user_id AND dp.person_id=mp.person_id WHERE mp.user_id=$1 AND mp.meeting_id=$2 AND dp.deal_id=d.id) AND NOT ${onAnotherDeal("meeting", "$1", "$2", "d.id")}))`,
        [u, meetingId, candidates.map((d) => d.id)],
      )
    ).rows.map((r) => r.id),
  );
  return candidates.filter((d) => kept.has(d.id));
}
/** Conversation `x` is on no deal: on none, or on a deleted one, which keeps
 * nothing. */
const onNoDeal = (x: string) =>
  `(${x}.deal_id IS NULL OR EXISTS(SELECT 1 FROM crm_deals g WHERE g.user_id=${x}.user_id AND g.id=${x}.deal_id AND g.archived_at IS NOT NULL))`;
/** Whether a deal `d`, given its owner's settings `s`, keeps a conversation's
 * link to it: while it isn't archived, when the link was made by hand (the
 * SQL `byHand`) or the deal is in a stage that isn't open. */
const keepsLink = (byHand: string) =>
  `d.archived_at IS NULL AND (${byHand} OR EXISTS(SELECT 1 FROM jsonb_array_elements(s.stages) st WHERE st->>'key'=d.stage AND st->>'kind'<>'open'))`;
export async function linkConversationDeal(
  c: PoolClient,
  u: string,
  conversationId: string,
): Promise<string | null> {
  const current = (
    await c.query<{
      deal_id: string | null;
      deal_link_source: string | null;
      pitch: string | null;
    }>(
      "SELECT deal_id,deal_link_source,pitch FROM crm_conversations WHERE user_id=$1 AND id=$2 FOR UPDATE",
      [u, conversationId],
    )
  ).rows[0];
  if (!current) throw new CrmError("Conversation not found.", 404);
  // A filtered cold pitch is hidden, but this runs at every ingest and after
  // every answer whatever is hidden: it must not put the pitch, and its
  // sender with it, on a deal.
  if (current.pitch === "filtered") return current.deal_id;
  // Keep your links and established closed-deal history. Open rule links are
  // still re-evaluated when another opportunity makes the conversation
  // ambiguous. A deleted deal keeps nothing, not even a link you made.
  const preserved =
    current.deal_id &&
    !!(
      await c.query(
        `SELECT 1 FROM crm_deals d JOIN crm_settings s ON s.user_id=d.user_id WHERE d.user_id=$1 AND d.id=$2 AND ${keepsLink("$3")}`,
        [u, current.deal_id, current.deal_link_source === "user"],
      )
    ).rowCount;
  if (preserved) {
    await c.query(JOIN_DEAL_PEOPLE, [u, conversationId, current.deal_id]);
    return current.deal_id;
  }
  const candidates = await dealCandidates(c, u, conversationId);
  if (candidates.length !== 1) {
    if (candidates.length > 1)
      await c.query(
        `INSERT INTO crm_review_items(user_id,kind,source_key,payload) VALUES($1,'deal_choice',$2,$3::jsonb) ON CONFLICT(user_id,kind,source_key) DO UPDATE SET payload=EXCLUDED.payload WHERE crm_review_items.status='open'`,
        [
          u,
          conversationId,
          JSON.stringify({
            conversation_id: conversationId,
            candidate_ids: candidates.map((d) => d.id),
          }),
        ],
      );
    await c.query(
      "UPDATE crm_conversations SET deal_id=NULL,deal_link_source=NULL WHERE user_id=$1 AND id=$2",
      [u, conversationId],
    );
    return null;
  }
  const id = candidates[0].id;
  await c.query(
    "UPDATE crm_conversations SET deal_id=$3,deal_link_source='rule' WHERE user_id=$1 AND id=$2",
    [u, conversationId, id],
  );
  await c.query(JOIN_DEAL_PEOPLE, [u, conversationId, id]);
  return id;
}
/**
 * A new deal, or new people on a deal, pick up older email (D39). A
 * conversation joins the deal when all of these hold:
 * 1. one of `personIds`, the people just put on the deal, is on it;
 * 2. it is on no deal, or only on a deleted one;
 * 3. it is visible in Motion: not hidden (a filtered cold pitch is) and not
 *    archived;
 * 4. the deal collects email, so one that doesn't takes none;
 * 5. nobody on it is on another deal that isn't deleted, whatever its stage.
 * The deal's company never widens it, and nothing asks "Which deal is this
 * about?" of old mail. Each joins as a rule link. Returns how many joined.
 *
 * One statement judges them all and links them, before any adds its people:
 * someone with years of synced mail holds the owner's write lock for two
 * queries, not a few per thread.
 */
export async function linkEarlierThreads(
  c: PoolClient,
  u: string,
  dealId: string,
  personIds: string[],
): Promise<number> {
  if (!personIds.length) return 0;
  const linked = (
    await c.query<{ id: string }>(
      `UPDATE crm_conversations x SET deal_id=$3,deal_link_source='rule' WHERE x.user_id=$1 AND ${onNoDeal("x")} AND NOT x.hidden AND x.archived_at IS NULL AND EXISTS(SELECT 1 FROM crm_deals d JOIN crm_settings s ON s.user_id=d.user_id WHERE d.user_id=$1 AND d.id=$3::uuid AND d.archived_at IS NULL AND ${COLLECTS_EMAIL}) AND EXISTS(SELECT 1 FROM crm_conversation_people cp WHERE cp.user_id=x.user_id AND cp.conversation_id=x.id AND cp.person_id=ANY($2::uuid[])) AND NOT ${onAnotherDeal("conversation", "x.user_id", "x.id", "$3::uuid")} RETURNING x.id`,
      [u, personIds, dealId],
    )
  ).rows.map((row) => row.id);
  // Their people join the deal, as linkConversationDeal adds them: none
  // from a group email (D39).
  if (linked.length)
    await c.query(
      `INSERT INTO crm_deal_people(user_id,deal_id,person_id,role) SELECT DISTINCT cp.user_id,$2::uuid,cp.person_id,'involved' FROM crm_conversation_people cp WHERE cp.user_id=$1 AND cp.conversation_id=ANY($3::uuid[]) AND NOT ${takenOff("cp.user_id", "$2::uuid", "cp.person_id")} AND ${notGroup("conversation", "cp.user_id", "cp.conversation_id")} ON CONFLICT DO NOTHING`,
      [u, dealId, linked],
    );
  return linked.length;
}
interface MoveEvidence {
  sourceKey: string;
  conversationId: string;
  at: string;
  reason: string;
}
export async function moveStageInTransaction(
  c: PoolClient,
  u: string,
  id: string,
  to: string,
  expectedRevision: number | null,
  evidence?: MoveEvidence,
) {
  const deal = (
    await c.query<Deal>(
      "SELECT * FROM crm_deals WHERE user_id=$1 AND id=$2 AND archived_at IS NULL FOR UPDATE",
      [u, id],
    )
  ).rows[0];
  if (!deal) throw new CrmError("Deal not found.", 404);
  const stages =
    (
      await c.query<{ stages: Stage[] }>(
        "SELECT stages FROM crm_settings WHERE user_id=$1",
        [u],
      )
    ).rows[0]?.stages ?? [];
  if (!stages.some((s) => s.key === to))
    throw new CrmError("Choose one of your configured stages.");
  if (expectedRevision !== null && expectedRevision !== deal.revision)
    throw new CrmError("This deal changed. Refresh before moving it.", 409);
  if (deal.stage === to) return { changed: false, deal };
  if (evidence) {
    // The AI never moves an ongoing deal out of a won stage. A hand move can.
    if (
      deal.pricing === "ongoing" &&
      stages.find((s) => s.key === deal.stage)?.kind === "won"
    )
      return { changed: false, deal };
    const replay = await c.query(
      "SELECT id FROM crm_deal_stage_events WHERE user_id=$1 AND deal_id=$2 AND source_key=$3",
      [u, id, evidence.sourceKey],
    );
    if (
      replay.rowCount ||
      (deal.stage_user_changed_at &&
        new Date(deal.stage_user_changed_at).getTime() >
          Date.now() - 7 * 86400000) ||
      (deal.stage_evidence_at &&
        new Date(deal.stage_evidence_at).getTime() >=
          new Date(evidence.at).getTime())
    )
      return { changed: false, deal };
  }
  const next = (
    await c.query<Deal>(
      `UPDATE crm_deals SET stage=$3,revision=revision+1,stage_changed_at=now(),stage_user_changed_at=CASE WHEN $4::boolean THEN stage_user_changed_at ELSE now() END,stage_evidence_at=COALESCE($5::timestamptz,now()),updated_at=now() WHERE user_id=$1 AND id=$2 RETURNING *`,
      [u, id, to, !!evidence, evidence?.at ?? null],
    )
  ).rows[0];
  const event = (
    await c.query<{ id: string }>(
      "INSERT INTO crm_deal_stage_events(user_id,deal_id,from_stage,to_stage,changed_by,reason,conversation_id,source_key,applied_revision) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id",
      [
        u,
        id,
        deal.stage,
        to,
        evidence ? "ai" : "user",
        // A hand move needs no reason: its history says "Moved by you".
        evidence?.reason ?? null,
        evidence?.conversationId ?? null,
        evidence?.sourceKey ?? null,
        next.revision,
      ],
    )
  ).rows[0];
  return { changed: true, deal: next, eventId: event.id };
}
export async function moveDeal(id: string, input: unknown) {
  z.uuid().parse(id);
  const value = z
    .strictObject({
      stage: z.string().max(40),
      revision: z.int().nonnegative(),
    })
    .parse(input);
  return withCrmTransaction((c, u) =>
    moveStageInTransaction(c, u, id, value.stage, value.revision),
  );
}
export async function undoStage(eventId: string) {
  z.uuid().parse(eventId);
  return withCrmTransaction(async (c, u) => {
    const event = (
      await c.query<{
        id: string;
        deal_id: string;
        from_stage: string;
        to_stage: string;
        applied_revision: number;
        undone_at: string | null;
      }>("SELECT * FROM crm_deal_stage_events WHERE user_id=$1 AND id=$2", [
        u,
        eventId,
      ])
    ).rows[0];
    if (!event) throw new CrmError("Stage change not found.", 404);
    if (event.undone_at) return { ok: true, replayed: true };
    const deal = (
      await c.query<Deal>(
        "SELECT * FROM crm_deals WHERE user_id=$1 AND id=$2 FOR UPDATE",
        [u, event.deal_id],
      )
    ).rows[0];
    if (
      deal.revision !== event.applied_revision ||
      deal.stage !== event.to_stage
    )
      throw new CrmError(
        "The deal changed after this move. Edit its current stage deliberately instead.",
        409,
      );
    const result = await moveStageInTransaction(
      c,
      u,
      event.deal_id,
      event.from_stage,
      deal.revision,
    );
    await c.query(
      "UPDATE crm_deal_stage_events SET undone_at=now() WHERE user_id=$1 AND id=$2",
      [u, eventId],
    );
    return result;
  });
}
/** The billing of these ongoing deals: one read per table, not per deal. */
async function ongoingBilling(c: PoolClient, u: string, deals: Deal[]) {
  const billing: Record<string, BoardBilling> = {};
  if (!deals.length) return billing;
  const ids = deals.map((d) => d.id);
  const invoices = groupByDeal(
    (
      await c.query<InvoiceRow>(
        `SELECT ${INVOICE_COLUMNS} FROM crm_deal_invoices WHERE user_id=$1 AND deal_id=ANY($2::uuid[]) AND removed_at IS NULL ORDER BY invoice_date DESC,invoice_number DESC,id`,
        [u, ids],
      )
    ).rows.map(toInvoice),
  );
  const work = groupByDeal(
    (
      await c.query<WorkRow>(
        `SELECT ${WORK_COLUMNS} FROM crm_deal_work WHERE user_id=$1 AND deal_id=ANY($2::uuid[])`,
        [u, ids],
      )
    ).rows.map(toWork),
  );
  const linked = new Set(
    (
      await c.query<{ deal_id: string }>(
        "SELECT DISTINCT deal_id FROM crm_deal_wave_customers WHERE user_id=$1 AND deal_id=ANY($2::uuid[])",
        [u, ids],
      )
    ).rows.map((row) => row.deal_id),
  );
  const today = dayInNewYork();
  for (const d of deals)
    billing[d.id] = {
      summary: summarizeBilling({
        currency: d.currency,
        invoices: invoices.get(d.id) ?? [],
        work: work.get(d.id) ?? [],
        today,
      }),
      linked: linked.has(d.id),
    };
  return billing;
}
function groupByDeal<T extends { deal_id: string }>(rows: T[]) {
  const grouped = new Map<string, T[]>();
  for (const row of rows) {
    const group = grouped.get(row.deal_id);
    if (group) group.push(row);
    else grouped.set(row.deal_id, [row]);
  }
  return grouped;
}
export async function board() {
  // First use creates the default stages; every later board load is read-only.
  const { stages } = await settings();
  return withCrmRead(async (c, u) => {
    const totals = (
      await c.query(
        "SELECT stage,currency,count(*)::int AS count,COALESCE(sum(value_cents) FILTER (WHERE pricing='fixed'),0)::text AS value_cents FROM crm_deals WHERE user_id=$1 AND archived_at IS NULL GROUP BY stage,currency",
        [u],
      )
    ).rows;
    // Per-stage pages are separate from totals across the entire owner scope.
    // Each card says who its deal is for.
    const deals = (
      await c.query<Deal>(
        `SELECT b.*,${dealWho("b")} FROM (SELECT d.*,row_number() OVER(PARTITION BY stage ORDER BY updated_at DESC,id) AS position FROM crm_deals d WHERE user_id=$1 AND archived_at IS NULL) b WHERE position<=30 ORDER BY stage,position`,
        [u],
      )
    ).rows;
    // Ongoing deals in open or won stages, across the whole board.
    const ongoing = (
      await c.query<{ count: number }>(
        "SELECT count(*)::int AS count FROM crm_deals d JOIN crm_settings s ON s.user_id=d.user_id WHERE d.user_id=$1 AND d.archived_at IS NULL AND d.pricing='ongoing' AND EXISTS(SELECT 1 FROM jsonb_array_elements(s.stages) st WHERE st->>'key'=d.stage AND st->>'kind' IN ('open','won'))",
        [u],
      )
    ).rows[0].count;
    const billing = await ongoingBilling(
      c,
      u,
      deals.filter((d) => d.pricing === "ongoing"),
    );
    return { stages, totals, deals, ongoing, billing };
  });
}
/**
 * dealCandidates for many conversations in one query, so keep the two in
 * step: for each, the ids of the deals its people are on, or else their
 * companies' deals (but not one a person was taken off), of those that still
 * collect email.
 */
async function dealCandidateIds(
  c: PoolClient,
  u: string,
  conversationIds: string[],
) {
  if (!conversationIds.length) return new Map<string, string[]>();
  const rows = (
    await c.query<{ conversation_id: string; deal_ids: string[] }>(
      `WITH collecting AS (SELECT d.id,d.company_id FROM crm_deals d JOIN crm_settings s ON s.user_id=d.user_id WHERE d.user_id=$1 AND d.archived_at IS NULL AND ${COLLECTS_EMAIL}),
 participants AS (SELECT conversation_id,person_id FROM crm_conversation_people WHERE user_id=$1 AND conversation_id=ANY($2::uuid[])),
 direct AS (SELECT pt.conversation_id,d.id AS deal_id FROM participants pt JOIN crm_deal_people dp ON dp.user_id=$1 AND dp.person_id=pt.person_id JOIN collecting d ON d.id=dp.deal_id),
 company AS (SELECT pt.conversation_id,d.id AS deal_id FROM participants pt JOIN crm_people p ON p.user_id=$1 AND p.id=pt.person_id JOIN collecting d ON d.company_id=p.company_id WHERE NOT EXISTS(SELECT 1 FROM direct WHERE direct.conversation_id=pt.conversation_id) AND NOT ${takenOff("$1", "d.id", "p.id")})
SELECT conversation_id,array_agg(DISTINCT deal_id ORDER BY deal_id)::text[] AS deal_ids FROM (SELECT * FROM direct UNION ALL SELECT * FROM company) candidate GROUP BY conversation_id`,
      [u, conversationIds],
    )
  ).rows;
  return new Map(rows.map((row) => [row.conversation_id, row.deal_ids]));
}
/**
 * Remove: the conversations someone was just taken off a deal with, all
 * judged before any adds its people to a deal. Each stays on the deal while
 * someone still on the deal is on it, or the deal is still one it could be
 * about. Any other goes to the one deal it could be about, or to none, and
 * nothing asks which.
 */
async function takeOffDeal(
  c: PoolClient,
  u: string,
  dealId: string,
  conversationIds: string[],
) {
  if (!conversationIds.length) return;
  const candidates = await dealCandidateIds(c, u, conversationIds);
  const shared = new Set(
    (
      await c.query<{ conversation_id: string }>(
        "SELECT DISTINCT cp.conversation_id FROM crm_conversation_people cp JOIN crm_deal_people dp ON dp.user_id=cp.user_id AND dp.person_id=cp.person_id WHERE cp.user_id=$1 AND cp.conversation_id=ANY($2::uuid[]) AND dp.deal_id=$3",
        [u, conversationIds, dealId],
      )
    ).rows.map((row) => row.conversation_id),
  );
  const moved = conversationIds.flatMap((id) => {
    const deals = candidates.get(id) ?? [];
    return shared.has(id) || deals.includes(dealId)
      ? []
      : [{ id, deal: deals.length === 1 ? deals[0] : null }];
  });
  if (!moved.length) return;
  await c.query(
    "UPDATE crm_conversations x SET deal_id=v.deal_id,deal_link_source=CASE WHEN v.deal_id IS NOT NULL THEN 'rule' END FROM unnest($2::uuid[],$3::uuid[]) v(id,deal_id) WHERE x.user_id=$1 AND x.id=v.id",
    [u, moved.map((x) => x.id), moved.map((x) => x.deal)],
  );
  // Each one that went to another deal brings its people, but a group email
  // none (D39).
  const joined = moved.filter((x) => x.deal);
  if (joined.length)
    await c.query(
      `INSERT INTO crm_deal_people(user_id,deal_id,person_id,role) SELECT DISTINCT cp.user_id,v.deal_id,cp.person_id,'involved' FROM unnest($2::uuid[],$3::uuid[]) v(conversation_id,deal_id) JOIN crm_conversation_people cp ON cp.user_id=$1 AND cp.conversation_id=v.conversation_id WHERE NOT ${takenOff("cp.user_id", "v.deal_id", "cp.person_id")} AND ${notGroup("conversation", "cp.user_id", "v.conversation_id")} ON CONFLICT DO NOTHING`,
      [u, joined.map((x) => x.id), joined.map((x) => x.deal)],
    );
}
/**
 * Remove on a deal's page: someone is taken off the deal by hand and stays
 * off. No email puts them back, and their own email no longer comes to the
 * deal, until Link person adds them again. With `keepEmails`, each of their
 * conversations on the deal stays on it for good, as if put there by hand;
 * otherwise takeOffDeal decides each again.
 */
export async function removeDealPerson(
  id: string,
  personId: string,
  { keepEmails }: { keepEmails: boolean },
) {
  z.uuid().parse(id);
  z.uuid().parse(personId);
  return withCrmTransaction(async (c, u) => {
    const deal = (
      await c.query<{ company_id: string | null }>(
        "SELECT company_id FROM crm_deals WHERE user_id=$1 AND id=$2 AND archived_at IS NULL FOR UPDATE",
        [u, id],
      )
    ).rows[0];
    if (!deal) throw new CrmError("Deal not found.", 404);
    // A deal with no company is with its people, so it keeps one of them.
    // Someone deleted doesn't count.
    if (
      !deal.company_id &&
      !(
        await c.query(
          "SELECT 1 FROM crm_deal_people dp JOIN crm_people p ON p.user_id=dp.user_id AND p.id=dp.person_id WHERE dp.user_id=$1 AND dp.deal_id=$2 AND dp.person_id<>$3 AND p.archived_at IS NULL",
          [u, id, personId],
        )
      ).rowCount
    )
      throw new CrmError(
        "Add a company or someone else to this deal before taking them off.",
      );
    await c.query(
      "DELETE FROM crm_deal_people WHERE user_id=$1 AND deal_id=$2 AND person_id=$3",
      [u, id, personId],
    );
    await c.query(
      "INSERT INTO crm_deal_removed_people(user_id,deal_id,person_id) VALUES($1,$2,$3) ON CONFLICT DO NOTHING",
      [u, id, personId],
    );
    await c.query(
      "UPDATE crm_deals SET revision=revision+1,updated_at=now() WHERE user_id=$1 AND id=$2",
      [u, id],
    );
    // Their conversations on this deal. Those on other deals stay as they are.
    const conversations = (
      await c.query<{ id: string }>(
        "SELECT x.id FROM crm_conversations x WHERE x.user_id=$1 AND x.deal_id=$2 AND EXISTS(SELECT 1 FROM crm_conversation_people cp WHERE cp.user_id=x.user_id AND cp.conversation_id=x.id AND cp.person_id=$3) ORDER BY x.id FOR UPDATE",
        [u, id, personId],
      )
    ).rows.map((row) => row.id);
    if (!keepEmails) await takeOffDeal(c, u, id, conversations);
    else if (conversations.length)
      await c.query(
        "UPDATE crm_conversations SET deal_link_source='user' WHERE user_id=$1 AND id=ANY($2::uuid[])",
        [u, conversations],
      );
    return { ok: true };
  });
}
/**
 * People put on a deal by hand, the same wherever it's done: Add deal's
 * People (KITT's too), Link person, the answer to "Which deal is this
 * about?" and the ticks on an email's Add to pipeline card. They join the
 * deal, and email can bring them to it again (D31). They show in People,
 * whatever kept them hidden, unless Motion doesn't track them (Never
 * track), and an empty relationship that isn't the user's becomes Prospect,
 * or Customer on a deal at a won stage. Someone deleted joins it unchanged.
 * Filing them under the deal's company is the card's alone, where its
 * Company box shows. A pitch any of them is on is kept (keepPitches): the AI
 * can't filter out email the user brought in. Returns the deal as saved: it
 * changed, so its revision goes up.
 */
export async function putOnDeal(
  c: PoolClient,
  u: string,
  dealId: string,
  personIds: string[],
): Promise<Deal> {
  await c.query(
    "INSERT INTO crm_deal_people(user_id,deal_id,person_id,role) SELECT $1,$2,id,'involved' FROM unnest($3::uuid[]) id ON CONFLICT DO NOTHING",
    [u, dealId, personIds],
  );
  // Back on by hand, so email can bring them again.
  await c.query(
    "DELETE FROM crm_deal_removed_people WHERE user_id=$1 AND deal_id=$2 AND person_id=ANY($3::uuid[])",
    [u, dealId, personIds],
  );
  await c.query(
    "UPDATE crm_people SET hidden=false,hidden_reason=NULL,relationship=CASE WHEN relationship IS NULL AND NOT('relationship'=ANY(locked_fields)) THEN CASE WHEN EXISTS(SELECT 1 FROM crm_deals d JOIN crm_settings s ON s.user_id=d.user_id WHERE d.user_id=$1 AND d.id=$2 AND EXISTS(SELECT 1 FROM jsonb_array_elements(s.stages) st WHERE st->>'key'=d.stage AND st->>'kind'='won')) THEN 'customer' ELSE 'prospect' END ELSE relationship END,updated_at=now() WHERE user_id=$1 AND id=ANY($3::uuid[]) AND archived_at IS NULL AND hidden_reason IS DISTINCT FROM 'never_track'",
    [u, dealId, personIds],
  );
  await keepPitches(c, u, { personIds });
  return (
    await c.query<Deal>(
      "UPDATE crm_deals SET revision=revision+1,updated_at=now() WHERE user_id=$1 AND id=$2 RETURNING *",
      [u, dealId],
    )
  ).rows[0];
}
/**
 * Link person: someone joins the deal by hand (putOnDeal), adding to who is
 * on it rather than replacing them. Their conversations pick it up as older
 * email does for a new deal (linkEarlierThreads, D39): one on no deal joins
 * it, unless someone on it is on another deal, at any stage; one on another
 * deal stays there; and nothing asks which. Says how many joined, and
 * whether the deal still collects email, which a deal that doesn't takes
 * none of.
 */
export async function linkDealPerson(id: string, personId: string) {
  z.uuid().parse(id);
  z.uuid().parse(personId);
  return withCrmTransaction(async (c, u) => {
    const found = (
      await c.query<{ collects: boolean }>(
        `SELECT ${COLLECTS_EMAIL} AS collects FROM crm_deals d LEFT JOIN crm_settings s ON s.user_id=d.user_id WHERE d.user_id=$1 AND d.id=$2 AND d.archived_at IS NULL`,
        [u, id],
      )
    ).rows[0];
    if (!found) throw new CrmError("Deal not found.", 404);
    await putOnDeal(c, u, id, [personId]);
    const linked = await linkEarlierThreads(c, u, id, [personId]);
    return { ok: true, linked, collects: found.collects };
  });
}
