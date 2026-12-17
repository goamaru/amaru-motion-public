import { draftNoticeHeaders } from "@/lib/ai-draft-http";
import { getAssistantConfig } from "@/lib/assistant-config";
import type { DraftContext } from "@/lib/draft-prompt";
import { replayContext } from "@/lib/draft-replay";
import type { WriterResult } from "@/lib/draft-writer/write-reply-draft";
import { loadWriterSettings } from "@/lib/draft-writer/writer-settings";
import { errorForLog } from "@/lib/log-error";

export type WriterChoice =
  | { writer: "new"; mayHold: boolean }
  | {
      writer: "old";
      /** Today's writer in the new voice, with About you (S16). */
      newVoice: boolean;
      /** Write without meeting times (S18). */
      forceManual?: boolean;
      notice?: string;
    };

const NEEDS_OPENAI = "Meeting times need the OpenAI setup, so this draft has none. Review before sending.";

/** The switch in Settings. A settings outage keeps today's writer, as when the switch is off. */
async function switchIsOn(): Promise<boolean> {
  try {
    return (await loadWriterSettings()).enabled;
  } catch (error) {
    const logged = errorForLog(error);
    const code = typeof logged === "string" ? "unknown" : String(logged.code ?? logged.status ?? "unknown");
    console.error(`[draft] writer settings unavailable, using today's writer error=${code}`);
    return false;
  }
}

/**
 * Which writer drafts this request. A replay names its own; otherwise the
 * switch decides. Polish and Check tone keep today's writer as it is, for any
 * email. The new writer writes replies only: new emails and forwards keep
 * today's writer in the new voice (S16). It runs on the OpenAI setup, so on
 * another AI backend a reply keeps today's writer, without times, and says
 * why (S18).
 */
export async function pickWriter(context: DraftContext | undefined): Promise<WriterChoice> {
  const replayWriter = replayContext()?.writer;
  const on = replayWriter ? replayWriter === "new" : await switchIsOn();
  if (!on) return { writer: "old", newVoice: false };
  if (context?.instructionMode === "polish" || context?.instructionMode === "boss_test") {
    return { writer: "old", newVoice: false };
  }
  if (context?.mode !== "reply") return { writer: "old", newVoice: true };
  if ((await getAssistantConfig()).backend !== "openai") {
    return { writer: "old", newVoice: true, forceManual: true, notice: NEEDS_OPENAI };
  }
  return { writer: "new", mayHold: context.schedulingMode !== "manual" && !context.holdsInPlace };
}

/**
 * The new writer's draft as the reply boxes read it (ai-draft-http.ts): whole
 * text, or JSON like today's held draft when it held times, with the reply
 * around the offer kept apart.
 */
export function writerResponse(result: WriterResult): Response {
  const noticeHeaders = result.notice ? draftNoticeHeaders(result.notice) : {};
  const { offer } = result;
  if (!offer) {
    return new Response(result.draft, {
      headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-cache", ...noticeHeaders },
    });
  }
  return Response.json(
    {
      draft: result.draft,
      hold: {
        id: offer.hold.id,
        status: offer.hold.status,
        proposedTimes: offer.hold.proposed_times,
        expiresAt: offer.hold.expires_at,
      },
      meetingType: {
        id: offer.profile.id,
        name: offer.profile.name,
        durationMinutes: offer.profile.durationMinutes,
        // The writer's choice, not the profile's: a lunch is in person.
        meetingMode: offer.meetingMode,
        bookingLink: offer.bookingLink,
      },
      emailIntro: offer.intro,
      emailOffer: offer.text,
      emailOutro: offer.outro,
    },
    { headers: noticeHeaders },
  );
}
