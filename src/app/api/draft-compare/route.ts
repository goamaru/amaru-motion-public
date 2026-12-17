import { requireOwner } from "@/lib/auth-guard";
import { CompareCaseError, runCompareCase, type CompareCase } from "@/lib/draft-writer/compare";
import { SAMPLE_CASES } from "@/lib/draft-writer/sample-cases";
import type { WriterEffort } from "@/lib/draft-writer/writer-settings";
import { errorCodeForLog } from "@/lib/log-error";

/**
 * The comparison page's API (S23): only Motion's owner may use it. GET lists
 * the made-up cases; POST drafts one case with both writers, replayed with
 * holds off (compare.ts).
 */
export const dynamic = "force-dynamic";
export const maxDuration = 300;

const BAD_REQUEST = "Pick a made-up case or a thread, and a thinking level of low or medium.";

const optionalText = (value: unknown): value is string | undefined => value === undefined || typeof value === "string";

/** The case and thinking level the page asked for, or null when the body isn't one. */
function readRequest(body: unknown): { compareCase: CompareCase; effort: WriterEffort } | null {
  const { case: asked, effort } = (body ?? {}) as { case?: unknown; effort?: unknown };
  if ((effort !== "low" && effort !== "medium") || !asked || typeof asked !== "object") return null;
  const { kind, id, threadId, messageId, notes } = asked as Record<string, unknown>;
  if (kind === "sample") {
    return typeof id === "string" && id.trim() ? { compareCase: { kind, id: id.trim() }, effort } : null;
  }
  if (kind !== "thread" || typeof threadId !== "string" || !threadId.trim()) return null;
  if (!optionalText(messageId) || !optionalText(notes)) return null;
  return {
    compareCase: { kind, threadId: threadId.trim(), ...(messageId ? { messageId } : {}), ...(notes ? { notes } : {}) },
    effort,
  };
}

export async function GET() {
  const denied = await requireOwner();
  if (denied) return denied;
  return Response.json({ samples: SAMPLE_CASES.map(({ id, title, row }) => ({ id, title, row })) });
}

export async function POST(req: Request) {
  const denied = await requireOwner();
  if (denied) return denied;
  const asked = readRequest(await req.json().catch(() => null));
  if (!asked) return Response.json({ error: BAD_REQUEST }, { status: 400 });
  try {
    return Response.json(await runCompareCase(asked.compareCase, asked.effort, req.signal));
  } catch (error) {
    if (req.signal.aborted) return new Response(null, { status: 499 });
    if (error instanceof CompareCaseError) return Response.json({ error: error.message }, { status: 400 });
    // The code alone: an error's message can carry an address or email text.
    console.error(`[draft-compare] failed error=${errorCodeForLog(error)}`);
    return Response.json({ error: "The comparison didn't finish. Try again." }, { status: 500 });
  }
}
