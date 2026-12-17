"use client";

import { useRef, useState } from "react";
import { createPortal } from "react-dom";
import { CalendarPlus, RefreshCw, X } from "lucide-react";

type Place = "toolbar" | "phone";

interface AddedEvent {
  id: string;
  title: string;
  /** "Wed, Nov 4 · 7:30–8:30 AM EST", in the event's own zone. */
  when: string;
  htmlLink: string | null;
}

type Notice =
  | { kind: "added" | "exists"; event: AddedEvent }
  | { kind: "removed"; title: string }
  | { kind: "error"; message: string };

/** The AI reads the email first, so adding can take a while. */
const ADD_TIMEOUT_MS = 60_000;
const UNDO_TIMEOUT_MS = 15_000;
/** How long a notice stays up. It floats over every screen, so even a
 *  problem goes in time, given longer to be read. */
const NOTICE_MS = 12_000;
const PROBLEM_NOTICE_MS = 30_000;

class TookTooLong extends Error {}

/* A click that holds the button while it waits needs a deadline: an answer
   lost on the way back otherwise leaves it spinning for good. */
async function fetchWithin(url: string, init: RequestInit, timeoutMs: number): Promise<Response> {
  const abort = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      // Settled before the abort, so the race ends on the deadline and not on
      // the aborted request's own error.
      reject(new TookTooLong());
      abort.abort();
    }, timeoutMs);
  });
  try {
    return await Promise.race([fetch(url, { ...init, signal: abort.signal }), deadline]);
  } finally {
    clearTimeout(timer);
  }
}

/** Add to calendar for an open email: one tap puts the event the email is
 *  about on Arturo's calendar, and a notice says what was added and when. */
export function AddToCalendar({ messageId, place }: { messageId: string; place: Place }) {
  const [adding, setAdding] = useState(false);
  const [undoing, setUndoing] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const hideTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // The timer starts where the notice is shown, not in an effect, so it
  // exists the moment the notice does. Nothing clears it on the way out: the
  // Email screen is hidden, not unmounted, on a trip to another screen, and
  // the notice floats over the page, so it should still go when its time is up.
  function show(next: Notice | null) {
    if (hideTimer.current) clearTimeout(hideTimer.current);
    hideTimer.current = next ? setTimeout(() => setNotice(null), next.kind === "error" ? PROBLEM_NOTICE_MS : NOTICE_MS) : null;
    setNotice(next);
  }

  async function add() {
    setAdding(true);
    show(null);
    try {
      const response = await fetchWithin(`/api/email/${encodeURIComponent(messageId)}/calendar`, { method: "POST" }, ADD_TIMEOUT_MS);
      const data = await response.json().catch(() => null);
      if (response.ok && data?.event) {
        show({ kind: data.status === "exists" ? "exists" : "added", event: data.event });
      } else {
        show({ kind: "error", message: data?.error || "Motion couldn't add this to your calendar." });
      }
    } catch (error) {
      show({
        kind: "error",
        message:
          error instanceof TookTooLong
            ? "Motion didn't hear back, so this may have been added anyway. Check your calendar before trying again."
            : "Motion couldn't reach the server. Check your connection and try again.",
      });
    } finally {
      setAdding(false);
    }
  }

  async function undo(event: AddedEvent) {
    setUndoing(true);
    try {
      const response = await fetchWithin(`/api/calendar/events/${encodeURIComponent(event.id)}`, { method: "DELETE" }, UNDO_TIMEOUT_MS);
      if (!response.ok) throw new Error(`DELETE ${response.status}`);
      show({ kind: "removed", title: event.title });
    } catch {
      show({ kind: "error", message: `Motion couldn't take “${event.title}” off your calendar. Delete it in your calendar instead.` });
    } finally {
      setUndoing(false);
    }
  }

  const label = adding ? "Adding to calendar" : "Add to calendar";
  const icon = adding ? <RefreshCw size={16} className="animate-spin" aria-hidden /> : <CalendarPlus size={16} aria-hidden />;
  return (
    <>
      {place === "phone" ? (
        <button type="button" className="email-phone-icon" aria-label={label} onClick={() => void add()} disabled={adding}>
          {icon}
        </button>
      ) : (
        <button type="button" className="rt-ico rt-labeled" title="Add to calendar" aria-label={label} onClick={() => void add()} disabled={adding}>
          {icon}
          <span>{adding ? "Adding…" : "Add to calendar"}</span>
        </button>
      )}
      {notice &&
        createPortal(
          <div className={`email-calendar-notice${notice.kind === "error" ? " is-error" : ""}`} role={notice.kind === "error" ? "alert" : "status"}>
            <NoticeText notice={notice} />
            {(notice.kind === "added" || notice.kind === "exists") && (
              <span className="email-calendar-notice-actions">
                {notice.event.htmlLink && (
                  <a href={notice.event.htmlLink} target="_blank" rel="noopener noreferrer">
                    Open
                  </a>
                )}
                {notice.kind === "added" && (
                  <button type="button" onClick={() => void undo(notice.event)} disabled={undoing}>
                    {undoing ? "Undoing…" : "Undo"}
                  </button>
                )}
              </span>
            )}
            <button type="button" className="email-calendar-notice-close" aria-label="Close" onClick={() => show(null)}>
              <X aria-hidden />
            </button>
          </div>,
          document.body
        )}
    </>
  );
}

function NoticeText({ notice }: { notice: Notice }) {
  if (notice.kind === "error") return <span className="email-calendar-notice-text">{notice.message}</span>;
  if (notice.kind === "removed") {
    return (
      <span className="email-calendar-notice-text">
        <strong>Removed from your calendar</strong>
        <span>{notice.title}</span>
      </span>
    );
  }
  return (
    <span className="email-calendar-notice-text">
      <strong>{notice.kind === "added" ? "Added to your calendar" : "Already on your calendar"}</strong>
      <span>{notice.event.title}</span>
      <span>{notice.event.when}</span>
    </span>
  );
}
