import { withCrmTransaction } from "./transaction";
import { withSourceLease } from "./source-state";
import {
  dealCandidates,
  linkConversationDeal,
  moveStageInTransaction,
} from "./deals";
import { normalizeEmail, normalizeIdentity, normalizeName } from "../identity";
import {
  OWN_AUTO_REPLY_SQL,
  WAIT_FROM_OWN_AUTO_REPLY_SQL,
} from "../auto-replies";
import { filterPitch, isPitch, stillFilteredSql } from "./pitches";
import { queueIntroRead } from "./intro-reads";
import { PROMPT_VERSION, SCHEMA_VERSION } from "../ai/sorter";
import type { Classification, SortInput } from "../ai/sorter";
import type { Conversation, Person } from "../types";
/** Conversations waiting to be sorted, newest first. Those without an answer
 * that still holds come first: never sorted, or with a reply the last answer
 * never saw. The rest are `settled`: their cards keep the last answer until
 * the new one is in (see sortHolds). `skip` leaves out conversations already
 * tried, and `settled: false` leaves out the settled ones. An email
 * conversation whose emails are all gone from Gmail has nothing left to sort:
 * asking Gmail for it again would only fail. */
export async function pendingClassifications(
  limit = 10,
  { skip = [], settled = true }: { skip?: string[]; settled?: boolean } = {},
) {
  return withCrmTransaction(async (c, u) => {
    await c.query(
      "UPDATE crm_conversations SET ai_status='pending',ai_attempts=0,ai_next_attempt_at=NULL,ai_version=$2,revision=revision+1 WHERE user_id=$1 AND archived_at IS NULL AND NOT hidden_by_user AND ai_version IS DISTINCT FROM $2",
      [u, `${PROMPT_VERSION}:${SCHEMA_VERSION}`],
    );
    return (
      await c.query<Conversation & { settled: boolean }>(
        "SELECT * FROM (SELECT x.*,needs_reply IS NOT NULL AND followup_needed IS NOT NULL AND NOT COALESCE(last_inbound_at>wait_based_on,last_inbound_at IS NOT NULL) AS settled FROM crm_conversations x WHERE user_id=$1 AND archived_at IS NULL AND NOT hidden_by_user AND (channel<>'email' OR message_count>0) AND ((ai_status IN ('pending','failed','skipped') AND ai_attempts<5) OR (ai_status='done' AND ai_version IS DISTINCT FROM $3)) AND (ai_next_attempt_at IS NULL OR ai_next_attempt_at<=now()) AND NOT id=ANY($4::uuid[])) q WHERE $5 OR NOT settled ORDER BY settled,last_message_at DESC NULLS LAST,id LIMIT $2",
        [u, limit, `${PROMPT_VERSION}:${SCHEMA_VERSION}`, skip, settled],
      )
    ).rows;
  });
}
/** The AI already answered exactly this input: keep that answer instead of
 * asking again. Not when new mail has reset what it decided. */
export async function reuseClassification(
  owner: string,
  id: string,
  expectedRevision: number,
  inputHash: string,
) {
  return withSourceLease(
    owner,
    async (c, u) =>
      (
        await c.query(
          "UPDATE crm_conversations SET ai_status='done',ai_next_attempt_at=NULL,ai_last_error=NULL,ai_version=$5,updated_at=now() WHERE user_id=$1 AND id=$2 AND revision=$3 AND ai_input_hash=$4 AND is_business IS NOT NULL AND needs_reply IS NOT NULL AND followup_needed IS NOT NULL AND NOT hidden_by_user AND archived_at IS NULL",
          [
            u,
            id,
            expectedRevision,
            inputHash,
            `${PROMPT_VERSION}:${SCHEMA_VERSION}`,
          ],
        )
      ).rowCount === 1,
  );
}
/** Records what the AI will read next time if nothing changes: its answer
 * itself fills in people's relationship and titles. */
export async function rememberClassificationInput(
  owner: string,
  id: string,
  expectedRevision: number,
  inputHash: string,
) {
  await withSourceLease(owner, (c, u) =>
    c.query(
      "UPDATE crm_conversations SET ai_input_hash=$4 WHERE user_id=$1 AND id=$2 AND revision=$3 AND ai_status='done'",
      [u, id, expectedRevision, inputHash],
    ),
  );
}
export async function classificationContext(id: string) {
  return withCrmTransaction(async (c, u) => {
    const conversation = (
      await c.query<Conversation>(
        "SELECT * FROM crm_conversations WHERE user_id=$1 AND id=$2",
        [u, id],
      )
    ).rows[0];
    const people = (
      await c.query<Person>(
        "SELECT p.* FROM crm_people p JOIN crm_conversation_people cp ON cp.user_id=p.user_id AND cp.person_id=p.id WHERE cp.user_id=$1 AND cp.conversation_id=$2",
        [u, id],
      )
    ).rows;
    const identities = (
      await c.query<{ person_id: string; kind: string; value: string }>(
        "SELECT i.person_id,i.kind,i.value FROM crm_person_identities i JOIN crm_conversation_people cp ON cp.user_id=i.user_id AND cp.person_id=i.person_id WHERE cp.user_id=$1 AND cp.conversation_id=$2",
        [u, id],
      )
    ).rows;
    // The user's own auto-replies are left out: their time away says nothing
    // about the people they went to.
    const messages = (
      await c.query<{
        direction: string;
        message_kind: string;
        sent_at: string;
        from_value: string;
        body_text: string | null;
        external_id: string;
        source_thread_id: string;
      }>(
        `SELECT direction,message_kind,sent_at,from_value,body_text,external_id,source_thread_id FROM crm_messages m WHERE user_id=$1 AND conversation_id=$2 AND source_available AND excluded_reason IS NULL AND NOT(${OWN_AUTO_REPLY_SQL}) ORDER BY sent_at DESC,id DESC LIMIT 10`,
        [u, id],
      )
    ).rows.reverse();
    const candidates = await dealCandidates(c, u, id);
    return { conversation, people, identities, messages, candidates };
  });
}
export async function applyClassification(
  owner: string,
  id: string,
  expectedRevision: number,
  result: Classification,
  inputHash: string,
  attempts: number,
) {
  return withSourceLease(owner, async (c, u) => {
    const row = (
      await c.query<Conversation>(
        `SELECT x.*,${WAIT_FROM_OWN_AUTO_REPLY_SQL} AS wait_from_own_auto_reply FROM crm_conversations x WHERE x.user_id=$1 AND x.id=$2 FOR UPDATE`,
        [u, id],
      )
    ).rows[0];
    if (
      !row ||
      row.revision !== expectedRevision ||
      row.hidden_by_user ||
      row.archived_at
    )
      return false;
    // A cold pitch from a stranger the user never answered stays out of the
    // CRM, as a personal email does. Only when every check agrees: otherwise
    // the answer is applied as it always was.
    const pitch = await isPitch(c, u, row, result);
    // The user's own time away, saved before their auto-replies were left
    // out, is no wait: it never carries over, and its reach-outs go.
    const own = !!row.wait_from_own_auto_reply;
    // OOO and delivery reports cannot make an established business thread
    // disappear. A wait carries over whole: its date with its reason.
    if (row.is_business && result.latest_message_kind !== "human") {
      const kept = result.wait_until || own ? result : row;
      result = {
        ...result,
        is_business: true,
        needs_reply: row.needs_reply ?? result.needs_reply,
        wait_until: kept.wait_until,
        wait_reason: kept.wait_reason,
      } as Classification;
    }
    // An email the user put on a deal stays on it: the AI can't call it
    // personal and hide it, and its guess at who these people are isn't used.
    const overruled = row.deal_link_source === "user" && !result.is_business;
    if (overruled) result = { ...result, is_business: true } as Classification;
    // A pitch the user brought in (kept) stays business too, so the AI can't
    // hide it again. Its guess at who these people are still stands.
    if (row.pitch === "kept" && !result.is_business)
      result = { ...result, is_business: true } as Classification;
    // A wait is based on the last message the sorter saw, which is never the
    // user's own auto-reply. A pitch is stored as not business, so hidden,
    // and marked filtered; any other answer clears a filtered mark (a kept
    // one stays).
    await c.query(
      `UPDATE crm_conversations SET is_business=$3,relationship_hint=$4,ai_summary=$5,ai_label=$6,needs_reply=$7,wait_until=$8,wait_reason=$9,wait_based_on=COALESCE((SELECT max(m.sent_at) FROM crm_messages m WHERE m.user_id=$1 AND m.conversation_id=$2 AND m.source_available AND m.excluded_reason IS NULL AND NOT(${OWN_AUTO_REPLY_SQL})),last_message_at),ai_status='done',ai_attempts=ai_attempts+$10,ai_input_hash=$11,ai_version=$12,followup_needed=$13,ai_updated_at=now(),ai_last_error=NULL,hidden=CASE WHEN hidden_by_user THEN hidden ELSE NOT $3 END,pitch=CASE WHEN $14 THEN 'filtered' WHEN pitch='filtered' THEN NULL ELSE pitch END,updated_at=now() WHERE user_id=$1 AND id=$2`,
      [
        u,
        id,
        pitch ? false : result.is_business,
        result.relationship,
        result.summary,
        result.label,
        result.needs_reply,
        result.wait_until,
        result.wait_reason,
        attempts,
        inputHash,
        `${PROMPT_VERSION}:${SCHEMA_VERSION}`,
        result.followup_needed,
        pitch,
      ],
    );
    // A pitch files nothing: no question, reach-out, people, deal or stage.
    if (pitch) {
      await filterPitch(c, u, id);
      return true;
    }
    // A conversation that holds an introduction waits for the second reader.
    if (result.has_introduction) await queueIntroRead(c, u, id);
    // A model's "not interested" is evidence for review, not authority to discard a prospect.
    if (result.not_interested)
      await c.query(
        `INSERT INTO crm_review_items(user_id,kind,source_key,payload) VALUES($1,'source_parse',$2,$3::jsonb) ON CONFLICT DO NOTHING`,
        [
          u,
          `interest:${id}:${row.source_version}`,
          JSON.stringify({
            conversation_id: id,
            reason: "Possible not interested reply; confirm before closing",
          }),
        ],
      );
    if (result.date_needs_review)
      await c.query(
        `INSERT INTO crm_review_items(user_id,kind,source_key,payload) VALUES($1,'date_choice',$2,$3::jsonb) ON CONFLICT DO NOTHING`,
        [
          u,
          `${id}:${row.source_version}`,
          JSON.stringify({
            conversation_id: id,
            reason: "Choose a date from the source message",
          }),
        ],
      );
    // A new date or a human email replaces older reach-outs. Your own time
    // away's go too, even one filed for these same emails, unless this answer
    // gives a date of its own.
    if (result.wait_until || result.latest_message_kind === "human" || own)
      await c.query(
        "UPDATE crm_followup_actions SET status='cancelled' WHERE user_id=$1 AND conversation_id=$2 AND kind='resume_contact' AND status='open' AND (source_key<>$3 OR $4)",
        [u, id, `${id}:${row.source_version}`, own && !result.wait_until],
      );
    if (result.wait_until)
      await c.query(
        `INSERT INTO crm_followup_actions(user_id,kind,conversation_id,source_key,due_on) VALUES($1,'resume_contact',$2,$3,$4) ON CONFLICT(user_id,kind,source_key) DO UPDATE SET due_on=EXCLUDED.due_on WHERE crm_followup_actions.status='open'`,
        [u, id, `${id}:${row.source_version}`, result.wait_until],
      );
    if (result.is_business) {
      await c.query(
        `UPDATE crm_people p SET hidden=CASE WHEN 'hidden'=ANY(locked_fields) OR hidden_reason='never_track' THEN hidden ELSE false END,hidden_reason=CASE WHEN 'hidden'=ANY(locked_fields) OR hidden_reason='never_track' THEN hidden_reason ELSE NULL END,relationship=CASE WHEN 'relationship'=ANY(locked_fields) OR $4 THEN relationship ELSE $3 END WHERE user_id=$1 AND EXISTS(SELECT 1 FROM crm_conversation_people cp WHERE cp.user_id=p.user_id AND cp.person_id=p.id AND cp.conversation_id=$2)`,
        [u, id, result.relationship, overruled],
      );
      for (const fact of result.people) {
        const email = fact.email ? normalizeEmail(fact.email) : null;
        if (!email) continue;
        const person = (
          await c.query<Person>(
            "SELECT p.* FROM crm_people p JOIN crm_person_identities i ON i.user_id=p.user_id AND i.person_id=p.id JOIN crm_conversation_people cp ON cp.user_id=p.user_id AND cp.person_id=p.id WHERE p.user_id=$1 AND i.kind='email' AND i.value=$2 AND cp.conversation_id=$3 AND p.archived_at IS NULL",
            [u, email, id],
          )
        ).rows[0];
        if (!person) continue;
        await c.query(
          "UPDATE crm_people SET title=CASE WHEN 'title'=ANY(locked_fields) THEN title ELSE COALESCE($3,title) END WHERE user_id=$1 AND id=$2",
          [u, person.id, fact.title],
        );
        for (const identity of [
          { kind: "phone" as const, value: fact.phone },
          { kind: "linkedin" as const, value: fact.linkedin_url },
        ]) {
          if (!identity.value || person.locked_fields.includes(identity.kind))
            continue;
          const normalized = normalizeIdentity({
            ...identity,
            value: identity.value,
          });
          if (!normalized) continue;
          const conflict = await c.query(
            "SELECT person_id FROM crm_person_identities WHERE user_id=$1 AND kind=$2 AND value=$3 AND person_id<>$4",
            [u, normalized.kind, normalized.value, person.id],
          );
          if (conflict.rowCount) {
            await c.query(
              `INSERT INTO crm_review_items(user_id,kind,source_key,payload) VALUES($1,'identity_match',$2,$3::jsonb) ON CONFLICT DO NOTHING`,
              [
                u,
                `${id}:${normalized.kind}:${normalized.value}`,
                JSON.stringify({
                  reason: "extracted_identity_conflict",
                  candidate_ids: [
                    person.id,
                    ...conflict.rows.map((p) => p.person_id),
                  ],
                  identities: [normalized],
                }),
              ],
            );
            continue;
          }
          await c.query(
            "INSERT INTO crm_person_identities(user_id,person_id,kind,value,source) VALUES($1,$2,$3,$4,'ai_signature') ON CONFLICT DO NOTHING",
            [u, person.id, normalized.kind, normalized.value],
          );
        }
        if (
          !person.company_id &&
          !person.locked_fields.includes("company_id") &&
          fact.company_name
        ) {
          const companies = await c.query<{ id: string }>(
            "SELECT id FROM crm_companies WHERE user_id=$1 AND lower(regexp_replace(btrim(name),'\\s+',' ','g'))=$2 AND archived_at IS NULL LIMIT 2",
            [u, normalizeName(fact.company_name)],
          );
          if (companies.rowCount === 1)
            await c.query(
              "UPDATE crm_people SET company_id=$3 WHERE user_id=$1 AND id=$2",
              [u, person.id, companies.rows[0].id],
            );
        }
      }
    }
    const dealId = await linkConversationDeal(c, u, id);
    if (
      dealId &&
      result.stage_change.confidence === "high" &&
      result.stage_change.to_stage &&
      row.last_message_at
    )
      await moveStageInTransaction(
        c,
        u,
        dealId,
        result.stage_change.to_stage,
        null,
        {
          sourceKey: `${id}:${row.source_version}`,
          conversationId: id,
          at: row.last_message_at,
          reason: result.stage_change.reason ?? result.summary,
        },
      );
    return true;
  });
}
/** A sort that failed shows the conversation as business, as the rules
 * alone would. A filtered pitch stays as it was while the checks that need
 * no AI still hold; otherwise it is shown like any other, and the mark goes. */
export async function classificationFailed(
  owner: string,
  id: string,
  revision: number,
  attempts: number,
  reason: string,
) {
  return withSourceLease(owner, async (c, u) => {
    await c.query(
      `UPDATE crm_conversations x SET ai_status='failed',ai_attempts=least(5,x.ai_attempts+$4),ai_next_attempt_at=now()+make_interval(secs=>least(3600,60*power(2,x.ai_attempts)::int)),ai_last_error=$5,is_business=CASE WHEN s.held THEN x.is_business ELSE true END,hidden=CASE WHEN x.hidden_by_user OR s.held THEN x.hidden ELSE false END,pitch=CASE WHEN x.pitch='filtered' AND NOT s.held THEN NULL ELSE x.pitch END FROM (SELECT ${stillFilteredSql("y")} AS held FROM crm_conversations y WHERE y.user_id=$1 AND y.id=$2) s WHERE x.user_id=$1 AND x.id=$2 AND x.revision=$3`,
      [u, id, revision, attempts, reason.slice(0, 100)],
    );
    await revealRulesOnly(c, u, id);
  });
}
import type { PoolClient } from "pg";
/** Shows the people of conversations the AI can't sort (it's off, or gave
 * up), as the rules alone would. A filtered pitch that still passes the
 * checks that need no AI shows nobody. */
async function revealRulesOnly(c: PoolClient, u: string, id?: string) {
  await c.query(
    `UPDATE crm_people p SET hidden=false,hidden_reason=NULL WHERE user_id=$1 AND NOT('hidden'=ANY(locked_fields)) AND hidden_reason IN ('unclassified','personal') AND EXISTS(SELECT 1 FROM crm_conversation_people cp JOIN crm_conversations x ON x.user_id=cp.user_id AND x.id=cp.conversation_id JOIN crm_settings s ON s.user_id=x.user_id WHERE cp.user_id=p.user_id AND cp.person_id=p.id AND ($2::uuid IS NULL OR x.id=$2) AND NOT x.hidden_by_user AND x.archived_at IS NULL AND NOT ${stillFilteredSql("x")} AND (NOT s.ai_enabled OR x.ai_attempts>=5 OR x.ai_status='failed'))`,
    [u, id ?? null],
  );
}
/** With the AI off, what waits to be sorted is shown as business, but a
 * filtered pitch stays out while the checks that need no AI still hold;
 * otherwise it is shown like any other, and the mark goes. */
export async function rulesOnlyFallback(owner: string) {
  return withSourceLease(owner, async (c, u) => {
    await c.query(
      `UPDATE crm_conversations x SET is_business=true,ai_status='skipped',hidden=false,pitch=CASE WHEN x.pitch='filtered' THEN NULL ELSE x.pitch END WHERE user_id=$1 AND NOT hidden_by_user AND archived_at IS NULL AND ai_status<>'done' AND NOT ${stillFilteredSql("x")} AND EXISTS(SELECT 1 FROM crm_settings WHERE user_id=$1 AND NOT ai_enabled)`,
      [u],
    );
    await revealRulesOnly(c, u);
  });
}
export function inputFromContext(
  data: Awaited<ReturnType<typeof classificationContext>>,
  texts: Map<string, string>,
): SortInput {
  return {
    participants: data.people.map((p) => ({
      name: p.name,
      email:
        data.identities.find((i) => i.person_id === p.id && i.kind === "email")
          ?.value ?? "",
    })),
    messages: data.messages.map((m) => ({
      direction: m.direction,
      kind: m.message_kind,
      date: new Date(m.sent_at).toISOString(),
      sender: m.from_value,
      text: texts.get(m.external_id) ?? m.body_text ?? "",
    })),
    context: data.people.map((p) => ({
      name: p.name,
      title: p.title,
      relationship: p.relationship,
      company_id: p.company_id,
    })),
    candidateDeals: data.candidates.map((d) => ({
      id: d.id,
      name: d.name,
      stage: d.stage,
    })),
  };
}
