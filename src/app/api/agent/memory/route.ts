import { NextRequest, NextResponse } from "next/server";
import { withAgentUser } from "@/lib/service-auth";
import {
  appendChatMessage,
  clearChatMessages,
  listChatMessages,
} from "@/lib/chat-memory";
import { getAssistantConfig } from "@/lib/assistant-config";

export async function GET(req: NextRequest) {
  return withAgentUser(req, async () => {
    const config = await getAssistantConfig();
    if (!config.memoryEnabled) {
      return NextResponse.json(
        { error: "Assistant memory is disabled" },
        { status: 409 }
      );
    }

    const limit = Math.min(
      Math.max(Number(req.nextUrl.searchParams.get("limit") ?? "50"), 1),
      100
    );

    try {
      const messages = await listChatMessages(limit);
      return NextResponse.json({ messages });
    } catch (error) {
      return NextResponse.json(
        {
          error:
            error instanceof Error
              ? error.message
              : "Failed to load assistant memory",
        },
        { status: 500 }
      );
    }
  });
}

export async function POST(req: NextRequest) {
  return withAgentUser(req, async () => {
    const config = await getAssistantConfig();
    if (!config.memoryEnabled) {
      return NextResponse.json(
        { error: "Assistant memory is disabled" },
        { status: 409 }
      );
    }

    try {
      const body = (await req.json()) as {
        role?: "user" | "assistant";
        content?: string;
      };

      if (!body.role || !["user", "assistant"].includes(body.role)) {
        return NextResponse.json(
          { error: "role must be 'user' or 'assistant'" },
          { status: 400 }
        );
      }

      if (!body.content?.trim()) {
        return NextResponse.json({ error: "content is required" }, { status: 400 });
      }

      await appendChatMessage(body.role, body.content.trim());
      return NextResponse.json({ ok: true });
    } catch (error) {
      return NextResponse.json(
        {
          error:
            error instanceof Error
              ? error.message
              : "Failed to append assistant memory",
        },
        { status: 500 }
      );
    }
  });
}

export async function DELETE(req: NextRequest) {
  return withAgentUser(req, async () => {
    try {
      await clearChatMessages();
      return NextResponse.json({ ok: true });
    } catch (error) {
      return NextResponse.json(
        {
          error:
            error instanceof Error
              ? error.message
              : "Failed to clear assistant memory",
        },
        { status: 500 }
      );
    }
  });
}
