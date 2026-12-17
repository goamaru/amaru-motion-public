import { NextResponse } from "next/server";
import { requireAuth } from "@/lib/auth-guard";
import { getMessage } from "@/lib/google-gmail";
import { errorForLog } from "@/lib/log-error";

/**
 * GET /api/email/[messageId] — Get full message content.
 */
export async function GET(
  _req: Request,
  { params }: { params: Promise<{ messageId: string }> }
) {
  const authError = await requireAuth();
  if (authError) return authError;
  try {
    const { messageId } = await params;
    const message = await getMessage(messageId);
    return NextResponse.json(message);
  } catch (error) {
    console.error("Failed to fetch message:", errorForLog(error));
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Failed to fetch message" },
      { status: 500 }
    );
  }
}
