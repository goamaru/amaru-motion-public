"use client";
import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { DraftResponseHold } from "@/lib/ai-draft-http";
import type { ReplyCardEnvelope } from "@/lib/email-reply";
import type { EmailOutboxItem } from "@/lib/types";
import { useCrm } from "./CrmProvider";
import { openCrmEmail } from "./api";
import { soleFirstName } from "./today-card";
import { forgetLoadedThread, forgetLoadedThreads } from "./TodayEmail";
import {
  TodayReply,
  forgetReply,
  keepReply,
  keptReply,
  keptVersion,
  useOutboxDelivery,
  type QueuedReply,
  type ReplyRow,
} from "./TodayReply";

/* Answering a card's email on the card: the reply box, the reply's minute in
   Outbox with Undo, and what happens once it goes. Today's cards and Home's
   share it, so a reply writes, sends and comes back the same on both, kept by
   conversation. */

/** "0:59": what is left of a reply's minute in Outbox. */
export function countdown(seconds: number) {
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

/** A reply that left the card for Outbox. */
export interface SentReply extends QueuedReply {
  phase: "queued" | "sent" | "failed";
  message?: string;
  /** The conversation's last message when it was sent: once the CRM records
   * the reply this changes, and the card reads the CRM again. */
  lastMessageAt: string | null;
}

/** A reply being written on the card. */
interface Reply {
  open: boolean;
  html: string;
  attachments: File[];
  savedDraftId: string | null;
  /** A resumed draft's own To, subject, threading and quote. */
  envelope: ReplyCardEnvelope | null;
  /** Its draft's Gmail message id as the box last read or wrote it. */
  draftVersion: string | null;
  hold: DraftResponseHold | null;
  /** Opened empty by Reply: the box takes up a draft saved in the
   * conversation. A reply kept for the card never looks for one. */
  resume: boolean;
  /** Opened by Reply or Undo, not drawn as the card came back: the box may
   * take focus (`focusOnOpen`). */
  focus: boolean;
  key: number;
}

/**
 * A card's reply to its conversation. `reply` is the one being written (open
 * or minimized), `outbox` the one sent from the card, or still in Outbox
 * after a reload, until the CRM has recorded it. `replyBox` is the Email
 * screen's reply box (TodayReply), for the card to draw where it likes.
 */
export function useCardReply({
  threadId,
  row,
  queued,
  focusOnOpen = false,
  setError,
  onQueued,
  onWithdrawn,
  onMinimize,
  onDiscarded,
  onSent,
}: {
  /** The Gmail thread the card answers; null when it has none, and no box. */
  threadId: string | null;
  /** What the box reads of the card's conversation. */
  row: ReplyRow;
  /** A reply to it still in its Outbox minute, as Outbox lists it. */
  queued?: EmailOutboxItem;
  /** The box takes focus when Reply or Undo opens it. */
  focusOnOpen?: boolean;
  /** Says on the card why Undo didn't work; "" clears it. */
  setError: (message: string) => void;
  /** The reply left the box for Outbox. */
  onQueued?: () => void;
  /** Undo took the reply back out of Outbox. */
  onWithdrawn?: () => void;
  /** The box was minimized. */
  onMinimize?: () => void;
  /** Discard threw the reply away, and the box closed. */
  onDiscarded?: () => void;
  /** Outbox sent it. */
  onSent?: () => void;
}) {
  const crm = useCrm();
  // One person is named in sentences; a group is "they".
  const firstName = soleFirstName(row);
  const [reply, setReply] = useState<Reply | null>(() => {
      // A reply half-typed before this card last left the screen comes back.
      const kept = threadId ? keptReply(threadId, row.replied_at) : null;
      return kept && !kept.outboxId
        ? { ...kept, resume: false, focus: false, key: Date.now() }
        : null;
    }),
    // The Gmail draft the reply box is bound to, as the box last said.
    [boundDraftId, setBoundDraftId] = useState(
      () => reply?.savedDraftId ?? null,
    ),
    [sent, setSent] = useState<SentReply | null>(null),
    [withdrawn, setWithdrawn] = useState<string | null>(null),
    [undoing, setUndoing] = useState(false);
  // The words of a reply still in Outbox, kept when it was sent from this
  // card, so Undo after the screen reopens puts them back.
  const queuedId = queued?.id;
  const queuedWords = useMemo(() => {
    const kept = threadId && queuedId ? keptReply(threadId) : null;
    return kept?.outboxId === queuedId ? kept : null;
  }, [threadId, queuedId]);
  // A reply sent from this card, or one still in Outbox after a reload. Once
  // the CRM has recorded it, the card shows what the CRM says.
  const outbox: SentReply | null =
    sent && !(sent.phase === "sent" && row.last_message_at !== sent.lastMessageAt)
      ? sent
      : !sent && queued && queued.id !== withdrawn
        ? {
            item: queued,
            html: queuedWords?.html ?? "",
            attachments: queuedWords?.attachments ?? [],
            hold: queuedWords?.hold ?? null,
            phase: "queued",
            lastMessageAt: row.last_message_at ?? null,
          }
        : null;
  // A reply in Outbox whose words were kept for Undo, and which the kept reply
  // no longer names, was taken back elsewhere (Undo on Home) or has gone and
  // been told of there: the card lets go of it rather than call it sent.
  const letGoOfQueued = useEffectEvent((keptOutboxId: string | null) => {
    const id =
      outbox?.phase === "queued" && outbox.html ? outbox.item?.id : undefined;
    if (!id || id === keptOutboxId) return;
    setWithdrawn(id);
    setSent(null);
  });
  // The CRM stays mounted out of sight while Home shows, and a card's effects
  // run again when it is back. A reply kept for the conversation that changed
  // meanwhile was written elsewhere (on Home): the card takes it up, rather
  // than its box writing its own older words over it. Layout effects run
  // first, so this reads the kept reply before the box can.
  const versionOutOfSight = useRef<number | null | undefined>(undefined);
  useLayoutEffect(() => {
    if (!threadId) return;
    const before = versionOutOfSight.current;
    versionOutOfSight.current = undefined;
    if (before !== undefined && keptVersion(threadId) !== before) {
      const kept = keptReply(threadId, row.replied_at);
      const next =
        kept && !kept.outboxId
          ? { ...kept, resume: false, focus: false, key: Date.now() }
          : null;
      setReply(next);
      setBoundDraftId(next?.savedDraftId ?? null);
      letGoOfQueued(kept?.outboxId ?? null);
    }
    return () => {
      versionOutOfSight.current = keptVersion(threadId);
    };
  }, [threadId, row.replied_at]);
  const secondsLeft = useOutboxDelivery(
    outbox?.phase === "queued" ? outbox.item : null,
    (outcome) => {
      if (!outbox) return;
      // Out of Outbox, sent or failed there: Undo is over.
      if (threadId && outbox.item) forgetReply(threadId, outbox.item.id);
      if (!outcome.ok) {
        setSent({ ...outbox, phase: "failed", message: outcome.message });
        return;
      }
      setSent({ ...outbox, phase: "sent" });
      // The conversation changed: Show email reads it again.
      forgetLoadedThreads();
      crm.invalidate();
      crm.notify(firstName ? `Reply sent to ${firstName}.` : "Reply sent.");
      onSent?.();
    },
  );
  /** Takes the reply back out of Outbox and puts it in the box again. */
  async function withdraw() {
    if (!outbox?.item) return;
    setUndoing(true);
    setError("");
    try {
      const response = await fetch(
        `/api/email/outbox/${encodeURIComponent(outbox.item.id)}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "cancel" }),
        },
      );
      if (!response.ok) {
        setError(
          response.status === 409
            ? "Too late to undo: the reply is already on its way."
            : "Couldn't undo the reply. Check Outbox in Email.",
        );
        return;
      }
      setWithdrawn(outbox.item.id);
      setSent(null);
      setBoundDraftId(null);
      setReply({
        open: true,
        html: outbox.html,
        attachments: outbox.attachments,
        savedDraftId: null,
        envelope: null,
        draftVersion: null,
        // Its times are still held: the box takes them back, so Undo holds
        // and Discard can free them.
        hold: outbox.hold,
        resume: false,
        focus: true,
        key: Date.now(),
      });
      onWithdrawn?.();
    } catch {
      setError("Couldn't undo the reply. Check Outbox in Email.");
    } finally {
      setUndoing(false);
    }
  }
  /** Opens the reply box: the one being written, a reply kept for this
   * conversation, or an empty one that takes up a draft saved in it. */
  function openReply() {
    if (!threadId) return;
    // The same box again: it keeps the binding it last reported.
    if (reply) return setReply({ ...reply, open: true, focus: true });
    const kept = keptReply(threadId, row.replied_at);
    const next: Reply =
      kept && !kept.outboxId
        ? { ...kept, open: true, resume: false, focus: true, key: Date.now() }
        : {
            open: true,
            html: "",
            attachments: [],
            savedDraftId: null,
            envelope: null,
            draftVersion: null,
            hold: null,
            resume: !kept,
            focus: true,
            key: Date.now(),
          };
    setReply(next);
    setBoundDraftId(next.savedDraftId);
  }

  // While the box is open, or bound to a Gmail draft even minimized, its own
  // Open in Email is the way there: it saves the reply to the draft first.
  const boxBound = reply !== null && boundDraftId !== null;
  const replyBox =
    threadId && reply ? (
      <TodayReply
        key={reply.key}
        row={row}
        hidden={!reply.open}
        autoFocus={focusOnOpen && reply.focus}
        initialHtml={reply.html}
        initialAttachments={reply.attachments}
        initialSavedDraftId={reply.savedDraftId}
        initialEnvelope={reply.envelope}
        initialDraftVersion={reply.draftVersion}
        initialHold={reply.hold}
        resumeThreadDraft={reply.resume}
        onQueued={(queuedReply) => {
          setSent({
            ...queuedReply,
            phase: "queued",
            lastMessageAt: row.last_message_at ?? null,
          });
          setReply(null);
          setBoundDraftId(null);
          // Kept for Undo until it leaves Outbox, even if the screen closes
          // meanwhile.
          if (queuedReply.item)
            keepReply(threadId, {
              html: queuedReply.html,
              attachments: queuedReply.attachments,
              open: true,
              savedDraftId: null,
              // Undo puts the words back answering afresh, with their holds,
              // as Email's does.
              envelope: null,
              draftVersion: null,
              hold: queuedReply.hold,
              outboxId: queuedReply.item.id,
            });
          else forgetReply(threadId);
          onQueued?.();
        }}
        onMinimize={() => {
          setReply((current) => current && { ...current, open: false });
          onMinimize?.();
        }}
        onDiscarded={() => {
          // Thrown away, so the box closes, as Email's does, and the card has
          // its Reply again. Forgotten here too: after waiting on Gmail (a
          // saved draft deleted, holds freed) the box goes before it can write
          // down that it is empty, and the next Reply would bring back the
          // words and the draft or holds just let go of.
          setReply(null);
          setBoundDraftId(null);
          forgetReply(threadId);
          onDiscarded?.();
        }}
        onOpenInEmail={() => {
          // The box saved the words to its draft: from here they are Email's.
          // The next Reply reads Gmail afresh, so Email's resume rules run
          // again (a draft that gained Cc or files there stays there).
          setReply(null);
          setBoundDraftId(null);
          forgetReply(threadId);
          forgetLoadedThread(threadId);
          crm.close();
          openCrmEmail({ threadId });
        }}
        onOpenDraft={(draftId) => {
          // Its words stay in the box: a draft it couldn't take, or its own
          // once changed in Email, is finished there.
          forgetLoadedThread(threadId);
          crm.close();
          openCrmEmail({ draftId });
        }}
        onBindingChange={setBoundDraftId}
      />
    ) : null;

  return { reply, boxBound, outbox, secondsLeft, undoing, withdraw, openReply, replyBox };
}

/** Replies still in their Outbox minute, by conversation: a card shows one as
 * sending even after its screen reloads, so it is not answered twice. A
 * screen with no email on it (`enabled` false) asks Outbox nothing; a change
 * of `asked` asks again, as when a card has sent a reply or taken one back. */
export function useQueuedReplies(
  enabled = true,
  asked = 0,
): Map<string, EmailOutboxItem> {
  const crm = useCrm();
  const [items, setItems] = useState<EmailOutboxItem[]>([]);
  useEffect(() => {
    if (!enabled) return;
    const abort = new AbortController();
    fetch("/api/email/outbox", { cache: "no-store", signal: abort.signal })
      .then((response) => (response.ok ? response.json() : null))
      .then((data: unknown) => {
        if (Array.isArray(data)) setItems(data as EmailOutboxItem[]);
      })
      .catch(() => {});
    return () => abort.abort();
  }, [crm.revision, enabled, asked]);
  return useMemo(
    () =>
      new Map(
        items
          .filter(
            (item) =>
              item.threadId &&
              (item.status === "queued" || item.status === "sending"),
          )
          .map((item) => [item.threadId!, item]),
      ),
    [items],
  );
}
