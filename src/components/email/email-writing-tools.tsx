"use client";

import { useEffect, useEffectEvent, useRef, useState } from "react";
import { ChevronDown, Loader2, PenLine, Sparkles, Undo2 } from "lucide-react";
import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { readDraftResponse, type DraftResponseHold } from "@/lib/ai-draft-http";
import { htmlToPlainText } from "@/lib/email-format";
import { insertEmailHoldOffer, replaceEmailWriting, splitEmailDraft } from "@/lib/email-draft-sections";
import { explicitlyRequestsHolds } from "@/lib/email-scheduling-request";
import { canDraftFromThread } from "@/lib/email-writing-context";
import type { DraftContext } from "@/lib/draft-prompt";

interface Props {
  value: string;
  onChange: (html: string) => void;
  loadContext: () => Promise<DraftContext>;
  allowThreadDraft?: boolean;
  disabled?: boolean;
  onBusyChange: (busy: boolean) => void;
  /** Lets the owning composer retain, release, and discard the created holds. */
  onHoldCreated?: (hold: DraftResponseHold) => void;
  /** Write with AI asked for from outside the editor, such as the phone
   * reader's Draft reply with AI. Runs once; `notes` is his guidance, if any. */
  startRequest?: { id: string; notes: string } | null;
  onStartRequestTaken?: (id: string) => void;
  /** A pen rather than sparkles, where KITT's sparkle sits right beside it. */
  penIcon?: boolean;
}

/** One editor: draft from the conversation, write from notes, or refine existing text. */
export function EmailWritingTools({ value, onChange, loadContext, allowThreadDraft = false, disabled, onBusyChange, onHoldCreated, startRequest, onStartRequestTaken, penIcon = false }: Props) {
  const [busy, setBusy] = useState(false);
  /* `aboutDraft`: the notice describes the writing in the box ("review it
     before sending"), so it goes when that writing does. */
  const [notice, setNotice] = useState<{ error?: boolean; text: string; aboutDraft?: boolean; aboutHolds?: boolean } | null>(null);
  const [revision, setRevision] = useState<{ before: string; after: string } | null>(null);
  const request = useRef<AbortController | null>(null);
  const currentValue = useRef(value);
  const hasWriting = Boolean(htmlToPlainText(splitEmailDraft(value).body).trim());
  if (notice?.aboutHolds && !splitEmailDraft(value).offers) setNotice(null);
  // Sent or discarded: a note about the draft would now describe nothing.
  const [hadWriting, setHadWriting] = useState(hasWriting);
  if (hadWriting !== hasWriting) {
    setHadWriting(hasWriting);
    if (!hasWriting && notice?.aboutDraft) setNotice(null);
  }
  useEffect(() => { currentValue.current = value; }, [value]);
  // Leaving (or Email going out of view, which runs this too) stops the AI.
  // Say so, rather than leave "Writing…" up with nothing on its way.
  useEffect(() => () => {
    if (request.current) {
      request.current.abort();
      request.current = null;
      setBusy(false);
      setNotice({ text: "Stopped. Your original text is unchanged." });
    }
    onBusyChange(false);
  }, [onBusyChange]);

  function stop() {
    request.current?.abort();
    request.current = null;
    setBusy(false); onBusyChange(false);
    setNotice({ text: "Stopped. Your original text is unchanged." });
  }

  const takeStartRequest = useEffectEvent((ask: { id: string; notes: string }) => {
    onStartRequestTaken?.(ask.id);
    void write("notes", false, ask.notes);
  });
  // A turn later, once the composer has restored any reply it kept, so the AI
  // writes into what the box finally holds.
  useEffect(() => {
    if (!startRequest) return;
    const timer = window.setTimeout(() => takeStartRequest(startRequest), 0);
    return () => window.clearTimeout(timer);
  }, [startRequest]);

  async function write(mode: "notes" | "polish" | "boss_test", concise = false, guidance = "") {
    if (disabled || request.current) return;
    const original = value;
    // Guidance given outside the editor steers the draft ahead of the box.
    const message = guidance.trim() || htmlToPlainText(splitEmailDraft(original).body).trim();
    const requestsHolds = mode === "notes" && explicitlyRequestsHolds(message);
    const hasHolds = Boolean(splitEmailDraft(original).offers);
    if (requestsHolds && (hasHolds || !onHoldCreated)) {
      setNotice({ error: true, text: hasHolds
        ? "This draft already has meeting holds. Use Undo holds before requesting a new set."
        : "Open this draft in Email to create calendar holds with your reply." });
      return;
    }
    const fromThread = !message && mode === "notes" && allowThreadDraft;
    // Any notes, or an empty box, let the server read the email and decide whether it asks him for times,
    // where new holds have somewhere to go. The reply comes back with held times or, if not, as writing.
    const mayOfferTimes = mode === "notes" && Boolean(onHoldCreated) && !hasHolds;
    if (!message && !fromThread) {
      setNotice({ text: mode === "notes" ? "Add a few points about what this email should say, then choose Write with AI." : "Add some text before choosing a rewrite option." });
      return;
    }
    const controller = new AbortController();
    request.current = controller;
    setBusy(true); onBusyChange(true); setNotice(null);
    try {
      const context = await loadContext();
      if (controller.signal.aborted) return;
      if (fromThread && !canDraftFromThread(context)) {
        throw new Error("Could not read the email to reply to. Try reopening the conversation, or add a few points for AI.");
      }
      const response = await fetch("/api/draft", {
        method: "POST", headers: { "Content-Type": "application/json" }, signal: controller.signal,
        body: JSON.stringify({ message, context: { ...context, ...(hasHolds ? { holdsInPlace: true } : {}), instructionMode: fromThread ? "thread" : mode, tone: concise ? "concise" : "warm-executive", schedulingMode: requestsHolds ? "requested" : mayOfferTimes ? "offer" : "manual" } }),
      });
      const result = await readDraftResponse(response, () => {});
      if (controller.signal.aborted || currentValue.current !== original) {
        if (result.hold) {
          const released = await fetch(`/api/holds/${encodeURIComponent(result.hold.id)}`, {
            method: "PATCH", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ status: "declined" }),
          }).catch(() => null);
          if (!released?.ok) {
            onHoldCreated?.(result.hold);
            setNotice({ error: true, text: "Your text was kept, but the calendar holds could not be released. Use Undo holds or review them in Holds." });
            return;
          }
        }
        if (!controller.signal.aborted) setNotice({ text: "Your email changed while AI was writing. Your edits have been kept; try again." });
        return;
      }
      if (!result.draft.trim()) throw new Error("No draft was returned. Your text is unchanged.");
      // Holds without the times to offer them can't go in the reply, however they were asked for.
      if (result.hold && (result.emailIntro === undefined || !result.emailOffer)) {
        onHoldCreated?.(result.hold);
        throw new Error("Calendar holds were created, but their meeting times could not be added. Use Undo holds before trying again. Your text is unchanged.");
      }
      if (requestsHolds && !result.hold) {
        throw new Error(result.notice || "No calendar holds were returned. Your text is unchanged; try again.");
      }
      const next = result.hold && result.emailIntro !== undefined && result.emailOffer
        ? insertEmailHoldOffer(replaceEmailWriting(original, result.emailIntro), result.emailOffer, result.hold.id, result.emailOutro ?? "")
        : replaceEmailWriting(original, result.draft);
      setRevision({ before: splitEmailDraft(original).body, after: splitEmailDraft(next).body });
      onChange(next);
      if (result.hold) onHoldCreated?.(result.hold);
      setNotice({
        aboutDraft: true,
        aboutHolds: Boolean(result.hold),
        text: result.notice || (result.hold
          ? result.hold.proposedCount === 1
            ? "1 calendar hold created and the meeting time added. Review before sending."
            : `${result.hold.proposedCount} calendar holds created and meeting times added. Review before sending.`
          : fromThread ? "Draft ready. Fill in any bracketed details and review before sending." : "Draft updated. Review it before sending."),
      });
    } catch (error) {
      if (!controller.signal.aborted) setNotice({ error: true, text: error instanceof Error ? error.message : "Could not write this draft. Your text is unchanged." });
    } finally {
      if (request.current === controller) {
        request.current = null; setBusy(false); onBusyChange(false);
      }
    }
  }

  const canUndo = revision && splitEmailDraft(value).body === revision.after;
  return (
    <div className="email-writing-tools">
      <div className="email-writing-controls">
        {busy ? <button type="button" className="read-reply-ghost ai" onClick={stop}><Loader2 size={15} className="animate-spin" />Writing… <span>Stop</span></button> : <>
          <button type="button" className="read-reply-ghost ai" onClick={() => void write("notes")} disabled={disabled} title={allowThreadDraft && !hasWriting ? "Draft a reply from this conversation" : "Turn the notes in your email into a draft"}>
            {penIcon ? <PenLine size={15} /> : <Sparkles size={15} />}Write with AI
          </button>
          <DropdownMenu>
            <DropdownMenuTrigger className="email-writing-options" aria-label="More writing options" disabled={disabled}><ChevronDown size={14} /></DropdownMenuTrigger>
            <DropdownMenuContent className="min-w-44">
              <DropdownMenuItem disabled={!hasWriting} onClick={() => void write("polish")}>Polish text</DropdownMenuItem>
              <DropdownMenuItem disabled={!hasWriting} onClick={() => void write("polish", true)}>Make concise</DropdownMenuItem>
              <DropdownMenuItem disabled={!hasWriting} onClick={() => void write("boss_test")}>Check tone</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </>}
        {canUndo && !busy && <button type="button" className="read-reply-ghost" disabled={disabled} onClick={() => {
          const current = splitEmailDraft(value);
          onChange(revision.before + current.offers + current.footer);
          setRevision(null); setNotice({ aboutHolds: Boolean(current.offers), text: current.offers ? "Original text restored. Meeting times and calendar holds remain; use Undo holds to release them." : "Original text restored." });
        }}><Undo2 size={14} />Undo rewrite</button>}
      </div>
      {notice && <span className={`email-writing-notice${notice.error ? " is-error" : ""}`} role={notice.error ? "alert" : "status"}>{notice.text}</span>}
      {!notice && !busy && allowThreadDraft && !hasWriting && <span className="email-writing-notice">AI can draft from this conversation. Add a few points if you want to guide it.</span>}
    </div>
  );
}
