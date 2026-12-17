import { withCrmRead, withCrmTransaction } from "./transaction";
import { dayInNewYork } from "../dates";
import { CrmError, type CrmSettings } from "../types";
import type { OpenAIUsage } from "@/lib/openai-responses";
// Standard Luna rates verified October 7, 2026. Bounded contexts avoid long-input tiers.
export const LUNA_INPUT_PER_MILLION = 0.1,
  LUNA_OUTPUT_PER_MILLION = 0.5;
export function lunaCost(input: number, output: number) {
  return (
    (input * LUNA_INPUT_PER_MILLION + output * LUNA_OUTPUT_PER_MILLION) /
    1_000_000
  );
}
export async function reserveUsage(
  purpose: string,
  inputBound: number,
  outputBound: number,
): Promise<string> {
  if (
    !Number.isSafeInteger(inputBound) ||
    !Number.isSafeInteger(outputBound) ||
    inputBound < 1 ||
    outputBound < 1
  )
    throw new CrmError("Invalid usage reservation.");
  return withCrmTransaction(async (c, u) => {
    await c.query(
      "INSERT INTO crm_settings(user_id) VALUES($1) ON CONFLICT DO NOTHING",
      [u],
    );
    const config = (
      await c.query<CrmSettings>(
        "SELECT * FROM crm_settings WHERE user_id=$1 FOR UPDATE",
        [u],
      )
    ).rows[0];
    if (!config.ai_enabled && purpose !== "kitt")
      throw new CrmError(
        "CRM AI is disabled; rules-only follow-ups remain available.",
        409,
      );
    if (
      inputBound > (purpose === "kitt" ? 160000 : config.ai_max_input_tokens) ||
      outputBound > (purpose === "kitt" ? 4096 : config.ai_max_output_tokens)
    )
      throw new CrmError(
        "This AI request exceeds the configured token bounds.",
        413,
      );
    const day = dayInNewYork(),
      cost = lunaCost(inputBound, outputBound);
    const usage = (
      await c.query<{ attempts: string; spend: string }>(
        "SELECT count(*) AS attempts,COALESCE(sum(COALESCE(actual_cost_usd,reserved_cost_usd)),0) AS spend FROM crm_ai_usage WHERE user_id=$1 AND budget_day=$2",
        [u, day],
      )
    ).rows[0];
    if (
      Number(usage.attempts) >= config.ai_daily_limit ||
      Number(usage.spend) + cost > Number(config.ai_daily_budget_usd)
    )
      throw new CrmError(
        "Today's CRM AI budget is reached. Rules-only follow-ups remain available.",
        429,
      );
    return (
      await c.query<{ id: string }>(
        "INSERT INTO crm_ai_usage(user_id,budget_day,purpose,reserved_cost_usd) VALUES($1,$2,$3,$4) RETURNING id",
        [u, day, purpose, cost],
      )
    ).rows[0].id;
  });
}
export async function finishUsage(id: string, usage?: OpenAIUsage) {
  return withCrmTransaction(async (c, u) => {
    if (
      usage &&
      [usage.input_tokens, usage.output_tokens, usage.total_tokens].every(
        (n) => Number.isSafeInteger(n) && n >= 0,
      )
    )
      await c.query(
        "UPDATE crm_ai_usage SET status='measured',actual_cost_usd=$3,input_tokens=$4,output_tokens=$5,completed_at=now() WHERE user_id=$1 AND id=$2 AND status<>'measured'",
        [
          u,
          id,
          lunaCost(usage.input_tokens, usage.output_tokens),
          usage.input_tokens,
          usage.output_tokens,
        ],
      );
    else
      await c.query(
        "UPDATE crm_ai_usage SET status='unknown',completed_at=now() WHERE user_id=$1 AND id=$2 AND status='reserved'",
        [u, id],
      );
  });
}
export async function usageToday() {
  return withCrmRead(
    async (c, u) =>
      (
        await c.query(
          "SELECT count(*)::int AS attempts,count(*) FILTER(WHERE status<>'measured')::int AS unmeasured,COALESCE(sum(actual_cost_usd),0)::float AS measured_usd,COALESCE(sum(reserved_cost_usd) FILTER(WHERE actual_cost_usd IS NULL),0)::float AS reserved_usd,COALESCE(sum(input_tokens),0)::bigint AS input_tokens,COALESCE(sum(output_tokens),0)::bigint AS output_tokens FROM crm_ai_usage WHERE user_id=$1 AND budget_day=$2",
          [u, dayInNewYork()],
        )
      ).rows[0],
  );
}
