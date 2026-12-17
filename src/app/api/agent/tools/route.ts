import { NextRequest, NextResponse } from "next/server";
import { withAgentUser } from "@/lib/service-auth";
import { TOOL_DEFINITIONS, executeTool } from "@/lib/ai-tools";

export async function GET(req: NextRequest) {
  return withAgentUser(req, async () => {
    return NextResponse.json({ tools: TOOL_DEFINITIONS });
  });
}

export async function POST(req: NextRequest) {
  return withAgentUser(req, async () => {
    try {
      const body = (await req.json()) as {
        tool?: string;
        args?: Record<string, unknown>;
      };

      if (!body.tool?.trim()) {
        return NextResponse.json({ error: "tool is required" }, { status: 400 });
      }

      const result = await executeTool(body.tool.trim(), body.args ?? {});
      return NextResponse.json(result, { status: result.success ? 200 : 400 });
    } catch (error) {
      return NextResponse.json(
        {
          error:
            error instanceof Error
              ? error.message
              : "Failed to execute tool",
        },
        { status: 500 }
      );
    }
  });
}
