import { NextResponse } from "next/server";
import { requireAuth } from "@/lib/auth-guard";
import { requireActingUserId } from "@/lib/acting-user";
import { listConversationMessages } from "@/lib/chat-memory";
import { requireChatSession, ChatSessionError } from "@/lib/kitt-sessions";
export async function GET(req: Request) {
  const authError = await requireAuth(); if (authError) return authError;
  try {
    const url = new URL(req.url);
    const scope = await requireChatSession(await requireActingUserId(), url.searchParams.get("sessionId"));
    const value = Number(url.searchParams.get("limit") ?? 50);
    const limit = Number.isFinite(value) ? Math.min(Math.max(Math.floor(value),1),100) : 50;
    return NextResponse.json(await listConversationMessages(scope,limit));
  } catch(error) {
    if (error instanceof ChatSessionError) return NextResponse.json({error:error.message},{status:error.status});
    console.error("[chat/history]", error); return NextResponse.json({error:"Could not load this session."},{status:500});
  }
}
// Old clients must refresh instead of deleting every conversation.
export async function DELETE() {
  const authError = await requireAuth(); if (authError) return authError;
  return NextResponse.json({error:"Use New session to start fresh while keeping your history."},{status:405});
}
