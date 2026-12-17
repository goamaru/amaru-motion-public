import { NextResponse } from "next/server";
import { requireAuth } from "@/lib/auth-guard";
import { requireActingUserId } from "@/lib/acting-user";
import { createChatSession, listChatSessions } from "@/lib/kitt-sessions";
export async function GET(req: Request) {
  const authError = await requireAuth(); if (authError) return authError;
  try {
    const offset = Number(new URL(req.url).searchParams.get("offset") ?? 0);
    if (!Number.isSafeInteger(offset) || offset < 0) return NextResponse.json({error:"Invalid offset"},{status:400});
    return NextResponse.json(await listChatSessions(await requireActingUserId(),offset,new URL(req.url).searchParams.get("selectedId")));
  } catch(error) { console.error("[chat/sessions]",error); return NextResponse.json({error:"Could not load sessions."},{status:500}); }
}
export async function POST() {
  const authError = await requireAuth(); if (authError) return authError;
  try { return NextResponse.json(await createChatSession(await requireActingUserId()),{status:201}); }
  catch(error) { console.error("[chat/sessions]",error); return NextResponse.json({error:"Could not create a session."},{status:500}); }
}
