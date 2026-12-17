import { NextResponse } from "next/server";
import { requireAuth } from "@/lib/auth-guard";
import { runTimeblock } from "@/lib/timeblock";

export async function POST(req: Request) {
  const authError = await requireAuth();
  if (authError) return authError;
  try {
    const body = await req.json();
    const commit = body.commit === true;

    const result = await runTimeblock({ commit });
    return NextResponse.json(result);
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Timeblocking failed";
    console.error("[timeblock] Error:", message);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
