"use client";

import { useEffect, useRef, useState } from "react";
import { ArrowLeft, Loader2, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { readDraftResponse } from "@/lib/ai-draft-http";
import type { DraftContext, DraftTone } from "@/lib/draft-prompt";

type WritingMode = "notes" | "polish" | "boss_test";
interface Props {
  initialText: string;
  initialMode?: WritingMode;
  recipient: string;
  loadContext: () => Promise<DraftContext>;
  onApply: (text: string) => void;
  onClose: () => void;
}

/** A request owns only this preview. The composer is changed on explicit acceptance. */
export function AiWritingDialog({ initialText, initialMode = "notes", recipient, loadContext, onApply, onClose }: Props) {
  const [instruction, setInstruction] = useState(initialText);
  const [mode, setMode] = useState<WritingMode>(initialMode);
  const [tone, setTone] = useState<DraftTone>("warm-executive");
  const [preview, setPreview] = useState("");
  const [reviewing, setReviewing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [complete, setComplete] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);

  function stop() {
    request.current?.abort();
    request.current = null;
    setBusy(false);
    setComplete(false);
    setReviewing(false);
  }
  function close() { stop(); onClose(); }

  async function generate() {
    if (!instruction.trim() || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true); setError(null); setComplete(false); setPreview(""); setReviewing(true);
    try {
      const context = await loadContext();
      if (controller.signal.aborted) return;
      const res = await fetch("/api/draft", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: controller.signal,
        body: JSON.stringify({ message: instruction.trim(), context: { ...context, instructionMode: mode, tone, schedulingMode: "manual" } }),
      });
      const result = await readDraftResponse(res, (text) => {
        if (!controller.signal.aborted) setPreview(text);
      });
      if (controller.signal.aborted) return;
      setPreview(result.draft); setComplete(true);
    } catch (err) {
      if (!controller.signal.aborted) {
        setError(err instanceof Error ? err.message : "Could not write this draft. Try again.");
        setReviewing(false);
      }
    } finally {
      if (request.current === controller) { request.current = null; setBusy(false); }
    }
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open) close(); }}>
      <DialogContent className={`email-workflow-dialog ${reviewing ? "sm:max-w-3xl" : "sm:max-w-2xl"}`}>
        <DialogHeader>
          <div className="email-workflow-eyebrow"><Sparkles size={15} /> AI writing</div>
          <DialogTitle>{reviewing ? "Review your draft" : "What would you like to say?"}</DialogTitle>
          <DialogDescription>
            {reviewing ? "Edit the wording below, then use it in your email." : "Add your points or refine what you’ve written. Your email stays as it is until you use the draft."}
          </DialogDescription>
        </DialogHeader>
        {recipient && <div className="email-workflow-recipient"><span>To</span> {recipient}</div>}
        {!reviewing ? <>
          <div className="email-writing-modes" role="group" aria-label="Writing task">
            {([ ["notes", "Write from notes"], ["polish", "Polish my text"], ["boss_test", "Check tone"] ] as const).map(([value, label]) =>
              <button type="button" key={value} aria-pressed={mode === value} onClick={() => setMode(value)}>{label}</button>
            )}
          </div>
          <label className="email-workflow-field">
            {mode === "notes" ? "Your key points" : "Text to revise"}
            <Textarea value={instruction} onChange={(event) => setInstruction(event.target.value)}
              onKeyDown={(event) => { if ((event.metaKey || event.ctrlKey) && event.key === "Enter") { event.preventDefault(); void generate(); } }}
              placeholder={mode === "notes" ? "For example: thank them for the proposal, ask for the revised budget, and suggest a call next week." : "Paste or write the email you’d like to improve."}
              className="min-h-40 text-sm leading-6" />
          </label>
          <label className="email-workflow-tone">Tone
            <select value={tone} onChange={(event) => setTone(event.target.value as DraftTone)}>
              <option value="warm-executive">Warm & confident</option>
              <option value="direct-executive">Direct & confident</option>
              <option value="concise">Concise</option>
            </select>
          </label>
          <p className="email-workflow-help">Use “Add meeting times” in your email to check availability and create calendar holds.</p>
        </> : <div className="email-writing-review">
          <aside className="email-writing-source">
            <h3>{mode === "notes" ? "Your key points" : "Your original text"}</h3>
            <p>{instruction}</p>
          </aside>
          <label className="email-workflow-field">
          <span className="flex items-center gap-2">{busy && <Loader2 size={14} className="animate-spin" />}{busy ? "Writing a draft…" : "Suggested email"}</span>
          <Textarea aria-label="Suggested email" value={preview} onChange={(event) => setPreview(event.target.value)} readOnly={busy} className="min-h-64 text-sm leading-7" />
          </label>
        </div>}
        {error && <p role="alert" className="email-workflow-error">{error}</p>}
        <DialogFooter className="email-workflow-footer">
          <Button variant="ghost" onClick={reviewing ? () => { stop(); } : close}>
            {reviewing && <ArrowLeft size={14} />}{busy ? "Stop writing" : reviewing ? "Back to notes" : "Cancel"}
          </Button>
          {reviewing ? <Button disabled={busy || !complete || !preview.trim()} onClick={() => { onApply(preview.trim()); close(); }}>Use draft</Button>
            : <Button disabled={!instruction.trim() || busy} onClick={() => void generate()}><Sparkles size={14} />Generate draft</Button>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
