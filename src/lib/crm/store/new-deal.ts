import type { PoolClient } from "pg";
import { CrmError, type Deal, type Stage } from "../types";
import { insertRate } from "./billing";
import type { NewDeal } from "./records";

/**
 * A new deal, made the one way Add deal, the email's Add to pipeline card and
 * KITT all make one. `fields` are the deal's own boxes. Who it is with is the
 * caller's: its company, `companyId`, here, and its people, which the caller
 * adds in the same transaction.
 * - It starts in the stage picked, any one Settings has, however the deal is
 *   priced (D34), else the first open stage.
 * - A stage picked other than the first open one is the user's, set as a hand
 *   move sets it, so the AI leaves it alone for 7 days (D16).
 * - An ongoing deal has no Value. One given becomes its first rate, as when a
 *   fixed deal turns ongoing, and the Value is locked so an import can't
 *   write one.
 */
export async function insertDeal(
  c: PoolClient,
  u: string,
  fields: NewDeal,
  { companyId }: { companyId: string | null },
): Promise<Deal> {
  await c.query(
    "INSERT INTO crm_settings(user_id) VALUES($1) ON CONFLICT DO NOTHING",
    [u],
  );
  const stages = (
    await c.query<{ stages: Stage[] }>(
      "SELECT stages FROM crm_settings WHERE user_id=$1",
      [u],
    )
  ).rows[0].stages;
  const first = stages.find((s) => s.kind === "open");
  if (!first)
    throw new CrmError("Configure an open stage before adding a deal.");
  const { stage = first.key, value_cents: value, ...rest } = fields;
  if (!stages.some((s) => s.key === stage))
    throw new CrmError("Choose one of your configured stages.");
  const ongoing = fields.pricing === "ongoing";
  const entries: Array<[string, unknown]> = [
    ...Object.entries(rest),
    ["company_id", companyId],
    ["stage", stage],
  ];
  if (ongoing) entries.push(["locked_fields", ["value_cents"]]);
  else if (value !== undefined) entries.push(["value_cents", value]);
  const columns = entries.map(([key]) => key),
    values = entries.map((_, i) => `$${i + 2}`);
  if (stage !== first.key) {
    columns.push("stage_user_changed_at", "stage_evidence_at");
    values.push("now()", "now()");
  }
  const deal = (
    await c.query<Deal>(
      `INSERT INTO crm_deals(user_id,${columns.join(",")},source) VALUES($1,${values.join(",")},'manual') RETURNING *`,
      [u, ...entries.map(([, v]) => v)],
    )
  ).rows[0];
  if (ongoing && value != null)
    await insertRate(c, u, deal.id, {
      name: "Rate",
      amount_cents: value,
      unit: "flat",
    });
  return deal;
}
