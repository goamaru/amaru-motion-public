import { pool } from "@/lib/db";
import { ensureCrmTables } from "@/lib/crm/schema";
import { runAsUser } from "@/lib/acting-user";
import { runCrmSync, type SyncResult } from "@/lib/crm/sync/engine";
import { processProactiveJobs } from "@/lib/crm/jobs";
import {
  nameCompaniesByAsking,
  nameCompaniesFromWebsites,
} from "@/lib/crm/store/company-names";
import { askCompanyName } from "@/lib/crm/ai/company-name";
import { publicHtml } from "@/lib/crm/enrichment";
import { sourceErrorCode } from "@/lib/crm/sync/contracts";
import { runFailed, runLogFields, SYNC_STEPS } from "@/lib/crm/sync-health";
export const dynamic = "force-dynamic";
export const maxDuration = 300;
export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret)
    return Response.json(
      { error: "CRM scheduling is not configured." },
      { status: 503 },
    );
  if (req.headers.get("authorization") !== `Bearer ${secret}`)
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  const deadline = Date.now() + 240000;
  await ensureCrmTables();
  const owners = (
    await pool.query<{ user_id: string }>(
      "SELECT s.user_id FROM crm_settings s LEFT JOIN crm_sync_state x ON x.user_id=s.user_id WHERE s.sync_enabled OR s.proactive_enabled ORDER BY x.last_run_at ASC NULLS FIRST,s.user_id",
    )
  ).rows;
  let processed = 0,
    failed = 0;
  for (let i = 0; i < owners.length && Date.now() < deadline - 15000; i++) {
    const user = owners[i];
    const slice = Math.min(
      deadline,
      Date.now() +
        Math.max(
          20000,
          Math.floor((deadline - Date.now()) / (owners.length - i)),
        ),
    );
    try {
      let outcome: SyncResult | undefined;
      await runAsUser(user.user_id, async () => {
        // Include proactive-only users in the same rotation as source backfills.
        await pool.query("INSERT INTO crm_sync_state(user_id,last_run_at) VALUES($1,clock_timestamp()) ON CONFLICT(user_id) DO UPDATE SET last_run_at=EXCLUDED.last_run_at",[user.user_id]);
        outcome = await runCrmSync({ deadline: slice - 5000, signal: req.signal });
        if (Date.now() < slice - 12000)
          await processProactiveJobs(slice, req.signal);
        // Last, in the time left, a few companies named after a domain take
        // the name their website gives itself: never ahead of email, no
        // Gmail. Its failure isn't the sync's. Logged in counts alone.
        if (Date.now() < slice - 20000)
          await nameCompaniesFromWebsites(publicHtml, {
            deadline: slice - 5000,
            signal: req.signal,
          }).then(
            (names) =>
              names.checked && console.log("[crm-sync] company names", names),
            (error) =>
              console.error("[crm-sync] company names failed", {
                code: String(sourceErrorCode(error)),
              }),
          );
        // Then those whose website gave no name are asked of the AI, by
        // their domain alone, in what time is still left.
        if (Date.now() < slice - 20000)
          await nameCompaniesByAsking(askCompanyName, {
            deadline: slice - 5000,
            signal: req.signal,
          }).then(
            (names) =>
              names.asked &&
              console.log("[crm-sync] company names asked", names),
            (error) =>
              console.error("[crm-sync] company names asked failed", {
                code: String(sourceErrorCode(error)),
              }),
          );
      });
      // Each run logs what each step did (codes and counts, never a name or
      // an address), and counts as failed when a step failed.
      const run = outcome?.run;
      if (run && runFailed(run)) {
        failed++;
        console.error("[crm-sync] run had trouble", runLogFields(run));
      } else {
        processed++;
        if (run)
          (SYNC_STEPS.some((step) => run.steps[step]?.status === "waiting")
            ? console.warn
            : console.log)("[crm-sync] run", runLogFields(run));
      }
    } catch (error) {
      failed++;
      console.error("[crm-sync] run failed", {
        code: String(sourceErrorCode(error)),
      });
    }
  }
  return Response.json({
    processed,
    failed,
    remaining: owners.length - processed - failed,
  });
}
