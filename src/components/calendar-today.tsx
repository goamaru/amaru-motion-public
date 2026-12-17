"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { CalendarEvent } from "@/lib/types";
import { isHoldTitle } from "@/lib/briefing-meetings";
import { isReauthPayload, redirectToGoogleReconnect } from "@/lib/google-reauth-client";
import { cn } from "@/lib/utils";
import { CalendarDays, ChevronLeft, ChevronRight } from "lucide-react";

type CalendarView = "day" | "week" | "month";

const START_HOUR = 5;
const END_HOUR = 22;
const HOUR_HEIGHT = 72;
const SLOT_MINUTES = 15;
const MONTH_EVENT_LIMIT = 3;

function startOfDay(date: Date) {
  const next = new Date(date);
  next.setHours(0, 0, 0, 0);
  return next;
}

function endOfDay(date: Date) {
  const next = startOfDay(date);
  next.setDate(next.getDate() + 1);
  return next;
}

function addDays(date: Date, amount: number) {
  const next = new Date(date);
  next.setDate(next.getDate() + amount);
  return next;
}

function startOfWeek(date: Date) {
  const next = startOfDay(date);
  const day = next.getDay();
  const diff = day === 0 ? -6 : 1 - day;
  return addDays(next, diff);
}

function startOfMonth(date: Date) {
  const next = startOfDay(date);
  next.setDate(1);
  return next;
}

function endOfMonth(date: Date) {
  const next = startOfMonth(date);
  next.setMonth(next.getMonth() + 1);
  return next;
}

function formatHeaderTitle(date: Date, view: CalendarView) {
  if (view === "day") {
    return date.toLocaleDateString("en-US", {
      month: "long",
      day: "numeric",
      year: "numeric",
    });
  }

  return date.toLocaleDateString("en-US", {
    month: "long",
    year: "numeric",
  });
}

function formatHour(hour: number) {
  if (hour === 0) return "12 AM";
  if (hour < 12) return `${hour} AM`;
  if (hour === 12) return "12 PM";
  return `${hour - 12} PM`;
}

function formatTime(iso: string) {
  return new Date(iso).toLocaleTimeString("en-US", {
    hour: "numeric",
    minute: "2-digit",
  });
}

function parseCalendarDate(value: string, isAllDay: boolean) {
  if (isAllDay) {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
    if (match) {
      const [, year, month, day] = match;
      return new Date(Number(year), Number(month) - 1, Number(day));
    }
  }

  return new Date(value);
}

function dayKey(date: Date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function sameDay(left: Date, right: Date) {
  return dayKey(left) === dayKey(right);
}

function getEventStart(event: CalendarEvent) {
  return parseCalendarDate(event.start, event.isAllDay);
}

function getEventEnd(event: CalendarEvent) {
  return parseCalendarDate(event.end, event.isAllDay);
}

function getTimedMinutes(date: Date) {
  return (date.getHours() - START_HOUR) * 60 + date.getMinutes();
}

function clampMinutes(minutes: number) {
  const maxMinutes = (END_HOUR - START_HOUR) * 60;
  return Math.max(0, Math.min(maxMinutes - SLOT_MINUTES, minutes));
}

function getRange(date: Date, view: CalendarView) {
  if (view === "day") {
    return { start: startOfDay(date), end: endOfDay(date) };
  }

  if (view === "week") {
    const start = startOfWeek(date);
    return { start, end: addDays(start, 7) };
  }

  const first = startOfMonth(date);
  const gridStart = startOfWeek(first);
  return { start: gridStart, end: addDays(gridStart, 42) };
}

function buildMonthGrid(date: Date) {
  const gridStart = startOfWeek(startOfMonth(date));
  return Array.from({ length: 42 }, (_, index) => addDays(gridStart, index));
}

function durationMs(event: CalendarEvent) {
  return Math.max(getEventEnd(event).getTime() - getEventStart(event).getTime(), 30 * 60 * 1000);
}

function formatMonthCellTitle(date: Date) {
  return date.toLocaleDateString("en-US", {
    weekday: "short",
    month: "short",
    day: "numeric",
  });
}

function colorForEvent(event: CalendarEvent) {
  const title = event.summary.toLowerCase();
  if (isHoldTitle(event.summary)) {
    return "border-amber-400/40 bg-amber-400/[0.15] text-amber-50";
  }
  if (title.includes("travel")) {
    return "border-sky-400/40 bg-sky-400/[0.15] text-sky-50";
  }
  if (title.includes("zoom") || title.includes("meet") || title.includes("teams") || title.includes("call")) {
    return "border-blue-400/40 bg-blue-400/[0.15] text-blue-50";
  }
  return "border-primary/40 bg-primary/[0.18] text-primary-foreground";
}

/* ─── Event overlap layout ─────────────────────────── */

interface PositionedEvent {
  event: CalendarEvent;
  column: number;
  totalColumns: number;
}

function layoutOverlappingEvents(events: CalendarEvent[]): PositionedEvent[] {
  if (events.length === 0) return [];

  const sorted = [...events].sort(
    (a, b) => getEventStart(a).getTime() - getEventStart(b).getTime()
  );

  const columns: { end: number }[] = [];
  const assignments: { event: CalendarEvent; col: number }[] = [];

  for (const event of sorted) {
    const start = getEventStart(event).getTime();
    const end = getEventEnd(event).getTime();

    let col = -1;
    for (let i = 0; i < columns.length; i++) {
      if (columns[i].end <= start) {
        col = i;
        break;
      }
    }

    if (col === -1) {
      col = columns.length;
      columns.push({ end: 0 });
    }

    columns[col].end = end;
    assignments.push({ event, col });
  }

  const totalCols = columns.length;
  return assignments.map(({ event, col }) => ({
    event,
    column: col,
    totalColumns: totalCols,
  }));
}

/* ─── Current time indicator ───────────────────────── */

function CurrentTimeLine({ hourHeight }: { hourHeight: number }) {
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    const interval = setInterval(() => setNow(new Date()), 60_000);
    return () => clearInterval(interval);
  }, []);

  const minutes = getTimedMinutes(now);
  const maxMinutes = (END_HOUR - START_HOUR) * 60;
  if (minutes < 0 || minutes > maxMinutes) return null;

  const top = minutes * (hourHeight / 60);

  return (
    <div
      className="pointer-events-none absolute left-0 right-0 z-20"
      style={{ top: `${top}px` }}
    >
      <div className="flex items-center">
        <div className="-ml-1.5 h-3 w-3 rounded-full bg-red-500 shadow-[0_0_8px] shadow-red-500/50" />
        <div className="h-[2px] flex-1 bg-red-500" />
      </div>
    </div>
  );
}

function isSameMonth(date: Date, currentDate: Date) {
  return date.getMonth() === currentDate.getMonth() && date.getFullYear() === currentDate.getFullYear();
}

export function CalendarToday() {
  const [view, setView] = useState<CalendarView>("week");
  const [currentDate, setCurrentDate] = useState(() => new Date());
  const [events, setEvents] = useState<CalendarEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [requiresReconnect, setRequiresReconnect] = useState(false);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  const range = useMemo(() => getRange(currentDate, view), [currentDate, view]);

  const fetchEvents = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams({
        start: range.start.toISOString(),
        end: range.end.toISOString(),
      });
      const response = await fetch(`/api/calendar/events?${params.toString()}`);
      if (!response.ok) {
        const data = (await response.json().catch(() => null)) as
          | { error?: string }
          | null;
        if (isReauthPayload(data)) {
          setRequiresReconnect(true);
          throw new Error(
            data?.error ?? "Your Google session expired. Reconnect Google to continue."
          );
        }
        throw new Error(data?.error ?? "Unable to load calendar events");
      }
      setRequiresReconnect(false);
      const nextEvents = (await response.json()) as CalendarEvent[];
      setEvents(nextEvents);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to load calendar events");
    } finally {
      setLoading(false);
    }
  }, [range.end, range.start]);

  useEffect(() => {
    fetchEvents();
  }, [fetchEvents]);

  // Auto-scroll to current time on mount and view change
  useEffect(() => {
    if (!loading && scrollRef.current && view !== "month") {
      const now = new Date();
      const minuteOffset = getTimedMinutes(now);
      const scrollTo = minuteOffset * (HOUR_HEIGHT / 60) - 200;
      scrollRef.current.scrollTop = Math.max(0, scrollTo);
    }
  }, [loading, view]);

  const dayColumns = useMemo(() => {
    if (view === "day") return [startOfDay(currentDate)];
    if (view === "week") {
      const start = startOfWeek(currentDate);
      return Array.from({ length: 7 }, (_, index) => addDays(start, index));
    }
    return [];
  }, [currentDate, view]);

  const monthDays = useMemo(() => {
    if (view !== "month") return [];
    return buildMonthGrid(currentDate);
  }, [currentDate, view]);

  const timedEventsByDay = useMemo(() => {
    const grouped: Record<string, CalendarEvent[]> = {};
    for (const day of dayColumns) {
      grouped[dayKey(day)] = [];
    }

    for (const event of events) {
      if (event.isAllDay) continue;
      const key = dayKey(getEventStart(event));
      if (grouped[key]) {
        grouped[key].push(event);
      }
    }

    Object.values(grouped).forEach((list) =>
      list.sort((left, right) => getEventStart(left).getTime() - getEventStart(right).getTime())
    );

    return grouped;
  }, [dayColumns, events]);

  const allDayEventsByDay = useMemo(() => {
    const grouped: Record<string, CalendarEvent[]> = {};
    const sourceDays = view === "month" ? monthDays : dayColumns;
    for (const day of sourceDays) {
      grouped[dayKey(day)] = [];
    }

    for (const event of events) {
      if (!event.isAllDay) continue;
      const key = dayKey(getEventStart(event));
      if (grouped[key]) {
        grouped[key].push(event);
      }
    }

    return grouped;
  }, [dayColumns, events, monthDays, view]);

  const moveEvent = useCallback(
    async (eventId: string, nextStart: Date, nextEnd: Date, isAllDay: boolean) => {
      const payload = isAllDay
        ? {
            start: nextStart.toISOString().slice(0, 10),
            end: nextEnd.toISOString().slice(0, 10),
            isAllDay: true,
          }
        : {
            start: nextStart.toISOString(),
            end: nextEnd.toISOString(),
            isAllDay: false,
          };

      const previous = events;
      setEvents((current) =>
        current.map((event) =>
          event.id === eventId
            ? {
                ...event,
                start: payload.start,
                end: payload.end,
                isAllDay,
              }
            : event
        )
      );

      try {
        const response = await fetch(`/api/calendar/events/${eventId}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });

        if (!response.ok) {
          throw new Error("Unable to move event");
        }
      } catch (err) {
        console.error(err);
        setEvents(previous);
        setError("Unable to move event");
      }
    },
    [events]
  );

  function handleNavigate(direction: -1 | 1) {
    setCurrentDate((current) => {
      if (view === "day") return addDays(current, direction);
      if (view === "week") return addDays(current, direction * 7);
      const next = new Date(current);
      next.setMonth(next.getMonth() + direction);
      return next;
    });
  }

  function handleDropInColumn(
    dropEvent: React.DragEvent<HTMLDivElement>,
    day: Date
  ) {
    dropEvent.preventDefault();
    const eventId = draggingId;
    setDraggingId(null);
    if (!eventId) return;

    const event = events.find((item) => item.id === eventId);
    if (!event || event.isAllDay) return;

    const rect = dropEvent.currentTarget.getBoundingClientRect();
    const offsetY = dropEvent.clientY - rect.top;
    const snappedMinutes =
      Math.round((offsetY / (HOUR_HEIGHT / 60)) / SLOT_MINUTES) * SLOT_MINUTES;

    const nextStart = new Date(day);
    nextStart.setHours(START_HOUR, 0, 0, 0);
    nextStart.setMinutes(clampMinutes(snappedMinutes));

    const nextEnd = new Date(nextStart.getTime() + durationMs(event));
    moveEvent(event.id, nextStart, nextEnd, false);
  }

  function handleDropInMonthCell(
    dropEvent: React.DragEvent<HTMLDivElement>,
    day: Date
  ) {
    dropEvent.preventDefault();
    const eventId = draggingId;
    setDraggingId(null);
    if (!eventId) return;

    const event = events.find((item) => item.id === eventId);
    if (!event) return;

    const originalStart = getEventStart(event);
    const originalEnd = getEventEnd(event);

    if (event.isAllDay) {
      const daySpan = Math.max(
        1,
        Math.round((originalEnd.getTime() - originalStart.getTime()) / (24 * 60 * 60 * 1000))
      );
      const nextStart = startOfDay(day);
      const nextEnd = addDays(nextStart, daySpan);
      moveEvent(event.id, nextStart, nextEnd, true);
      return;
    }

    const nextStart = new Date(day);
    nextStart.setHours(originalStart.getHours(), originalStart.getMinutes(), 0, 0);
    const nextEnd = new Date(nextStart.getTime() + durationMs(event));
    moveEvent(event.id, nextStart, nextEnd, false);
  }

  const totalHeight = (END_HOUR - START_HOUR) * HOUR_HEIGHT;
  const hours = Array.from({ length: END_HOUR - START_HOUR + 1 }, (_, index) => START_HOUR + index);

  return (
    <section className="overflow-hidden rounded-[26px] border border-border bg-card">
      <div className="border-b border-border px-5 py-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <span className="flex items-center gap-2 text-base font-semibold tracking-[-0.02em] text-foreground">
              <CalendarDays className="h-4 w-4 text-primary" />
              Calendar
            </span>
            <Button
              type="button"
              variant="ghost"
              className="h-8 rounded-full border border-border bg-secondary px-3 text-xs text-muted-foreground hover:bg-muted"
              onClick={() => setCurrentDate(new Date())}
            >
              Today
            </Button>
          </div>

          <div className="flex items-center gap-2">
            <div className="flex items-center rounded-full border border-border bg-secondary p-1">
              {(["day", "week", "month"] as CalendarView[]).map((option) => (
                <button
                  key={option}
                  type="button"
                  className={cn(
                    "rounded-full px-3 py-1.5 text-[11px] uppercase tracking-[0.14em] transition-colors",
                    view === option
                      ? "bg-foreground text-background"
                      : "text-muted-foreground hover:text-foreground"
                  )}
                  onClick={() => setView(option)}
                >
                  {option}
                </button>
              ))}
            </div>
          </div>
        </div>

        <div className="mt-4 flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-1">
            <button
              type="button"
              className="flex h-8 w-8 items-center justify-center rounded-full border border-border bg-secondary text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
              onClick={() => handleNavigate(-1)}
            >
              <ChevronLeft className="h-4 w-4" />
            </button>
            <button
              type="button"
              className="flex h-8 w-8 items-center justify-center rounded-full border border-border bg-secondary text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
              onClick={() => handleNavigate(1)}
            >
              <ChevronRight className="h-4 w-4" />
            </button>
          </div>
          <p className="text-[22px] font-semibold tracking-[-0.03em] text-foreground">
            {formatHeaderTitle(currentDate, view)}
          </p>
        </div>
      </div>

      <div className="px-5 py-4">
        {error && (
          <div className="mb-4 flex items-center justify-between gap-3 rounded-[18px] border border-red-400/20 bg-red-500/[0.08] px-4 py-3 text-sm text-red-100">
            <span>{error}</span>
            {requiresReconnect && (
              <Button
                size="sm"
                variant="outline"
                className="shrink-0"
                onClick={() => redirectToGoogleReconnect()}
              >
                Reconnect Google
              </Button>
            )}
          </div>
        )}

        {loading ? (
          <div className="flex h-[540px] items-center justify-center rounded-[22px] border border-border bg-secondary text-sm text-muted-foreground">
            Loading calendar...
          </div>
        ) : view === "month" ? (
          <div className="overflow-hidden rounded-[22px] border border-border bg-secondary">
            <div className="grid grid-cols-7 border-b border-border bg-secondary">
              {["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((label) => (
                <div
                  key={label}
                  className="px-3 py-2 text-center text-[11px] uppercase tracking-[0.12em] text-muted-foreground"
                >
                  {label}
                </div>
              ))}
            </div>
            <div className="grid max-h-[640px] grid-cols-7 overflow-y-auto" style={{ scrollbarWidth: "thin" }}>
              {monthDays.map((day) => {
                const key = dayKey(day);
                const dayEvents = [
                  ...(allDayEventsByDay[key] ?? []),
                  ...events.filter(
                    (event) => !event.isAllDay && sameDay(getEventStart(event), day)
                  ),
                ].sort(
                  (left, right) =>
                    getEventStart(left).getTime() - getEventStart(right).getTime()
                );

                return (
                  <div
                    key={key}
                    className={cn(
                      "min-h-[118px] border-b border-r border-border p-2",
                      !isSameMonth(day, currentDate) && "bg-secondary",
                      sameDay(day, new Date()) && "bg-primary/[0.05]"
                    )}
                    onDragOver={(event) => event.preventDefault()}
                    onDrop={(event) => handleDropInMonthCell(event, day)}
                  >
                    <div className="mb-2 flex items-center justify-between">
                      <span
                        className={cn(
                          "text-sm font-medium",
                          isSameMonth(day, currentDate) ? "text-foreground" : "text-muted-foreground"
                        )}
                      >
                        {day.getDate()}
                      </span>
                      {sameDay(day, new Date()) && (
                        <span className="rounded-full bg-primary px-2 py-0.5 text-[10px] uppercase tracking-[0.12em] text-primary-foreground">
                          Today
                        </span>
                      )}
                    </div>
                    <div className="space-y-1.5">
                      {dayEvents.slice(0, MONTH_EVENT_LIMIT).map((event) => (
                        <div
                          key={event.id}
                          draggable
                          title={formatMonthCellTitle(day)}
                          onDragStart={() => setDraggingId(event.id)}
                          onDragEnd={() => setDraggingId(null)}
                          className={cn(
                            "cursor-grab rounded-xl border px-2 py-1 text-[11px] leading-4",
                            colorForEvent(event)
                          )}
                        >
                          <p className="truncate font-medium">{event.summary}</p>
                          {!event.isAllDay && (
                            <p className="truncate text-[10px] opacity-80">
                              {formatTime(event.start)}
                            </p>
                          )}
                        </div>
                      ))}
                      {dayEvents.length > MONTH_EVENT_LIMIT && (
                        <p className="px-1 text-[11px] text-muted-foreground">
                          +{dayEvents.length - MONTH_EVENT_LIMIT} more
                        </p>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        ) : (
          <div className="overflow-hidden rounded-[22px] border border-border bg-secondary">
            <div
              className="grid border-b border-border bg-secondary"
              style={{
                gridTemplateColumns: `64px repeat(${dayColumns.length}, minmax(0, 1fr))`,
              }}
            >
              <div className="px-3 py-2 text-[11px] uppercase tracking-[0.12em] text-muted-foreground">
                Time
              </div>
              {dayColumns.map((day) => {
                const isToday = sameDay(day, new Date());
                return (
                  <div key={dayKey(day)} className="px-3 py-2.5 text-center">
                    <p className="text-[11px] uppercase tracking-[0.12em] text-muted-foreground">
                      {day.toLocaleDateString("en-US", { weekday: "short" })}
                    </p>
                    <p className={cn(
                      "mt-1 text-sm font-semibold",
                      isToday
                        ? "inline-flex h-7 w-auto min-w-7 items-center justify-center rounded-full bg-primary px-2 text-primary-foreground"
                        : "text-foreground"
                    )}>
                      {day.getDate()}
                    </p>
                  </div>
                );
              })}
            </div>

            <div className="border-b border-border bg-secondary px-4 py-3">
              <div className="flex flex-wrap gap-2">
                {dayColumns.flatMap((day) =>
                  (allDayEventsByDay[dayKey(day)] ?? []).map((event) => (
                    <div
                      key={event.id}
                      draggable
                      onDragStart={() => setDraggingId(event.id)}
                      onDragEnd={() => setDraggingId(null)}
                      className={cn(
                        "cursor-grab rounded-full border px-3 py-1 text-xs",
                        colorForEvent(event)
                      )}
                    >
                      {event.summary}
                    </div>
                  ))
                )}
                {dayColumns.every((day) => (allDayEventsByDay[dayKey(day)] ?? []).length === 0) && (
                  <p className="text-xs text-muted-foreground">No all-day events in this range.</p>
                )}
              </div>
            </div>

            <div ref={scrollRef} className="max-h-[640px] overflow-y-auto" style={{ scrollbarWidth: "thin" }}>
              <div className="flex">
                <div className="w-16 shrink-0 border-r border-border bg-secondary">
                  <div className="relative" style={{ height: `${totalHeight}px` }}>
                    {hours.slice(0, -1).map((hour, index) => (
                      <div
                        key={hour}
                        className="absolute left-0 right-0 border-t border-border"
                        style={{ top: `${index * HOUR_HEIGHT}px` }}
                      >
                        <span className="absolute -top-2 left-2 text-[11px] tabular-nums text-muted-foreground/70">
                          {formatHour(hour)}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>

                <div
                  className="grid flex-1"
                  style={{ gridTemplateColumns: `repeat(${dayColumns.length}, minmax(0, 1fr))` }}
                >
                  {dayColumns.map((day) => {
                    const key = dayKey(day);
                    const dayEvents = timedEventsByDay[key] ?? [];

                    return (
                      <div
                        key={key}
                        className="relative border-r border-border last:border-r-0"
                        onDragOver={(event) => event.preventDefault()}
                        onDrop={(event) => handleDropInColumn(event, day)}
                      >
                        <div className="relative" style={{ height: `${totalHeight}px` }}>
                          {hours.slice(0, -1).map((hour, index) => (
                            <div
                              key={`${key}-${hour}`}
                              className="absolute left-0 right-0 border-t border-border"
                              style={{ top: `${index * HOUR_HEIGHT}px` }}
                            >
                              <div className="absolute inset-x-0 top-[36px] border-t border-border/50" />
                            </div>
                          ))}

                          {layoutOverlappingEvents(dayEvents).map(({ event, column, totalColumns }) => {
                            const start = getEventStart(event);
                            const top = clampMinutes(getTimedMinutes(start)) * (HOUR_HEIGHT / 60);
                            const height =
                              Math.max(32, (durationMs(event) / (60 * 1000)) * (HOUR_HEIGHT / 60));
                            const colWidth = 100 / totalColumns;
                            const left = column * colWidth;

                            return (
                              <div
                                key={event.id}
                                draggable
                                onDragStart={() => setDraggingId(event.id)}
                                onDragEnd={() => setDraggingId(null)}
                                className={cn(
                                  "absolute cursor-grab rounded-2xl border px-3 py-2 text-[13px] shadow-[0_8px_20px_rgba(0,0,0,0.12)]",
                                  colorForEvent(event),
                                  draggingId === event.id && "opacity-50 ring-2 ring-primary/40"
                                )}
                                style={{
                                  top: `${top}px`,
                                  left: `calc(${left}% + 2px)`,
                                  width: `calc(${colWidth}% - 4px)`,
                                  minHeight: `${height}px`,
                                }}
                              >
                                <p className="truncate font-semibold leading-tight">{event.summary}</p>
                                {height >= 44 && (
                                  <p className="mt-0.5 text-[11px] opacity-70">
                                    {formatTime(event.start)} – {formatTime(event.end)}
                                  </p>
                                )}
                              </div>
                            );
                          })}

                          {/* Current time indicator */}
                          {sameDay(day, new Date()) && (
                            <CurrentTimeLine hourHeight={HOUR_HEIGHT} />
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
