"use client";

import { useEffect, useRef, useState } from "react";
import { ArrowUpRight, X } from "lucide-react";
import { crmApi } from "@/components/crm/api";
import type { ScheduleItem } from "@/lib/home/day-schedule";

/** A row of GET /api/crm/meetings: the CRM's copy of a calendar event, with Google's id for it. */
interface CrmMeeting {
  id: string; google_event_id: string; title: string; starts_at: string;
}

/** What POST meetings/:id/prep answers: the notes, or `stale` when the CRM's facts changed while they were being written. */
interface Prep {
  summary?: string | null; stale?: boolean;
}

type Notes =
  | { state: "loading" }
  | { state: "ready"; summary: string }
  | { state: "none" | "stale" | "failed" };

/** The line each state without notes says. */
const SAY = {
  none: "Motion has no CRM notes for this meeting.",
  stale: "Your notes changed while Motion was preparing.",
  failed: "Couldn't load meeting notes.",
};

/**
 * The CRM's row for a calendar event: the one with Google's id for it, else the one that starts at
 * the same instant with the same title. The briefing can disambiguate or invent an id, so the id
 * alone can miss. Instants are compared as numbers, since the briefing keeps its offset and the CRM says UTC.
 */
function findMeeting(meetings: CrmMeeting[], { id, title, startIso }: Pick<ScheduleItem, "id" | "title" | "startIso">): CrmMeeting | undefined {
  const start = Date.parse(startIso);
  return meetings.find((meeting) => meeting.google_event_id === id)
    ?? meetings.find((meeting) => meeting.title === title && Date.parse(meeting.starts_at) === start);
}

interface MeetingPrepProps {
  item: ScheduleItem; onClose(): void; onOpenCalendar(): void;
}

function Panel({ item, onClose, onOpenCalendar }: MeetingPrepProps) {
  const [notes, setNotes] = useState<Notes>({ state: "loading" });
  // The CRM's id for the meeting once it is found, so Try again after a failed prep doesn't ask for the list again.
  const found = useRef<string | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const focused = useRef(false);
  const { id, title, startIso } = item;
  const loading = notes.state === "loading";

  // Focus moves in when the panel opens, not again when the page it is on is hidden and shown.
  useEffect(() => {
    if (focused.current) return;
    focused.current = true;
    heading.current?.focus();
  }, []);

  // A panel waiting for its notes asks for them. Hiding the page drops the panel's requests (all but the notes request,
  // below) and showing it asks again; a panel that has its answer, or its failure, is left as it is.
  useEffect(() => {
    if (!loading) return;
    const abort = new AbortController();
    const { signal } = abort;
    // An answer to a request that was dropped (the panel closed, or React ran this effect again) ends the work here.
    const ask = async <T,>(path: string, body?: unknown, drop = true) => {
      const answer = await crmApi<T>(path, body, undefined, drop ? signal : undefined);
      signal.throwIfAborted();
      return answer;
    };
    void (async () => {
      try {
        let meetingId = found.current;
        if (!meetingId) {
          const meetings = await ask<CrmMeeting[]>("meetings");
          if (!Array.isArray(meetings)) throw new Error("Meetings unavailable");
          const meeting = findMeeting(meetings, { id, title, startIso });
          if (!meeting) {
            setNotes({ state: "none" });
            return;
          }
          meetingId = found.current = meeting.id;
        }
        // Not dropped with the panel: a request cut off by leaving Home stops the server's AI call before it saves anything.
        // Left running, the server finishes the notes and keeps them, so the next Prepare is instant. Only the answer is turned away.
        const prep = await ask<Prep>(`meetings/${meetingId}/prep`, {}, false);
        if (prep.stale) setNotes({ state: "stale" });
        else if (prep.summary?.trim()) setNotes({ state: "ready", summary: prep.summary });
        else throw new Error("Notes unavailable");
      } catch {
        // A dropped request is not a failure.
        if (!signal.aborted) setNotes({ state: "failed" });
      }
    })();
    return () => abort.abort();
  }, [loading, id, title, startIso]);

  function retry() {
    setNotes({ state: "loading" });
    // The button goes away with the message it sat beside; focus would fall to the page.
    heading.current?.focus();
  }

  return (
    <section
      className="home-card prep-panel"
      aria-label="Meeting notes"
      onKeyDown={(event) => {
        if (event.key === "Escape") onClose();
      }}
    >
      <div className="prep-head">
        <h2 ref={heading} tabIndex={-1}>{title}</h2>
        <button type="button" className="prep-close" aria-label="Close meeting notes" onClick={onClose}>
          <X size={16} aria-hidden="true" />
        </button>
      </div>
      <div role="status" aria-busy={loading}>
        {loading ? (
          <p className="prep-line">Getting your notes…</p>
        ) : notes.state === "ready" ? (
          <p className="prep-summary">{notes.summary}</p>
        ) : (
          <div className="prep-state">
            <p>{SAY[notes.state]}</p>
            {notes.state === "none" ? (
              <button type="button" className="home-btn" onClick={onOpenCalendar}>
                Open in Calendar
                <ArrowUpRight size={13} aria-hidden="true" />
              </button>
            ) : (
              <button type="button" className="home-btn" onClick={retry}>Try again</button>
            )}
          </div>
        )}
      </div>
    </section>
  );
}

/**
 * The CRM's prep notes for one meeting, opened under the schedule by Prepare. It finds the CRM's row
 * for the calendar event, asks the CRM to prepare its notes, and shows them as written. Focus moves
 * in when it opens. Escape pressed inside it, or the close button, calls `onClose`; the owner decides
 * where focus goes next.
 */
export function MeetingPrep(props: MeetingPrepProps) {
  // One panel per meeting. Prepare pressed for another starts a fresh one, so notes never sit under the
  // wrong title and the last meeting's requests are dropped.
  return <Panel key={`${props.item.id}\n${props.item.startIso}\n${props.item.title}`} {...props} />;
}
