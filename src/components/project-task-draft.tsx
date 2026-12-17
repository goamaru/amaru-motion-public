"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import { ExternalLink, WandSparkles, X } from "lucide-react";
import { openCrmEmail } from "@/components/crm/api";
import { myAddress, senderName } from "@/components/crm/TodayEmail";
import type { DraftResponseHold } from "@/lib/ai-draft-http";
import { htmlToPlainText, plainTextToHtml } from "@/lib/email-format";
import { freshReplyEnvelope, replyDraftForm, saveReplyDraft } from "@/lib/email-reply";
import { loadSignature } from "@/lib/email-signature";
import type { FullMessage } from "@/lib/google-gmail";
import { useReplyCardAi } from "@/lib/use-reply-card-ai";

/**
 * Draft with AI, on a project task that came from an email: the reply to that
 * conversation, written by the same AI and rules as Email's reply card. It writes
 * only from what Arturo types, he reviews and edits it here, and keeping it saves
 * a Gmail draft. Nothing is sent from here, and the task stays open until he
 * marks it done. KITT is a separate button: this is the direct way.
 *
 * The words, the Gmail draft they went to and any holds they offer are kept in
 * this browser by task, so they come back after switching screens or reloading.
 */

const KEPT_PREFIX = "amaru-motion-project-draft:";

interface KeptDraft {
  text: string;
  savedDraftId: string | null;
  hold: DraftResponseHold | null;
}

function readKept(taskId: string): KeptDraft | null {
  try {
    const kept = JSON.parse(window.localStorage.getItem(KEPT_PREFIX + taskId) ?? "null") as KeptDraft | null;
    return typeof kept?.text === "string" ? kept : null;
  } catch {
    return null;
  }
}

function keep(taskId: string, draft: KeptDraft) {
  try {
    if (!draft.text.trim() && !draft.savedDraftId && !draft.hold) window.localStorage.removeItem(KEPT_PREFIX + taskId);
    else window.localStorage.setItem(KEPT_PREFIX + taskId, JSON.stringify(draft));
  } catch {
    // Storage blocked: the draft lasts as long as the page.
  }
}

const isDraftMessage = (message: FullMessage) => Boolean(message.labels?.includes("DRAFT"));

/** The AI's reply as text for the box, a blank line between paragraphs, so plainTextToHtml() reads them back as paragraphs. */
const replyText = (html: string) => htmlToPlainText(html.replace(/<\/p>(?=\s*<p[\s>])/gi, "</p>\n"));

export function ProjectTaskDraft({
  taskId,
  messageId,
  onClose,
}: {
  taskId: string;
  /** The Gmail message the task was made from. */
  messageId: string;
  onClose: () => void;
}) {
  const fieldId = useId();
  const field = useRef<HTMLTextAreaElement>(null);
  const kept = useMemo(() => readKept(taskId), [taskId]);
  const [text, setText] = useState(kept?.text ?? "");
  const [savedDraftId, setSavedDraftId] = useState(kept?.savedDraftId ?? null);
  const [thread, setThread] = useState<FullMessage[] | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [saving, setSaving] = useState(false);
  const [askedEmpty, setAskedEmpty] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [signature] = useState(loadSignature);

  // The task's email, then its whole conversation: the reply answers the newest message in it.
  useEffect(() => {
    let current = true;
    setLoadFailed(false);
    (async () => {
      const res = await fetch(`/api/email/${encodeURIComponent(messageId)}`);
      if (!res.ok) throw new Error("Email unavailable");
      const message = (await res.json()) as FullMessage;
      const threadRes = await fetch(`/api/email/thread/${encodeURIComponent(message.threadId)}`).catch(() => null);
      const messages = threadRes?.ok ? ((await threadRes.json()) as FullMessage[]) : null;
      if (current) setThread(Array.isArray(messages) && messages.length ? messages : [message]);
    })().catch(() => {
      if (current) setLoadFailed(true);
    });
    return () => {
      current = false;
    };
  }, [messageId, attempt]);

  const target = useMemo(() => thread?.filter((message) => !isDraftMessage(message)).at(-1) ?? null, [thread]);
  const envelope = useMemo(
    () => (target && thread ? freshReplyEnvelope(target, myAddress(thread), signature) : null),
    [target, thread, signature]
  );
  const draftHtml = useMemo(() => plainTextToHtml(text), [text]);
  const ai = useReplyCardAi({
    message: target,
    draftHtml,
    draftText: text.trim(),
    onDraftHtml: (html) => setText(replyText(html)),
    loadThread: async () => thread ?? [],
  });

  // Holds the reply offered before a reload: the AI takes them back once the email is in, so Discard frees them.
  const restoredHold = useRef(kept?.hold ?? null);
  const adoptHold = ai.adoptHold;
  useEffect(() => {
    if (!target || !restoredHold.current) return;
    adoptHold(restoredHold.current);
    restoredHold.current = null;
  }, [target, adoptHold]);

  // Mid-write the box shows the AI's words as they arrive: keep his own until it has finished.
  useEffect(() => {
    if (ai.action) return;
    keep(taskId, { text, savedDraftId, hold: ai.hold ?? restoredHold.current });
  }, [taskId, text, savedDraftId, ai.hold, ai.action]);

  function write() {
    if (!text.trim()) {
      // It writes from his words, never from nothing.
      setAskedEmpty(true);
      field.current?.focus();
      return;
    }
    setAskedEmpty(false);
    setResult(null);
    void ai.run("write");
  }

  async function save() {
    if (!envelope || !text.trim() || saving || ai.action) return;
    const htmlBody = `${draftHtml.trim()}${envelope.tail}`;
    setSaving(true);
    setResult(null);
    try {
      const saved = await saveReplyDraft(savedDraftId, {
        update: () => replyDraftForm(envelope, htmlBody, [], { update: true }),
        create: () => replyDraftForm(envelope, htmlBody, [], { update: false }),
      });
      if (!saved.ok) {
        setResult({ ok: false, message: saved.message });
        return;
      }
      setSavedDraftId(saved.draftId);
      // The kept Gmail draft offers the held times now: they stay held, whatever happens to the words here.
      ai.forgetHold();
      ai.dismissStatus();
      setResult({ ok: true, message: "Saved to your Gmail drafts. Nothing was sent, and the task is still open." });
    } finally {
      setSaving(false);
    }
  }

  async function discard() {
    if (ai.action) ai.cancel();
    // Frees any holds a reply not yet kept offered. A Gmail draft already kept stays in Drafts, with its holds.
    if (!(await ai.discard())) return;
    setText("");
    setResult(savedDraftId ? { ok: true, message: "Cleared here. The Gmail draft you kept is still in Drafts." } : null);
  }

  function openInEmail() {
    if (savedDraftId) openCrmEmail({ draftId: savedDraftId });
    else if (target) openCrmEmail({ messageId: target.id });
  }

  const status = ai.error ?? ai.notice;
  return (
    <section className="pp-draft" aria-label="Draft with AI">
      <div className="pp-draft-head">
        <h3>Draft with AI</h3>
        <button type="button" className="pp-btn is-quiet" onClick={onClose}>
          <X aria-hidden="true" />
          Close
        </button>
      </div>
      {loadFailed ? (
        <p className="pp-draft-note is-error" role="alert">
          {"Couldn't load the email this task came from. "}
          <button type="button" className="pp-btn is-quiet" onClick={() => setAttempt((n) => n + 1)}>Try again</button>
        </p>
      ) : (
        <p className="pp-draft-note">{target ? `Replying to ${senderName(target.from)} · ${target.subject || "(No subject)"}` : "Loading the email…"}</p>
      )}
      <label htmlFor={fieldId}>Your notes for the AI, or the reply to review</label>
      <textarea
        id={fieldId}
        ref={field}
        className="pp-field"
        value={text}
        onChange={(event) => {
          setText(event.target.value);
          setResult(null);
        }}
        readOnly={Boolean(ai.action)}
        placeholder="What should the reply say? A few notes are enough."
        rows={5}
      />
      {askedEmpty && !text.trim() && (
        <p className="pp-draft-note" role="status">Tell the AI what to say first. It writes from your notes, never from nothing.</p>
      )}
      {status && <p className={`pp-draft-note${ai.error ? " is-error" : ""}`} role="status">{status}</p>}
      {ai.hold && (
        <p className="pp-draft-note">
          {"This reply offers times held on your calendar. "}
          <button type="button" className="pp-btn is-quiet" onClick={() => void ai.undoHolds()} disabled={ai.releasingHold}>
            Release holds
          </button>
        </p>
      )}
      <div className="pp-actions">
        <button type="button" className="pp-btn" onClick={write} disabled={!target || Boolean(ai.action)}>
          <WandSparkles aria-hidden="true" />
          {ai.action ? "Writing…" : "Write with AI"}
        </button>
        <button type="button" className="pp-btn is-primary" onClick={() => void save()} disabled={!envelope || !text.trim() || saving || Boolean(ai.action)}>
          {saving ? "Saving…" : savedDraftId ? "Update Gmail draft" : "Keep as Gmail draft"}
        </button>
        <button type="button" className="pp-btn is-quiet" onClick={openInEmail} disabled={!target && !savedDraftId}>
          <ExternalLink aria-hidden="true" />
          Open in Email
        </button>
        {(text || ai.hold) && (
          <button type="button" className="pp-btn is-quiet" onClick={() => void discard()} disabled={saving}>
            Clear
          </button>
        )}
      </div>
      {result ? (
        <p className={`pp-draft-note${result.ok ? "" : " is-error"}`} role="status">{result.message}</p>
      ) : (
        <p className="pp-draft-note">Nothing is sent from here. Send it from Email when it reads right.</p>
      )}
    </section>
  );
}
