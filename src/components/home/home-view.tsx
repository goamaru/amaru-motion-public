"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { ArrowUpRight, ChevronRight } from "lucide-react";
import { requestCrmToday } from "@/components/crm/api";
import { useCrm } from "@/components/crm/CrmProvider";
import { Skeleton } from "@/components/ui/skeleton";
import type { BriefingData, BriefingSource } from "@/lib/briefing";
import { buildAttention, type AttentionItem } from "@/lib/home/attention";
import { changesVersion, freshTicket, noteChange, restoreItem, settleChanges, subscribeChanges, withoutHidden } from "@/lib/home/changes";
import { buildDaySchedule, type ScheduleItem } from "@/lib/home/day-schedule";
import { zonedDateParts } from "@/lib/time-zones";
import { AttentionList } from "./attention-list";
import { DayScheduleStrip } from "./day-schedule-strip";
import { HoldBox } from "./hold-box";
import { HomeSide, prefetchSavedDrafts } from "./home-side";
import { KittEntry } from "./kitt-entry";
import { MeetingPrep } from "./meeting-prep";
import { TaskBox } from "./task-box";
import { HomeProjectStep, HomeProjects, useProjectsOverview, type HomeProjectOpen } from "./home-projects";

export interface HomeViewProps {
  onOpenTasks(): void; onOpenCalendar(): void; onOpenHolds(): void;
  onOpenCrm(): void; onOpenKitt(): void; onAskKitt(text: string): void;
  /** Opens a project at a phase, in Focus for a step. Without it Home shows no projects. */
  onOpenProject?(open: HomeProjectOpen): void;
  onOpenProjects?(): void;
}

/** The lists "Needs your attention" is drawn from. If one failed, an empty list proves nothing. */
const ATTENTION_SOURCES: BriefingSource[] = ["tasks", "holds", "crm"];

/** "9:20 AM" as read in `timeZone`, built from parts as attention.ts's chips are, so every engine spaces it alike. */
function clock(at: Date, timeZone: string): string {
  const { hour, minute } = zonedDateParts(at, timeZone);
  return `${hour % 12 || 12}:${String(minute).padStart(2, "0")} ${hour < 12 ? "AM" : "PM"}`;
}

/** The heading's sentence; null when the list is empty only because part of it couldn't load. */
function attentionLine(count: number, failed: BriefingSource[]): string | null {
  if (count === 1) return "1 item needs your attention.";
  if (count > 1) return `${count} items need your attention.`;
  return failed.some((source) => ATTENTION_SOURCES.includes(source)) ? null : "You're clear for now.";
}

/** Sets a task's status through the API; true once it is saved. A lost connection is a task that wasn't saved. */
async function saveStatus(taskId: string, status: string): Promise<boolean> {
  try {
    const res = await fetch(`/api/tasks/${taskId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status }),
    });
    return res.ok;
  } catch {
    return false;
  }
}

/** The task rail reloads when it hears this. */
const tasksUpdated = () => window.dispatchEvent(new Event("amaru:tasks-updated"));

/**
 * The Home on screen, and its projects, reload when they hear this. Mark done and Undo ask for the day this way and
 * not through their own Home's `load`: Home is mounted afresh on every visit, and the toast and a save still out
 * outlive the one that drew the card. It is Home's own event, not `amaru:briefing-refresh`: KITT reloads on that one,
 * and with its voice on says its line whenever the line changes, so each change made here could make it talk.
 */
const refreshHome = () => window.dispatchEvent(new Event("amaru:home-refresh"));

interface HomeState {
  /** The last good briefing, and when it arrived. Kept through a failed refresh. */
  last: { data: BriefingData; at: Date } | null;
  /** The latest load failed: the whole page's failure while nothing has loaded, a refresh's after. */
  failed: boolean;
}

/**
 * Home: the Your day heading, the KITT box, today's schedule (Prepare opens the meeting's CRM notes
 * under it) and the next project step, then visual project previews and what needs attention
 * beside the side column. Fed by /api/briefing and /api/projects/overview on mount, on Home's own `amaru:home-refresh`
 * and on `amaru:briefing-refresh`. Review hold and Open task, on a card or a row of Waiting and later, open that hold
 * in a box, or that task in its edit box, over Home. What Home changes (Mark done, one of the CRM's buttons on an
 * email's card, Undo, a hold confirmed or released in its box) hides its card at once and makes the next loads ask for
 * a briefing built after the change; see changes.ts. A task saved in its box asks for that briefing too but hides nothing: its card waits for it. So does a
 * reply sent from a card with an email (Reply writes it right on the card) once Outbox has sent it. When a box
 * closes, focus goes back to the button that opened it; when the last card is marked done, or a box's change takes
 * away the card that opened it, focus goes to the Needs your attention heading.
 */
export function HomeView({ onOpenTasks, onOpenCalendar, onOpenHolds, onOpenCrm, onOpenKitt, onAskKitt, onOpenProject, onOpenProjects }: HomeViewProps) {
  const [{ last, failed }, setHome] = useState<HomeState>({ last: null, failed: false });
  const crm = useCrm();
  // The cards Home hid outlive this screen. Draw again whenever one is hidden or brought back, wherever that was noted.
  useSyncExternalStore(subscribeChanges, changesVersion, changesVersion);
  // Projects come from their own plan, not the briefing: the same status the project pages show.
  const projects = useProjectsOverview(Boolean(onOpenProject));
  // Which meeting is next, and how soon, moves with the clock, not only when the briefing reloads.
  const [now, setNow] = useState(() => new Date());
  // The meeting Prepare was pressed for, whose CRM notes show under the strip.
  const [prepItem, setPrepItem] = useState<ScheduleItem | null>(null);
  const prepareButton = useRef<HTMLButtonElement>(null);
  // Only the newest request may land, so a slow first answer can't overwrite a refresh.
  const latest = useRef(0);
  // Whether this Home is still on screen. Home is mounted afresh on every visit, so what is asked for by one that has
  // gone is drawn by nobody, and mustn't settle a change the Home on screen hasn't heard the answer to.
  const mounted = useRef(false);
  // Where focus goes when the last card has been marked done, or a box's change has taken its card away.
  const attentionHeading = useRef<HTMLHeadingElement>(null);
  // The hold whose box is open over Home, opened by its card's Review hold or its row in Waiting and later.
  const [holdBox, setHoldBox] = useState<string | null>(null);
  // The task whose box is open over Home, opened by its card's Open task or its row in Waiting and later. Boxes are
  // modal, so only one of the two, this and the hold's, is ever open.
  const [taskBox, setTaskBox] = useState<string | null>(null);
  // Home's own element, where the button that opened a box is looked for.
  const page = useRef<HTMLDivElement>(null);

  const load = useCallback(async () => {
    const call = ++latest.current;
    // For a while after a change the server's 15-second copy may still show what changed, so the day is asked for fresh.
    const ticket = freshTicket();
    // The answer is Home's only while Home is on screen and nothing newer has been asked for since.
    const stillWanted = () => mounted.current && call === latest.current;
    try {
      const res = await fetch(ticket === null ? "/api/briefing" : "/api/briefing?fresh=1");
      const data = res.ok ? ((await res.json()) as BriefingData) : null;
      // Without `failed` the reply can't tell an empty calendar from a broken one, so it isn't a day to show.
      if (!Array.isArray(data?.failed)) throw new Error("Briefing unavailable");
      if (stillWanted()) {
        // Built after every change up to the ticket, so it already has what they hid. Only an answer that is drawn
        // settles: one that is dropped leaves the old day on screen, and unhiding cards then would bring them back.
        if (ticket !== null) settleChanges(ticket);
        setHome({ last: { data, at: new Date() }, failed: false });
      }
    } catch {
      if (stillWanted()) setHome((home) => ({ ...home, failed: true }));
    }
  }, []);

  // Try again shows it is trying: the failure goes away until the new answer says otherwise.
  const retry = useCallback(() => {
    setHome((home) => ({ ...home, failed: false }));
    void load();
  }, [load]);

  // The card goes at once and the day built after the change replaces it. Undo puts the task back as the card had it.
  // Either may finish after this Home has gone, so each asks for its day through the event: the Home on screen answers.
  async function markDone(item: AttentionItem): Promise<boolean> {
    const task = item.task;
    if (!task || !(await saveStatus(task.id, "done"))) return false;
    noteChange(item.key);
    crm.notify(`Marked "${item.title}" done.`, {
      label: "Undo",
      run: async () => {
        if (!(await saveStatus(task.id, task.status))) throw new Error("Couldn't undo. Open the task to check it.");
        restoreItem(item.key);
        noteChange();
        tasksUpdated();
        refreshHome();
      },
    });
    tasksUpdated();
    refreshHome();
    return true;
  }

  // An email's card, or a recap's, has the CRM's own buttons (D37): the press, its notice and its Undo are the CRM's,
  // and the CRM's lists are told there. Home's part is its card: gone at once when a press is saved, and back at once
  // on Undo, with the day built after each. Undo may run after this Home has gone, as a task's may.
  function cardClosed(item: AttentionItem) {
    noteChange(item.key);
    refreshHome();
  }

  function cardRestored(item: AttentionItem) {
    restoreItem(item.key);
    noteChange();
    refreshHome();
  }

  // All emails opens the CRM on Today, where every email waiting on you is, wherever the CRM was left.
  function openEmails() {
    requestCrmToday();
    onOpenCrm();
  }

  useEffect(() => {
    mounted.current = true;
    void load();
    // Saved drafts take a round trip to Gmail of their own: ask now, not once the briefing is in.
    prefetchSavedDrafts();
    // Home's own changes ask on the first; Fireflies asks on the second after it adds tasks.
    const refresh = () => void load();
    window.addEventListener("amaru:home-refresh", refresh);
    window.addEventListener("amaru:briefing-refresh", refresh);
    return () => {
      mounted.current = false;
      window.removeEventListener("amaru:home-refresh", refresh);
      window.removeEventListener("amaru:briefing-refresh", refresh);
    };
  }, [load]);

  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 30_000);
    return () => clearInterval(timer);
  }, []);

  // Focus goes back to the strip's button, not to whatever had it last: Safari doesn't focus a button on click.
  function closePrep() {
    setPrepItem(null);
    prepareButton.current?.focus();
  }

  /** The button that opens `key`'s card or row in a box (it carries the key), or undefined when none is drawn. */
  function openerOf(key: string): HTMLElement | undefined {
    return [...(page.current?.querySelectorAll<HTMLElement>("[data-item-key]") ?? [])].find((button) => button.dataset.itemKey === key);
  }

  // Takes away the box `key`'s card or row opened. Focus goes back to the button that opened it, looked up rather than
  // left to Base UI: Safari doesn't focus a button on click, so Base UI may have nothing to give it back to. When a
  // change has taken that card away, focus goes to the Needs your attention heading. The card can still be on the page
  // here, about to go with the box in the same redraw, so what decides is whether it is still to be drawn. Focus moves
  // now, never in a microtask: Base UI looks as the box unmounts, and gives focus to what had it before the box opened
  // unless it has moved on.
  function closeBox(key: string, close: () => void) {
    close();
    const stays = withoutHidden([{ key }]).length > 0;
    ((stays && openerOf(key)) || attentionHeading.current)?.focus();
  }

  // What a box changed hides its card at once, and the Home on screen asks for the day built after it.
  function boxChanged(key: string) {
    noteChange(key);
    refreshHome();
  }

  // A task saved in its box keeps its card: a save can change a task's title or date and leave it on Home, and hiding
  // the card would make it vanish and come back with the next briefing. So does a card whose reply has gone: the CRM
  // may list the conversation on, as a follow-up. So the card waits for the day built after the change, which the next
  // loads ask for and the Home on screen asks for now.
  function cardChanged() {
    noteChange();
    refreshHome();
  }

  const openHold = (id: string) => setHoldBox(id);
  const openTask = (id: string) => setTaskBox(id);

  // Projects load on their own, so they show even when the rest of the day couldn't load.
  const projectStep = onOpenProject && <HomeProjectStep entries={projects.entries} onOpenProject={onOpenProject} />;
  const data = last?.data;
  const loading = !last && !failed;
  const day = data ? buildAttention(data, now) : { items: [], later: [] };
  // Every item that needs you, not only the cards drawn: the heading's count and sentence say how many.
  // The cards Home changed are left out until a briefing built after the change arrives, in Waiting and later too.
  const items = withoutHidden(day.items);
  const later = withoutHidden(day.later);
  const sentence = data ? attentionLine(items.length, data.failed) : null;

  return (
    <div ref={page} className="motion-home">
      <div className="home-col">
        <header className="home-head">
          <div>
            {data ? <p className="home-date">{data.date}</p> : loading && <Skeleton className="home-skel-date" aria-hidden="true" />}
            <h1>Your day<span className="home-period">.</span></h1>
            {sentence ? <p className="home-sub">{sentence}</p> : loading && <Skeleton className="home-skel-sub" aria-hidden="true" />}
          </div>
          <button type="button" className="home-link" onClick={onOpenCalendar}>
            View calendar
            <ArrowUpRight size={13} aria-hidden="true" />
          </button>
        </header>

        <KittEntry onAsk={onAskKitt} onOpen={onOpenKitt} />

        <section className="home-day-plan" aria-label="Your day overview">
          {last ? (
            <>
              {failed && (
                <div className="home-refresh" role="status">
                  <span>{`Couldn't refresh. Showing what loaded at ${clock(last.at, last.data.timeZone)}.`}</span>
                  <button type="button" onClick={retry}>Try again</button>
                </div>
              )}
              <DayScheduleStrip
                schedule={buildDaySchedule(last.data, now)}
                onPrepare={setPrepItem}
                onOpenCalendar={onOpenCalendar}
                onRetry={retry}
                prepareRef={prepareButton}
              />
              {prepItem && <MeetingPrep item={prepItem} onClose={closePrep} onOpenCalendar={onOpenCalendar} />}
            </>
          ) : failed ? (
            <>
              <div className="home-card home-notice" role="alert">
                <p>{"Couldn't load your day."}</p>
                <button type="button" className="home-btn" onClick={retry}>Try again</button>
              </div>
            </>
          ) : (
            <div className="home-loading" role="status" aria-busy="true" aria-label="Loading your day">
              <Skeleton className="home-skel-strip" />
            </div>
          )}
          {projectStep}
        </section>
        {onOpenProject && (
          <HomeProjects
            overview={projects.overview}
            entries={projects.entries}
            failed={projects.failed}
            onRetry={projects.retry}
            onOpenProject={onOpenProject}
            onOpenProjects={onOpenProjects}
          />
        )}
        {last && (
          <div className="home-grid">
            <div className="home-main">
              <div className="home-section-head">
                <h2 ref={attentionHeading} tabIndex={-1} className="home-section-title">
                  Needs your attention
                  {/* Screen readers need the space; the flex heading doesn't draw it. */}
                  {items.length > 0 && <>{" "}<span className="home-count">{items.length}</span></>}
                </h2>
                {/* The cards mix emails and tasks, so each has its own way to the whole list. */}
                <div className="home-section-links">
                  <button type="button" className="home-link" onClick={openEmails}>
                    All emails
                    <ChevronRight size={12} aria-hidden="true" />
                  </button>
                  <button type="button" className="home-link" onClick={onOpenTasks}>
                    All tasks
                    <ChevronRight size={12} aria-hidden="true" />
                  </button>
                </div>
              </div>
              <AttentionList
                items={items}
                failed={last.data.failed}
                onOpenHold={openHold}
                onOpenTask={openTask}
                onOpenCrm={onOpenCrm}
                onMarkDone={markDone}
                onCardChanged={cardClosed}
                onCardRestored={cardRestored}
                onReplySent={cardChanged}
                heading={attentionHeading}
                onRetry={retry}
              />
            </div>
            <HomeSide
              later={later}
              followUps={last.data.followUps}
              onOpenHold={openHold}
              onOpenTask={openTask}
              onOpenCrm={onOpenCrm}
            />
          </div>
        )}
      </div>
      {holdBox && (
        <HoldBox
          holdId={holdBox}
          // The hold's card, or its row, carries this key.
          onClose={() => closeBox(`hold-${holdBox}`, () => setHoldBox(null))}
          onChanged={boxChanged}
          onOpenHolds={onOpenHolds}
        />
      )}
      {taskBox && (
        <TaskBox
          taskId={taskBox}
          // The task's card, or its row, carries this key.
          onClose={() => closeBox(`task-${taskBox}`, () => setTaskBox(null))}
          onChanged={cardChanged}
          onOpenTasks={onOpenTasks}
        />
      )}
    </div>
  );
}
