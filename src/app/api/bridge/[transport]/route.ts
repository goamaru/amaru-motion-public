import { createMcpHandler, withMcpAuth } from "mcp-handler";
import type { AuthInfo } from "@modelcontextprotocol/sdk/server/auth/types.js";
import { TOOL_INPUT_SCHEMAS } from "@/lib/bridge-tool-schemas";
import { executeTool, TOOL_DEFINITIONS } from "@/lib/ai-tools";
import { getBridgeSecret } from "@/lib/assistant-backend";
import { secretsMatch } from "@/lib/bridge-auth";

export const runtime = "nodejs";


function descriptionFor(name: string): string {
  return TOOL_DEFINITIONS.find((t) => t.function.name === name)?.function.description ?? name;
}

const handler = createMcpHandler(
  (server) => {
    for (const [name, inputSchema] of Object.entries(TOOL_INPUT_SCHEMAS)) {
      server.registerTool(
        name,
        { title: name, description: descriptionFor(name), inputSchema },
        async (args: Record<string, unknown>) => {
          const result = await executeTool(name, args);
          return {
            content: [{ type: "text" as const, text: JSON.stringify(result) }],
            isError: !result.success,
          };
        }
      );
    }
  },
  { serverInfo: { name: "motion", version: "1.0.0" }, capabilities: { tools: {} } },
  { basePath: "/api/bridge" }
);

const verifyToken = async (_req: Request, bearerToken?: string): Promise<AuthInfo | undefined> => {
  if (!bearerToken) return undefined;
  let secret: string;
  try {
    secret = await getBridgeSecret();
  } catch {
    return undefined;
  }
  if (!secretsMatch(bearerToken, secret)) return undefined;
  return { token: bearerToken, scopes: ["motion:tools"], clientId: "motion-claude-cli" };
};

const authHandler = withMcpAuth(handler, verifyToken, { required: true });

export { authHandler as GET, authHandler as POST };
