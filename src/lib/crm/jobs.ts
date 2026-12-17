import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { withCrmRead, withCrmTransaction } from "./store/transaction";
import {
  createRecord,
  editRecord,
  getRecord,
  recordKind,
  personCreate,
  personPatch,
  companyPatch,
  dealPatch,
  dealCreate,
} from "./store/records";
import { moveDeal } from "./store/deals";
import { logActivity, activitySchema } from "./store/activity";
import { refreshSummary, meetingPrep } from "./summaries";
import { CrmError } from "./types";
import { dayInNewYork } from "./dates";
const actionSchema = z.strictObject({
  action: z.enum(["create", "edit", "move_deal", "log"]),
  record_type: recordKind,
  record_id: z.uuid().nullable(),
  fields: z.record(z.string(), z.unknown()),
  reason: z.string().max(1000),
});
export async function proposeAction(
  input: unknown,
  conversationKey: string,
  requestKey: string,
) {
  const value = actionSchema.parse(input);
  let revision: number | null = null;
  if (["edit", "move_deal"].includes(value.action)) {
    if (!value.record_id) throw new CrmError("Choose a record.");
    const record = await getRecord(value.record_type, value.record_id);
    revision = "revision" in record ? record.revision : null;
  }
  if (value.action === "edit")
    (value.record_type === "people"
      ? personPatch
      : value.record_type === "companies"
        ? companyPatch
        : dealPatch
    ).parse(value.fields);
  if (value.action === "move_deal") {
    if (value.record_type !== "deals")
      throw new CrmError("Stage changes require a deal.");
    z.strictObject({ stage: z.string().max(40) }).parse(value.fields);
  }
  if (value.action === "log") activitySchema.parse(value.fields);
  // Checked as the forms are, so what KITT prepares saves when approved.
  if (value.action === "create")
    (value.record_type === "people"
      ? // Add person's question about a namesake is the form's own.
        personCreate.omit({ same_name: true })
      : value.record_type === "companies"
        ? companyPatch.required({ name: true })
        : dealCreate
    ).parse(value.fields);
  const expectedUpdatedAt = value.record_id
    ? await withCrmTransaction(
        async (c, u) =>
          (
            await c.query(
              `SELECT updated_at::text AS version FROM ${value.record_type === "people" ? "crm_people" : value.record_type === "companies" ? "crm_companies" : "crm_deals"} WHERE user_id=$1 AND id=$2`,
              [u, value.record_id],
            )
          ).rows[0]?.version ?? null,
      )
    : null;
  const trigger = createHash("sha256")
    .update(JSON.stringify([conversationKey, requestKey, value]))
    .digest("hex");
  return withCrmTransaction(
    async (c, u) =>
      (
        await c.query(
          "INSERT INTO crm_agent_runs(user_id,conversation_key,trigger_key,kind,status,input) VALUES($1,$2,$3,'user_action','needs_review',$4) ON CONFLICT(user_id,trigger_key) DO UPDATE SET trigger_key=EXCLUDED.trigger_key RETURNING id,status,input",
          [
            u,
            conversationKey,
            trigger,
            JSON.stringify({ ...value, revision, expectedUpdatedAt }),
          ],
        )
      ).rows[0],
  );
}
export async function agentRuns() {
  return withCrmRead(
    async (c, u) =>
      (
        await c.query(
          "SELECT id,kind,status,input,result_refs,attempts,error_code,created_at FROM crm_agent_runs WHERE user_id=$1 ORDER BY created_at DESC,id DESC LIMIT 100",
          [u],
        )
      ).rows,
  );
}
/** Action and receipt commit together. A repeated approval returns the same result. */
export async function approveAction(id: string, approve: boolean) {
  z.uuid().parse(id);
  return withCrmTransaction(async (c, u) => {
    const run = (
      await c.query(
        "SELECT * FROM crm_agent_runs WHERE user_id=$1 AND id=$2 AND kind='user_action' FOR UPDATE",
        [u, id],
      )
    ).rows[0];
    if (!run) throw new CrmError("Pending action not found.", 404);
    const receipt = (
      await c.query(
        "SELECT result FROM crm_action_receipts WHERE user_id=$1 AND action_key=$2",
        [u, id],
      )
    ).rows[0];
    if (receipt) return { replayed: true, ...receipt.result };
    if (run.status !== "needs_review")
      throw new CrmError("This action is no longer pending.", 409);
    if (!approve) {
      await c.query(
        "UPDATE crm_agent_runs SET status='done',result_refs='{\"dismissed\":true}',completed_at=now() WHERE user_id=$1 AND id=$2",
        [u, id],
      );
      return { dismissed: true };
    }
    const {
      revision: storedRevision,
      expectedUpdatedAt,
      ...actionInput
    } = run.input;
    void storedRevision;
    const v = actionSchema.parse(actionInput);
    if (v.action === "edit") {
      const current = (
        await c.query(
          `SELECT updated_at::text AS version FROM ${v.record_type === "people" ? "crm_people" : v.record_type === "companies" ? "crm_companies" : "crm_deals"} WHERE user_id=$1 AND id=$2 FOR UPDATE`,
          [u, v.record_id],
        )
      ).rows[0];
      if (!current || current.version !== expectedUpdatedAt)
        throw new CrmError(
          "This record changed after KITT prepared the action. Ask KITT to prepare it again.",
          409,
        );
    }
    let result: unknown;
    if (v.action === "create")
      result = await createRecord(v.record_type, v.fields);
    else if (v.action === "edit")
      result = await editRecord(v.record_type, v.record_id!, v.fields);
    else if (v.action === "move_deal")
      result = await moveDeal(v.record_id!, {
        stage: v.fields.stage,
        revision: run.input.revision,
      });
    else result = await logActivity(v.fields);
    await c.query(
      "INSERT INTO crm_action_receipts(user_id,action_key,action,result) VALUES($1,$2,$3,$4)",
      [u, id, v.action, JSON.stringify({ result })],
    );
    await c.query(
      "UPDATE crm_agent_runs SET status='done',result_refs=$3,completed_at=now() WHERE user_id=$1 AND id=$2",
      [u, id, JSON.stringify({ result })],
    );
    return { result };
  });
}
export async function queueProactiveJobs() {
  return withCrmTransaction(async (c, u) => {
    const allowed = (
      await c.query(
        "SELECT proactive_enabled AND ai_enabled AS enabled FROM crm_settings WHERE user_id=$1",
        [u],
      )
    ).rows[0]?.enabled;
    if (!allowed) return 0;
    const meetings = (
      await c.query(
        "SELECT id FROM crm_meetings WHERE user_id=$1 AND eligible AND starts_at>now() AND starts_at<now()+interval '2 days' AND (prep_at IS NULL OR prep_at<now()-interval '1 day') ORDER BY starts_at LIMIT 10",
        [u],
      )
    ).rows;
    const summaries = (
      await c.query(
        "SELECT id,record_type FROM (SELECT id,'companies' AS record_type,summary_checked_at FROM crm_companies WHERE user_id=$1 AND archived_at IS NULL UNION ALL SELECT id,'deals' AS record_type,summary_checked_at FROM crm_deals WHERE user_id=$1 AND archived_at IS NULL) records WHERE summary_checked_at IS NULL OR summary_checked_at<now()-interval '1 day' ORDER BY summary_checked_at NULLS FIRST,id LIMIT 20",
        [u],
      )
    ).rows;
    for (const job of [
      ...meetings.map((m) => ({ kind: "meeting_prep", id: m.id })),
      ...summaries.map((m) => ({
        kind: "summary",
        id: m.id,
        record_type: m.record_type,
      })),
    ])
      await c.query(
        "INSERT INTO crm_agent_runs(user_id,conversation_key,trigger_key,kind,input) VALUES($1,'proactive',$2,$3,$4) ON CONFLICT DO NOTHING",
        [
          u,
          `${dayInNewYork()}:${job.kind}:${job.id}`,
          job.kind,
          JSON.stringify(job),
        ],
      );
    return meetings.length + summaries.length;
  });
}
export async function processProactiveJobs(
  deadline = Date.now() + 45000,
  signal?: AbortSignal,
) {
  await queueProactiveJobs();
  let completed = 0;
  while (Date.now() < deadline - 12000 && !signal?.aborted) {
    const owner = randomUUID();
    const run = await withCrmTransaction(
      async (c, u) =>
        (
          await c.query(
            "UPDATE crm_agent_runs SET status='running',lock_owner=$2,lock_until=clock_timestamp()+interval '6 minutes',attempts=attempts+1,started_at=now() WHERE user_id=$1 AND id=(SELECT id FROM crm_agent_runs WHERE user_id=$1 AND kind<>'user_action' AND status IN ('queued','running','failed') AND attempts<5 AND next_attempt_at<=now() AND (lock_until IS NULL OR lock_until<=clock_timestamp()) AND EXISTS(SELECT 1 FROM crm_settings WHERE user_id=$1 AND proactive_enabled AND ai_enabled) ORDER BY created_at,id LIMIT 1 FOR UPDATE SKIP LOCKED) RETURNING *",
            [u, owner],
          )
        ).rows[0],
    );
    if (!run) break;
    try {
      const bounded = AbortSignal.any([
        AbortSignal.timeout(Math.max(1, deadline - Date.now() - 3000)),
        ...(signal ? [signal] : []),
      ]);
      const commitGuard = async () => {
        await withCrmTransaction(async (c, u) => {
          const held = await c.query(
            "SELECT id FROM crm_agent_runs WHERE user_id=$1 AND id=$2 AND lock_owner=$3 AND lock_until>clock_timestamp() AND status='running' FOR UPDATE",
            [u, run.id, owner],
          );
          if (!held.rowCount) throw new CrmError("Job lease expired.", 409);
        });
      };
      const result =
        run.kind === "summary"
          ? await refreshSummary(
              run.input.record_type,
              run.input.id,
              bounded,
              undefined,
              commitGuard,
            )
          : await meetingPrep(run.input.id, bounded, commitGuard);
      await withCrmTransaction((c, u) =>
        c.query(
          "UPDATE crm_agent_runs SET status='done',result_refs=$4,completed_at=now(),lock_owner=NULL,lock_until=NULL WHERE user_id=$1 AND id=$2 AND lock_owner=$3 AND lock_until>clock_timestamp()",
          [u, run.id, owner, JSON.stringify(result)],
        ),
      );
      completed++;
    } catch {
      await withCrmTransaction((c, u) =>
        c.query(
          "UPDATE crm_agent_runs SET status='failed',error_code='job_failed',next_attempt_at=now()+make_interval(secs=>60*power(2,attempts)::int),lock_owner=NULL,lock_until=NULL WHERE user_id=$1 AND id=$2 AND lock_owner=$3 AND lock_until>clock_timestamp()",
          [u, run.id, owner],
        ),
      );
    }
  }
  return { completed };
}
