import type { PoolClient } from "pg";
import {
  OpenAIConfigurationError,
  OpenAIRequestError,
} from "@/lib/openai-responses";
import { gmailRetryAfter } from "@/lib/gmail-quota";
import {
  fitIntroReaderInput,
  introReaderInput,
  introReaderText,
  readIntroductions,
  type IntroReaderInput,
} from "../ai/intro-reader";
import { addresses, labelExcluded } from "../filters";
import { normalizeEmail } from "../identity";
import { settings } from "../store/settings";
import { CrmLeaseLostError } from "../store/sync";
import { usageToday } from "../store/usage";
import {
  applyIntroductions,
  introReadDeferred,
  introReadDone,
  introReadFailed,
  introReadingStarted,
  pendingIntroReads,
  type IntroThread,
} from "../store/intro-reads";
import { withSourceLease } from "../store/source-state";
import { CrmError } from "../types";
import {
  sourceErrorCode,
  type CrmSourceClient,
  type SourceMessage,
} from "./contracts";

/** Conversations read for introductions in one sync run, at most. */
export const INTRO_READS_PER_RUN = 40;

/** His name, as the reader is told it. */
export async function userName(
  c: PoolClient,
  u: string,
): Promise<string | null> {
  return (
    (
      await c.query<{ name: string | null }>(
        "SELECT name FROM public.users WHERE id=$1",
        [u],
      )
    ).rows[0]?.name ?? null
  );
}

/** His own addresses, normalised, each once. */
export function ownAddresses(userEmails: string[]): string[] {
  return [
    ...new Set(
      userEmails.flatMap((e) => {
        const n = normalizeEmail(e);
        return n ? [n] : [];
      }),
    ),
  ];
}

/** Every From, To and Cc address in a thread (addresses() normalises them), each once. */
export function threadAddresses(messages: SourceMessage[]): string[] {
  return [
    ...new Set(
      messages.flatMap((m) =>
        [m.headers.from, m.headers.to, m.headers.cc].flatMap((h) =>
          addresses(h ?? "").map((a) => a.email),
        ),
      ),
    ),
  ];
}

/**
 * The messages the reader is sent, as Gmail gave them: each message of its
 * input is the one whose date, lines and text it starts with (fitting the
 * input only cuts them, or drops whole messages).
 */
function sentMessages(
  kept: SourceMessage[],
  input: IntroReaderInput,
): SourceMessage[] {
  const left = [...kept];
  return input.messages.flatMap((sent) => {
    const i = left.findIndex(
      (m) =>
        new Date(m.sentAt).toISOString() === sent.date &&
        (m.headers.from ?? "").startsWith(sent.from) &&
        (m.headers.to ?? "").startsWith(sent.to) &&
        (m.headers.cc ?? "").startsWith(sent.cc) &&
        m.text.startsWith(sent.text),
    );
    return i < 0 ? [] : left.splice(i, 1);
  });
}

/**
 * Who is on From, To and Cc of these messages, as written: the display name
 * ("" when there is none) and the address, normalised. Read from the whole
 * lines: a line cut to fit can split a quoted name and pair its words with
 * the wrong address. Only addresses on the thread's own lines count.
 */
export function threadEntries(
  messages: SourceMessage[],
  onThread: string[],
): IntroThread["entries"] {
  return messages.flatMap((m) =>
    [m.headers.from, m.headers.to, m.headers.cc].flatMap((line) =>
      addresses(line ?? "").flatMap(({ email, name }) => {
        if (!onThread.includes(email)) return [];
        // With no display name, addresses() gives the address's own first
        // part as the name.
        const bare =
          normalizeEmail(`${name}@${email.split("@")[1]}`) === email;
        return [{ name: bare ? "" : name, email }];
      }),
    ),
  );
}

/**
 * A thread as the reader may see it, with what its answer is checked
 * against: null when nothing is left to read. Drafts and mail in Trash or
 * Spam go first, as the sorter never sees them (labelExcluded), so neither
 * their words nor the people on them count. The input is cut to `limit`
 * (the AI input setting) here, so `thread.text` is exactly what the reader
 * is sent and no more. The pass and the sample both read through this.
 */
export function readerView(
  messages: SourceMessage[],
  user: { name: string | null; emails: string[] },
  limit: number,
): { input: IntroReaderInput; thread: IntroThread } | null {
  const kept = messages.filter((m) => !labelExcluded(m.labels));
  if (!kept.length) return null;
  const input = fitIntroReaderInput(introReaderInput(kept, user), limit);
  const onThread = threadAddresses(kept);
  return {
    input,
    thread: {
      addresses: onThread,
      entries: threadEntries(sentMessages(kept, input), onThread),
      userEmails: user.emails,
      userName: user.name,
      text: introReaderText(input),
    },
  };
}

/** The look-back may use today's AI only while under half of both limits:
 * sorting new email always keeps the rest. */
async function lookbackAllowed(): Promise<boolean> {
  const [usage, config] = await Promise.all([usageToday(), settings()]);
  return (
    Number(usage.attempts) < config.ai_daily_limit / 2 &&
    Number(usage.measured_usd) + Number(usage.reserved_usd) <
      Number(config.ai_daily_budget_usd) / 2
  );
}

/** What a failed step means for the pass: `stop` ends it without counting a
 * try (an outage, a pause, a spent budget: every other read would fail the
 * same way, and none should use up its tries); `gone` marks the read done
 * (nothing left to read); `failed` is the conversation's own. What the pass
 * does with each is in runIntroReads. Decided from the error itself, never
 * from its message. */
type Failure = "stop" | "gone" | "failed";

/** A request that ran out of time or was cut off, as fetch reports it: on
 * the error itself or on its cause. */
function timedOut(error: unknown): boolean {
  const e = error as { name?: unknown; cause?: { name?: unknown } };
  const cut = (name: unknown) => name === "TimeoutError" || name === "AbortError";
  return cut(e?.name) || cut(e?.cause?.name);
}

/** A network failure: no HTTP answer at all. */
function unreachable(error: unknown): boolean {
  const e = error as { code?: unknown; cause?: { code?: unknown } };
  const errno = (code: unknown) =>
    typeof code === "string" && /^E[A-Z0-9_]+$/.test(code);
  return errno(e?.code) || errno(e?.cause?.code) || timedOut(error);
}

/** Gmail's `thread()` failed. */
export function gmailFailure(error: unknown): Failure {
  const code = sourceErrorCode(error);
  // Paused, over quota or signed out.
  if (
    gmailRetryAfter(error) !== null ||
    code === "reconnect_google" ||
    code === 401
  )
    return "stop";
  const status =
    typeof code === "number"
      ? code
      : /^\d{3}$/.test(code)
        ? Number(code)
        : null;
  if (status !== null) {
    if (status === 404 || status === 410) return "gone";
    return status >= 500 ? "stop" : "failed";
  }
  return unreachable(error) ? "stop" : "failed";
}

/** The AI call (`readIntroductions`) failed. Besides a 5xx, the HTTP answers
 * that say nothing about this conversation stop the pass too: the key or
 * account refused (401, 403), the provider's rate limit (429), or its time
 * limit (408). Anything else (output invalid or over its limit, a 400 or
 * 413 for this request) is the conversation's own. */
export function aiFailure(error: unknown): Exclude<Failure, "gone"> {
  if (error instanceof CrmError && [409, 429].includes(error.status))
    return "stop";
  if (error instanceof OpenAIConfigurationError) return "stop";
  if (error instanceof OpenAIRequestError) {
    if (error.reason !== "http") return "stop";
    const status = error.httpStatus ?? 0;
    return status >= 500 || [401, 403, 408, 429].includes(status)
      ? "stop"
      : "failed";
  }
  return unreachable(error) ? "stop" : "failed";
}

/** The AI call ran out of time by itself. For the pass that is the one stop
 * that counts against the read: a conversation the AI can never finish
 * would otherwise be first in every run. */
function aiTimedOut(error: unknown): boolean {
  return error instanceof OpenAIRequestError
    ? error.reason === "timeout"
    : timedOut(error);
}

/** The code kept with a failed read: a status or a short name, never a message. */
const failureCode = (error: unknown) =>
  String(
    error instanceof OpenAIRequestError && error.httpStatus
      ? error.httpStatus
      : sourceErrorCode(error),
  );

/** Why a pass ended early, for its log line: a fixed word, with the HTTP
 * status when there was one. Never anything from an error's message. */
function stopCode(what: "gmail" | "ai", error: unknown): string {
  if (what === "ai") {
    if (error instanceof CrmError && error.status === 429) return "budget";
    if (error instanceof CrmError && error.status === 409) return "ai_off";
    if (error instanceof OpenAIConfigurationError) return "ai_setup";
  }
  const status =
    error instanceof OpenAIRequestError
      ? error.httpStatus
      : sourceErrorCode(error);
  return typeof status === "number" ? `${what}_${status}` : what;
}

/** The same failure on this many reads in a row isn't about those
 * conversations: none is counted, and the pass ends. */
const SAME_FAILURES = 3;

/**
 * The reader's share of a sync run: reads conversations waiting in
 * crm_intro_reads, flagged ones first, and puts what it finds on the map
 * through applyIntroductions, which is all it changes. Nothing is read until
 * he presses Start, and no read is started after he presses Stop (one
 * already under way finishes).
 *
 * - Gmail down, paused or signed out ends the pass with the queue as it was
 *   (gmailFailure).
 * - The AI not answering, a spent budget or AI being off ends it too
 *   (aiFailure): that read counts no try and is put off 15 minutes, so the
 *   next run starts with another. An AI timeout is the exception: it counts
 *   as that read's failed try, and still ends the pass.
 * - A failure that is the conversation's own (its thread refused, an AI
 *   answer invalid for it, its introductions not saved) is held until a read
 *   succeeds or the pass ends, then written as a failed try. Three in a row
 *   with the same code are not the conversations' own after all: none is
 *   counted, they are put off 15 minutes, and the pass ends.
 *
 * One log line for a pass that tried anything: counts and codes only.
 */
export async function runIntroReads(
  owner: string,
  source: CrmSourceClient,
  userEmails: string[],
  open: () => boolean,
  signal: AbortSignal,
): Promise<{ read: number; added: number }> {
  const counts = { read: 0, added: 0 };
  const started = () =>
    withSourceLease(owner, (c, u) => introReadingStarted(c, u));
  if (!(await started())) return counts;
  const name = await withSourceLease(owner, userName);
  const own = ownAddresses(userEmails);
  const limit = (await settings()).ai_max_input_tokens;
  // Each read is tried once a pass, whatever became of it.
  const tried = new Set<string>();
  const more = () => open() && tried.size < INTRO_READS_PER_RUN;
  let failed = 0;
  const held: Array<{ id: string; code: string }> = [];
  /** Writes what is held as failed tries. */
  const writeHeld = async () => {
    for (const read of held.splice(0)) {
      await introReadFailed(owner, read.id, read.code);
      failed++;
    }
  };
  /** Holds a conversation's own failure. True when it is the last of
   * SAME_FAILURES in a row with one code: those are put off, uncounted. */
  const hold = async (id: string, code: string): Promise<boolean> => {
    held.push({ id, code });
    const run = held.slice(-SAME_FAILURES);
    if (run.length < SAME_FAILURES || run.some((r) => r.code !== code))
      return false;
    held.length -= SAME_FAILURES;
    for (const read of run) await introReadDeferred(owner, read.id);
    return true;
  };
  /** Reads until there is nothing due or no room left; answers why it
   * stopped early, if it did. */
  const pass = async (): Promise<string | undefined> => {
    while (more()) {
      const lookback = await lookbackAllowed();
      const rows = (await pendingIntroReads(owner, 10, { lookback })).filter(
        (r) => !tried.has(r.conversation_id),
      );
      if (!rows.length) return;
      for (const row of rows) {
        if (!more()) return;
        // The flagged reads may have used up the look-back's half: the rest
        // of this batch is fetched again without it.
        if (row.origin === "lookback" && !(await lookbackAllowed())) break;
        // He pressed Stop since the pass began: no further read is started.
        if (tried.size && !(await started())) return "off";
        const id = row.conversation_id;
        tried.add(id);
        let messages;
        try {
          messages = await source.thread(row.external_id);
        } catch (error) {
          // Cut off at the run's time limit: unfinished, not failed.
          if (signal.aborted) return "time";
          const failure = gmailFailure(error);
          if (failure === "stop") return stopCode("gmail", error);
          if (failure === "gone") await introReadDone(owner, id);
          else if (await hold(id, failureCode(error))) return "repeated";
          continue;
        }
        // Nothing left in Gmail, or only drafts, Trash and Spam: nothing to read.
        const view = readerView(messages, { name, emails: own }, limit);
        if (!view) {
          await introReadDone(owner, id);
          continue;
        }
        let found;
        try {
          found = await readIntroductions(
            view.input,
            row.origin === "flag" ? "intro_reader" : "intro_lookback",
            signal,
          );
        } catch (error) {
          if (signal.aborted) return "time";
          if (aiTimedOut(error)) {
            await introReadFailed(owner, id, "timeout");
            failed++;
            return "timeout";
          }
          if (aiFailure(error) === "stop") {
            await introReadDeferred(owner, id);
            return stopCode("ai", error);
          }
          if (await hold(id, failureCode(error))) return "repeated";
          continue;
        }
        // Saving what was found fails for this conversation alone.
        let applied;
        try {
          applied = await applyIntroductions(owner, id, found, view.thread);
        } catch (error) {
          if (error instanceof CrmLeaseLostError) throw error;
          if (await hold(id, failureCode(error))) return "repeated";
          continue;
        }
        await introReadDone(owner, id);
        // A read went through: the failures before it were their own.
        await writeHeld();
        counts.read++;
        counts.added += applied.added;
      }
    }
  };
  const stopped = await pass();
  await writeHeld();
  if (tried.size)
    console.log("[crm-sync] intro reads", {
      ...counts,
      failed,
      ...(stopped ? { stopped } : {}),
    });
  return counts;
}
