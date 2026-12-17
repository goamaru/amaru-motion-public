"use client";

import { useState, useEffect } from "react";

import { KittVoiceControls } from "./kitt-voice-controls";

interface NextEvent {
  summary: string;
  start: string;
}

// Whole minutes until `start`, or null once it has begun.
const minutesTo = (start: string) => {
  const diff = Math.round((new Date(start).getTime() - Date.now()) / 60_000);
  return diff > 0 ? diff : null;
};

// Mounted only where the bar shows the meeting (not Home). Leaving Home mounts it fresh: fetch at
// once, then poll. Opening Home unmounts it: both timers stop and the old answer is dropped.
function NextMeeting() {
  const [nextEvent, setNextEvent] = useState<NextEvent | null>(null);
  const [minutesUntil, setMinutesUntil] = useState<number | null>(null);
  // Say nothing, not "No upcoming meetings", until a request has succeeded. A failed one can't tell
  // us the day is empty.
  const [answered, setAnswered] = useState(false);

  useEffect(() => {
    async function fetchNext() {
      try {
        const res = await fetch("/api/calendar/today");
        if (!res.ok) return;
        const events = await res.json();
        const now = new Date();
        const upcoming = events
          .filter((e: { start: string }) => new Date(e.start) > now)
          .sort((a: { start: string }, b: { start: string }) =>
            new Date(a.start).getTime() - new Date(b.start).getTime()
          );
        if (upcoming.length > 0) {
          // Set the minutes in the same batch, so the first render can already say "in N minutes".
          const ev = { summary: upcoming[0].summary, start: upcoming[0].start };
          setNextEvent(ev);
          setMinutesUntil(minutesTo(ev.start));
        }
        setAnswered(true);
      } catch {
        // Bottom bar is non-critical
      }
    }
    fetchNext();
    const interval = setInterval(fetchNext, 60_000);
    return () => clearInterval(interval);
  }, []);

  // Update countdown every minute
  useEffect(() => {
    if (!nextEvent) return;
    function update() {
      setMinutesUntil(minutesTo(nextEvent!.start));
    }
    update();
    const interval = setInterval(update, 30_000);
    return () => clearInterval(interval);
  }, [nextEvent]);

  const timeLabel = minutesUntil != null
    ? minutesUntil >= 60
      ? `${Math.floor(minutesUntil / 60)}h ${minutesUntil % 60}m`
      : `${minutesUntil} minutes`
    : null;

  if (!answered) return null;
  return nextEvent && timeLabel ? (
    <>
      <span className="nd" />
      <span className="lbl">NEXT</span>
      <span className="ev">{nextEvent.summary}</span>
      <span className="in">in {timeLabel}</span>
    </>
  ) : (
    <span className="in">No upcoming meetings</span>
  );
}

export function BottomBar({ hideNextMeeting = false }: { hideNextMeeting?: boolean }) {
  return (
    <footer className="wb-bottom glass">
      {/* Next meeting. On Home (which shows its own) the slot stays but empty, so KITT stays on the right. */}
      <div className="next">{!hideNextMeeting && <NextMeeting />}</div>

      {/* System status */}
      <KittVoiceControls />
    </footer>
  );
}
