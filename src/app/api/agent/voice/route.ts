import { NextRequest, NextResponse } from "next/server";
import { withAgentUser } from "@/lib/service-auth";
import { getAssistantConfig } from "@/lib/assistant-config";
import { checkKittVoiceHealth, requestKittSpeech } from "@/lib/kitt-voice";

function voiceControlDisabledResponse() {
  return NextResponse.json(
    { error: "Assistant voice control is disabled" },
    { status: 409 }
  );
}

export async function GET(req: NextRequest) {
  return withAgentUser(req, async () => {
    const config = await getAssistantConfig();
    if (!config.voiceControlEnabled) return voiceControlDisabledResponse();

    const status = await checkKittVoiceHealth();
    return NextResponse.json({
      available: status.available,
      detail: status.detail,
    });
  });
}

export async function POST(req: NextRequest) {
  return withAgentUser(req, async () => {
    const config = await getAssistantConfig();
    if (!config.voiceControlEnabled) return voiceControlDisabledResponse();

    try {
      const { text } = (await req.json()) as { text?: string };

      if (!text?.trim()) {
        return NextResponse.json({ error: "text is required" }, { status: 400 });
      }

      const response = await requestKittSpeech(text);
      if (!response.ok || !response.body) {
        const errText = await response.text();
        return NextResponse.json(
          { error: `Voice server error (${response.status}): ${errText.slice(0, 200)}` },
          { status: 502 }
        );
      }

      return new Response(response.body, {
        headers: {
          "Content-Type": "audio/wav",
          "Cache-Control": "no-cache",
        },
      });
    } catch (error) {
      return NextResponse.json(
        {
          error:
            error instanceof Error
              ? error.message
              : "Failed to generate speech",
        },
        { status: 500 }
      );
    }
  });
}
