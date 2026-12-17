import { NextResponse } from "next/server";
import { withAgentUser } from "@/lib/service-auth";
import { buildAssistantSystemPrompt, buildLiveContext } from "@/lib/assistant-context";
import { buildBriefingData } from "@/lib/briefing";
import { getAssistantConfig } from "@/lib/assistant-config";
import { checkKittVoiceHealth } from "@/lib/kitt-voice";

export async function GET(req: Request) {
  return withAgentUser(req, async () => {
    try {
      const [liveContext, briefing, assistantConfig] = await Promise.all([
        buildLiveContext(),
        buildBriefingData(),
        getAssistantConfig(),
      ]);
      const [systemPrompt, voiceStatus] = await Promise.all([
        buildAssistantSystemPrompt(liveContext),
        assistantConfig.voiceControlEnabled
          ? checkKittVoiceHealth()
          : Promise.resolve({ available: false }),
      ]);

      return NextResponse.json({
        systemPrompt,
        liveContext,
        briefing,
        assistant: {
          backend: assistantConfig.backend,
          memoryEnabled: assistantConfig.memoryEnabled,
          voiceControlEnabled: assistantConfig.voiceControlEnabled,
        },
        voice: {
          available: voiceStatus.available,
        },
        generatedAt: new Date().toISOString(),
      });
    } catch (error) {
      return NextResponse.json(
        {
          error:
            error instanceof Error
              ? error.message
              : "Failed to build assistant context",
        },
        { status: 500 }
      );
    }
  });
}
