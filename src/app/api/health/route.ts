import { pool } from "@/lib/db";
import { checkAssistantHealth } from "@/lib/assistant-provider";
import { getAssistantBackend } from "@/lib/assistant-backend";
import { checkClaudeHealth } from "@/lib/claude-cli";

export async function GET() {
  const checks: Record<string, { ok: boolean; detail?: string }> = {};

  // Check PostgreSQL
  try {
    const result = await pool.query("SELECT 1 as check");
    checks.postgres = { ok: result.rows.length === 1 };
  } catch (err) {
    checks.postgres = {
      ok: false,
      detail: err instanceof Error ? err.message : "Unknown error",
    };
  }

  // Check the active assistant backend
  const backend = await getAssistantBackend();
  if (backend === "claude") {
    const claudeStatus = await checkClaudeHealth();
    checks.claude = { ok: claudeStatus.available, detail: claudeStatus.detail };
  } else {
    const status = await checkAssistantHealth();
    checks[status.backend] = { ok: status.available, detail: status.detail };
  }

  const allHealthy = Object.values(checks).every((c) => c.ok);

  return Response.json(
    { status: allHealthy ? "healthy" : "degraded", checks },
    { status: allHealthy ? 200 : 503 }
  );
}
