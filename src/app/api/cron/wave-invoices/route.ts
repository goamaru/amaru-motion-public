import { pool } from "@/lib/db";
import { ensureCrmTables } from "@/lib/crm/schema";
import { runAsUser } from "@/lib/acting-user";
import { refreshWaveInvoices } from "@/lib/crm/billing/refresh";
export const dynamic = "force-dynamic";
export const maxDuration = 300;
export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret)
    return Response.json(
      { error: "Wave invoice refresh is not configured." },
      { status: 503 },
    );
  if (req.headers.get("authorization") !== `Bearer ${secret}`)
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  const deadline = Date.now() + 240000;
  await ensureCrmTables();
  // Every owner with a linked Wave customer, whether or not Gmail sync is on.
  const owners = (
    await pool.query<{ user_id: string }>(
      "SELECT DISTINCT user_id FROM crm_deal_wave_customers ORDER BY user_id",
    )
  ).rows;
  let processed = 0,
    failed = 0,
    blocked = 0,
    checked = 0,
    customersFailed = 0;
  for (let i = 0; i < owners.length && Date.now() < deadline - 15000; i++) {
    try {
      const result = await runAsUser(owners[i].user_id, () =>
        refreshWaveInvoices({ deadline, signal: req.signal }),
      );
      checked += result.checked;
      customersFailed += result.failed;
      if (result.blocked) blocked++;
      processed++;
    } catch (error) {
      // The owner and the kind of error, never what it says: an error's words
      // can hold the Wave key or part of what Wave replied.
      const kind = error instanceof Error ? error.name : typeof error;
      console.error(
        `[wave-invoices] Refresh failed for owner ${owners[i].user_id}: ${kind}`,
      );
      failed++;
    }
  }
  return Response.json({
    owners: {
      processed,
      failed,
      blocked,
      remaining: owners.length - processed - failed,
    },
    customers: { checked, failed: customersFailed },
  });
}
