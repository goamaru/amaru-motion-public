"use client";

import { useEffect, useRef, useState } from "react";
import { ArrowLeft, CalendarClock, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { MeetingTypeFields, SelectedMeetingType } from "@/components/meeting-type-fields";
import { holdRecipientFromHeader } from "@/lib/email-holds";
import type { DraftContext } from "@/lib/draft-prompt";
import type { DraftResponseHold } from "@/lib/ai-draft-http";
import type { MeetingTypeProfile } from "@/lib/meeting-types";
import { formatStartTimes, MEAL_START_TIMES, MEALS, mealNamedIn, mentionsMeal, type Meal } from "@/lib/meal-times";
import type { CreateHoldInput, MeetingMode, ProposedTime } from "@/lib/types";

interface HoldPreparationResult {
  slots: ProposedTime[];
  emailDraft: string;
  emailIntro?: string;
  emailOffer: string;
  bookingLink: string;
  durationMinutes: number;
  timeZone: string;
  meetingMode: MeetingMode;
  protectedMinutes: number;
}
export interface CreatedEmailHold {
  emailOffer: string;
  emailIntro?: string;
  prospectName: string;
  prospectEmail: string;
  hold: DraftResponseHold;
}
interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  recipientHeader: string;
  draftText?: string;
  /** The email's subject, which may name a meal ("Re: Lunch"). */
  subject?: string;
  loadContext?: () => Promise<DraftContext>;
  onCreated: (result: CreatedEmailHold) => void;
}
function errorMessage(body: { error?: string } | null, fallback: string) {
  return typeof body?.error === "string" ? body.error : fallback;
}
const mealLabel = (meal: Meal) => meal[0].toUpperCase() + meal.slice(1);
function formatSlot(slot: ProposedTime, timeZone: string) {
  const day = new Intl.DateTimeFormat("en-US", { timeZone, weekday: "long", month: "short", day: "numeric" }).format(new Date(slot.start));
  const clock = new Intl.DateTimeFormat("en-US", { timeZone, hour: "numeric", minute: "2-digit", timeZoneName: "short" });
  return { day, time: `${clock.format(new Date(slot.start))} – ${clock.format(new Date(slot.end))}` };
}

// Unmount on close so a late lookup can never populate the next recipient's offer.
export function EmailHoldDialog(props: Props) {
  return props.open ? <HoldForm key={props.recipientHeader} {...props} /> : null;
}
function HoldForm({ recipientHeader, draftText = "", subject = "", loadContext, onOpenChange, onCreated }: Props) {
  const recipient = holdRecipientFromHeader(recipientHeader);
  const [name, setName] = useState(recipient.name);
  const [email, setEmail] = useState(recipient.email);
  const [choosingType, setChoosingType] = useState(true);
  const [editingPerson, setEditingPerson] = useState(!recipient.name.trim());
  const [writeReply, setWriteReply] = useState(Boolean(loadContext));
  const [notes, setNotes] = useState(draftText);
  const [replyIntro, setReplyIntro] = useState("");
  const [profile, setProfile] = useState<MeetingTypeProfile | null>(null);
  // Undefined until he picks. An in-person meeting starts from the meal named
  // in the words the email will use (his notes when AI writes, else his
  // draft), or, when those don't talk about meals at all, the subject's.
  // "After lunch" or "lunch or dinner" in his words starts at Any time.
  // Meals are rarely over Zoom.
  const [chosenMeal, setChosenMeal] = useState<Meal | null>();
  const ownWords = writeReply ? notes : draftText;
  const meal = chosenMeal !== undefined ? chosenMeal
    : profile?.meetingMode === "in_person" ? mealNamedIn(mentionsMeal(ownWords) ? ownWords : subject) : null;
  const [prepared, setPrepared] = useState<HoldPreparationResult | null>(null);
  const [preparing, setPreparing] = useState(false);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const request = useRef<AbortController | null>(null);
  const committing = useRef(false);
  useEffect(() => () => request.current?.abort(), []);

  const stage = prepared ? "review" : choosingType ? "type" : "details";
  const titleRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => { titleRef.current?.focus(); }, [stage]);

  function close() {
    if (committing.current) return;
    request.current?.abort();
    onOpenChange(false);
  }
  function back() {
    request.current?.abort(); request.current = null;
    setPreparing(false); setPrepared(null); setError(null);
  }
  async function prepare() {
    if (!profile || !profile.bookingLink.trim() || !name.trim() || request.current) return;
    const controller = new AbortController(); request.current = controller;
    setPreparing(true); setError(null);
    try {
      const context = writeReply && loadContext ? await loadContext() : undefined;
      if (controller.signal.aborted) return;
      const res = await fetch("/api/holds/prepare", {
        method: "POST", headers: { "Content-Type": "application/json" }, signal: controller.signal,
        body: JSON.stringify({ prospect_name: name.trim(), duration_minutes: profile.durationMinutes, booking_link: profile.bookingLink, meeting_mode: profile.meetingMode,
          ...(meal ? { meal } : {}),
          ...(writeReply ? { write_reply: true, meeting_type_name: profile.name, draft_notes: notes, draft_context: context } : {}),
        }),
      });
      const body = await res.json();
      if (!res.ok) throw new Error(errorMessage(body, "Could not find three open times. Try again."));
      if (controller.signal.aborted) return;
      if (!Array.isArray(body.slots) || body.slots.length !== 3 || typeof body.emailOffer !== "string") throw new Error("The calendar returned an incomplete offer. Try finding times again.");
      if (writeReply && (typeof body.emailIntro !== "string" || !body.emailIntro.trim())) throw new Error("AI did not return a reply. Try again, or choose Times only.");
      setReplyIntro(body.emailIntro ?? "");
      setPrepared(body);
    } catch (err) {
      if (!controller.signal.aborted) setError(err instanceof Error ? err.message : "Could not check your calendar.");
    } finally {
      if (request.current === controller) { request.current = null; setPreparing(false); }
    }
  }
  async function create() {
    if (!prepared || !profile || committing.current) return;
    committing.current = true; setCreating(true); setError(null);
    try {
      const input: CreateHoldInput = {
        prospect_name: name.trim(), prospect_email: email.trim() || undefined,
        proposed_times: prepared.slots, meeting_mode: prepared.meetingMode,
        recheck_availability: true, outreach_channel: "email", message_draft: prepared.emailIntro !== undefined ? `${replyIntro.trim()}\n\n${prepared.emailOffer}` : prepared.emailDraft,
      };
      const res = await fetch("/api/holds", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input) });
      const body = await res.json();
      if (!res.ok) {
        if (res.status === 409 || /conflict|no longer|overlap|busy/i.test(body?.error ?? "")) setPrepared(null);
        throw new Error(errorMessage(body, "Could not create the holds. Check your calendar before trying again."));
      }
      if (typeof body.id !== "string") throw new Error("The calendar did not confirm the hold. Check Holds before trying again.");
      onCreated({ emailOffer: prepared.emailOffer, ...(prepared.emailIntro !== undefined ? { emailIntro: replyIntro.trim() } : {}), prospectName: name.trim(), prospectEmail: email.trim(), hold: {
        id: body.id, meetingTypeName: profile.name, durationMinutes: prepared.durationMinutes,
        proposedCount: prepared.slots.length, expiresAt: body.expires_at ?? null,
      } });
      onOpenChange(false);
    } catch (err) { setError(err instanceof Error ? err.message : "Could not create the holds. Check Holds before trying again."); }
    finally { committing.current = false; setCreating(false); }
  }

  return <Dialog open onOpenChange={(open) => { if (!open) close(); }}>
    <DialogContent className="email-workflow-dialog meeting-scheduling-dialog sm:max-w-xl" showCloseButton={!creating} initialFocus={titleRef}>
      <DialogHeader>
        <div className="email-workflow-eyebrow"><CalendarClock size={15} /> Meeting times · {prepared ? "3 of 3" : choosingType ? "1 of 3" : "2 of 3"}</div>
        <DialogTitle ref={titleRef} tabIndex={-1} className="outline-none">{prepared ? (prepared.emailIntro !== undefined ? "Review your reply and times" : "Review your three options") : choosingType ? "What kind of meeting?" : "A little context"}</DialogTitle>
        <DialogDescription>{prepared ? "Review the reply, then reserve these three times. You’ll send the email separately." : choosingType ? "Choose the conversation you’re planning." : "We’ll find three open times and help you write the invitation."}</DialogDescription>
      </DialogHeader>
      <div className="meeting-dialog-body" key={stage}>
      {prepared ? <>
        <div className="email-workflow-recipient"><span>For</span>{name} · {profile?.name}</div>
        {prepared.emailIntro !== undefined ? <div className="meeting-reply-preview">
          <label className="email-workflow-field">Your reply<textarea className="hold-textarea" aria-label="Meeting reply opening" value={replyIntro} onChange={(event) => setReplyIntro(event.target.value)} disabled={creating} rows={5} /></label>
          <p className="meeting-reply-offer">{prepared.emailOffer}</p>
        </div> : <ol className="email-hold-options">
          {prepared.slots.map((slot, index) => {
            const formatted = formatSlot(slot, prepared.timeZone);
            return <li key={slot.start}><span className="email-hold-number">{index + 1}</span><div><strong>{formatted.day}</strong><span>{formatted.time}</span></div></li>;
          })}
        </ol>}
        <p className="email-workflow-help">{prepared.timeZone.replaceAll("_", " ")} · {meal && `${mealLabel(meal)} · `}{prepared.durationMinutes} minutes{prepared.meetingMode === "in_person" ? " in person. Each option protects three hours for travel and the meeting." : " on Zoom."}</p>
        <p className="meeting-type-review-link"><span>Booking link</span>{prepared.bookingLink || profile?.bookingLink}</p>
        {prepared.emailIntro === undefined && <details className="email-hold-preview"><summary>Preview the text to add</summary><p>{prepared.emailOffer}</p></details>}
        <p className="email-workflow-help">{prepared.emailIntro !== undefined ? "This replaces your draft’s writing and keeps your signature. You can edit the email and release the holds before sending." : "Your existing message stays in place. You can edit the email and undo these holds before sending."}</p>
      </> : choosingType ? <MeetingTypeFields value={profile} onChange={(chosen) => { setProfile(chosen); setChoosingType(false); setError(null); }} /> : <>
        {profile && <SelectedMeetingType profile={profile} onChange={() => setChoosingType(true)} disabled={preparing} />}
        {editingPerson ? <div className="grid gap-4 sm:grid-cols-2">
          <label className="email-workflow-field">Person<Input value={name} onChange={(event) => setName(event.target.value)} disabled={preparing} placeholder="Full name" /></label>
          <label className="email-workflow-field">Email (optional)<Input type="email" value={email} onChange={(event) => setEmail(event.target.value)} disabled={preparing} placeholder="person@company.com" /></label>
        </div> : <div className="meeting-recipient-summary"><div><span>With</span><strong>{name}</strong>{email && <small>{email}</small>}</div><button type="button" disabled={preparing} onClick={() => setEditingPerson(true)}>Edit person</button></div>}
        <div className="meeting-reply-choice">
          <div className="meeting-writing-choices meeting-meal-choices" role="group" aria-label="When to meet">
            {[null, ...MEALS].map((option) => <button key={option ?? "any"} type="button" aria-pressed={meal === option} disabled={preparing} onClick={() => setChosenMeal(option)}>{option ? mealLabel(option) : "Any time"}</button>)}
          </div>
          {meal && <p className="email-workflow-help">{mealLabel(meal)} options start at {formatStartTimes(MEAL_START_TIMES[meal])}.</p>}
        </div>
        {loadContext && <div className="meeting-reply-choice">
          <div className="meeting-writing-choices" role="group" aria-label="Email options">
            <button type="button" aria-pressed={writeReply} disabled={preparing} onClick={() => setWriteReply(true)}>Draft a reply</button>
            <button type="button" aria-pressed={!writeReply} disabled={preparing} onClick={() => setWriteReply(false)}>Times only</button>
          </div>
          {writeReply && <label className="email-workflow-field">Anything to include? (optional)<textarea className="hold-textarea" value={notes} disabled={preparing} onChange={(event) => setNotes(event.target.value)} rows={2} placeholder="Add a point, or leave this to the conversation." /></label>}
        </div>}
        {profile?.meetingMode === "in_person" && <p className="email-workflow-help">Each option includes an hour for travel on each side and an hour for the meeting.</p>}
        {profile && !profile.bookingLink.trim() && <p className="email-workflow-error" role="alert">Add a booking link for {profile.name} in Settings → Scheduling first.</p>}
        <p className="email-workflow-help">Three options, 3–7 business days out. You’ll review them before reserving time.</p>
      </>}
      {error && <p role="alert" className="email-workflow-error">{error}</p>}
      </div>
      <DialogFooter className="email-workflow-footer">
        <Button variant="ghost" disabled={creating} onClick={prepared ? back : choosingType ? close : () => { request.current?.abort(); request.current = null; setPreparing(false); setChoosingType(true); setError(null); }}>{(!choosingType || prepared) && <ArrowLeft size={14} />}{prepared ? "Change details" : choosingType ? "Cancel" : "Back"}</Button>
        {(!choosingType || prepared) && <Button disabled={creating || preparing || !profile || !profile.bookingLink.trim() || !name.trim() || (prepared?.emailIntro !== undefined && !replyIntro.trim())} onClick={() => void (prepared ? create() : prepare())}>
          {(preparing || creating) && <Loader2 size={14} className="animate-spin" />}
          {creating ? "Creating holds…" : preparing ? (writeReply ? "Finding times & writing…" : "Checking calendar…") : prepared ? (prepared.emailIntro !== undefined ? "Use reply & hold times" : "Create holds & add times") : (writeReply ? "Find times & draft reply" : "Find available times")}
        </Button>}
      </DialogFooter>
    </DialogContent>
  </Dialog>;
}
