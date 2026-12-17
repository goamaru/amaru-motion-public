import { randomUUID } from "node:crypto";
import { getSetting, setSetting } from "@/lib/settings";

export type AssistantBackend = "mlx" | "claude";

export async function getAssistantBackend(): Promise<AssistantBackend> {
  const value = (await getSetting("assistant_backend", "mlx")).trim().toLowerCase();
  return value === "claude" ? "claude" : "mlx";
}

export interface ClaudeConfig {
  oauthToken: string;
  model: string; // "" => let Claude Code choose the default
  binPath: string; // default "claude"
  bridgeSecret: string;
  mcpUrl: string;
}

/** Return the MCP bridge shared secret, generating + persisting one on first use. */
export async function getBridgeSecret(): Promise<string> {
  let secret = (await getSetting("mcp_bridge_secret", "")).trim();
  if (!secret) {
    secret = randomUUID();
    await setSetting("mcp_bridge_secret", secret);
  }
  return secret;
}

export async function getClaudeConfig(): Promise<ClaudeConfig> {
  const oauthToken = (await getSetting("claude_code_oauth_token", "")).trim();
  if (!oauthToken) {
    throw new Error(
      "Claude backend is selected but no OAuth token is set. Run `claude setup-token`, " +
        "then paste it into Settings (claude_code_oauth_token) or set CLAUDE_CODE_OAUTH_TOKEN."
    );
  }

  const bridgeSecret = await getBridgeSecret();
  const model = (await getSetting("claude_model", "")).trim();
  const binPath = (await getSetting("claude_bin_path", "")).trim() || "claude";
  const port = process.env.PORT ?? "3000";
  const mcpUrl =
    (await getSetting("claude_mcp_url", "")).trim() || `http://localhost:${port}/api/bridge/mcp`;

  return { oauthToken, model, binPath, bridgeSecret, mcpUrl };
}
