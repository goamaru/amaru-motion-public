import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/auth-guard";
import { checkKittVoiceHealth, requestKittSpeech } from "@/lib/kitt-voice";

/**
 * POST /api/kitt/speak — Generate speech from text in KITT's voice: DeepInfra,
 * Cartesia or the local F5-TTS server (see requestKittSpeech).
 * Body: { text: string }
 * Returns: audio/wav stream
 */
export async function POST(req: NextRequest) {
  const authError = await requireAuth();
  if (authError) return authError;

  try {
    const { text } = await req.json();

    if (!text?.trim()) {
      return NextResponse.json({ error: "text is required" }, { status: 400 });
    }

    const res = await requestKittSpeech(text);

    if (!res.ok) {
      const errText = await res.text();
      console.error("[kitt-speak] Voice server error:", res.status, errText);
      return NextResponse.json(
        { error: `Voice server error: ${res.status}` },
        { status: 502 }
      );
    }

    // Stream the audio response through
    return new Response(res.body, {
      headers: {
        "Content-Type": "audio/wav",
        "Cache-Control": "no-cache",
      },
    });
  } catch (error) {
    if (error instanceof Error && error.name === "TimeoutError") {
      return NextResponse.json(
        { error: "Voice server timed out" },
        { status: 504 }
      );
    }

    console.error("[kitt-speak] Error:", error);
    return NextResponse.json(
      { error: "Voice server unavailable. KITT auto-start may have failed." },
      { status: 503 }
    );
  }
}

/**
 * GET /api/kitt/speak — Check if voice server is available.
 */
export async function GET() {
  const authError = await requireAuth();
  if (authError) return authError;

  const status = await checkKittVoiceHealth();
  if (!status.available) return NextResponse.json({ available: false });
  return NextResponse.json({
    available: true,
    ...(status.detail && typeof status.detail === "object" ? status.detail : {}),
  });
}
