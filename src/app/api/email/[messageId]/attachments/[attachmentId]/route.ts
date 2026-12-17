import { NextResponse } from "next/server";
import { requireAuth } from "@/lib/auth-guard";
import { getAttachment } from "@/lib/google-gmail";
import { streamInPieces } from "@/lib/stream-in-pieces";
import { errorForLog } from "@/lib/log-error";

/**
 * GET /api/email/[messageId]/attachments/[attachmentId]
 * Downloads an email attachment as a binary file.
 */
export async function GET(
  req: Request,
  { params }: { params: Promise<{ messageId: string; attachmentId: string }> }
) {
  const authError = await requireAuth();
  if (authError) return authError;

  try {
    const { messageId, attachmentId } = await params;
    const buffer = await getAttachment(messageId, attachmentId);
    const url = new URL(req.url);
    const requestedMimeType = url.searchParams.get("mimeType")?.toLowerCase() ?? "";
    const safeInlineImageTypes = new Set([
      "image/gif",
      "image/jpeg",
      "image/png",
      "image/webp",
    ]);
    const inline = url.searchParams.get("inline") === "1";
    const contentType =
      inline && safeInlineImageTypes.has(requestedMimeType)
        ? requestedMimeType
        : "application/octet-stream";

    // Streamed, as the .eml download is: a buffered reply over 4.5 MB never
    // leaves Vercel, and slide decks are often bigger than that.
    return new Response(streamInPieces(buffer), {
      headers: {
        "Content-Type": contentType,
        "Cache-Control": "private, max-age=3600",
        ...(inline ? { "Content-Disposition": "inline" } : {}),
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (error) {
    console.error("Failed to fetch attachment:", errorForLog(error));
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Failed to fetch attachment" },
      { status: 500 }
    );
  }
}
