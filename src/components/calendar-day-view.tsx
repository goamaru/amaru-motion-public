"use client";

import { useState, useEffect, useRef } from "react";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { Video, MapPin, AlertCircle, ZoomIn, ZoomOut } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { CalendarEvent } from "@/lib/types";
import { isHoldTitle } from "@/lib/briefing-meetings";

const HOURS = Array.from({ length: 24 }, (_, i) => i);
const BASE_HOUR_HEIGHT = 60; // px per hour at zoom 1x
const ZOOM_LEVELS = [0.5, 0.75, 1, 1.25, 1.5, 2];

function formatHour(hour: number): string {
  if (hour === 0) return "12 AM";
  if (hour < 12) return `${hour} AM`;
  if (hour === 12) return "12 PM";
  return `${hour - 12} PM`;
}

function formatTime(iso: string): string {
  return new Date(iso).toLocaleTimeString("en-US", {
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  });
}

function getMinuteOffset(iso: string): number {
  const d = new Date(iso);
  return d.getHours() * 60 + d.getMinutes();
}

function isVideoCall(event: CalendarEvent): boolean {
  const text = `${event.summary} ${event.description ?? ""} ${event.location ?? ""}`.toLowerCase();
  return text.includes("zoom") || text.includes("meet.google") || text.includes("teams");
}

function EventBlock({
  event,
  hourHeight,
  nowMs,
}: {
  event: CalendarEvent;
  hourHeight: number;
  nowMs: number;
}) {
  const startMin = getMinuteOffset(event.start);
  const endMin = getMinuteOffset(event.end);
  const duration = Math.max(endMin - startMin, 15); // Minimum 15px
  const pixelsPerMinute = hourHeight / 60;
  const top = startMin * pixelsPerMinute;
  const height = duration * pixelsPerMinute;

  const start = new Date(event.start).getTime();
  const end = new Date(event.end).getTime();
  const isPast = nowMs > end;
  const isCurrent = nowMs >= start && nowMs <= end;
  const isHold = isHoldTitle(event.summary);
  const isVideo = isVideoCall(event);

  return (
    <div
      className={`absolute left-16 right-2 rounded-xl border px-3 py-1.5 text-xs transition-opacity ${
        isCurrent
          ? "border-primary/40 bg-primary/20 ring-1 ring-primary/30"
          : isPast
            ? "border-border/50 bg-muted/30 opacity-50"
            : isHold
              ? "border-yellow-500/30 bg-yellow-500/10"
              : "border-border bg-card hover:bg-muted/50"
      }`}
      style={{ top: `${top}px`, height: `${Math.max(height, 22)}px` }}
    >
      <div className="flex items-start justify-between gap-1">
        <div className="min-w-0 flex-1">
          <p className={`font-medium leading-tight ${height < 30 ? "truncate" : ""}`}>
            {isHold && "⏳ "}{event.summary}
          </p>
          {height >= 40 && (
            <p className="mt-0.5 text-[10px] text-muted-foreground">
              {formatTime(event.start)} – {formatTime(event.end)}
            </p>
          )}
          {height >= 56 && event.location && !isVideo && (
            <p className="mt-0.5 flex items-center gap-0.5 text-[10px] text-muted-foreground">
              <MapPin className="h-2.5 w-2.5 shrink-0" />
              {event.location.slice(0, 40)}
            </p>
          )}
        </div>
        {isVideo && (
          <Badge variant="outline" className="shrink-0 rounded-md border-blue-500/30 px-1 py-0 text-[9px] text-blue-400">
            <Video className="h-2.5 w-2.5" />
          </Badge>
        )}
        {isCurrent && (
          <Badge className="shrink-0 rounded-md bg-primary/20 px-1 py-0 text-[9px] text-primary">
            Now
          </Badge>
        )}
      </div>
    </div>
  );
}

function CurrentTimeLine({ hourHeight, now }: { hourHeight: number; now: Date }) {
  const minutes = now.getHours() * 60 + now.getMinutes();
  const top = minutes * (hourHeight / 60);

  return (
    <div className="pointer-events-none absolute left-0 right-0 z-10" style={{ top: `${top}px` }}>
      <div className="flex items-center">
        <div className="h-3 w-3 rounded-full bg-primary shadow-[0_0_6px] shadow-primary/50" />
        <div className="h-0.5 flex-1 bg-primary shadow-[0_0_4px] shadow-primary/40" />
      </div>
    </div>
  );
}

export function CalendarDayView({
  events,
  loading,
  error,
}: {
  events: CalendarEvent[];
  loading: boolean;
  error: string | null;
}) {
  const [zoomIndex, setZoomIndex] = useState(2); // Start at 1x
  const [now, setNow] = useState(() => new Date());
  const scrollRef = useRef<HTMLDivElement>(null);
  const zoom = ZOOM_LEVELS[zoomIndex];
  const hourHeight = BASE_HOUR_HEIGHT * zoom;

  useEffect(() => {
    const interval = setInterval(() => setNow(new Date()), 60_000);
    return () => clearInterval(interval);
  }, []);

  // Auto-scroll to current time on mount
  useEffect(() => {
    if (!loading && scrollRef.current) {
      const now = new Date();
      const minuteOffset = now.getHours() * 60 + now.getMinutes();
      const scrollTo = (minuteOffset * hourHeight) / 60 - 200; // Center-ish
      scrollRef.current.scrollTop = Math.max(0, scrollTo);
    }
  }, [loading, hourHeight]);

  const timedEvents = events.filter((e) => !e.isAllDay);
  const allDayEvents = events.filter((e) => e.isAllDay);

  if (loading) {
    return (
      <div className="space-y-3 py-4">
        {[1, 2, 3, 4, 5].map((i) => (
          <div key={i} className="flex gap-3">
            <Skeleton className="h-6 w-12 rounded-lg" />
            <Skeleton className="h-6 flex-1 rounded-lg" />
          </div>
        ))}
      </div>
    );
  }

  if (error) {
    return (
      <div className="flex items-center gap-2 rounded-xl bg-destructive/10 px-3 py-2 text-sm text-destructive">
        <AlertCircle className="h-4 w-4 shrink-0" />
        <span className="text-xs">{error}</span>
      </div>
    );
  }

  return (
    <div className="flex flex-col">
      {/* All-day events */}
      {allDayEvents.length > 0 && (
        <div className="mb-2 space-y-1 border-b border-border pb-2">
          {allDayEvents.map((event) => (
            <div key={event.id} className="rounded-lg bg-muted/50 px-3 py-1.5 text-xs">
              <span className="font-medium">{event.summary}</span>
              <span className="ml-2 text-muted-foreground">All day</span>
            </div>
          ))}
        </div>
      )}

      {/* Zoom controls */}
      <div className="mb-2 flex items-center justify-end gap-1">
        <Button
          variant="ghost"
          size="icon"
          className="h-6 w-6 rounded-lg"
          onClick={() => setZoomIndex((i) => Math.max(0, i - 1))}
          disabled={zoomIndex === 0}
        >
          <ZoomOut className="h-3 w-3" />
        </Button>
        <span className="w-10 text-center text-[10px] text-muted-foreground">
          {Math.round(zoom * 100)}%
        </span>
        <Button
          variant="ghost"
          size="icon"
          className="h-6 w-6 rounded-lg"
          onClick={() => setZoomIndex((i) => Math.min(ZOOM_LEVELS.length - 1, i + 1))}
          disabled={zoomIndex === ZOOM_LEVELS.length - 1}
        >
          <ZoomIn className="h-3 w-3" />
        </Button>
      </div>

      {/* Hour grid */}
      <div
        ref={scrollRef}
        className="relative max-h-[500px] overflow-y-auto rounded-xl"
        style={{ scrollbarWidth: "thin" }}
      >
        <div className="relative" style={{ height: `${24 * hourHeight}px` }}>
          {/* Hour lines */}
          {HOURS.map((hour) => (
            <div
              key={hour}
              className="absolute left-0 right-0 border-t border-border/40"
              style={{ top: `${hour * hourHeight}px` }}
            >
              <span className="absolute -top-2.5 left-0 w-14 text-right text-[10px] tabular-nums text-muted-foreground/60">
                {formatHour(hour)}
              </span>
            </div>
          ))}

          {/* Half-hour lines */}
          {HOURS.map((hour) => (
            <div
              key={`half-${hour}`}
              className="absolute left-16 right-0 border-t border-border/15"
              style={{ top: `${(hour + 0.5) * hourHeight}px` }}
            />
          ))}

          {/* Events */}
          {timedEvents.map((event) => (
            <EventBlock key={event.id} event={event} hourHeight={hourHeight} nowMs={now.getTime()} />
          ))}

          {/* Current time indicator */}
          <CurrentTimeLine hourHeight={hourHeight} now={now} />
        </div>
      </div>
    </div>
  );
}
