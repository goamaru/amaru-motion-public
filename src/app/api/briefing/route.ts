import { NextResponse } from "next/server";
import { requireAuth } from "@/lib/auth-guard";
import { buildBriefingData } from "@/lib/briefing";

// Home sends `?fresh=1` after it changes something: a briefing built after the change, not the 15-second copy.
// Every other caller reads without it and keeps the copy.
export async function GET(request: Request) {
  const authError = await requireAuth();
  if (authError) return authError;
  const fresh = new URL(request.url).searchParams.get("fresh") === "1";
  return NextResponse.json(await buildBriefingData({ fresh }));
}
