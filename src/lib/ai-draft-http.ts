/**
 * The HTTP contract of POST /api/draft, shared by the route and its callers
 * (the reply card and the full composer).
 *
 * A draft arrives one of two ways: streamed text/plain for an ordinary reply,
 * or buffered JSON when calendar holds were created with it — the hold is only
 * written once the whole draft exists. Either can carry a notice header, such
 * as why no holds were created, so the caller can say so instead of letting a
 * reply without times pass for a scheduling action that worked.
 */

export const DRAFT_NOTICE_HEADER = "X-Motion-Draft-Notice";

export interface DraftResponseHold {
  id: string;
  meetingTypeName: string;
  durationMinutes: number;
  proposedCount: number;
  expiresAt: string | null;
}

export interface DraftResponse {
  /** The email body, without a signature. */
  draft: string;
  hold: DraftResponseHold | null;
  notice: string | null;
  /** Kept separate so rewrites and Undo preserve the exact held options. */
  emailIntro?: string;
  emailOffer?: string;
  /** The writing after the offer; present only with a hold, an intro and an offer. */
  emailOutro?: string;
}

/** Header values must be Latin-1 and notices contain dashes, so they travel encoded. */
export function draftNoticeHeaders(notice: string): Record<string, string> {
  return { [DRAFT_NOTICE_HEADER]: encodeURIComponent(notice) };
}

function readNotice(res: Response): string | null {
  const raw = res.headers.get(DRAFT_NOTICE_HEADER);
  if (!raw) return null;
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

interface BufferedDraftBody {
  draft?: unknown;
  emailIntro?: unknown;
  emailOffer?: unknown;
  emailOutro?: unknown;
  hold?: { id?: unknown; proposedTimes?: unknown; expiresAt?: unknown };
  meetingType?: { name?: unknown; durationMinutes?: unknown };
}

function readHold(data: BufferedDraftBody): DraftResponseHold | null {
  const { hold, meetingType } = data;
  if (
    typeof hold?.id !== "string" ||
    typeof meetingType?.name !== "string" ||
    typeof meetingType.durationMinutes !== "number"
  ) {
    return null;
  }
  return {
    id: hold.id,
    meetingTypeName: meetingType.name,
    durationMinutes: meetingType.durationMinutes,
    proposedCount: Array.isArray(hold.proposedTimes) ? hold.proposedTimes.length : 3,
    expiresAt: typeof hold.expiresAt === "string" ? hold.expiresAt : null,
  };
}

/**
 * Read a draft response. `onProgress` receives the accumulated text of a
 * streamed draft after each chunk; a buffered draft arrives all at once.
 * Throws the server's message on failure, and on an empty draft — a caller
 * writing into a box the user typed in must never replace it with nothing.
 */
export async function readDraftResponse(
  res: Response,
  onProgress?: (draft: string) => void
): Promise<DraftResponse> {
  if (!res.ok) {
    const data = (await res.json().catch(() => null)) as { error?: unknown } | null;
    throw new Error(
      typeof data?.error === "string" && data.error
        ? data.error
        : `Draft failed (${res.status})`
    );
  }

  const notice = readNotice(res);
  let draft = "";
  let hold: DraftResponseHold | null = null;
  let emailIntro: string | undefined;
  let emailOffer: string | undefined;
  let emailOutro: string | undefined;

  if ((res.headers.get("content-type") ?? "").includes("application/json")) {
    const data = (await res.json()) as BufferedDraftBody;
    if (typeof data.draft !== "string") {
      throw new Error("The AI returned an invalid draft response");
    }
    draft = data.draft;
    hold = readHold(data);
    if (hold && typeof data.emailIntro === "string" && typeof data.emailOffer === "string") {
      emailIntro = data.emailIntro;
      emailOffer = data.emailOffer;
      if (typeof data.emailOutro === "string") emailOutro = data.emailOutro;
    }
  } else if (res.body) {
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      const chunk = decoder.decode(value, { stream: true });
      if (!chunk) continue;
      draft += chunk;
      onProgress?.(draft);
    }
    const remaining = decoder.decode();
    if (remaining) {
      draft += remaining;
      onProgress?.(draft);
    }
  }

  draft = draft.trimEnd();
  if (!draft.trim()) {
    throw new Error("The AI returned an empty reply. Try again.");
  }
  return { draft, hold, notice, ...(emailIntro !== undefined && emailOffer !== undefined ? { emailIntro, emailOffer } : {}), ...(emailOutro !== undefined ? { emailOutro } : {}) };
}
