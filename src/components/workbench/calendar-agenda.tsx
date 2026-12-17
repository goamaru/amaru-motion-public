"use client";

import { CalendarDays, ChevronRight, MapPin } from "lucide-react";
import type { CalendarEvent } from "@/lib/types";
import { dateKey } from "@/lib/mini-month";
import { getLedgerEventColor } from "@/lib/command-view-helpers";

export function eventsForAgendaDay(events: CalendarEvent[], day: Date): CalendarEvent[] {
  const start = new Date(day.getFullYear(), day.getMonth(), day.getDate());
  const end = new Date(day.getFullYear(), day.getMonth(), day.getDate() + 1);
  const key = dateKey(day);
  return events.filter((event) => event.isAllDay
    ? event.start.slice(0, 10) <= key && key < event.end.slice(0, 10)
    : new Date(event.start) < end && new Date(event.end) > start
  ).sort((a, b) => Number(Boolean(b.isAllDay)) - Number(Boolean(a.isAllDay)) || new Date(a.start).getTime() - new Date(b.start).getTime());
}

function timeLabel(event: CalendarEvent, day: Date) {
  if (event.isAllDay) return "All day";
  const start = new Date(event.start);
  const end = new Date(event.end);
  const time = (date: Date) => date.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
  return `${dateKey(start) === dateKey(day) ? time(start) : "Continues"} – ${dateKey(end) === dateKey(day) ? time(end) : end.toLocaleDateString("en-US", { month: "short", day: "numeric" }) + ", " + time(end)}`;
}

export function CalendarAgenda({ days, events, loading, onOpenEvent, onCreateEvent }: {
  days: Date[];
  events: CalendarEvent[];
  loading: boolean;
  onOpenEvent: (id: string) => void;
  onCreateEvent: () => void;
}) {
  if (loading) return <div className="calendar-agenda-empty" role="status">Loading your agenda…</div>;
  const groups = days.map((day) => ({ day, events: eventsForAgendaDay(events, day) })).filter((group) => group.events.length > 0);
  if (groups.length === 0) return <div className="calendar-agenda-empty">
    <CalendarDays size={28} aria-hidden /><h2>No events this week</h2>
    <p>Add an event or choose another week to see what’s coming up.</p>
    <button type="button" className="cmd-new" onClick={onCreateEvent}>New event</button>
  </div>;
  return <div className="calendar-agenda scroll" aria-label="Weekly agenda">
    {groups.map(({ day, events: dayEvents }) => <section key={dateKey(day)} className="calendar-agenda-day">
      <div className="calendar-agenda-date">
        <strong>{day.toLocaleDateString("en-US", { weekday: "short" })}</strong>
        <span>{day.toLocaleDateString("en-US", { month: "short", day: "numeric" })}</span>
        {dateKey(day) === dateKey(new Date()) && <small>Today</small>}
      </div>
      <div className="calendar-agenda-events">
        {dayEvents.map((event) => <button key={event.id} type="button" className="calendar-agenda-event" onClick={() => onOpenEvent(event.id)}
          style={{ "--agenda-color": getLedgerEventColor(event) } as React.CSSProperties}>
          <div><span className="calendar-agenda-time">{timeLabel(event, day)}</span>
            <h3>{event.summary || "Untitled event"}</h3>
            {event.location && <span className="calendar-agenda-location"><MapPin size={12} />{event.location}</span>}
          </div>
          <ChevronRight size={16} aria-hidden />
        </button>)}
      </div>
    </section>)}
  </div>;
}
