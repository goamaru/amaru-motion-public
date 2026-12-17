"use client";

import { Check, Loader2 } from "lucide-react";
import { cn } from "@/lib/utils";
import type { Hold } from "@/lib/types";

export const STATUS_LABEL: Record<Hold["status"], string> = {
  pending: "Awaiting reply",
  confirmed: "Confirmed",
  expired: "Expired",
  declined: "Declined",
};

/* ─── Display helpers (nothing here needs its own test file; the expiry
   math that actually has a boundary to get wrong lives in
   @/lib/holds-helpers) ──────────────────────────────────────────────── */

export function formatSlotDate(iso: string, timeZone = "America/New_York"): string {
  return new Date(iso).toLocaleDateString("en-US", {
    timeZone,
    weekday: "short",
    month: "short",
    day: "numeric",
  });
}

export function splitClockTime(iso: string, timeZone = "America/New_York"): { time: string; meridiem: string } {
  const [time, meridiem] = new Date(iso)
    .toLocaleTimeString("en-US", {
      timeZone,
      hour: "numeric",
      minute: "2-digit",
    })
    .split(" ");
  return { time: time ?? "", meridiem: meridiem ?? "" };
}

// "10:30–11:30 AM" when both ends share a meridiem, else "11:30 AM–12:30 PM".
export function formatSlotTimeRange(startIso: string, endIso: string, timeZone = "America/New_York"): string {
  const start = splitClockTime(startIso, timeZone);
  const end = splitClockTime(endIso, timeZone);
  if (!end.time) return start.time;
  if (start.meridiem === end.meridiem) return `${start.time}–${end.time} ${end.meridiem}`.trim();
  return `${start.time} ${start.meridiem}–${end.time} ${end.meridiem}`.trim();
}

/** The id of a hold's picker, for the `aria-controls` of whatever opens it. */
export function holdDecisionId(holdId: string): string {
  return `hold-details-${holdId}`;
}

/**
 * A hold's times, what is known about it, and the two things to do with it:
 * pick a time and confirm it, or release every time. A hold that is no longer
 * pending shows its times read-only. It keeps no state of its own: whoever
 * renders it owns the time ticked (`selectedTime`, `onSelectTime`) so it can
 * outlive the picker being closed, owns `busy` (a confirm or release in flight
 * locks every control), and decides what the buttons do.
 */
export function HoldDecision({
  hold,
  busy,
  selectedTime,
  onSelectTime,
  onConfirm,
  onRelease,
  onClose,
}: {
  hold: Hold;
  busy: "confirming" | "releasing" | null;
  /** The start of the ticked time, or "" while none is ticked. */
  selectedTime: string;
  onSelectTime: (time: string) => void;
  onConfirm: (confirmedTime: string) => void;
  onRelease: () => void;
  /** The Close button of a hold that is no longer pending; without it there is none. */
  onClose?: () => void;
}) {
  const isPending = hold.status === "pending";
  const confirming = busy === "confirming";
  const otherHoldCount = Math.max(hold.proposed_times.length - 1, 0);

  return (
    <div className="hold-confirm-picker" id={holdDecisionId(hold.id)}>
      <div className="hold-confirm-heading">
        <div>
          <strong>{isPending ? "Held times" : `${STATUS_LABEL[hold.status]} hold`}</strong>
          <p>
            {isPending
              ? otherHoldCount > 0
                ? "Select the meeting time that was confirmed. That time stays on your calendar and every other option is discarded."
                : "Review the held time, then confirm it or release it."
              : hold.status === "confirmed" ? "This is the time retained on your calendar." : "These options are no longer reserved on your calendar."}
          </p>
        </div>
      </div>
      <div
        className="hold-confirm-options"
        role={isPending ? "radiogroup" : "list"}
        aria-label={`Proposed meeting times for ${hold.prospect_name}`}
      >
        {hold.proposed_times.map((slot, index) => {
          const timeDetails = (
            <span className="hold-confirm-option-copy">
              <span className="hold-confirm-option-main">
                <span>
                  {hold.proposed_times.length > 1 && (
                    <em>Option {index + 1}</em>
                  )}
                  {formatSlotDate(slot.start)}
                </span>
                <strong>{formatSlotTimeRange(slot.start, slot.end)}</strong>
              </span>
              {slot.meeting_mode === "in_person" &&
                slot.protected_start &&
                slot.protected_end && (
                  <small>
                    Calendar protection: {formatSlotDate(slot.protected_start)}{" "}
                    {formatSlotTimeRange(slot.protected_start, slot.protected_end)}
                  </small>
                )}
            </span>
          );

          return isPending ? (
            <label
              key={slot.start}
              className={cn(
                "hold-confirm-option",
                selectedTime === slot.start && "is-selected"
              )}
            >
              <input
                type="radio"
                name={`confirmed-time-${hold.id}`}
                value={slot.start}
                checked={selectedTime === slot.start}
                onChange={() => onSelectTime(slot.start)}
                disabled={busy !== null}
              />
              {timeDetails}
            </label>
          ) : (
            <div
              key={slot.start}
              className="hold-confirm-option is-readonly"
              role="listitem"
            >
              {timeDetails}
            </div>
          );
        })}
      </div>

      {(hold.prospect_email || hold.source_subject || hold.message_draft) && (
        <div className="hold-detail-context">
          {hold.prospect_email && (
            <p>
              <span>Person</span>
              {hold.prospect_email}
            </p>
          )}
          {hold.source_subject && (
            <p>
              <span>Source email</span>
              {hold.source_subject}
            </p>
          )}
          {hold.message_draft && (
            <details><summary>Email offer</summary><p className="hold-message-preview">{hold.message_draft}</p></details>
          )}
        </div>
      )}

      {isPending && hold.prospect_email && <p className="email-workflow-help">Confirming sends a calendar invitation to {hold.prospect_email}.</p>}
      <div className="hold-confirm-actions">
        {isPending ? (
          <>
            <button
              type="button"
              className="hold-form-cancel"
              onClick={() => onRelease()}
              disabled={busy !== null}
            >
              Release all holds
            </button>
            <button
              type="button"
              className="hold-form-submit"
              onClick={() => { if (selectedTime) onConfirm(selectedTime); }}
              disabled={!selectedTime || busy !== null}
            >
              {confirming ? <Loader2 className="animate-spin" /> : <Check />}
              {confirming
                ? "Confirming…"
                : otherHoldCount > 0
                  ? "Confirm selected time"
                  : "Confirm this meeting time"}
            </button>
          </>
        ) : onClose && (
          <button
            type="button"
            className="hold-form-cancel"
            onClick={() => onClose()}
          >
            Close
          </button>
        )}
      </div>
    </div>
  );
}
