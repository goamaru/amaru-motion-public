"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, Loader2 } from "lucide-react";
import { cn } from "@/lib/utils";
import {
  buildMiniMonthGrid,
  dateKey,
  formatMonthTitle,
  isSameLocalDay,
  shiftMonth,
  startOfMonth,
} from "@/lib/mini-month";
import type { DayAvailability } from "@/lib/calendar-day";
import type { CalendarEvent } from "@/lib/types";

/* ─── Mini month ─────────────────────────────────────────────────────── */

const WEEKDAY_LETTERS = ["S", "M", "T", "W", "T", "F", "S"];

export interface MiniMonthProps {
  selected: Date;
  onSelect: (date: Date) => void;
  /** Event counts by "YYYY-MM-DD"; a day with any shows a dot. */
  counts?: Record<string, number>;
  /** Fires when the user pages to another month, so a parent can load counts. */
  onMonthChange?: (monthStart: Date) => void;
  className?: string;
}

/**
 * Google's left-rail mini calendar, as a component: one click lands on any
 * day. Pages independently of the selection (you can look at November while
 * October stays selected) and follows the selection when it moves month.
 */
export function MiniMonth({
  selected,
  onSelect,
  counts,
  onMonthChange,
  className,
}: MiniMonthProps) {
  const today = useMemo(() => new Date(), []);

  // Paging is remembered only for the month the selection was in when the
  // user paged; a selection that moves month snaps the grid back to it.
  const selectedMonthKey = `${selected.getFullYear()}-${selected.getMonth()}`;
  const [paged, setPaged] = useState<{ forKey: string; anchor: Date } | null>(null);
  const anchor =
    paged && paged.forKey === selectedMonthKey ? paged.anchor : startOfMonth(selected);

  function page(delta: number) {
    const next = shiftMonth(anchor, delta);
    setPaged({ forKey: selectedMonthKey, anchor: next });
    onMonthChange?.(next);
  }

  const grid = buildMiniMonthGrid(anchor);

  return (
    <div className={cn("mm", className)}>
      <div className="mm-head">
        <button
          type="button"
          className="mm-nav"
          onClick={() => page(-1)}
          aria-label="Previous month"
        >
          <ChevronLeft size={14} />
        </button>
        <span className="mm-title">{formatMonthTitle(anchor)}</span>
        <button
          type="button"
          className="mm-nav"
          onClick={() => page(1)}
          aria-label="Next month"
        >
          <ChevronRight size={14} />
        </button>
      </div>
      <div className="mm-weekdays" aria-hidden>
        {WEEKDAY_LETTERS.map((letter, index) => (
          <span key={`${letter}-${index}`}>{letter}</span>
        ))}
      </div>
      <div className="mm-grid" role="grid">
        {grid.flat().map((cell) => {
          const isSelected = isSameLocalDay(cell.date, selected);
          const isToday = isSameLocalDay(cell.date, today);
          const count = counts?.[cell.key] ?? 0;
          return (
            <button
              key={cell.key}
              type="button"
              role="gridcell"
              aria-selected={isSelected}
              aria-label={cell.date.toLocaleDateString("en-US", {
                weekday: "long",
                month: "long",
                day: "numeric",
              })}
              className={cn(
                "mm-day",
                !cell.inMonth && "is-outside",
                isToday && "is-today",
                isSelected && "is-selected",
                count > 0 && "has-events"
              )}
              onClick={() => onSelect(cell.date)}
            >
              <span className="mm-num">{cell.date.getDate()}</span>
              {count > 0 && <span className="mm-dot" aria-hidden />}
            </button>
          );
        })}
      </div>
    </div>
  );
}

/* ─── Availability picker ────────────────────────────────────────────── */

export interface AvailabilityPickerProps {
  /** The day being looked at (local). */
  selectedDate: Date;
  onSelectDate: (date: Date) => void;
  /** The user tapped an open window; the parent fills its form from it. */
  onPickWindow?: (start: Date, end: Date) => void;
  /** Length the picked window is trimmed to (default 30). */
  durationMinutes?: number;
  className?: string;
}

function formatEventTime(event: CalendarEvent, timeZone: string): string {
  if (event.isAllDay) return "All day";
  const clock = (iso: string) =>
    new Date(iso).toLocaleTimeString("en-US", {
      timeZone,
      hour: "numeric",
      minute: "2-digit",
    });
  return `${clock(event.start)} – ${clock(event.end)}`;
}

/**
 * "Click on Monday and see what I have on Monday, to see if I can book
 * something." A mini month, the chosen day's agenda, and its open windows —
 * one tap on a window fills the booking form. Lives INSIDE the form so the
 * calendar never has to be visible behind it.
 *
 * Fetches per day through `/api/calendar/day` (cached for the mount) and
 * per month through `/api/calendar/events` for the dots; both are the live
 * calendar, so what it shows is what a hold search would also find.
 */
export function AvailabilityPicker({
  selectedDate,
  onSelectDate,
  onPickWindow,
  durationMinutes = 30,
  className,
}: AvailabilityPickerProps) {
  const [day, setDay] = useState<DayAvailability | null>(null);
  const [dayLoading, setDayLoading] = useState(false);
  const [dayError, setDayError] = useState<string | null>(null);
  const [counts, setCounts] = useState<Record<string, number>>({});
  const dayCache = useRef(new Map<string, DayAvailability>());
  const countsLoaded = useRef(new Set<string>());

  const selectedKey = dateKey(selectedDate);
  const minutes = Math.max(15, Math.round(durationMinutes));

  useEffect(() => {
    let active = true;
    const cacheKey = `${selectedKey}:${minutes}`;
    const cached = dayCache.current.get(cacheKey);
    if (cached) {
      setDay(cached);
      setDayError(null);
      return;
    }

    setDayLoading(true);
    setDayError(null);
    fetch(`/api/calendar/day?date=${selectedKey}&min=${minutes}`)
      .then(async (res) => {
        const body = (await res.json().catch(() => null)) as
          | DayAvailability
          | { error?: string }
          | null;
        if (!res.ok || !body || !("events" in body)) {
          throw new Error(
            (body && "error" in body && body.error) || "Could not load that day"
          );
        }
        if (!active) return;
        dayCache.current.set(cacheKey, body);
        setDay(body);
      })
      .catch((error: unknown) => {
        if (!active) return;
        setDay(null);
        setDayError(error instanceof Error ? error.message : "Could not load that day");
      })
      .finally(() => {
        if (active) setDayLoading(false);
      });

    return () => {
      active = false;
    };
  }, [selectedKey, minutes]);

  async function loadMonthCounts(monthStart: Date) {
    const key = `${monthStart.getFullYear()}-${monthStart.getMonth()}`;
    if (countsLoaded.current.has(key)) return;
    countsLoaded.current.add(key);

    // The visible grid overflows the month on both ends; cover all six rows.
    const grid = buildMiniMonthGrid(monthStart);
    const rangeStart = grid[0][0].date;
    const rangeEnd = new Date(grid[5][6].date);
    rangeEnd.setDate(rangeEnd.getDate() + 1);

    try {
      const res = await fetch(
        `/api/calendar/events?start=${rangeStart.toISOString()}&end=${rangeEnd.toISOString()}`
      );
      if (!res.ok) return;
      const events = (await res.json()) as CalendarEvent[];
      const next: Record<string, number> = {};
      for (const event of events) {
        if (!event.start) continue;
        const start = new Date(event.start);
        const key = dateKey(start);
        next[key] = (next[key] ?? 0) + 1;
      }
      setCounts((current) => ({ ...current, ...next }));
    } catch {
      // Dots are a courtesy; the day panel is the source of truth.
      countsLoaded.current.delete(key);
    }
  }

  const selectedMonthKey = `${selectedDate.getFullYear()}-${selectedDate.getMonth()}`;
  useEffect(() => {
    void loadMonthCounts(startOfMonth(selectedDate));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedMonthKey]);

  return (
    <div className={cn("avp", className)}>
      <MiniMonth
        selected={selectedDate}
        onSelect={onSelectDate}
        counts={counts}
        onMonthChange={(monthStart) => void loadMonthCounts(monthStart)}
      />

      <div className="avp-day" aria-live="polite">
        <div className="avp-day-head">
          <span className="avp-day-title">
            {day?.dateLabel ??
              selectedDate.toLocaleDateString("en-US", {
                weekday: "long",
                month: "long",
                day: "numeric",
              })}
          </span>
          {dayLoading && <Loader2 size={12} className="animate-spin" aria-label="Loading" />}
        </div>

        {dayError && <p className="avp-error">{dayError}</p>}

        {day && !dayError && (
          <>
            {day.events.length === 0 ? (
              <p className="avp-empty">Nothing on the calendar.</p>
            ) : (
              <ul className="avp-events">
                {day.events.map((event) => (
                  <li key={event.id}>
                    <span className="avp-event-time">
                      {formatEventTime(event, day.timeZone)}
                    </span>
                    <span className="avp-event-title">{event.summary || "Untitled"}</span>
                  </li>
                ))}
              </ul>
            )}

            <div className="avp-open-label">
              Open{day.timeZoneAbbr ? ` · ${day.timeZoneAbbr}` : ""}
            </div>
            {day.openWindows.length === 0 ? (
              <p className="avp-empty">No open windows in working hours.</p>
            ) : (
              <div className="avp-windows">
                {day.openWindows.map((window) => {
                  const start = new Date(window.start);
                  const windowEnd = new Date(window.end);
                  const end = new Date(
                    Math.min(windowEnd.getTime(), start.getTime() + minutes * 60_000)
                  );
                  return (
                    <button
                      key={window.start}
                      type="button"
                      className="avp-window"
                      onClick={() => onPickWindow?.(start, end)}
                      disabled={!onPickWindow}
                      title={`Use ${window.startLabel} for ${minutes} minutes`}
                    >
                      <span>
                        {window.startLabel} – {window.endLabel}
                      </span>
                      <span className="avp-window-len">{window.durationMinutes}m</span>
                    </button>
                  );
                })}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
