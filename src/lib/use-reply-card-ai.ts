"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  readDraftResponse,
  type DraftResponse,
  type DraftResponseHold,
} from "@/lib/ai-draft-http";
import type { InstructionMode } from "@/lib/draft-prompt";
import { plainTextToHtml } from "@/lib/email-format";
import { insertEmailHoldOffer, removeEmailHoldOffer } from "@/lib/email-draft-sections";
import type { FullMessage } from "@/lib/google-gmail";

/**
 * The reply card's AI. It writes into the card itself — the AI button used to
 * swap the card for the full composer, or open a dialog when anything was typed.
 *
 * "write" composes the reply from what Arturo typed — notes, instructions, or a
 * rough draft — and may create calendar holds. It never writes from an empty
 * box: answering an invitation unprompted, it once had him "coming solo" and
 * "bringing a side". Pressed again on an untouched AI reply, it writes that
 * reply anew. "polish" only revises the wording in the box and never
 * schedules. Signature and quoted history are added on send, as for any card
 * reply, so neither belongs in the text written here.
 */

export type ReplyCardAiAction = "write" | "polish";

export interface ReplyCardAiOptions {
  message: FullMessage | null;
  /** The card's current HTML, put back if the AI fails or is stopped. */
  draftHtml: string;
  /** The card's visible text: the notes or draft the AI works from. */
  draftText: string;
  onDraftHtml: (html: string) => void;
  loadThread: (threadId: string) => Promise<FullMessage[]>;
  fetchImpl?: typeof fetch;
}

export interface ReplyCardAi {
  /** The action in progress, if any. */
  action: ReplyCardAiAction | null;
  /** Holds created with the reply now in the card. */
  hold: DraftResponseHold | null;
  /** Track a reviewed hold inserted by the meeting-times dialog. */
  adoptHold: (hold: DraftResponseHold) => void;
  releasingHold: boolean;
  /** Something the user should know, such as why no holds were created. */
  notice: string | null;
  error: string | null;
  run: (action: ReplyCardAiAction) => Promise<void>;
  /**
   * Stop an unfinished write and put back what the card held before it.
   * Returns that HTML ("" for an empty card), or null when nothing was running.
   * Synchronous on purpose: a stream chunk can land between a navigation's
   * state change and the render that would otherwise notice it.
   */
  cancel: () => string | null;
  /** Whether a write is running right now, without waiting for a render. */
  isWriting: () => boolean;
  /** Release the reply's holds. False, with `error` set, when that failed. */
  releaseHold: () => Promise<boolean>;
  /** Release the holds and warn that the reply still names those times. */
  undoHolds: () => Promise<void>;
  /**
   * Clear the reply at once, then release its holds. If they cannot be
   * released, the reply naming them comes back and this returns false.
   */
  discard: () => Promise<boolean>;
  /** The reply was sent, saved, or moved to the composer: its holds stay put. */
  forgetHold: () => void;
  dismissStatus: () => void;
}

const THREAD_UNAVAILABLE_NOTICE =
  "Earlier messages in this thread couldn't be loaded, so the reply is based on this email alone.";
const HOLDS_RELEASED_NOTICE =
  "Holds released. The reply still names those times, so change them before sending.";

/** Card text compared across the HTML round trip, which single-spaces paragraphs. */
function comparableText(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

interface WrittenReply {
  /** comparableText of what the AI last wrote into the card. */
  text: string;
  /** The notes it was written from. */
  notes: string;
}

interface ActiveRun {
  messageId: string;
  /** The card's HTML before the run started. */
  originalHtml: string;
  controller: AbortController;
  /** Stopped by the backstop below, with nobody putting the card back. */
  abandoned?: boolean;
}

export function useReplyCardAi(options: ReplyCardAiOptions): ReplyCardAi {
  const messageId = options.message?.id ?? null;
  const [ownerMessageId, setOwnerMessageId] = useState(messageId);
  const [action, setAction] = useState<ReplyCardAiAction | null>(null);
  const [hold, setHold] = useState<DraftResponseHold | null>(null);
  const [releasingHold, setReleasingHold] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // A reply belongs to one message. Opening another clears the card's status;
  // the holds stay with the draft that was saved on the way out.
  if (ownerMessageId !== messageId) {
    setOwnerMessageId(messageId);
    setAction(null);
    setHold(null);
    setReleasingHold(false);
    setNotice(null);
    setError(null);
  }

  const latestRef = useRef(options);
  const holdRef = useRef(hold);
  const runRef = useRef<ActiveRun | null>(null);
  const lastWriteRef = useRef<WrittenReply | null>(null);
  const releasingIdsRef = useRef(new Set<string>());

  useEffect(() => {
    latestRef.current = options;
    holdRef.current = hold;
  });

  // Backstop for a message change nobody cancelled explicitly. It also runs when the card's screen is
  // hidden (Email and Projects stay mounted behind other screens) or closed: the run sees it's abandoned.
  useEffect(
    () => () => {
      const stopped = runRef.current;
      if (stopped) {
        stopped.abandoned = true;
        stopped.controller.abort();
      }
      runRef.current = null;
      lastWriteRef.current = null;
    },
    [messageId]
  );

  const send = useCallback((url: string, init: RequestInit) => {
    const fetchImpl = latestRef.current.fetchImpl;
    return fetchImpl ? fetchImpl(url, init) : fetch(url, init);
  }, []);

  const releaseHoldById = useCallback(
    async (target: DraftResponseHold): Promise<boolean> => {
      if (releasingIdsRef.current.has(target.id)) return false;
      const forMessageId = latestRef.current.message?.id ?? null;
      const tracked = () => holdRef.current?.id === target.id;

      releasingIdsRef.current.add(target.id);
      if (tracked()) {
        setReleasingHold(true);
        setError(null);
      }
      try {
        const res = await send(`/api/holds/${encodeURIComponent(target.id)}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ status: "declined" }),
        });
        if (!res.ok) {
          const body = (await res.json().catch(() => null)) as { error?: unknown } | null;
          throw new Error(
            typeof body?.error === "string" && body.error
              ? body.error
              : "Couldn't release the calendar holds"
          );
        }
        if (tracked()) {
          holdRef.current = null;
          setHold(null);
        }
        return true;
      } catch (err) {
        // A failure belongs to the message it was for, not whichever is open now.
        if (latestRef.current.message?.id === forMessageId) {
          setError(err instanceof Error ? err.message : "Couldn't release the calendar holds");
        }
        return false;
      } finally {
        releasingIdsRef.current.delete(target.id);
        if (releasingIdsRef.current.size === 0) setReleasingHold(false);
      }
    },
    [send]
  );

  const releaseHold = useCallback(async (): Promise<boolean> => {
    const current = holdRef.current;
    return current ? releaseHoldById(current) : true;
  }, [releaseHoldById]);

  const undoHolds = useCallback(async (): Promise<void> => {
    const forMessageId = latestRef.current.message?.id ?? null;
    const target = holdRef.current;
    if (!target || !(await releaseHold())) return;
    if (latestRef.current.message?.id === forMessageId) {
      const { draftHtml, onDraftHtml } = latestRef.current;
      const withoutOffer = removeEmailHoldOffer(draftHtml, target.id);
      if (withoutOffer !== draftHtml) {
        onDraftHtml(withoutOffer);
        setNotice("Meeting times removed and calendar holds released.");
      } else {
        setNotice(HOLDS_RELEASED_NOTICE);
      }
    }
  }, [releaseHold]);

  const discard = useCallback(async (): Promise<boolean> => {
    const { draftHtml, message } = latestRef.current;
    const forMessageId = message?.id ?? null;
    setNotice(null);
    setError(null);
    lastWriteRef.current = null;
    // Cleared before the release round trip: opening the next email meanwhile
    // must not save the reply that was just thrown away.
    latestRef.current.onDraftHtml("");
    if (!holdRef.current || (await releaseHold())) return true;
    // Its times are still held, so the reply naming them is not gone either.
    if (latestRef.current.message?.id === forMessageId) {
      latestRef.current.onDraftHtml(draftHtml);
    }
    return false;
  }, [releaseHold]);

  const cancel = useCallback((): string | null => {
    const active = runRef.current;
    if (!active) return null;
    runRef.current = null;
    active.controller.abort();
    setAction(null);
    latestRef.current.onDraftHtml(active.originalHtml);
    return active.originalHtml;
  }, []);

  const isWriting = useCallback(() => runRef.current !== null, []);

  const run = useCallback(
    async (requested: ReplyCardAiAction): Promise<void> => {
      const { message, draftHtml, draftText, loadThread } = latestRef.current;
      const typed = draftText.trim();
      // Both actions start from Arturo's own words; the card asks for them.
      if (!message || runRef.current || !typed) return;

      // An untouched AI reply is not Arturo's notes: writing again rewrites it
      // from the notes it was written from.
      const lastWrite = lastWriteRef.current;
      const regenerating =
        requested === "write" && lastWrite !== null && comparableText(typed) === lastWrite.text;
      const notes = regenerating && lastWrite ? lastWrite.notes : typed;
      const instructionMode: InstructionMode = requested === "polish" ? "polish" : "notes";

      // Holds follow the words that name them: polishing, or reworking a reply
      // Arturo edited, keeps them. A reply written anew replaces them — but only
      // once it has arrived, since a failed write leaves the old reply showing.
      const previousHold = holdRef.current;
      const keepsHolds = previousHold !== null && (requested === "polish" || !regenerating);

      const active: ActiveRun = {
        messageId: message.id,
        originalHtml: draftHtml,
        controller: new AbortController(),
      };
      runRef.current = active;
      const isCurrent = () =>
        runRef.current === active && latestRef.current.message?.id === message.id;
      setAction(requested);
      setNotice(null);
      setError(null);

      let threadNotice: string | null = null;
      let wroteIntoCard = false;
      try {
        const thread = await loadThread(message.threadId).catch((err: unknown) => {
          console.warn("[reply-card-ai] Thread unavailable; drafting from this message alone:", err);
          threadNotice = THREAD_UNAVAILABLE_NOTICE;
          return undefined;
        });
        if (!isCurrent()) return;

        const res = await send("/api/draft", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            message: notes,
            context: {
              mode: "reply",
              instructionMode,
              tone: "warm-executive",
              replyingTo: message,
              thread,
              holdsInPlace: requested === "write" && keepsHolds ? true : undefined,
            },
          }),
          signal: active.controller.signal,
        });

        let result: DraftResponse;
        try {
          result = await readDraftResponse(res, (partial) => {
            if (!isCurrent()) return;
            wroteIntoCard = true;
            latestRef.current.onDraftHtml(plainTextToHtml(partial));
          });
        } catch (err) {
          // Never leave half a reply where Arturo's own words were.
          if (wroteIntoCard && isCurrent()) latestRef.current.onDraftHtml(draftHtml);
          throw err;
        }
        if (!isCurrent()) return;

        latestRef.current.onDraftHtml(
          result.hold && result.emailOffer
            ? insertEmailHoldOffer(
                plainTextToHtml(result.emailIntro ?? ""),
                result.emailOffer,
                result.hold.id,
                result.emailOutro ?? ""
              )
            : plainTextToHtml(result.draft)
        );
        lastWriteRef.current =
          requested === "write" ? { text: comparableText(result.draft), notes } : null;
        if (result.hold) {
          holdRef.current = result.hold;
          setHold(result.hold);
        }
        setNotice([threadNotice, result.notice].filter(Boolean).join(" ") || null);

        // The new reply is in the card, so the write is over: nothing after this
        // may be stopped and put back, or leaving now would save the replaced
        // reply while its holds are being released.
        if (runRef.current === active) {
          runRef.current = null;
          setAction(null);
        }
        if (previousHold && !keepsHolds) await releaseHoldById(previousHold);
      } catch (err) {
        if (!isCurrent()) return;
        setError(err instanceof Error ? err.message : "The AI couldn't write this reply");
      } finally {
        if (runRef.current === active) {
          runRef.current = null;
          setAction(null);
        } else if (active.abandoned && runRef.current === null) {
          // Its screen was hidden or closed mid-write. Let the write go, so the card isn't stuck
          // "writing" when Arturo comes back, and put back what he typed over the half-written
          // reply: on the same message only, since a card that moved on keeps its own words.
          setAction(null);
          if (wroteIntoCard && latestRef.current.message?.id === message.id) {
            latestRef.current.onDraftHtml(draftHtml);
          }
        }
      }
    },
    [releaseHoldById, send]
  );

  const adoptHold = useCallback((created: DraftResponseHold) => {
    holdRef.current = created;
    setHold(created);
    setNotice(null);
    setError(null);
  }, []);

  const forgetHold = useCallback(() => {
    holdRef.current = null;
    setHold(null);
  }, []);

  const dismissStatus = useCallback(() => {
    setNotice(null);
    setError(null);
  }, []);

  return {
    action,
    hold,
    adoptHold,
    releasingHold,
    notice,
    error,
    run,
    cancel,
    isWriting,
    releaseHold,
    undoHolds,
    discard,
    forgetHold,
    dismissStatus,
  };
}
