import { NextResponse } from "next/server";
import { requireAuth } from "@/lib/auth-guard";
import { getRawMessage, getRawMessageBytes } from "@/lib/google-gmail";
import { streamInPieces } from "@/lib/stream-in-pieces";
import { errorForLog } from "@/lib/log-error";

/**
 * GET /api/email/[messageId]/original — Get the raw MIME source for a message.
 * `?format=eml` downloads it byte for byte as an .eml file instead.
 */
export async function GET(
  req: Request,
  { params }: { params: Promise<{ messageId: string }> }
) {
  const authError = await requireAuth();
  if (authError) return authError;

  try {
    const { messageId } = await params;

    if (new URL(req.url).searchParams.get("format") === "eml") {
      const bytes = await getRawMessageBytes(messageId);
      // Streamed: Vercel caps buffered function responses at 4.5 MB, and an
      // email carrying its attachments easily outgrows that.
      return new Response(streamInPieces(bytes), {
        headers: {
          "Content-Type": "message/rfc822",
          // The bytes include the sender's HTML; never render them in place.
          "Content-Disposition": "attachment",
          "X-Content-Type-Options": "nosniff",
        },
      });
    }

    const raw = await getRawMessage(messageId);
    return NextResponse.json({ raw });
  } catch (error) {
    console.error("Failed to fetch original message:", errorForLog(error));
    return NextResponse.json(
      {
        error:
          error instanceof Error ? error.message : "Failed to fetch original message",
      },
      { status: 500 }
    );
  }
}
