import type { ReactNode, Ref } from "react";
import { ArrowUpRight, ChevronRight } from "lucide-react";
import { cn } from "@/lib/utils";
import { attendeeLine, minutesLabel, type DaySchedule, type ScheduleItem } from "@/lib/home/day-schedule";

const LABEL = "Today's schedule";

/** How long a meeting runs: "30 minutes", "1 hr 30 min", "7 hr". Null when the calendar gave no end, or a nonsense one. */
function duration(minutes: number | null): string | null {
  if (minutes === null || minutes <= 0) return null;
  return minutesLabel(minutes);
}

/** "Kevin Lin & Sam Rivera · 30 minutes", leaving out whichever part the calendar didn't give. The length is a span of its own, so a narrow line can't break inside it. */
function meta(item: ScheduleItem): ReactNode {
  const who = attendeeLine(item.attendees);
  const runs = duration(item.minutes);
  if (!who && !runs) return null;
  return <>{who}{who && runs && " · "}{runs && <span className="day-duration">{runs}</span>}</>;
}

/** The strip when there is no meeting to show: one sentence and one way on. */
function Notice({ text, children }: { text: string; children: ReactNode }) {
  return (
    <section className="home-card home-notice" aria-label={LABEL}>
      <p>{text}</p>
      {children}
    </section>
  );
}

/**
 * Today's meetings under the KITT box: the one on now or next, big, and up to two after it.
 * Before a meeting the whole focus is one button that prepares for it; during one it opens Calendar.
 * A calendar that couldn't be read says so, and never passes for a free day. `prepareRef` is that
 * focus button, so whoever opens something from it can hand focus back when it closes.
 */
export function DayScheduleStrip({ schedule, onPrepare, onOpenCalendar, onRetry, prepareRef }: {
  schedule: DaySchedule; onPrepare(item: ScheduleItem): void; onOpenCalendar(): void; onRetry(): void;
  prepareRef?: Ref<HTMLButtonElement>;
}) {
  if (schedule.state === "unavailable") {
    return (
      <Notice text="Couldn't load your calendar.">
        <button type="button" className="home-btn" onClick={onRetry}>Try again</button>
      </Notice>
    );
  }
  if (schedule.state === "clear" || schedule.state === "done") {
    return (
      <Notice text={schedule.state === "clear" ? "No meetings today." : "That's it for meetings today."}>
        <button type="button" className="home-link" onClick={onOpenCalendar}>
          View calendar
          <ArrowUpRight size={13} aria-hidden="true" />
        </button>
      </Notice>
    );
  }

  const { focus } = schedule;
  const now = schedule.state === "now";
  const kicker = now
    ? schedule.endsIn === null ? "Now" : `Now · ends in ${minutesLabel(schedule.endsIn)}`
    : `Up next · in ${minutesLabel(schedule.startsIn)}`;
  const details = meta(focus);
  const later = schedule.later.slice(0, 2);
  // "10:00 AM" draws as a big 10:00 with a small AM.
  const [clock, meridiem] = focus.time.split(/\s+/);

  return (
    <section className={cn("home-card day-overview", later.length > 0 && "has-later")} aria-label={LABEL}>
      <button ref={prepareRef} type="button" className="day-next" onClick={now ? onOpenCalendar : () => onPrepare(focus)}>
        <span className="day-time">{clock} {meridiem && <small>{meridiem}</small>}</span>
        <span className="day-next-info">
          <span className="day-kicker">{kicker}</span>
          <strong>{focus.title}</strong>
          {details && <small>{details}</small>}
        </span>
        {now ? (
          <span className="day-prepare">
            <span className="sr-only">View calendar</span>
            <ArrowUpRight size={16} aria-hidden="true" />
          </span>
        ) : (
          <span className="day-prepare">
            <span className="day-prepare-label">Prepare</span>
            <ChevronRight size={16} aria-hidden="true" />
          </span>
        )}
      </button>
      {later.length > 0 && (
        <div className="day-later-list">
          {later.map((item) => {
            const runs = duration(item.minutes);
            return (
              <div className="day-later" key={item.id}>
                <span>{`Later · ${item.time}`}</span>
                <strong>{item.title}</strong>
                {runs && <small>{runs}</small>}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
