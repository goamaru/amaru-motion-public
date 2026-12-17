import { timeline } from "./store/activity";
import { createHash } from "node:crypto";
import { z } from "zod";
import { withCrmRead, withCrmTransaction } from "./store/transaction";
import { summarizeFacts } from "./ai/sorter";
import { withSourceLease } from "./store/source-state";
import { CrmError } from "./types";
import { onlyFromPitchesSql } from "./store/pitches";
const hash = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");
export async function summaryFacts(kind: "companies" | "deals", id: string) {
  z.uuid().parse(id);
  return withCrmTransaction(async (c, u) => {
    const table = kind === "companies" ? "crm_companies" : "crm_deals",
      record = (
        await c.query(
          // updated_at as text too: a JavaScript date drops its
          // microseconds, and the save would never find the record as it was.
          `SELECT *,updated_at::text AS version FROM ${table} WHERE user_id=$1 AND id=$2 AND archived_at IS NULL`,
          [u, id],
        )
      ).rows[0];
    if (!record) throw new CrmError("Record not found.", 404);
    // A filtered cold pitch, and whoever only it brought in, stays out of
    // the summary: the sync gives its sender a company, and a colleague shown
    // there keeps that company in the summaries job.
    const people = (
      await c.query(
        kind === "companies"
          ? `SELECT id,name,title,relationship,last_contact_at FROM crm_people p WHERE user_id=$1 AND company_id=$2 AND archived_at IS NULL AND NOT ${onlyFromPitchesSql("p")} ORDER BY id LIMIT 30`
          : "SELECT p.id,p.name,p.title,p.relationship,p.last_contact_at FROM crm_people p JOIN crm_deal_people dp ON dp.user_id=p.user_id AND dp.person_id=p.id WHERE p.user_id=$1 AND dp.deal_id=$2 ORDER BY p.id LIMIT 30",
        [u, id],
      )
    ).rows;
    const conversations = (
      await c.query(
        `SELECT x.id,x.subject,x.ai_summary,x.last_message_at,x.wait_until,x.closed_reason,x.source_version FROM crm_conversations x WHERE x.user_id=$1 AND x.archived_at IS NULL AND x.pitch IS DISTINCT FROM 'filtered' AND ${kind === "deals" ? "x.deal_id=$2" : "EXISTS(SELECT 1 FROM crm_conversation_people cp JOIN crm_people p ON p.user_id=cp.user_id AND p.id=cp.person_id WHERE cp.user_id=x.user_id AND cp.conversation_id=x.id AND p.company_id=$2)"} ORDER BY x.last_message_at DESC NULLS LAST,x.id LIMIT 12`,
        [u, id],
      )
    ).rows;
    const activity = (await timeline({ kind, id, limit: 20 })).items
      .filter((a) => !["email", "linkedin", "text"].includes(a.kind))
      .map((a) => ({
        kind: a.kind,
        at: a.at,
        title: a.title,
        body: a.body?.slice(0, 600),
      }));
    const facts = {
      activity,
      name: record.name,
      stage: record.stage,
      next_step: record.next_step,
      notes: record.notes.slice(0, 600),
      people,
      conversations,
    };
    return { record, facts, inputHash: hash(facts) };
  });
}
export async function refreshSummary(
  kind: "companies" | "deals",
  id: string,
  signal?: AbortSignal,
  sourceOwner?: string,
  commitGuard?: () => Promise<void>,
) {
  const context = await summaryFacts(kind, id);
  await withCrmTransaction(async (c, u) => {
    await c.query(
      `UPDATE ${kind === "companies" ? "crm_companies" : "crm_deals"} SET summary_checked_at=now() WHERE user_id=$1 AND id=$2`,
      [u, id],
    );
  });
  if (
    context.record.summary_input_hash === context.inputHash ||
    (context.record.ai_summary_at &&
      new Date(context.record.ai_summary_at).getTime() > Date.now() - 86400000)
  )
    return { summary: context.record.ai_summary, cached: true };
  const summary = await summarizeFacts(
    context.facts,
    `${kind}_summary`,
    signal,
  );
  const commit = async () =>
    withCrmTransaction(async (c, u) => {
      await commitGuard?.();
      const latest = await summaryFacts(kind, id);
      if (latest.inputHash !== context.inputHash) return { stale: true };
      const saved = await c.query(
        `UPDATE ${kind === "companies" ? "crm_companies" : "crm_deals"} SET ai_summary=$3,ai_summary_at=now(),summary_input_hash=$4 WHERE user_id=$1 AND id=$2 AND updated_at::text=$5`,
        [u, id, summary, context.inputHash, context.record.version],
      );
      return saved.rowCount ? { summary } : { stale: true };
    });
  return sourceOwner ? withSourceLease(sourceOwner, commit) : commit();
}
/** Prioritize stale summaries fairly; unchanged facts cost no model call. */
export async function automaticSummaries(
  owner: string,
  signal: AbortSignal,
  canStart: () => boolean,
) {
  const pending = await withCrmTransaction(
    async (c, u) =>
      (
        await c.query<{ id: string; kind: "companies" | "deals" }>(
          `SELECT id,kind FROM (SELECT id,'companies' AS kind,summary_checked_at FROM crm_companies c WHERE user_id=$1 AND archived_at IS NULL AND EXISTS(SELECT 1 FROM crm_people p WHERE p.user_id=c.user_id AND p.company_id=c.id AND NOT p.hidden AND p.last_contact_at IS NOT NULL) UNION ALL SELECT id,'deals' AS kind,summary_checked_at FROM crm_deals WHERE user_id=$1 AND archived_at IS NULL) records WHERE summary_checked_at IS NULL OR summary_checked_at<now()-interval '1 day' ORDER BY summary_checked_at NULLS FIRST,id LIMIT 2`,
          [u],
        )
      ).rows,
  );
  for (const row of pending) {
    if (!canStart()) break;
    await refreshSummary(row.kind, row.id, signal, owner);
  }
}

export async function upcomingMeetings() {
  return withCrmRead(
    async (c, u) =>
      (
        await c.query(
          "SELECT id,google_event_id,title,starts_at,ends_at,prep_summary,prep_at FROM crm_meetings WHERE user_id=$1 AND eligible AND starts_at>now() AND starts_at<now()+interval '14 days' ORDER BY starts_at LIMIT 50",
          [u],
        )
      ).rows,
  );
}
async function meetingFacts(id: string) {
  z.uuid().parse(id);
  return withCrmTransaction(async (c, u) => {
    const meeting = (
      await c.query(
        "SELECT * FROM crm_meetings WHERE user_id=$1 AND id=$2 AND eligible",
        [u, id],
      )
    ).rows[0];
    if (!meeting) throw new CrmError("Meeting not found.", 404);
    const people = (
      await c.query(
        "SELECT p.name,p.title,p.notes,p.relationship,p.company_id,c.name AS company FROM crm_people p JOIN crm_meeting_people mp ON mp.user_id=p.user_id AND mp.person_id=p.id LEFT JOIN crm_companies c ON c.user_id=p.user_id AND c.id=p.company_id WHERE mp.user_id=$1 AND mp.meeting_id=$2 ORDER BY p.id LIMIT 20",
        [u, id],
      )
    ).rows.map((p) => ({ ...p, notes: p.notes.slice(0, 300) }));
    const conversations = (
      await c.query(
        "SELECT DISTINCT x.id,x.subject,x.ai_summary,x.last_message_at FROM crm_conversations x JOIN crm_conversation_people cp ON cp.user_id=x.user_id AND cp.conversation_id=x.id JOIN crm_meeting_people mp ON mp.user_id=cp.user_id AND mp.person_id=cp.person_id WHERE mp.user_id=$1 AND mp.meeting_id=$2 AND x.archived_at IS NULL ORDER BY x.last_message_at DESC NULLS LAST LIMIT 10",
        [u, id],
      )
    ).rows;
    const activities = (
      await c.query(
        "SELECT DISTINCT a.id,a.kind,a.occurred_at,left(a.body,1500) AS body FROM crm_activities a JOIN crm_activity_people ap ON ap.user_id=a.user_id AND ap.activity_id=a.id JOIN crm_meeting_people mp ON mp.user_id=ap.user_id AND mp.person_id=ap.person_id WHERE mp.user_id=$1 AND mp.meeting_id=$2 ORDER BY a.occurred_at DESC,a.id LIMIT 12",
        [u, id],
      )
    ).rows;
    return {
      meeting,
      facts: {
        meeting: meeting.title,
        date: meeting.starts_at,
        people,
        conversations,
        activities,
        request:
          "Prepare a concise meeting brief: context, open questions, next steps. Distinguish facts from suggested questions.",
      },
    };
  });
}
export async function meetingPrep(
  id: string,
  signal?: AbortSignal,
  commitGuard?: () => Promise<void>,
) {
  const context = await meetingFacts(id);
  const inputHash = hash(context.facts);
  if (context.meeting.prep_input_hash === inputHash)
    return { summary: context.meeting.prep_summary, cached: true };
  const summary = await summarizeFacts(context.facts, "meeting_prep", signal);
  return withCrmTransaction(async (c, u) => {
    await commitGuard?.();
    if (hash((await meetingFacts(id)).facts) !== inputHash)
      return { stale: true };
    const result = await c.query(
      "UPDATE crm_meetings SET prep_summary=$3,prep_input_hash=$4,prep_at=now() WHERE user_id=$1 AND id=$2 AND source_version=$5 AND eligible",
      [u, id, summary, inputHash, context.meeting.source_version],
    );
    return result.rowCount ? { summary } : { stale: true };
  });
}
