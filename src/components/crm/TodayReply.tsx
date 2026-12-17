"use client";
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
} from "react";
import { ExternalLink } from "lucide-react";
import type { FullMessage } from "@/lib/google-gmail";
import type { TodayPerson, TodayRow } from "@/lib/crm/types";
import type { EmailOutboxItem } from "@/lib/types";
import { ReplyCard } from "@/components/email/reply-card";
import { EmailWritingTools } from "@/components/email/email-writing-tools";
import {
  EmailHoldDialog,
  type CreatedEmailHold,
} from "@/components/email/email-hold-dialog";
import { useReplyCardAi } from "@/lib/use-reply-card-ai";
import type { DraftResponseHold } from "@/lib/ai-draft-http";
import { loadSignature } from "@/lib/email-signature";
import { htmlToPlainText } from "@/lib/email-format";
import {
  insertEmailHoldOffer,
  replaceEmailWriting,
  splitEmailDraft,
} from "@/lib/email-draft-sections";
import { splitAddressHeader } from "@/lib/email-addresses";
import { findThreadReplyDraft } from "@/lib/email-thread-view";
import { deriveRecipientFirstName, displayPersonName } from "@/lib/person-names";
import {
  DraftLoadError,
  fetchEditableDraft,
  replyCardDraftSplit,
  type EditableGmailDraft,
} from "@/lib/email-draft-resume";
import {
  MAX_CLIENT_ATTACHMENT_BYTES,
  attachmentKey,
  deleteReplyDraft,
  freshReplyEnvelope,
  mergeAttachments,
  queueOutboxSend,
  replyDraftForm,
  saveReplyDraft,
  sendReplyDraft,
  type ReplyCardEnvelope,
} from "@/lib/email-reply";
import { ResourceError, useCrm } from "./CrmProvider";
import { loadFullThread, myAddress, senderName } from "./TodayEmail";

/** What a reply box reads of its card's conversation: the Gmail thread, its
 * newest message, your latest reply (a reply kept from before it is done
 * with), and who it is with. A Today row is one; Home's cards build theirs. */
export type ReplyRow = Pick<TodayRow, "external_id" | "last_message_at" | "replied_at"> & {
  people?: Array<Pick<TodayPerson, "name">>;
};

/** A reply that left the card for Outbox, with what to put back on Undo. */
export interface QueuedReply {
  item: EmailOutboxItem | null;
  html: string;
  attachments: File[];
  /** The holds its times name: Undo puts the reply back with them, as Email's does. */
  hold: DraftResponseHold | null;
}

/**
 * A reply being written on a Today card, kept by conversation outside the
 * card. Today reloading, the card moving to another list, or Today closing
 * would otherwise throw it away; the card picks it up again when it returns.
 * The words stay in this browser, as Email's composer drafts do, so a page
 * reload brings them back too. Attached files can't be stored there, so they
 * last until the page reloads.
 */
export interface KeptReply {
  html: string;
  attachments: File[];
  /** Open on the card, not minimized. */
  open: boolean;
  /** The Gmail draft it was saved to. */
  savedDraftId: string | null;
  /** A draft resumed from the conversation answers through its own To,
   * subject, threading and quote; null answers the newest email afresh. */
  envelope: ReplyCardEnvelope | null;
  /** The message id Gmail gave the draft when the box last read or wrote
   * it. Gmail gives a draft a new one each time it is saved, so a different
   * one means it changed elsewhere; null when unknown. */
  draftVersion: string | null;
  /** The calendar holds it offers, so Discard still frees them. */
  hold: DraftResponseHold | null;
  /** Waiting its minute in Outbox: Undo puts it back in the box. */
  outboxId: string | null;
}
type StoredReply = Omit<KeptReply, "attachments" | "envelope" | "draftVersion"> & {
  /** Missing from replies kept before resumed drafts were. */
  envelope?: ReplyCardEnvelope | null;
  /** Missing from replies kept before the box knew its draft's version. */
  draftVersion?: unknown;
  updatedAt: number;
};
const KEPT_REPLY_PREFIX = "amaru-motion-crm-reply:";
const keptFiles = new Map<string, File[]>();

function storedReply(threadId: string): StoredReply | null {
  try {
    const stored = JSON.parse(
      window.localStorage.getItem(KEPT_REPLY_PREFIX + threadId) ?? "null",
    ) as StoredReply | null;
    return typeof stored?.html === "string" ? stored : null;
  } catch {
    return null;
  }
}

/** A stored envelope only if it is whole: a damaged one would address the
 * reply wrongly or put "undefined" into the email. */
function wholeEnvelope(value: unknown): ReplyCardEnvelope | null {
  if (!value || typeof value !== "object") return null;
  const { threadId, to, subject, tail } = value as Record<string, unknown>;
  return [threadId, to, subject, tail].every((field) => typeof field === "string")
    ? (value as ReplyCardEnvelope)
    : null;
}

/** The reply kept for a conversation, unless the user has replied there
 * (from this card or anywhere else) since it was last changed. */
export function keptReply(
  threadId: string,
  repliedAt?: string | null,
): KeptReply | null {
  const stored = storedReply(threadId);
  if (!stored) return null;
  if (repliedAt && Date.parse(repliedAt) > stored.updatedAt) {
    // Answered since: what was kept is done with.
    forgetReply(threadId);
    return null;
  }
  return {
    html: stored.html,
    attachments: keptFiles.get(threadId) ?? [],
    open: stored.open !== false,
    savedDraftId: stored.savedDraftId ?? null,
    envelope: wholeEnvelope(stored.envelope),
    draftVersion:
      typeof stored.draftVersion === "string" && stored.draftVersion
        ? stored.draftVersion
        : null,
    hold: stored.hold ?? null,
    outboxId: stored.outboxId ?? null,
  };
}

export function keepReply(threadId: string, reply: KeptReply) {
  const { attachments, ...words } = reply;
  if (
    !htmlToPlainText(words.html).trim() &&
    !attachments.length &&
    !words.savedDraftId &&
    !words.hold &&
    !words.outboxId
  )
    return forgetReply(threadId);
  const fileKeys = (files: File[]) => files.map(attachmentKey).join("\n");
  const sameFiles =
    fileKeys(keptFiles.get(threadId) ?? []) === fileKeys(attachments);
  if (attachments.length) keptFiles.set(threadId, attachments);
  else keptFiles.delete(threadId);
  const stored = storedReply(threadId);
  // Only a change counts as touching it: putting it back on a card that
  // returned mustn't make it look newer than a reply sent since. A file
  // added or taken off is a change too, so a card kept out of sight takes it.
  const unchanged =
    stored &&
    sameFiles &&
    stored.html === words.html &&
    (stored.savedDraftId ?? null) === words.savedDraftId &&
    JSON.stringify(stored.envelope ?? null) === JSON.stringify(words.envelope) &&
    (stored.draftVersion ?? null) === words.draftVersion &&
    (stored.hold?.id ?? null) === (words.hold?.id ?? null) &&
    (stored.outboxId ?? null) === words.outboxId;
  try {
    window.localStorage.setItem(
      KEPT_REPLY_PREFIX + threadId,
      JSON.stringify({
        ...words,
        updatedAt: unchanged ? stored.updatedAt : Date.now(),
      }),
    );
  } catch {
    // Storage full or blocked: the reply still lives in its card.
  }
}

/** When the reply kept for a conversation last changed, wherever it was
 * written; null when none is kept. */
export function keptVersion(threadId: string): number | null {
  return storedReply(threadId)?.updatedAt ?? null;
}

/** Drops the kept reply; with `outboxId`, only if it is that sent one. */
export function forgetReply(threadId: string, outboxId?: string) {
  if (outboxId && storedReply(threadId)?.outboxId !== outboxId) return;
  keptFiles.delete(threadId);
  try {
    window.localStorage.removeItem(KEPT_REPLY_PREFIX + threadId);
  } catch {
    // Storage blocked: nothing was kept there.
  }
}

const isDraft = (message: FullMessage) =>
  Boolean(message.labels?.includes("DRAFT"));

/** The box's editor, once it can be typed in: the email it answers loaded. */
const editorIn = (box: HTMLElement | null) =>
  box?.querySelector<HTMLElement>('[contenteditable="true"]') ?? null;

/** "Dana", or "Dana +1" when the reply reaches more people. "Okafor, Grace"
 * is Grace; an organisation or a bare address has no first name, so the
 * first word of how it reads stands in. */
function firstNames(recipients: string[], fallback: string): string {
  const [lead, ...others] = recipients;
  const shown = displayPersonName(lead ? senderName(lead) : fallback);
  const name =
    deriveRecipientFirstName(lead ?? fallback) ??
    (shown.split(/\s+/)[0]?.replace(/[,;:.]+$/, "") || shown);
  return name + (others.length ? ` +${others.length}` : "");
}

/**
 * The Email screen's reply box on a Today card. It answers the newest email
 * in the conversation the way Email's reply card does, sends through the same
 * 60-second Outbox, and the AI writes only what the Email screen's would.
 * Nothing is sent until Send is pressed.
 */
export function TodayReply({
  row,
  hidden,
  autoFocus = false,
  initialHtml = "",
  initialAttachments = [],
  initialSavedDraftId = null,
  initialEnvelope = null,
  initialDraftVersion = null,
  initialHold = null,
  resumeThreadDraft = false,
  onQueued,
  onMinimize,
  onDiscarded,
  onOpenInEmail,
  onOpenDraft,
  onBindingChange,
}: {
  row: ReplyRow;
  hidden?: boolean;
  /** The box takes focus whenever it shows: the editor once the email it
   * answers has loaded, the box itself until then. Its Minimize works from
   * the start. */
  autoFocus?: boolean;
  initialHtml?: string;
  initialAttachments?: File[];
  initialSavedDraftId?: string | null;
  /** The envelope of a draft the box resumed before it last left the screen. */
  initialEnvelope?: ReplyCardEnvelope | null;
  /** Its draft's Gmail message id as the box last read or wrote it. */
  initialDraftVersion?: string | null;
  initialHold?: DraftResponseHold | null;
  /** Opening empty, the box takes up a reply saved as a Gmail draft in the
   * conversation, by the Email screen's rules. */
  resumeThreadDraft?: boolean;
  onQueued: (reply: QueuedReply) => void;
  onMinimize: () => void;
  /** Discard threw the reply away: the card closes the box, as Email's reader
   * does. Not called when nothing was discarded (a draft's delete called off
   * or turned down, or holds that couldn't be freed). */
  onDiscarded?: () => void;
  onOpenInEmail: () => void;
  /** Opens, in Email, a draft in the conversation the box can't hold. */
  onOpenDraft?: (draftId: string) => void;
  /** The Gmail draft the box is bound to, or null: said when the box mounts
   * and whenever it changes (a draft resumed, saved, discarded, or gone from
   * Gmail). A box that sends closes with it. */
  onBindingChange?: (draftId: string | null) => void;
}) {
  const threadId = row.external_id!;
  const { holdRefresh } = useCrm();
  const [attempt, setAttempt] = useState(0),
    [thread, setThread] = useState<FullMessage[] | null>(null),
    [threadFailed, setThreadFailed] = useState(false),
    [signature] = useState(loadSignature),
    [draftHtml, setDraftHtml] = useState(initialHtml),
    [attachments, setAttachments] = useState<File[]>(initialAttachments),
    [formatOpen, setFormatOpen] = useState(false),
    [writingBusy, setWritingBusy] = useState(false),
    [sending, setSending] = useState(false),
    [savingDraft, setSavingDraft] = useState(false),
    [savedDraftId, setSavedDraftId] = useState(initialSavedDraftId),
    // A draft resumed from the conversation, kept as Gmail has it.
    [draftEnvelope, setDraftEnvelope] = useState(initialEnvelope),
    // The message id Gmail gave the box's draft when the box last read or
    // wrote it: a new one means the draft changed elsewhere.
    [draftVersion, setDraftVersion] = useState(initialDraftVersion),
    // A draft the box leaves to Email: one in the conversation it couldn't
    // take, or its own draft once it changed in Email.
    [draftInEmail, setDraftInEmail] = useState<{
      id: string;
      changed: boolean;
    } | null>(null),
    [holdsOpen, setHoldsOpen] = useState(false),
    [result, setResult] = useState<{ ok: boolean; message: string } | null>(
      null,
    );
  const fileInput = useRef<HTMLInputElement | null>(null),
    box = useRef<HTMLDivElement | null>(null),
    // The words and files as Gmail last stored them in the box's draft, so a
    // draft only looked at isn't rewritten, which would move it to the top
    // of Drafts.
    savedAs = useRef<{ draftId: string; html: string; files: string } | null>(
      null,
    );

  useEffect(() => {
    let current = true;
    loadFullThread(threadId, row.last_message_at)
      .then((messages) => {
        if (current) setThread(messages);
      })
      .catch(() => {
        if (current) setThreadFailed(true);
      });
    return () => {
      current = false;
    };
  }, [threadId, row.last_message_at, attempt]);

  // The card answers the newest email that was actually sent or received.
  const target = useMemo(
    () => thread?.filter((message) => !isDraft(message)).at(-1) ?? null,
    [thread],
  );
  const freshEnvelope = useMemo(
    () =>
      target
        ? freshReplyEnvelope(target, myAddress(thread ?? []), signature)
        : null,
    [target, thread, signature],
  );
  const envelope = draftEnvelope ?? freshEnvelope;
  const plain = htmlToPlainText(draftHtml).trim();
  const loadThread = useCallback(async () => thread ?? [], [thread]);
  const ai = useReplyCardAi({
    message: target,
    draftHtml,
    draftText: plain,
    onDraftHtml: setDraftHtml,
    loadThread,
  });
  const busy = sending || savingDraft || ai.releasingHold;
  const fallbackName = row.people?.[0]?.name ?? "them";

  // A reply saved as a draft in the conversation is looked for once, when the
  // conversation first loads, and only if the box opened with nothing in it.
  const [resumeOnLoad] = useState(
    () =>
      resumeThreadDraft &&
      !htmlToPlainText(initialHtml).trim() &&
      initialAttachments.length === 0 &&
      !initialSavedDraftId,
  );
  const lookedForDraft = useRef(false);
  /** The draft goes in the box only while the box is still empty, and only
   * whole: otherwise it stays in Email and the box says so. */
  const takeThreadDraft = useEffectEvent(
    (draftId: string, draft: EditableGmailDraft | null) => {
      // The editor hands typing over a moment after each key: what it shows
      // has been typed too.
      const typed = box.current
        ?.querySelector("[contenteditable]")
        ?.textContent?.trim();
      const inUse =
        Boolean(plain || typed) ||
        attachments.length > 0 ||
        savedDraftId !== null ||
        writingBusy ||
        ai.isWriting();
      const split =
        draft && thread && !inUse
          ? replyCardDraftSplit(draft, target, thread, {
              myEmail: myAddress(thread),
              signature,
            })
          : null;
      if (!draft || !split) {
        setDraftInEmail({ id: draftId, changed: false });
        return;
      }
      setDraftHtml(split.writing);
      setSavedDraftId(draft.draftId);
      setDraftVersion(draft.messageId || null);
      savedAs.current = { draftId: draft.draftId, html: split.writing, files: "" };
      setDraftEnvelope({
        threadId: draft.threadId,
        to: draft.to,
        subject: draft.subject,
        inReplyTo: draft.inReplyTo,
        references: draft.references,
        tail: split.tail,
      });
    },
  );
  useEffect(() => {
    if (!thread || !resumeOnLoad || lookedForDraft.current) return;
    lookedForDraft.current = true;
    const draftId = findThreadReplyDraft(thread)?.draftId;
    if (!draftId) return;
    fetchEditableDraft(draftId)
      .then((draft) => takeThreadDraft(draftId, draft))
      .catch((error: unknown) => {
        // Sent or deleted since the conversation was read: there's nothing
        // to resume, and nothing to point to.
        if (error instanceof DraftLoadError && error.status === 404) return;
        if (!(error instanceof DraftLoadError))
          console.warn("[crm] Couldn't put the conversation's draft in the reply box", error);
        // Unread, or unreadable: it stays in Email, and the box says so.
        takeThreadDraft(draftId, null);
      });
  }, [thread, resumeOnLoad]);

  // While the box is bound to a Gmail draft, the card's own Open in Email
  // stays hidden: the draft goes to Email only through the box, saved first.
  const tellBinding = useEffectEvent((draftId: string | null) =>
    onBindingChange?.(draftId),
  );
  useEffect(() => {
    tellBinding(savedDraftId);
  }, [savedDraftId]);

  // Holds the reply offered when the card was last on screen. The AI takes
  // them back once the email has loaded, so Discard can still free them.
  const restoredHold = useRef(initialHold);
  const adoptHold = ai.adoptHold;
  useEffect(() => {
    if (!target || !restoredHold.current) return;
    adoptHold(restoredHold.current);
    restoredHold.current = null;
  }, [target, adoptHold]);

  // What's typed lives outside the card, so it comes back with the card.
  useEffect(() => {
    // Mid-write the box shows the AI's words as they arrive: keep the user's
    // own until the AI has finished.
    if (ai.action) return;
    keepReply(threadId, {
      html: draftHtml,
      attachments,
      open: !hidden,
      savedDraftId,
      envelope: draftEnvelope,
      draftVersion,
      hold: ai.hold ?? restoredHold.current,
      outboxId: null,
    });
  }, [
    threadId,
    draftHtml,
    attachments,
    hidden,
    savedDraftId,
    draftEnvelope,
    draftVersion,
    ai.hold,
    ai.action,
  ]);

  // Today doesn't reload on its own while a reply is being written: the card
  // could move to another list mid-sentence.
  const writing = !hidden && plain !== "";
  useEffect(() => (writing ? holdRefresh() : undefined), [writing, holdRefresh]);

  // With `autoFocus`, the box takes focus as it shows. While the email loads
  // the box itself holds it, and the editor takes it once it can be typed in,
  // unless focus has been moved on meanwhile.
  const focusing = autoFocus && !hidden;
  useEffect(() => {
    if (focusing) (editorIn(box.current) ?? box.current)?.focus();
  }, [focusing]);
  useEffect(() => {
    if (focusing && target && document.activeElement === box.current)
      editorIn(box.current)?.focus();
  }, [focusing, target]);

  /** The box's Gmail draft now, next to how the box last left it. Gmail gives
   * a draft a new message id each time it is saved, so a new one means it
   * was changed in Email (or Gmail): the box then writes nothing over it and
   * says where it is. "unread" when Gmail couldn't say. */
  async function draftNow(): Promise<"as-left" | "changed" | "gone" | "unread"> {
    if (!savedDraftId || !draftVersion) return "as-left";
    // Its ids only move on: once changed elsewhere, always changed.
    if (draftInEmail?.changed) return "changed";
    try {
      const current = await fetchEditableDraft(savedDraftId);
      if (!current.messageId || current.messageId === draftVersion) return "as-left";
    } catch (error) {
      return error instanceof DraftLoadError && error.status === 404 ? "gone" : "unread";
    }
    setDraftInEmail({ id: savedDraftId, changed: true });
    return "changed";
  }

  /** Why the box won't write to its draft now, or null to go ahead. A draft
   * Gmail no longer has is the write's own "gone" to answer. */
  async function draftWriteRefused(not: "sent" | "saved"): Promise<string | null> {
    const now = await draftNow();
    if (now === "changed") return `Not ${not}. This draft was changed in Email.`;
    if (now === "unread")
      return `Couldn't check this draft in Gmail, so it wasn't ${not}. Try again.`;
    return null;
  }

  async function send() {
    if (!envelope || !plain || busy || writingBusy || ai.action) return;
    const htmlBody = `${draftHtml.trim()}${envelope.tail}`;
    setSending(true);
    setResult(null);
    try {
      const refused = await draftWriteRefused("sent");
      if (refused) {
        setResult({ ok: false, message: refused });
        return;
      }
      const sent = savedDraftId
        ? await sendReplyDraft(
            savedDraftId,
            replyDraftForm(envelope, htmlBody, attachments, { update: true }),
          )
        : await queueOutboxSend({
            to: envelope.to,
            subject: envelope.subject,
            body: htmlToPlainText(htmlBody).trim(),
            htmlBody,
            threadId: envelope.threadId,
            inReplyTo: envelope.inReplyTo,
            references: envelope.references,
            mode: "reply",
            attachments,
          });
      if (!sent.ok) {
        if ("reason" in sent && sent.reason === "gone") {
          // Gone from Gmail, as in Email: a second Send answers afresh.
          setSavedDraftId(null);
          setDraftEnvelope(null);
          setDraftVersion(null);
        } else if ("savedMessageId" in sent && typeof sent.savedMessageId === "string") {
          // The words went into the draft before Outbox turned them down:
          // what Gmail holds now is the box's own.
          setDraftVersion(sent.savedMessageId);
          savedAs.current = {
            draftId: savedDraftId!,
            html: draftHtml.trim(),
            files: attachments.map(attachmentKey).join("\n"),
          };
        }
        setResult({ ok: false, message: sent.message });
        return;
      }
      // Sent with its holds: they now wait on the recipient's answer, unless
      // Undo takes the reply back, holds and all.
      const hold = ai.hold;
      ai.forgetHold();
      ai.dismissStatus();
      onQueued({ item: sent.item, html: draftHtml, attachments, hold });
      setDraftHtml("");
      setAttachments([]);
      setSavedDraftId(null);
      setDraftEnvelope(null);
      setDraftVersion(null);
    } finally {
      setSending(false);
    }
  }

  /** Saves the reply as a Gmail draft; the draft's id, or null on failure. */
  async function saveDraft(): Promise<string | null> {
    if (!envelope || (!plain && attachments.length === 0) || busy) return null;
    const html = draftHtml.trim(),
      files = attachments.map(attachmentKey).join("\n");
    // Already in Gmail exactly as it stands.
    if (
      savedDraftId &&
      savedAs.current?.draftId === savedDraftId &&
      savedAs.current.html === html &&
      savedAs.current.files === files
    ) {
      setResult({ ok: true, message: "Draft saved to Gmail." });
      ai.dismissStatus();
      return savedDraftId;
    }
    const htmlBody = `${html}${envelope.tail}`;
    setSavingDraft(true);
    setResult(null);
    try {
      const refused = await draftWriteRefused("saved");
      if (refused) {
        setResult({ ok: false, message: refused });
        return null;
      }
      const saved = await saveReplyDraft(savedDraftId, {
        update: () =>
          replyDraftForm(envelope, htmlBody, attachments, { update: true }),
        create: () =>
          replyDraftForm(envelope, htmlBody, attachments, { update: false }),
      });
      if (!saved.ok) {
        setResult({ ok: false, message: saved.message });
        return null;
      }
      setSavedDraftId(saved.draftId);
      setDraftVersion(saved.messageId);
      savedAs.current = saved.draftId
        ? { draftId: saved.draftId, html, files }
        : null;
      setResult({ ok: true, message: "Draft saved to Gmail." });
      ai.dismissStatus();
      return saved.draftId;
    } finally {
      setSavingDraft(false);
    }
  }

  /** Clears the card at once and frees its calendar holds. A reply already
   * saved to Gmail is deleted there too, after a confirm. */
  async function discard(): Promise<boolean> {
    const now = savedDraftId ? await draftNow() : "as-left";
    if (now === "unread") {
      setResult({
        ok: false,
        message: "Couldn't check this draft in Gmail, so it wasn't discarded. Try again.",
      });
      return false;
    }
    if (now === "changed" || now === "gone") {
      // Changed in Email since it opened here, or gone from Gmail: nothing of
      // the box's own is left to delete. A changed draft, and the holds its
      // times name, stay in Email; the box lets go.
      ai.forgetHold();
      setAttachments([]);
      setResult(null);
      setFormatOpen(false);
      await ai.discard();
      setSavedDraftId(null);
      setDraftEnvelope(null);
      setDraftVersion(null);
      setDraftInEmail((current) =>
        now === "changed"
          ? { id: savedDraftId!, changed: false }
          : current?.id === savedDraftId
            ? null
            : current,
      );
      return true;
    }
    if (savedDraftId && !window.confirm("Discard this draft permanently?"))
      return false;
    const html = draftHtml,
      files = attachments;
    setAttachments([]);
    setResult(null);
    setFormatOpen(false);
    if (!(await ai.discard())) {
      setAttachments(files);
      return false;
    }
    if (savedDraftId) {
      const removed = await deleteReplyDraft(savedDraftId);
      if (!removed.ok) {
        // Still in Gmail, so still in the card.
        setDraftHtml(html);
        setAttachments(files);
        setResult({ ok: false, message: removed.message });
        return false;
      }
      setSavedDraftId(null);
    }
    // A reply written next answers the newest email afresh.
    setDraftEnvelope(null);
    setDraftVersion(null);
    return true;
  }

  /** Email's composer has Reply all, Forward and recipients. What is typed
   * here goes along as a Gmail draft, which Email resumes in its reply card. */
  async function openInEmail() {
    // Changed in Email, it has nothing to take from here: it opens there as
    // Email left it, and the box keeps its words.
    if (savedDraftId && draftInEmail?.changed && onOpenDraft)
      return onOpenDraft(savedDraftId);
    if ((plain || attachments.length) && !(await saveDraft())) return;
    onOpenInEmail();
  }

  function attach(event: React.ChangeEvent<HTMLInputElement>) {
    const selected = Array.from(event.target.files ?? []);
    event.target.value = "";
    if (!selected.length) return;
    const merged = mergeAttachments(attachments, selected);
    if (merged.reduce((sum, file) => sum + file.size, 0) > MAX_CLIENT_ATTACHMENT_BYTES) {
      setResult({ ok: false, message: "Attachments exceed the 18 MB limit." });
      return;
    }
    setAttachments(merged);
    setResult(null);
  }

  function holdsCreated(created: CreatedEmailHold) {
    setDraftHtml((current) =>
      insertEmailHoldOffer(
        created.emailIntro !== undefined
          ? replaceEmailWriting(current, created.emailIntro)
          : current,
        created.emailOffer,
        created.hold.id,
      ),
    );
    ai.adoptHold(created.hold);
    setResult({
      ok: true,
      message: "Meeting times added. Review your reply before sending.",
    });
  }

  const recipients = envelope ? splitAddressHeader(envelope.to) : [];
  return (
    <div
      className="crm-today-reply"
      hidden={hidden}
      ref={box}
      // Focus waits here while the email loads.
      tabIndex={autoFocus ? -1 : undefined}
    >
      {threadFailed && !thread ? (
        <div className="crm-email-thread-error">
          <ResourceError message="Couldn't load this email to reply to. Try again, or open it in Email." />
          <button
            className="crm-ink-link"
            onClick={() => {
              setThreadFailed(false);
              setAttempt((n) => n + 1);
            }}
          >
            Try again
          </button>
        </div>
      ) : null}
      {draftInEmail ? (
        <div className="crm-today-reply-draft">
          <p className="crm-muted" role="status">
            {draftInEmail.changed
              ? "This draft was changed in Email after it opened here. Open it there to finish it."
              : "This conversation already has a saved draft. Open it in Email to keep working on it."}
          </p>
          {onOpenDraft ? (
            <button
              type="button"
              className="crm-ink-link"
              onClick={() => onOpenDraft(draftInEmail.id)}
            >
              Open draft in Email
            </button>
          ) : null}
        </div>
      ) : null}
      <ReplyCard
        replyFirstName={firstNames(recipients, fallbackName)}
        onMinimize={onMinimize}
        // A box that takes focus as it shows can always give it back, even
        // before (or without) the email it answers.
        minimizeWhileLoading={autoFocus}
        headerExtra={
          <button
            type="button"
            title="Reply all, forward or change recipients in Email. What you typed goes along as a draft."
            onClick={() => void openInEmail()}
            disabled={busy || writingBusy || Boolean(ai.action)}
          >
            <ExternalLink size={14} /> Open in Email
          </button>
        }
        replyDraft={draftHtml}
        onReplyDraftChange={(value) => {
          setDraftHtml(value);
          if (result) setResult(null);
        }}
        replyDraftEmpty={!plain}
        replyAttachments={attachments}
        onRemoveReplyAttachment={(file) => {
          setAttachments((current) =>
            current.filter((f) => attachmentKey(f) !== attachmentKey(file)),
          );
          setResult(null);
        }}
        onAttachFiles={() => fileInput.current?.click()}
        writingTools={
          <EmailWritingTools
            key={target?.id ?? "loading"}
            allowThreadDraft
            value={draftHtml}
            onChange={(html) => {
              setDraftHtml(html);
              setResult(null);
            }}
            onBusyChange={setWritingBusy}
            disabled={!target || busy}
            // Notes that ask for times get them held and offered, as on the
            // Email screen; the card keeps those holds as it does its own.
            onHoldCreated={ai.adoptHold}
            loadContext={async () => ({
              mode: "reply",
              recipientHeader: envelope?.to,
              holdsInPlace: Boolean(ai.hold),
              replyingTo: target ?? undefined,
              thread: thread ?? undefined,
            })}
          />
        }
        writingBusy={writingBusy}
        aiAction={ai.action}
        replyHold={
          ai.hold
            ? {
                count: ai.hold.proposedCount,
                meetingTypeName: ai.hold.meetingTypeName,
                durationMinutes: ai.hold.durationMinutes,
              }
            : null
        }
        onUndoHolds={() => {
          setResult(null);
          void ai.undoHolds();
        }}
        undoingHolds={ai.releasingHold}
        replyAiNotice={
          ai.error
            ? { tone: "error", message: ai.error }
            : ai.notice
              ? { tone: "warn", message: ai.notice }
              : null
        }
        formatOpen={formatOpen}
        onToggleFormat={() => setFormatOpen((open) => !open)}
        onHolds={() => {
          if (target && !ai.hold) setHoldsOpen(true);
        }}
        onSaveDraft={() => void saveDraft()}
        savingDraft={savingDraft}
        onDiscard={discard}
        onDiscarded={onDiscarded}
        onReplySend={() => void send()}
        replySending={sending}
        replyResult={result}
        contentActionsDisabled={!target}
      />
      <input
        ref={fileInput}
        type="file"
        multiple
        hidden
        onChange={attach}
        aria-label="Attach files to this reply"
      />
      <EmailHoldDialog
        open={holdsOpen}
        onOpenChange={setHoldsOpen}
        recipientHeader={envelope?.to ?? ""}
        draftText={
          holdsOpen ? htmlToPlainText(splitEmailDraft(draftHtml).body) : ""
        }
        subject={target?.subject}
        loadContext={async () => ({
          mode: "reply",
          recipientHeader: envelope?.to,
          replyingTo: target ?? undefined,
          thread: thread ?? undefined,
        })}
        onCreated={holdsCreated}
      />
    </div>
  );
}

type Delivery = { ok: true } | { ok: false; message: string };
/** Two seconds apart for about two minutes: the Email screen's own pace. */
const DELIVERY_CHECK_MS = 2000;
const DELIVERY_CHECKS = 60;

/**
 * Follows a reply through its time in Outbox. When the undo window ends it
 * asks Outbox to send due mail now, as the Email screen does while open; the
 * scheduled worker sends it anyway if this card is gone. Returns the seconds
 * left to undo.
 */
export function useOutboxDelivery(
  item: EmailOutboxItem | null,
  onDelivered: (outcome: Delivery) => void,
): number {
  const [now, setNow] = useState(Date.now);
  const done = useRef(onDelivered);
  useEffect(() => {
    done.current = onDelivered;
  });
  const id = item?.id,
    sendAt = item ? Date.parse(item.sendAt) : NaN,
    // The undo window as Outbox set it, which a stale clock reading can't exceed.
    window = item ? (sendAt - Date.parse(item.createdAt)) / 1000 : NaN;
  useEffect(() => {
    if (!id || !Number.isFinite(sendAt)) return;
    let stopped = false,
      checks = 0,
      timer: ReturnType<typeof setTimeout> | undefined;
    const now = () => setNow(Date.now());
    const first = setTimeout(now, 0);
    const tick = setInterval(now, 1000);
    const finish = (outcome: Delivery) => {
      if (stopped) return;
      stopped = true;
      clearInterval(tick);
      done.current(outcome);
    };
    async function check() {
      try {
        const processed = await fetch("/api/email/outbox/process", {
          method: "POST",
        });
        const data = (processed.ok
          ? await processed.json().catch(() => null)
          : null) as { items?: EmailOutboxItem[] } | null;
        let mine = data?.items?.find((outbox) => outbox.id === id);
        if (!mine) {
          // Sent by the scheduled worker, or still waiting its turn.
          const listed = await fetch("/api/email/outbox", { cache: "no-store" });
          const items: unknown = listed.ok ? await listed.json() : null;
          if (Array.isArray(items))
            mine = (items as EmailOutboxItem[]).find((o) => o.id === id) ?? {
              ...item!,
              status: "sent",
            };
        }
        if (mine?.status === "sent") return finish({ ok: true });
        if (mine?.status === "failed")
          return finish({
            ok: false,
            message:
              mine.lastError ??
              "Gmail didn't send this reply. Open Email to retry it from Outbox.",
          });
      } catch {
        // Offline for a moment: check again.
      }
      if (stopped) return;
      if (++checks >= DELIVERY_CHECKS)
        return finish({
          ok: false,
          message:
            "Couldn't confirm this reply went out. Check Outbox in Email before sending it again.",
        });
      timer = setTimeout(() => void check(), DELIVERY_CHECK_MS);
    }
    timer = setTimeout(() => void check(), Math.max(0, sendAt - Date.now()));
    return () => {
      stopped = true;
      clearTimeout(first);
      clearInterval(tick);
      clearTimeout(timer);
    };
    // The item's identity, not each refreshed copy of it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, sendAt]);
  if (!Number.isFinite(sendAt)) return 0;
  const left = Math.max(0, Math.ceil((sendAt - now) / 1000));
  return Number.isFinite(window) ? Math.min(left, Math.ceil(window)) : left;
}
