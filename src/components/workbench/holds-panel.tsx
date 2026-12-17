"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertCircle,
  Check,
  ChevronDown,
  Copy,
  Loader2,
  Lock,
  Search,
  Plus,
  Sparkles,
  X,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { MeetingTypeFields, SelectedMeetingType } from "@/components/meeting-type-fields";
import type { MeetingTypeProfile } from "@/lib/meeting-types";
import { Skeleton } from "@/components/ui/skeleton";
import {
  HoldDecision,
  STATUS_LABEL,
  formatSlotDate,
  formatSlotTimeRange,
  holdDecisionId,
} from "@/components/workbench/hold-decision";
import type {
  CreateHoldInput,
  Hold,
  MeetingMode,
  ProposedTime,
} from "@/lib/types";
import { confirmHold, readErrorMessage, releaseHold } from "@/lib/hold-actions";
import { holdExpiryLabel, isHoldExpiringSoon } from "@/lib/holds-helpers";
type FilterValue = "all" | "pending" | "confirmed" | "history";
interface HoldDiscoveryResult {
  scanned: number;
  candidates: number;
  created: number;
  slotsCreated: number;
}
interface HoldPreparationResult {
  slots: ProposedTime[];
  emailDraft: string;
  bookingLink: string;
  durationMinutes: number;
  businessDays: number;
  timeZone: string;
  meetingMode: MeetingMode;
  protectedMinutes: number;
}



// The design's sample rows pair a purpose label with a name ("Discovery
// slot — Sarah K.", "Retainer proposal — Meridian") — our data model only
// carries the prospect's name, so that's what renders as the row title.
// Keep the list scannable: show the earliest option and remaining count.
// The full email offer lives in the expanded details.
function buildHoldSub(hold: Hold): string {
  const [firstSlot, ...restSlots] = hold.proposed_times;
  const parts: string[] = [];

  if (firstSlot) {
    if (firstSlot.meeting_mode === "in_person") parts.push("In person");
    parts.push(formatSlotDate(firstSlot.start));
    parts.push(formatSlotTimeRange(firstSlot.start, firstSlot.end));
    if (restSlots.length > 0) {
      parts.push(`+${restSlots.length} more time${restSlots.length === 1 ? "" : "s"}`);
    }
  }


  return parts.join(" · ");
}

/* ─── Component ──────────────────────────────────────────────────────── */

export function HoldsPanel() {
  const [holds, setHolds] = useState<Hold[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [filter, setFilter] = useState<FilterValue>("pending");
  const [search, setSearch] = useState("");
  const [formStep, setFormStep] = useState<"type" | "details" | "review">("type");
  const [offerTimeZone, setOfferTimeZone] = useState("America/New_York");
  const prepareRequest = useRef<AbortController | null>(null);
  useEffect(() => () => prepareRequest.current?.abort(), []);

  const [scanning, setScanning] = useState(false);
  const [scanNote, setScanNote] = useState<string | null>(null);
  const [showCreate, setShowCreate] = useState(false);
  const [formName, setFormName] = useState("");
  const [formEmail, setFormEmail] = useState("");
  const [meetingProfile, setMeetingProfile] = useState<MeetingTypeProfile | null>(null);
  const meetingMode = meetingProfile?.meetingMode ?? "zoom";
  const durationMinutes = meetingProfile?.durationMinutes ?? 30;
  const bookingLink = meetingProfile?.bookingLink ?? "";
  const [conversationExcerpt, setConversationExcerpt] = useState("");
  const [writeReply, setWriteReply] = useState(true);
  const [formMessage, setFormMessage] = useState("");
  const [formSlots, setFormSlots] = useState<ProposedTime[]>([]);
  const [creating, setCreating] = useState(false);
  const [suggestingTimes, setSuggestingTimes] = useState(false);
  const [holdsCreated, setHoldsCreated] = useState(false);
  const [copiedEmail, setCopiedEmail] = useState(false);

  const createTitleRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => { if (showCreate) createTitleRef.current?.focus(); }, [showCreate, formStep, holdsCreated]);

  const fetchHolds = useCallback(async () => {
    try {
      const res = await fetch("/api/holds");
      if (!res.ok) {
        setError(await readErrorMessage(res, "Failed to load holds"));
        return;
      }
      setHolds(await res.json());
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load holds");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    // Adopt anything the prospect booked outside Motion before showing the
    // ledger, so a confirmed meeting never reads as three open holds.
    let active = true;
    (async () => {
      try {
        await fetch("/api/holds/reconcile", { method: "POST" });
      } catch {
        // Best effort; the hourly worker covers it and the ledger still loads.
      }
      if (active) await fetchHolds();
    })();
    return () => {
      active = false;
    };
  }, [fetchHolds]);

  function clearPreparedResult() {
    setFormStep("details");
    setFormSlots([]);
    setFormMessage("");
    setHoldsCreated(false);
    setCopiedEmail(false);
  }

  function resetCreateForm() {
    if (creating) return;
    prepareRequest.current?.abort();
    prepareRequest.current = null;
    setSuggestingTimes(false);
    setFormStep("type");
    setShowCreate(false);
    setFormName("");
    setFormEmail("");
    setMeetingProfile(null);
    setConversationExcerpt("");
    setWriteReply(true);
    setFormMessage("");
    setFormSlots([]);
    setHoldsCreated(false);
    setCopiedEmail(false);
    setActionError(null);
    setScanNote(null);
  }

  async function handlePrepareHold() {
    if (suggestingTimes || !meetingProfile || !formName.trim() || !bookingLink.trim()) return;
    const request = new AbortController();
    prepareRequest.current = request;
    setSuggestingTimes(true);
    setActionError(null);
    setScanNote(null);
    try {
      const res = await fetch("/api/holds/prepare", {
        signal: request.signal,
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          prospect_name: formName.trim(),
          duration_minutes: durationMinutes,
          booking_link: bookingLink.trim(),
          meeting_mode: meetingMode,
          ...(writeReply ? {
            write_reply: true,
            meeting_type_name: meetingProfile.name,
            conversation_excerpt: conversationExcerpt,
            draft_context: { mode: "new", recipientHeader: formEmail.trim() || formName.trim() },
            include_signoff: true,
          } : {}),
        }),
      });
      if (request.signal.aborted) return;
      if (!res.ok) {
        const message = await readErrorMessage(res, "Could not find three calendar options");
        if (!request.signal.aborted) setActionError(message);
        return;
      }
      const result = (await res.json()) as HoldPreparationResult;
      if (request.signal.aborted) return;
      if (!Array.isArray(result.slots) || result.slots.length !== 3) throw new Error("Could not find three open times. Try a different meeting length.");
      if (!result.emailDraft?.trim()) throw new Error("The reply could not be written. Try again, or choose Times only.");
      setFormStep("review");
      setOfferTimeZone(result.timeZone);
      setFormSlots(result.slots);
      setFormMessage(result.emailDraft);
      setMeetingProfile((current) => current ? { ...current, bookingLink: result.bookingLink } : current);
      setHoldsCreated(false);
      setCopiedEmail(false);
      setScanNote(
        result.meetingMode === "in_person"
          ? `Found three fully open 3-hour windows. The email shows only the ${result.durationMinutes}-minute meeting times.`
          : `Found three ${result.durationMinutes}-minute Zoom openings on different dates and drafted the email. Review it, then create the holds.`
      );
    } catch (err) {
      if (request.signal.aborted) return;
      setActionError(
        err instanceof Error ? err.message : "Could not find three calendar options"
      );
    } finally {
      if (prepareRequest.current === request) { prepareRequest.current = null; setSuggestingTimes(false); }
    }
  }

  async function handleCreate() {
    if (!formName.trim() || formSlots.length !== 3 || !formMessage.trim() || creating) {
      return;
    }

    setCreating(true);
    setActionError(null);
    try {
      const input: CreateHoldInput = {
        recheck_availability: true,
        prospect_name: formName.trim(),
        prospect_email: formEmail.trim() || undefined,
        proposed_times: formSlots,
        meeting_mode: meetingMode,
        outreach_channel: "email",
        message_draft: formMessage.trim() || undefined,
      };
      const res = await fetch("/api/holds", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      });
      if (!res.ok) {
        const error = await readErrorMessage(res, "Could not create this calendar hold");
        if (res.status === 409) clearPreparedResult();
        setActionError(error);
        return;
      }

      setScanNote(
        meetingMode === "in_person"
          ? `Created three in-person hold sets for ${formName.trim()}, including travel before and after. The email is ready to copy.`
          : `Created three tentative Zoom holds for ${formName.trim()}. The email is ready to copy.`
      );
      setHoldsCreated(true);
      await fetchHolds();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Could not create this calendar hold");
    } finally {
      setCreating(false);
    }
  }

  async function handleCopyEmail() {
    try {
      await navigator.clipboard.writeText(formMessage);
      setCopiedEmail(true);
      setActionError(null);
    } catch {
      setActionError("Could not copy the email. Select the draft and copy it manually.");
    }
  }

  const scanSentMail = useCallback(async () => {
    if (scanning) return;
    setScanning(true);
    setActionError(null);
    try {
      const res = await fetch("/api/holds/discover", {
        method: "POST",
      });
      if (!res.ok) {
        setActionError(await readErrorMessage(res, "AI could not scan sent mail"));
        return;
      }
      const result = (await res.json()) as HoldDiscoveryResult;
      setScanNote(
        result.created > 0
          ? `AI added ${result.slotsCreated} calendar hold${result.slotsCreated === 1 ? "" : "s"} from sent mail.`
          : `AI checked ${result.scanned} recent sent email${result.scanned === 1 ? "" : "s"}; no new explicit holds.`
      );
      await fetchHolds();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "AI could not scan sent mail");
    } finally {
      setScanning(false);
    }
  }, [fetchHolds, scanning]);

  async function handleConfirm(hold: Hold, confirmedTime: string): Promise<boolean> {
    setActionError(null);
    const outcome = await confirmHold(hold, confirmedTime);
    if (!outcome.ok) {
      setActionError(outcome.error);
      return false;
    }
    if (outcome.note !== null) setScanNote(outcome.note);
    await fetchHolds();
    return true;
  }

  async function handleRelease(hold: Hold) {
    setActionError(null);
    const outcome = await releaseHold(hold);
    if (!outcome.ok) {
      setActionError(outcome.error);
      return;
    }
    if (outcome.note !== null) setScanNote(outcome.note);
    await fetchHolds();
  }

  // Resolved rows (confirmed/declined/expired) get one quiet × instead of a
  // pair — it removes the row entirely, same as the original trash icon.
  async function handleRemove(hold: Hold) {
    setActionError(null);
    try {
      const res = await fetch(`/api/holds/${hold.id}`, { method: "DELETE" });
      if (!res.ok) {
        setActionError(await readErrorMessage(res, "Could not remove this hold"));
        return;
      }
      await fetchHolds();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Could not remove this hold");
    }
  }

  const pendingCount = holds ? holds.filter((h) => h.status === "pending").length : 0;
  const matchingHolds = (holds ?? []).filter((hold) =>
    (filter === "all" || (filter === "history" ? hold.status === "expired" || hold.status === "declined" : hold.status === filter)) &&
    [hold.prospect_name, hold.prospect_email, hold.source_subject].some((value) => value?.toLowerCase().includes(search.trim().toLowerCase()))
  );
  const visibleHolds = [...matchingHolds].sort((a, b) =>
    (a.status === "pending" ? 0 : 1) - (b.status === "pending" ? 0 : 1) ||
    (a.status === "pending" ? (a.expires_at ?? "9999").localeCompare(b.expires_at ?? "9999") : b.created_at.localeCompare(a.created_at))
  );

  return (
    <div className="hold-scroll scroll holds-workspace">
      <header className="holds-workspace-heading">
        <div><h1>Meeting holds</h1><p>Start from an email, text, or LinkedIn conversation. Reserve options and draft your invitation.</p></div>
        <button type="button" className="hold-new" onClick={() => { setActionError(null); setShowCreate(true); }}><Plus />Schedule a meeting</button>
      </header>
      <div className="holds-summary">
        <Lock size={16} /><span><strong>{pendingCount}</strong> awaiting {pendingCount === 1 ? "a reply" : "replies"}</span>
        <span className="holds-summary-help">Unselected times are released when you confirm a meeting.</span>
      </div>
      <div className="holds-workspace-card">
        <div className="holds-workspace-toolbar">
          <div className="hold-filters" role="group" aria-label="Filter holds">
            {([ ["pending", "Awaiting reply"], ["confirmed", "Confirmed"], ["history", "History"], ["all", "All"] ] as const).map(([value, label]) =>
              <button key={value} type="button" className={cn("hold-filter", filter === value && "is-active")} aria-pressed={filter === value} onClick={() => setFilter(value)}>{label}</button>
            )}
          </div>
          <label className="holds-search"><Search size={15} /><input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Find a person or email" aria-label="Search holds" />{search && <button type="button" aria-label="Clear hold search" onClick={() => setSearch("")}><X size={14} /></button>}</label>
        </div>
        <div className="holds-collection">
          {loading ? <div aria-busy="true" aria-label="Loading holds"><Skeleton className="hold-skel-row" /><Skeleton className="hold-skel-row" /></div>
            : error ? <div className="hold-error" role="alert"><AlertCircle /><span>{error}</span><button type="button" onClick={() => void fetchHolds()}>Try again</button></div>
            : visibleHolds.length === 0 ? <div className="holds-empty"><Lock size={26} /><h2>{search ? "No matching holds" : filter === "pending" ? "No meetings waiting on a reply" : "No holds in this view"}</h2><p>{search ? "Try another name or email address." : "Create a hold to offer three times without double-booking your calendar."}</p>{search && <button type="button" onClick={() => setSearch("")}>Clear search</button>}</div>
            : <div className="hold-list">{visibleHolds.map((hold) => <HoldRow key={hold.id} hold={hold} onConfirm={(time) => handleConfirm(hold, time)} onRelease={() => handleRelease(hold)} onRemove={() => handleRemove(hold)} />)}</div>}
        </div>
        <footer className="holds-workspace-footer">
          <span>Times shown in America/New_York.</span>
          <button type="button" className="hold-ai-suggest" onClick={() => void scanSentMail()} disabled={scanning} title="Create calendar holds for explicit meeting times in recent sent email">{scanning ? <Loader2 className="animate-spin" /> : <Sparkles />}{scanning ? "Scanning sent mail…" : "Scan sent mail for holds"}</button>
        </footer>
      </div>
      {scanNote && <p className="holds-feedback" role="status">{scanNote}</p>}
      {actionError && !showCreate && <div className="hold-error" role="alert"><AlertCircle /><span>{actionError}</span></div>}

      <Dialog open={showCreate} onOpenChange={(open) => { if (!open) resetCreateForm(); }}>
        <DialogContent className="email-workflow-dialog holds-create-dialog meeting-scheduling-dialog sm:max-w-xl" showCloseButton={!creating} initialFocus={createTitleRef}>
          <DialogHeader>
            <div className="email-workflow-eyebrow"><Lock size={14} />{holdsCreated ? "Holds created" : `New meeting · ${formStep === "type" ? "1" : formStep === "details" ? "2" : "3"} of 3`}</div>
            <DialogTitle ref={createTitleRef} tabIndex={-1} className="outline-none">{holdsCreated ? "Your times are reserved" : formStep === "type" ? "What kind of meeting?" : formStep === "details" ? "Who are you meeting?" : "Review your three options"}</DialogTitle>
            <DialogDescription>{holdsCreated ? "Copy the email below and send it when you’re ready." : formStep === "type" ? "Choose the conversation you’re planning." : formStep === "details" ? "Paste a conversation or a few notes. We’ll find three open times and draft your email." : "Review the times and email before reserving your calendar."}</DialogDescription>
          </DialogHeader>
          <div className="meeting-dialog-body" key={formStep}>
          {formStep === "type" ? <MeetingTypeFields value={meetingProfile} onChange={(profile) => { setMeetingProfile(profile); clearPreparedResult(); setActionError(null); }} /> : formStep === "details" ? <div className="holds-create-fields">
            {meetingProfile && <SelectedMeetingType profile={meetingProfile} onChange={() => setFormStep("type")} disabled={suggestingTimes} />}
            <div className="grid gap-4 sm:grid-cols-2"><label className="email-workflow-field">Person’s name<input className="hold-input" value={formName} onChange={(event) => { setFormName(event.target.value); clearPreparedResult(); }} placeholder="Jane Smith" disabled={suggestingTimes} /></label>
            <label className="email-workflow-field">Email (optional)<input type="email" className="hold-input" value={formEmail} onChange={(event) => setFormEmail(event.target.value)} placeholder="jane@example.com" disabled={suggestingTimes} /></label></div>
            <label className="email-workflow-field">Conversation or notes (optional)<textarea className="hold-textarea" value={conversationExcerpt} onChange={(event) => setConversationExcerpt(event.target.value)} disabled={suggestingTimes} rows={3} placeholder="Paste a text, LinkedIn message, or notes about why you’re meeting." /></label>
            <div className="meeting-writing-choices" role="group" aria-label="Email options"><button type="button" aria-pressed={writeReply} disabled={suggestingTimes} onClick={() => setWriteReply(true)}>Draft an email</button><button type="button" aria-pressed={!writeReply} disabled={suggestingTimes} onClick={() => setWriteReply(false)}>Times only</button></div>
            {meetingProfile?.meetingMode === "in_person" && <p className="email-workflow-help">Each option includes an hour for travel on each side and an hour for the meeting.</p>}
            {meetingProfile && !bookingLink.trim() && <p className="email-workflow-error" role="alert">Add a booking link for {meetingProfile.name} in Settings → Scheduling first.</p>}
          </div> : <>
            <div className="email-workflow-recipient"><span>For</span>{formName} · {meetingProfile?.name} · {durationMinutes} minutes · {meetingMode === "zoom" ? "Zoom" : "In person"}</div>
            <details className="meeting-verified-options" open={!writeReply}><summary>Three calendar-checked options</summary><ol className="email-hold-options">{formSlots.map((slot, index) => <li key={slot.start}><span className="email-hold-number">{index + 1}</span><div><strong>{formatSlotDate(slot.start, offerTimeZone)}</strong><span>{formatSlotTimeRange(slot.start, slot.end, offerTimeZone)}</span></div></li>)}</ol></details>
            <p className="email-workflow-help">Times shown in {offerTimeZone}.</p>
            <p className="meeting-type-review-link"><span>Booking link</span>{bookingLink}</p>
            <details className="holds-email-preview" open><summary>{holdsCreated ? "Email ready to copy" : "Review or edit the email"}</summary><label className="email-workflow-field"><span className="sr-only">Email draft offering three meeting times</span><textarea value={formMessage} onChange={(event) => { setFormMessage(event.target.value); setCopiedEmail(false); }} rows={12} className="hold-textarea" aria-label="Email draft offering three meeting times" disabled={creating} /></label></details>
            {!holdsCreated && <p className="email-workflow-help">Creating holds reserves calendar time. It does not send the email.</p>}
          </>}
          {actionError && <div className="email-workflow-error" role="alert">{actionError}</div>}
          </div>
          <div className="holds-create-footer">
            <button type="button" className="hold-form-cancel" onClick={holdsCreated || formStep === "type" ? resetCreateForm : () => { prepareRequest.current?.abort(); prepareRequest.current = null; setSuggestingTimes(false); setFormStep(formStep === "review" ? "details" : "type"); setActionError(null); }} disabled={creating}>{holdsCreated ? "Done" : formStep === "type" ? "Cancel" : "Back"}</button>
            {formStep !== "type" && (holdsCreated ? <button type="button" className="hold-form-submit" onClick={() => void handleCopyEmail()}>{copiedEmail ? <Check /> : <Copy />}{copiedEmail ? "Email copied" : "Copy email"}</button>
              : formStep === "details" ? <button type="button" className="hold-form-submit" disabled={suggestingTimes || !meetingProfile || !formName.trim() || !bookingLink.trim()} onClick={() => void handlePrepareHold()}>{suggestingTimes && <Loader2 className="animate-spin" />}{suggestingTimes ? (writeReply ? "Finding times & writing…" : "Checking calendar…") : (writeReply ? "Find times & draft email" : "Find available times")}</button>
              : <button type="button" className="hold-form-submit" disabled={creating || !formMessage.trim()} onClick={() => void handleCreate()}>{creating && <Loader2 className="animate-spin" />}{creating ? "Creating holds…" : "Create 3 calendar holds"}</button>)}
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function HoldRow({
  hold,
  onConfirm,
  onRelease,
  onRemove,
}: {
  hold: Hold;
  onConfirm: (confirmedTime: string) => Promise<boolean>;
  onRelease: () => Promise<void>;
  onRemove: () => Promise<void>;
}) {
  const isPending = hold.status === "pending";
  const urgent = isPending && isHoldExpiringSoon(hold.expires_at);
  const sub = buildHoldSub(hold);
  const [expanded, setExpanded] = useState(false);
  const [selectedTime, setSelectedTime] = useState("");
  const [changing, setChanging] = useState(false);
  async function changeRow(action: () => Promise<void>) {
    if (changing || confirming) return;
    setChanging(true);
    try { await action(); } finally { setChanging(false); }
  }
  const [confirming, setConfirming] = useState(false);
  const detailsId = holdDecisionId(hold.id);

  async function confirmSelectedTime() {
    if (!selectedTime || confirming || changing) return;
    setConfirming(true);
    const confirmed = await onConfirm(selectedTime);
    setConfirming(false);
    if (confirmed) setExpanded(false);
  }

  return (
    <div className="hold-row-shell">
      <div className="hold-row">
        <Lock className="hold-lock" aria-hidden="true" />
        <button
          type="button"
          className="hold-body"
          onClick={() => setExpanded((current) => !current)}
          aria-expanded={expanded}
          aria-controls={detailsId}
          aria-label={`${expanded ? "Hide" : "View"} held times for ${hold.prospect_name}`}
        >
          <div className="hold-name">{hold.prospect_name}</div>
          {sub && <div className="hold-sub">{sub}</div>}
          <span className="hold-row-hint">
            {expanded ? "Hide details" : "View held times"}
          </span>
        </button>
        <div className="hold-side">
          {isPending ? (
            <>
              <span className={cn("hold-expiry", urgent && "is-urgent")}>
                {urgent && <span className="hold-expiry-dot" aria-hidden="true" />}
                {holdExpiryLabel(hold.expires_at)}
              </span>
              <button
                type="button"
                className={cn("hold-action expand", expanded && "is-expanded")}
                onClick={() => setExpanded((current) => !current)}
                title="View held times"
                aria-label={`${expanded ? "Collapse" : "Expand"} hold details for ${hold.prospect_name}`}
                aria-expanded={expanded}
                aria-controls={detailsId}
              >
                <ChevronDown />
              </button>
              <button
                type="button"
                className="hold-action release"
                onClick={() => void changeRow(onRelease)} disabled={changing || confirming}
                title="Release this hold"
                aria-label={`Release hold for ${hold.prospect_name}`}
              >
                {changing ? <Loader2 className="animate-spin" /> : <X />}<span>{isPending ? "Release" : "Remove"}</span>
              </button>
            </>
          ) : (
            <>
              <span className={cn("hold-status", hold.status === "confirmed" && "is-confirmed")}>
                {STATUS_LABEL[hold.status]}
              </span>
              <button
                type="button"
                className={cn("hold-action expand", expanded && "is-expanded")}
                onClick={() => setExpanded((current) => !current)}
                title="View hold details"
                aria-label={`${expanded ? "Collapse" : "Expand"} hold details for ${hold.prospect_name}`}
                aria-expanded={expanded}
                aria-controls={detailsId}
              >
                <ChevronDown />
              </button>
              <button
                type="button"
                className="hold-action release"
                onClick={() => void changeRow(onRemove)} disabled={changing || confirming}
                title="Remove from list"
                aria-label={`Remove hold for ${hold.prospect_name}`}
              >
                {changing ? <Loader2 className="animate-spin" /> : <X />}<span>{isPending ? "Release" : "Remove"}</span>
              </button>
            </>
          )}
        </div>
      </div>

      {expanded && (
        <HoldDecision
          hold={hold}
          busy={confirming ? "confirming" : changing ? "releasing" : null}
          selectedTime={selectedTime}
          onSelectTime={setSelectedTime}
          onConfirm={() => void confirmSelectedTime()}
          onRelease={() => void changeRow(onRelease)}
          onClose={() => setExpanded(false)}
        />
      )}
    </div>
  );
}
