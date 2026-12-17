import { createHash } from "node:crypto";
import type { PoolClient } from "pg";
import { z } from "zod";
import { PITCH_RULE, type Classification } from "../ai/sorter";
import { isPlaceholderName } from "../names";
import type { Conversation } from "../types";
import { linkConversationDeal } from "./deals";
import { withSourceLease } from "./source-state";
import { withCrmRead, withCrmTransaction } from "./transaction";
/** The receipt Remind me again leaves on an email the user had said needs no
 * action, keyed `no_action_kept:<conversation id>`: his choice outlives the
 * close it clears, as a snooze he took back does (`snoozed_at` stays). */
export const NO_ACTION_KEPT = "no_action_kept";
/** SQL: the user said conversation `x` needs no action (D36's No action
 * needed, "keep tracking that person"): the close is in force, or he took it
 * back with Remind me again. Undo puts the row back as it was and leaves no
 * receipt, so a press he undid counts for nothing. Never null. */
const noActionSql = (x: string) =>
  `(${x}.closed_reason IS NOT DISTINCT FROM 'no_action' OR EXISTS(SELECT 1 FROM crm_action_receipts na WHERE na.user_id=${x}.user_id AND na.action_key='${NO_ACTION_KEPT}:'||${x}.id::text))`;
/** Remind me again on conversation `id`, which the user had said needs no
 * action: it stays his for the filter (noActionSql) once the close is gone. */
export async function keepNoAction(
  c: PoolClient,
  u: string,
  id: string,
): Promise<void> {
  await c.query(
    "INSERT INTO crm_action_receipts(user_id,action_key,action,result) VALUES($1,$2,$3,'{}') ON CONFLICT DO NOTHING",
    [u, `${NO_ACTION_KEPT}:${id}`, NO_ACTION_KEPT],
  );
}
/** Person `p`, on their own, is someone the user has never written to and
 * never touched: no email of theirs answered, made by the sync, nothing the
 * user set or imported, no name kept in Tidy up, on no deal, at no meeting,
 * in no activity, on no email he tracked from Settings' list (a kept pitch)
 * or said needs no action (D36), and still in Motion. Their company is
 * judged separately (`stranger`). */
const unknownPerson = (p: string) =>
  `${p}.archived_at IS NULL AND ${p}.merged_into IS NULL AND ${p}.last_outbound_at IS NULL AND ${p}.source='sync' AND ${p}.locked_fields='{}' AND ${p}.notes='' AND ${p}.category IS NULL AND ${p}.priority IS NULL AND (${p}.hidden_reason IS NULL OR ${p}.hidden_reason IN ('unclassified','personal'))
 AND NOT EXISTS(SELECT 1 FROM crm_external_refs r WHERE r.user_id=${p}.user_id AND r.record_type='person' AND r.record_id=${p}.id)
 AND NOT EXISTS(SELECT 1 FROM crm_deal_people dp WHERE dp.user_id=${p}.user_id AND dp.person_id=${p}.id)
 AND NOT EXISTS(SELECT 1 FROM crm_deal_removed_people dr WHERE dr.user_id=${p}.user_id AND dr.person_id=${p}.id)
 AND NOT EXISTS(SELECT 1 FROM crm_meeting_people mp WHERE mp.user_id=${p}.user_id AND mp.person_id=${p}.id)
 AND NOT EXISTS(SELECT 1 FROM crm_activity_people ap WHERE ap.user_id=${p}.user_id AND ap.person_id=${p}.id)
 AND NOT EXISTS(SELECT 1 FROM crm_kept_names k WHERE k.user_id=${p}.user_id AND k.person_id=${p}.id)
 AND NOT EXISTS(SELECT 1 FROM crm_conversation_people cp JOIN crm_conversations x ON x.user_id=cp.user_id AND x.id=cp.conversation_id WHERE cp.user_id=${p}.user_id AND cp.person_id=${p}.id AND (x.pitch='kept' OR ${noActionSql("x")}))`;
/** Person `o` is a record the user still wants: not on Never track, not
 * hidden by the user's hand right now, and still in Motion (not deleted, not
 * merged into someone else) unless he once wrote to them: someone he wrote
 * to stays someone he knows after the record goes. Only a hide of his that is
 * in force counts (his reason, which Hide from CRM writes and Show in CRM
 * clears). A lock on Hidden alone is no hiding: Show in CRM leaves one, and
 * so does a hide of his that a Never track entry replaced and lost when it
 * was removed, leaving them hidden for Motion's own reason. */
const wanted = (o: string) =>
  `(${o}.archived_at IS NULL AND ${o}.merged_into IS NULL OR ${o}.last_outbound_at IS NOT NULL) AND ${o}.hidden_reason IS DISTINCT FROM 'never_track' AND NOT(${o}.hidden AND ${o}.hidden_reason IS NOT DISTINCT FROM 'user')`;
/** Person `p` is a stranger: unknown on their own, and their company is
 * none, or one the sync made that the user hasn't touched, with no deal and
 * no colleague known in their own right. A colleague who is also unknown,
 * shown or hidden, doesn't count: a PR firm's second rep must not vouch for
 * its first. Nor does one the user removed (see `wanted`): the next rep of a
 * firm he deleted or marked Spam must still be filtered, unless he had
 * written to the one he deleted. A colleague a part can't be decided for
 * counts as known. */
const stranger = (p: string) =>
  `${unknownPerson(p)}
 AND (${p}.company_id IS NULL OR EXISTS(SELECT 1 FROM crm_companies co WHERE co.user_id=${p}.user_id AND co.id=${p}.company_id AND co.source='sync' AND co.archived_at IS NULL AND co.locked_fields='{}' AND co.notes='' AND co.category IS NULL AND co.priority IS NULL
  AND NOT EXISTS(SELECT 1 FROM crm_deals d WHERE d.user_id=co.user_id AND d.company_id=co.id)
  AND NOT EXISTS(SELECT 1 FROM crm_activities a WHERE a.user_id=co.user_id AND a.company_id=co.id)
  AND NOT EXISTS(SELECT 1 FROM crm_external_refs r WHERE r.user_id=co.user_id AND r.record_type='company' AND r.record_id=co.id)
  AND NOT EXISTS(SELECT 1 FROM crm_people o WHERE o.user_id=co.user_id AND o.company_id=co.id AND o.id<>${p}.id AND (${wanted("o")}) IS NOT FALSE AND (${unknownPerson("o")}) IS NOT TRUE)))`;
/** SQL: everyone on conversation `x` (an alias of crm_conversations) is a
 * stranger, as above, and it has someone on it. The spec's check 5, for one
 * conversation or many at once. A person a part can't be decided for counts
 * as known (IS NOT TRUE), so doubt keeps the email tracked. Other emails
 * from them that the user never answered don't make them known: without
 * that, a stranger's second pitch would vouch for the first. */
export const strangersOnlySql = (x: string) =>
  `(EXISTS(SELECT 1 FROM crm_conversation_people cp WHERE cp.user_id=${x}.user_id AND cp.conversation_id=${x}.id) AND NOT EXISTS(SELECT 1 FROM crm_conversation_people cp JOIN crm_people p ON p.user_id=cp.user_id AND p.id=cp.person_id WHERE cp.user_id=${x}.user_id AND cp.conversation_id=${x}.id AND (${stranger("p")}) IS NOT TRUE))`;
/** SQL: conversation `x` carries something the user did by hand that
 * check 4's columns don't show (part of check 4): a snooze or reminder he set
 * on it (Snooze and Change reminder write both columns; Reopen clears only
 * the date, so one he took back still counts), No action needed (D36, which
 * counts the same way after Remind me again), a follow-up date he picked
 * in Needs a look (a reach-out keyed `review:`, whatever became of it), or a
 * draft of his to someone on it (the draft sync files drafts under each
 * person they're to). For one conversation or many. */
export const handledByHandSql = (x: string) =>
  `(${x}.snoozed_at IS NOT NULL OR ${x}.snoozed_until IS NOT NULL OR ${noActionSql(x)} OR EXISTS(SELECT 1 FROM crm_followup_actions f WHERE f.user_id=${x}.user_id AND f.conversation_id=${x}.id AND f.source_key LIKE 'review:%') OR EXISTS(SELECT 1 FROM crm_conversation_people cp JOIN crm_people p ON p.user_id=cp.user_id AND p.id=cp.person_id WHERE cp.user_id=${x}.user_id AND cp.conversation_id=${x}.id AND p.draft_ids<>'{}'))`;
/** SQL: someone on conversation `x` is on Never track. Such a conversation
 * stays hidden whatever else is true of it. For one conversation or many. */
export const neverTrackedOnSql = (x: string) =>
  `EXISTS(SELECT 1 FROM crm_conversation_people cp JOIN crm_people p ON p.user_id=cp.user_id AND p.id=cp.person_id WHERE cp.user_id=${x}.user_id AND cp.conversation_id=${x}.id AND p.hidden_reason='never_track')`;
/** SQL: person `p` is in the CRM only through filtered pitches: hidden,
 * on one, and on no other conversation. Company summaries leave them out,
 * as they leave out the pitches themselves. */
export const onlyFromPitchesSql = (p: string) =>
  `(${p}.hidden AND EXISTS(SELECT 1 FROM crm_conversation_people cp JOIN crm_conversations x ON x.user_id=cp.user_id AND x.id=cp.conversation_id WHERE cp.user_id=${p}.user_id AND cp.person_id=${p}.id AND x.pitch='filtered') AND NOT EXISTS(SELECT 1 FROM crm_conversation_people cp JOIN crm_conversations x ON x.user_id=cp.user_id AND x.id=cp.conversation_id WHERE cp.user_id=${p}.user_id AND cp.person_id=${p}.id AND x.pitch IS DISTINCT FROM 'filtered'))`;
/** SQL: the checks on conversation `x` that need no AI (2 to 5) agree it
 * can be a pitch: an email, the user hasn't written in it (as
 * `last_outbound_at` counts his mail, read from the emails themselves so a
 * reply just synced counts before the row is refreshed: a human one, still
 * in Gmail, not left out; his own automatic replies aren't human) nor said he
 * replied, it isn't his by hand, and everyone on it is a stranger. A row
 * already filtered may be filtered again. Never null. */
export const pitchChecksSql = (x: string) =>
  `(${x}.channel='email' AND ${x}.last_outbound_at IS NULL AND ${x}.reply_confirmed_at IS NULL AND NOT EXISTS(SELECT 1 FROM crm_messages m WHERE m.user_id=${x}.user_id AND m.conversation_id=${x}.id AND m.direction='out' AND m.message_kind='human' AND m.source_available AND m.excluded_reason IS NULL)
 AND ${x}.deal_id IS NULL AND ${x}.deal_link_source IS NULL AND (${x}.pitch IS NULL OR ${x}.pitch='filtered') AND NOT ${handledByHandSql(x)} AND ${strangersOnlySql(x)})`;
/** SQL: conversation `x` is filtered and still passes the checks that need
 * no AI, with its latest emails and people counted. Only then does it stay
 * out through new mail, a failed sort or the AI being off: once the user
 * writes in it, brings it in by hand or someone known is on it, it is
 * treated as any other email, and the mark goes. Never null. */
export const stillFilteredSql = (x: string) =>
  `(${x}.pitch IS NOT DISTINCT FROM 'filtered' AND ${pitchChecksSql(x)})`;
/** Check 1, the AI's own part: the answer says pitch, about a human email
 * (not an auto-reply), and calls the sender a vendor or other. An answer that
 * calls them a prospect, customer, partner, funder or personal contradicts
 * itself, so its flag is set aside and the answer applied as one without it.
 * Pure, so the dry run (pitch-dry-run.live.ts) applies the same rule. */
export function pitchVerdict(result: Classification): boolean {
  return (
    result.cold_pitch === true &&
    result.latest_message_kind === "human" &&
    (result.relationship === "vendor" || result.relationship === "other")
  );
}
/** Whether the AI's pitch verdict on `row` (locked by the caller) takes
 * effect: the answer is one (pitchVerdict), and the checks that need no AI
 * agree (pitchChecksSql). Anything missing or unexpected answers no, and the
 * email is tracked as it always was. */
export async function isPitch(
  c: PoolClient,
  u: string,
  row: Conversation,
  result: Classification,
): Promise<boolean> {
  if (!pitchVerdict(result)) return false;
  const checks = (
    await c.query<{ agree: boolean | null }>(
      `SELECT ${pitchChecksSql("x")} AS agree FROM crm_conversations x WHERE x.user_id=$1 AND x.id=$2`,
      [u, row.id],
    )
  ).rows[0];
  return checks?.agree === true;
}
/** A pitch leaves the CRM: its people are hidden again as on arrival (but
 * not someone the user hid or never tracks, nor someone another shown
 * business email still holds), its open reach-outs are cancelled, and its
 * open date and deal questions are closed. The conversation itself is
 * stored by the caller, with the answer. */
export async function filterPitch(
  c: PoolClient,
  u: string,
  conversationId: string,
): Promise<void> {
  await c.query(
    `UPDATE crm_people p SET hidden=true,hidden_reason='unclassified',updated_at=now() WHERE p.user_id=$1 AND NOT('hidden'=ANY(p.locked_fields)) AND p.hidden_reason IS DISTINCT FROM 'never_track'
 AND EXISTS(SELECT 1 FROM crm_conversation_people cp WHERE cp.user_id=p.user_id AND cp.person_id=p.id AND cp.conversation_id=$2)
 AND NOT EXISTS(SELECT 1 FROM crm_conversation_people cp JOIN crm_conversations x ON x.user_id=cp.user_id AND x.id=cp.conversation_id WHERE cp.user_id=p.user_id AND cp.person_id=p.id AND x.id<>$2 AND x.is_business AND NOT x.hidden AND x.archived_at IS NULL)`,
    [u, conversationId],
  );
  await c.query(
    "UPDATE crm_followup_actions SET status='cancelled' WHERE user_id=$1 AND conversation_id=$2 AND status='open'",
    [u, conversationId],
  );
  await c.query(
    "UPDATE crm_review_items SET status='resolved',resolved_at=now() WHERE user_id=$1 AND kind IN ('date_choice','deal_choice') AND status='open' AND payload->>'conversation_id'=$2::text",
    [u, conversationId],
  );
}
/** The user brought a filtered pitch in by hand: the one conversation
 * given, and every one the people given are on. Each is kept for good, so
 * the AI can't filter it again (isPitch's check 4), and is business and
 * shown, unless the user hid it or someone on it is on Never track. Its
 * people are the caller's to show. An answer worked out before this isn't
 * applied. Says how many were kept. */
export async function keepPitches(
  c: PoolClient,
  u: string,
  by: { conversationId?: string; personIds?: string[] },
): Promise<number> {
  if (!by.conversationId && !by.personIds?.length) return 0;
  return (
    (
      await c.query(
        `UPDATE crm_conversations x SET pitch='kept',is_business=true,hidden=x.hidden_by_user OR ${neverTrackedOnSql("x")},revision=revision+1,updated_at=now()
 WHERE x.user_id=$1 AND x.pitch='filtered' AND x.archived_at IS NULL AND (x.id=$2::uuid OR EXISTS(SELECT 1 FROM crm_conversation_people cp WHERE cp.user_id=x.user_id AND cp.conversation_id=x.id AND cp.person_id=ANY($3::uuid[])))`,
        [u, by.conversationId ?? null, by.personIds ?? []],
      )
    ).rowCount ?? 0
  );
}
/** A filtered pitch whose checks that need no AI no longer hold comes back
 * on the next sync run, whatever changed outside its thread: the user wrote
 * to the sender elsewhere, started a draft to them, or their company gained a
 * deal. New mail in the thread already does this (settleConversations);
 * without this, such a thread would stay out until the sender wrote again.
 * Each is shown and sorted again, as any conversation with new content is,
 * and its mark goes. One with someone on Never track on it stays as it is,
 * filtered and hidden, and costs no AI call: showing it would show someone
 * he never tracks. One statement, changing filtered rows only. Says how many
 * came back. */
export async function releaseStalePitches(owner: string): Promise<number> {
  return withSourceLease(
    owner,
    async (c, u) =>
      (
        await c.query(
          `UPDATE crm_conversations x SET pitch=NULL,ai_status='pending',ai_attempts=0,ai_next_attempt_at=NULL,ai_input_hash=NULL,is_business=CASE WHEN x.is_business THEN true ELSE NULL END,hidden=x.hidden_by_user,revision=revision+1,updated_at=now()
 WHERE x.user_id=$1 AND x.pitch='filtered' AND x.archived_at IS NULL AND NOT ${stillFilteredSql("x")} AND NOT ${neverTrackedOnSql("x")}`,
          [u],
        )
      ).rowCount ?? 0,
  );
}
/** Email sorted before the AI was asked about pitches is asked again, once:
 * business, sorted, with emails, and passing the checks that need no AI, so
 * nothing the checks would refuse costs an AI call. Its saved input is
 * forgotten so the answer isn't reused, and its attempts start over. It hides
 * nothing: its card keeps the last answer until the new one is in, and only
 * a pitch verdict filters it. The receipt is keyed to the instruction, as the
 * toolkit clean-up keys its own to the subjects, so a new instruction looks
 * again. The run's log says how many it queued, once, after it is saved. */
export async function queuePitchRecheck(owner: string): Promise<void> {
  const key = `pitch_recheck:${createHash("sha256").update(PITCH_RULE).digest("hex").slice(0, 16)}`;
  const queued = await withSourceLease(owner, async (c, u) => {
    const done = await c.query(
      "SELECT 1 FROM crm_action_receipts WHERE user_id=$1 AND action_key=$2",
      [u, key],
    );
    if (done.rowCount) return null;
    const queued =
      (
        await c.query(
          `UPDATE crm_conversations x SET ai_status='pending',ai_attempts=0,ai_next_attempt_at=NULL,ai_input_hash=NULL,revision=revision+1,updated_at=now()
 WHERE x.user_id=$1 AND x.is_business AND x.ai_status='done' AND x.message_count>0 AND x.archived_at IS NULL AND NOT x.hidden_by_user AND x.pitch IS NULL AND ${pitchChecksSql("x")}`,
          [u],
        )
      ).rowCount ?? 0;
    await c.query(
      "INSERT INTO crm_action_receipts(user_id,action_key,action,result) VALUES($1,$2,'pitch_recheck',$3)",
      [u, key, JSON.stringify({ queued })],
    );
    return queued;
  });
  // A count alone, as the sync's other log lines: never a name or an address.
  if (queued !== null) console.log("[crm-sync] pitch recheck", { queued });
}
/** One row of Settings' list of filtered pitches: who sent the latest
 * email and its subject and time. `name` is empty when the email gave none
 * (the sync then names them after their address). */
export interface FilteredPitch {
  conversation_id: string;
  name: string;
  email: string;
  subject: string;
  at: string;
}
/** Settings' list of email kept out as cold pitches, newest first, `limit`
 * at a time, with how many there are. Only email still filtered and with an
 * email in it to show (one whose emails are all gone from Gmail has nothing
 * to list). The page and the count come from one query; names are looked up
 * for the page only. */
export async function filteredPitches(
  offset = 0,
  limit = 20,
): Promise<{ items: FilteredPitch[]; total: number }> {
  const result = await withCrmRead(
    async (c, u) =>
      (
        await c.query<{ items: FilteredPitch[]; total: number }>(
          `WITH f AS (SELECT x.id AS conversation_id,m.from_value AS email,m.subject,m.sent_at AS at FROM crm_conversations x
 CROSS JOIN LATERAL (SELECT m.from_value,m.subject,m.sent_at FROM crm_messages m WHERE m.user_id=x.user_id AND m.conversation_id=x.id AND m.direction='in' AND m.source_available AND m.excluded_reason IS NULL ORDER BY m.sent_at DESC,m.id DESC LIMIT 1) m
 WHERE x.user_id=$1 AND x.pitch='filtered' AND x.archived_at IS NULL)
SELECT (SELECT count(*)::int FROM f) AS total,COALESCE((SELECT json_agg(r ORDER BY r.at DESC,r.conversation_id) FROM (SELECT f.*,COALESCE((SELECT p.name FROM crm_person_identities i JOIN crm_people p ON p.user_id=i.user_id AND p.id=i.person_id WHERE i.user_id=$1 AND i.kind='email' AND i.value=f.email),'') AS name FROM f ORDER BY f.at DESC,f.conversation_id LIMIT $2 OFFSET $3) r),'[]'::json) AS items`,
          [u, Math.max(1, Math.min(100, limit)), Math.max(0, offset)],
        )
      ).rows[0],
  );
  return {
    total: result.total,
    // A stand-in name (the address, or the part before "@") says nothing
    // the address doesn't: the list shows the address alone.
    items: result.items.map((item) => ({
      conversation_id: item.conversation_id,
      name: isPlaceholderName(item.name, [item.email]) ? "" : item.name,
      email: item.email,
      subject: item.subject,
      at: item.at,
    })),
  };
}
/** Track on a row of Settings' list: the user brings a filtered pitch in.
 * It is kept (keepPitches) and its people are shown with the relationship
 * the AI gave them, as a business answer shows them, except anyone the user
 * hid or locked, or on Never track. Filtering closed its deal question, so
 * it is matched to a deal again. Says whether there was a filtered pitch to
 * track: one tracked already, or someone else's, is left as it is. */
export async function trackPitch(input: {
  conversation_id: string;
}): Promise<{ tracked: boolean }> {
  const { conversation_id: id } = z
    .strictObject({ conversation_id: z.uuid() })
    .parse(input);
  return withCrmTransaction(async (c, u) => {
    if (!(await keepPitches(c, u, { conversationId: id })))
      return { tracked: false };
    await c.query(
      `UPDATE crm_people p SET hidden=CASE WHEN 'hidden'=ANY(p.locked_fields) OR p.hidden_reason='never_track' THEN p.hidden ELSE false END,hidden_reason=CASE WHEN 'hidden'=ANY(p.locked_fields) OR p.hidden_reason='never_track' THEN p.hidden_reason ELSE NULL END,relationship=CASE WHEN 'relationship'=ANY(p.locked_fields) THEN p.relationship ELSE COALESCE(x.relationship_hint,p.relationship) END,updated_at=now()
 FROM crm_conversations x WHERE x.user_id=$1 AND x.id=$2 AND NOT x.hidden_by_user AND p.user_id=x.user_id AND p.archived_at IS NULL AND EXISTS(SELECT 1 FROM crm_conversation_people cp WHERE cp.user_id=p.user_id AND cp.person_id=p.id AND cp.conversation_id=x.id)`,
      [u, id],
    );
    await linkConversationDeal(c, u, id);
    return { tracked: true };
  });
}
