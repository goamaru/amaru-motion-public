"use client";
import { Fragment, useEffect, useState, type ReactNode } from "react";
import { CalendarDays, ChevronRight } from "lucide-react";
import { dayInNewYork } from "@/lib/crm/dates";
import { priorityLabel } from "@/lib/crm/fields";
import { todayBuckets, type TodayRow } from "@/lib/crm/types";
import type { SyncHealth } from "@/lib/crm/sync-health";
import { redirectToGoogleReconnect } from "@/lib/google-reauth-client";
import { displayPersonName } from "@/lib/person-names";
import {
  RecordLink,
  ResourceError,
  useCrm,
  useCrmResource,
} from "./CrmProvider";
import { crmApi, openCrmEmail } from "./api";
import { ReviewList } from "./ReviewList";
import { TodayCard } from "./TodayCard";
import { useQueuedReplies } from "./useCardReply";
import {
  dayLabel,
  headingDate,
  meetingPeople,
  meetingTime,
  nextDayName,
  scheduledLine,
  splitUpcoming,
  syncedLabel,
  waitingLine,
} from "./today-card";
interface TodayPage {
  items: TodayRow[];
  counts: Record<string, number>;
  total: number;
  laterCount?: number;
  nextOffset: number | null;
}
interface Overview {
  buckets?: Record<string, TodayPage>;
  counts?: Record<string, number>;
  /** Upcoming's cards: the follow-ups due on its next day, wherever they fall
   * in its pages. Missing from servers before it. */
  next_day?: { day: string; items: TodayRow[] };
  /** When Gmail was last read; null before the first sync. */
  synced_at?: string | null;
  /** A plain note while sync needs attention. Missing from servers before it. */
  sync?: SyncHealth | null;
}
type Bucket = (typeof todayBuckets)[number];
type Queue = "replies" | "due" | "upcoming";
/** Where a card was answered: one of the queues, or the review list. */
type List = Queue | "review";
type Answer = "sent" | "elsewhere";
interface Answered {
  list: List;
  /** The row as the card had it when it was answered. */
  row: TodayRow;
  how: Answer;
  at: string;
}
const QUEUES: Array<{ id: Queue; name: string; bucket: Bucket }> = [
  { id: "replies", name: "Replies", bucket: "your_move" },
  { id: "due", name: "Due today", bucket: "follow_up" },
  { id: "upcoming", name: "Upcoming", bucket: "coming_up" },
];
/** How many of Upcoming's scheduled rows show before "N more". */
const SCHEDULED_SHOWN = 5;

/**
 * Today: one queue at a time (Replies, Due today, Upcoming) beside a side
 * column with the review lists, folded. One request builds every list; a
 * list loads alone only when paging. Every queue stays mounted, the others
 * hidden, so a card keeps its reply and its Outbox minute while another
 * queue is open.
 */
/** Set while Google's reconnect screen is open, so Today knows to sync on the
 * way back: a tab keeps its sessionStorage through the trip to Google. */
const RECONNECTING = "motion:crm-google-reconnect";
/** What's wrong with sync, in plain words, and the one thing to do about it:
 * reconnect Google, or see the steps in Settings. Nothing while sync is fine. */
function SyncNote({ health }: { health?: SyncHealth | null }) {
  const { invalidate } = useCrm();
  // Back from Google within the quarter hour: sync now rather than at the
  // next five-minute run, and let its result replace the note.
  const [checking, setChecking] = useState(() => {
    try {
      const started = Number(sessionStorage.getItem(RECONNECTING)) || 0;
      return started > 0 && Date.now() - started <= 15 * 60_000;
    } catch {
      return false;
    }
  });
  const signedOut = health?.action === "reconnect_google";
  useEffect(() => {
    if (!checking) return;
    try {
      sessionStorage.removeItem(RECONNECTING);
    } catch {}
    void crmApi("sync/run", {})
      .catch(() => {})
      .finally(() => {
        setChecking(false);
        invalidate();
      });
  }, [checking, invalidate]);
  if (checking)
    return (
      <p className="crm-sync-note" role="status">
        <span>Checking Google and syncing now…</span>
      </p>
    );
  if (!health?.note) return null;
  return (
    <p className="crm-sync-note" role="status">
      <span>{health.note}</span>
      {signedOut && (
        <button
          type="button"
          className="crm-ink-link"
          onClick={() => {
            try {
              sessionStorage.setItem(RECONNECTING, String(Date.now()));
            } catch {}
            void redirectToGoogleReconnect();
          }}
        >
          Reconnect Google
        </button>
      )}
      {health.action === "open_settings" && (
        <button
          type="button"
          className="crm-ink-link"
          onClick={() => window.dispatchEvent(new Event("motion:crm-settings"))}
        >
          Open Settings
        </button>
      )}
    </p>
  );
}
export function TodayView() {
  const overview = useCrmResource<Overview>("today?view=overview");
  const counts = overview.data?.counts;
  // The workspace menu shows two of these counts: sharing them spares it
  // building Today again.
  useEffect(() => {
    if (counts)
      window.dispatchEvent(
        new CustomEvent("motion:crm-counts", { detail: counts }),
      );
  }, [counts]);
  const queued = useQueuedReplies();
  // Every bucket, shown or not: the counts and a server without the overview
  // (one from before the one-request Today, e.g. mid-deploy) both need them.
  const pages: Record<Bucket, BucketPage> = {
    your_move: useBucket("your_move", overview),
    follow_up: useBucket("follow_up", overview),
    coming_up: useBucket("coming_up", overview),
    needs_review: useBucket("needs_review", overview),
    not_contacted: useBucket("not_contacted", overview),
  };
  // The questions under Review suggestions, for its count. ReviewList asks
  // for the same first page, and an identical request in flight is shared.
  const reviews = useCrmResource<{ total: number }>("reviews?offset=0");
  const [queue, setQueue] = useState<Queue>("replies");
  // Cards answered on this visit, so they stay where they were answered.
  const [answered, setAnswered] = useState<Answered[]>([]);
  const today = dayInNewYork();
  const count = (bucket: Bucket) =>
    counts?.[bucket] ?? pages[bucket].data?.total;

  // The newest copy of each row the server lists anywhere on the page.
  const copies = new Map<string, TodayRow>();
  for (const page of [
    ...todayBuckets.map((bucket) => pages[bucket].data),
    ...Object.values(overview.data?.buckets ?? {}),
    overview.data?.next_day,
  ])
    for (const row of page?.items ?? [])
      if (!copies.has(row.id)) copies.set(row.id, row);
  /** An answered card's row: the CRM's newest copy once that copy has the
   * answer. A reply sent from the card has it once it is the conversation's
   * newest message; until then the card shows the reply from Outbox itself. */
  const drawn = ({ row, how, at }: Answered): TodayRow => {
    const copy = copies.get(row.id);
    if (
      copy &&
      (how === "elsewhere" || copy.last_message_at !== row.last_message_at)
    )
      return copy;
    if (how === "sent") return row;
    // Answered another way, and no copy yet: what the CRM will say.
    return {
      ...row,
      replied_at: at,
      replied_another_way: true,
      reply_saved: false,
      bucket: "coming_up",
      state: "waiting",
      user_confirmed: true,
      due_on: row.reminder_if_replied ?? null,
      reason: "Reminder after your reply",
    };
  };
  /** A list's rows: those the server lists there (`shown` of `listed`), then
   * the cards answered there this visit that it no longer lists there. One
   * list keyed by row, so each card keeps its state as it moves. */
  const withAnswered = (
    list: List,
    listed: TodayRow[],
    shown: TodayRow[] = listed,
  ) => {
    const ids = new Set(listed.map((row) => row.id));
    return [
      ...shown,
      ...answered
        .filter((entry) => entry.list === list && !ids.has(entry.row.id))
        .map(drawn),
    ];
  };
  /** A bucket's cards on this page, ten at first; answered ones stay on the
   * first page. */
  const pageRows = (list: List, page: BucketPage) => {
    const items = page.data?.items ?? [];
    const shown = items.slice(0, page.shown);
    return page.offset > 0 ? shown : withAnswered(list, items, shown);
  };
  const remember = (list: List) => (row: TodayRow, how: Answer) =>
    setAnswered((all) => [
      ...all.filter((entry) => entry.row.id !== row.id),
      { list, row, how, at: new Date().toISOString() },
    ]);
  const card = (list: List, row: TodayRow) => (
    <TodayCard
      key={row.id}
      row={row}
      queued={row.external_id ? queued.get(row.external_id) : undefined}
      onAnswered={remember(list)}
    />
  );

  // Upcoming: the next business day's follow-ups as cards, the rest as lines.
  const upcoming = pages.coming_up;
  const firstUpcoming = upcoming.offset === 0;
  const upcomingItems = upcoming.data?.items ?? [];
  const split = splitUpcoming(firstUpcoming ? upcomingItems : [], today);
  // The server lists the next day's follow-ups itself, since meetings can
  // fill Upcoming's first pages; a server without the list, or one whose day
  // has turned since, leaves the page's own.
  const listed =
    overview.data?.next_day?.day === split.day ? overview.data.next_day : null;
  const nextCards = firstUpcoming
    ? withAnswered("upcoming", listed?.items ?? split.tomorrow)
    : [];
  // Page one's cards are never lines too, on any page.
  const onCards = new Set(
    [...nextCards, ...(listed?.items ?? [])].map((row) => row.id),
  );
  const scheduled = (firstUpcoming ? split.scheduled : upcomingItems).filter(
    (row) => !onCards.has(row.id),
  );

  // Unsorted conversations, and the questions waiting on you once they load.
  const unsorted = count("needs_review");
  const reviewCount =
    unsorted === undefined ? undefined : unsorted + (reviews.data?.total ?? 0);
  const syncedAt = overview.data?.synced_at;
  const synced =
    syncedAt && Number.isFinite(Date.parse(syncedAt))
      ? syncedLabel(syncedAt)
      : null;
  const nextDay = nextDayName(today);
  // "Tomorrow's follow-ups", or "Monday's" from a Friday.
  const nextDayCards =
    nextDay[0].toUpperCase() +
    nextDay.slice(1) +
    (nextCards.length === 1 ? "'s follow-up" : "'s follow-ups");

  return (
    <div className="crm-view crm-today">
      <header className="crm-today-heading">
        <div>
          <h1>
            Today
            <span className="crm-period" aria-hidden>
              .
            </span>
          </h1>
          <p className="crm-today-date">{headingDate()}</p>
        </div>
        {synced && (
          <p className="crm-synced">
            <span
              className="crm-sync-dot"
              data-fresh={
                synced.fresh && !overview.data?.sync?.note ? "" : undefined
              }
              aria-hidden
            />
            {synced.text}
          </p>
        )}
      </header>
      <SyncNote health={overview.data?.sync} />
      {/* Once for every list, which share the one request. */}
      <ResourceError message={overview.error} />
      <div className="crm-today-layout">
        <div className="crm-today-main">
          <nav className="crm-queues" aria-label="Your next actions">
            <div className="crm-queue-tabs">
              {QUEUES.map(({ id, name, bucket }) => {
                const n = count(bucket);
                const selected = queue === id;
                return (
                  <button
                    key={id}
                    type="button"
                    className="crm-queue"
                    aria-pressed={selected}
                    onClick={() => setQueue(id)}
                  >
                    {name}
                    {n !== undefined && (
                      <>
                        {" "}
                        <span
                          className={
                            bucket === "follow_up" && n > 0 && !selected
                              ? "crm-queue-count is-due"
                              : "crm-queue-count"
                          }
                        >
                          {n}
                        </span>
                      </>
                    )}
                  </button>
                );
              })}
            </div>
          </nav>
          <QueueList
            label="Replies"
            hidden={queue !== "replies"}
            empty="You're caught up on replies."
            page={pages.your_move}
            rows={pageRows("replies", pages.your_move)}
            card={(row) => card("replies", row)}
          />
          <QueueList
            label="Follow-ups due today"
            hidden={queue !== "due"}
            empty="No follow-ups due today."
            page={pages.follow_up}
            rows={pageRows("due", pages.follow_up)}
            card={(row) => card("due", row)}
          />
          <div className="crm-upcoming" hidden={queue !== "upcoming"}>
            <ResourceError message={upcoming.ownError} />
            {firstUpcoming && (
              <>
                <p className="crm-next-day">{nextDayCards}</p>
                <section
                  className="crm-queue-list"
                  aria-label="Upcoming follow-ups"
                >
                  {nextCards.map((row) => card("upcoming", row))}
                  {!nextCards.length && (
                    <QueueEmpty
                      page={upcoming}
                      empty={`No follow-ups scheduled for ${nextDay}.`}
                    />
                  )}
                </section>
              </>
            )}
            <ScheduledNext page={upcoming} rows={scheduled} />
          </div>
        </div>
        <aside className="crm-today-side" aria-label="Other work">
          <SideGroup
            name="review"
            label="Review suggestions"
            count={reviewCount}
            description="Updates and questions that need your judgment."
          >
            <ResourceError message={pages.needs_review.ownError} />
            {pageRows("review", pages.needs_review).map((row) =>
              card("review", row),
            )}
            {!pages.needs_review.data && !pages.needs_review.error && (
              <p className="crm-side-empty">Loading…</p>
            )}
            <Paging page={pages.needs_review} />
            <ReviewList />
          </SideGroup>
          <SideGroup
            name="start"
            label="Start a conversation"
            count={count("not_contacted")}
            description="People you haven't contacted yet."
          >
            <StartList page={pages.not_contacted} />
          </SideGroup>
          <p className="crm-side-foot">
            Nothing is sent without you.
            <br />
            Write a reply or start with your own notes.
          </p>
        </aside>
      </div>
    </div>
  );
}

/** One bucket: the overview's first page, or a page of its own when paging,
 * or when the server answered without buckets (one from before the
 * one-request Today, e.g. mid-deploy). */
function useBucket(
  bucket: Bucket,
  overview: { data?: Overview; error?: string },
) {
  const [offset, setOffset] = useState(0),
    [shown, setShown] = useState(10);
  const first = overview.data?.buckets?.[bucket];
  const alone = offset > 0 || (overview.data !== undefined && !first);
  const own = useCrmResource<TodayPage>(
    alone ? `today?bucket=${bucket}&offset=${offset}&later=false` : null,
  );
  return {
    data: alone ? own.data : first,
    /** Nothing to show and why; the overview's own error shows once, above. */
    error: alone ? own.error : overview.error,
    /** This bucket's own request failed. */
    ownError: alone ? own.error : undefined,
    offset,
    shown,
    showMore: () => setShown(50),
    goTo: (next: number) => {
      setOffset(next);
      setShown(50);
    },
  };
}
type BucketPage = ReturnType<typeof useBucket>;

/** Replies or Due today: its cards, ten at a time, or its empty line. */
function QueueList({
  label,
  hidden,
  empty,
  page,
  rows,
  card,
}: {
  label: string;
  /** Another queue is open: mounted all the same, so its cards keep state. */
  hidden: boolean;
  empty: string;
  page: BucketPage;
  rows: TodayRow[];
  card: (row: TodayRow) => ReactNode;
}) {
  return (
    <section className="crm-queue-list" aria-label={label} hidden={hidden}>
      <ResourceError message={page.ownError} />
      {rows.map(card)}
      {!rows.length && <QueueEmpty page={page} empty={empty} />}
      <Paging page={page} />
    </section>
  );
}

/** An empty queue's line, or Loading… until the queue has loaded. */
function QueueEmpty({ page, empty }: { page: BucketPage; empty: string }) {
  if (page.data) return <p className="crm-queue-empty">{empty}</p>;
  return page.error ? null : <p className="crm-queue-empty">Loading…</p>;
}

/** Today's paging: ten shown, then the rest of the page, then the next. */
function Paging({ page }: { page: BucketPage }) {
  const data = page.data;
  if (!data) return null;
  const more = data.items.length > page.shown;
  const next =
    typeof data.nextOffset === "number" && page.shown >= data.items.length;
  if (!more && !next && page.offset === 0) return null;
  return (
    <footer className="crm-pagination">
      {more && (
        <button
          type="button"
          className="crm-page-link"
          onClick={page.showMore}
        >
          Show more
        </button>
      )}
      {next && (
        <button
          type="button"
          className="crm-page-link"
          onClick={() => page.goTo(data.nextOffset!)}
        >
          Next page
        </button>
      )}
      {page.offset > 0 && (
        <button
          type="button"
          className="crm-page-link"
          onClick={() => page.goTo(0)}
        >
          First page
        </button>
      )}
    </footer>
  );
}

/** Upcoming's lines after the cards: the next 14 days, five at first, and
 * the dates after that on request. */
function ScheduledNext({
  page,
  rows,
}: {
  page: BucketPage;
  rows: TodayRow[];
}) {
  const [more, setMore] = useState(false),
    [later, setLater] = useState(false),
    [laterOffset, setLaterOffset] = useState(0);
  const laterPage = useCrmResource<TodayPage>(
    later
      ? `today?bucket=coming_up&offset=${laterOffset}&later=true`
      : null,
  );
  const data = page.data;
  const first = page.offset === 0;
  // The rows the "more" button would reveal: the rest of this page. The
  // server's next page follows once they show.
  const rest = Math.max(0, rows.length - SCHEDULED_SHOWN);
  const all = more || !first || rest === 0;
  const laterCount = data?.laterCount ?? 0;
  // Nothing scheduled, or the first page still loading. A later page stays
  // put while it loads, so what was open stays open.
  if (first && (!data || (!rows.length && !laterCount && !later)))
    return null;
  const laterData = laterPage.data;
  return (
    <>
      <h2 className="crm-scheduled-heading">Scheduled next</h2>
      <div className="crm-scheduled">
        {!data && !page.error && (
          <p className="crm-scheduled-note">Loading…</p>
        )}
        {(all ? rows : rows.slice(0, SCHEDULED_SHOWN)).map((row) => (
          <ScheduledRow key={row.id} row={row} />
        ))}
        {first &&
          (more ? (
            <button
              type="button"
              className="crm-scheduled-more"
              aria-expanded
              onClick={() => setMore(false)}
            >
              Show fewer
            </button>
          ) : (
            rest > 0 && (
              <button
                type="button"
                className="crm-scheduled-more"
                aria-expanded={false}
                onClick={() => setMore(true)}
              >
                {`${rest} more in the next 14 days`}
              </button>
            )
          ))}
        {all && typeof data?.nextOffset === "number" && (
          <button
            type="button"
            className="crm-scheduled-more"
            onClick={() => page.goTo(data.nextOffset!)}
          >
            Next page
          </button>
        )}
        {!first && (
          <button
            type="button"
            className="crm-scheduled-more"
            onClick={() => page.goTo(0)}
          >
            First page
          </button>
        )}
        {(laterCount > 0 || later) && (
          <button
            type="button"
            className="crm-scheduled-more"
            aria-expanded={later}
            onClick={() => {
              setLater(!later);
              setLaterOffset(0);
            }}
          >
            {later ? "Hide later dates" : `Later scheduled · ${laterCount}`}
          </button>
        )}
        {later && (
          <>
            <ResourceError message={laterPage.error} />
            {!laterData && !laterPage.error && (
              <p className="crm-scheduled-note">Loading…</p>
            )}
            {laterData?.items.map((row) => (
              <ScheduledRow key={`later-${row.id}`} row={row} />
            ))}
            {typeof laterData?.nextOffset === "number" && (
              <button
                type="button"
                className="crm-scheduled-more"
                aria-label="Next page of later dates"
                onClick={() => setLaterOffset(laterData!.nextOffset!)}
              >
                Next page
              </button>
            )}
            {laterOffset > 0 && (
              <button
                type="button"
                className="crm-scheduled-more"
                aria-label="First page of later dates"
                onClick={() => setLaterOffset(0)}
              >
                First page
              </button>
            )}
          </>
        )}
      </div>
    </>
  );
}

/** One line of Scheduled next: the day, who, and what. The whole row opens
 * the lead person; the names stay buttons, for keyboards. */
function ScheduledRow({ row }: { row: TodayRow }) {
  if (row.kind === "upcoming_meeting") return <MeetingLine row={row} />;
  return <ConversationLine row={row} />;
}

/** A meeting ahead, once, for every conversation waiting on it: when, what,
 * who's in it and how many conversations wait. The whole line opens its
 * first person. */
function MeetingLine({ row }: { row: TodayRow }) {
  const crm = useCrm();
  const lead = row.people?.[0];
  const { shown, more } = meetingPeople(row.people);
  const waits = waitingLine(row.conversations_waiting);
  return (
    <div
      className="crm-scheduled-row crm-scheduled-meeting"
      data-opens={lead ? "" : undefined}
      onClick={
        lead ? () => crm.open({ kind: "people", id: lead.id }) : undefined
      }
    >
      <span className="crm-scheduled-date">
        {row.due_on ? dayLabel(row.due_on) : null}
        {row.meeting && <small>{meetingTime(row.meeting.starts_at)}</small>}
      </span>
      <div className="crm-scheduled-main">
        <span className="crm-scheduled-title">{row.title}</span>
        <span className="crm-scheduled-what">
          {shown.length > 0 && (
            <>
              With{" "}
              {shown.map((person, index) => (
                <Fragment key={person.id}>
                  {index > 0 && ", "}
                  <RecordLink kind="people" id={person.id}>
                    {displayPersonName(person.name)}
                  </RecordLink>
                </Fragment>
              ))}
              {more > 0 && ` +${more}`}
              {waits && " · "}
            </>
          )}
          {waits}
        </span>
      </div>
      <span className="crm-chip crm-chip-meeting">
        <CalendarDays size={12} aria-hidden />
        Meeting
      </span>
    </div>
  );
}

function ConversationLine({ row }: { row: TodayRow }) {
  const crm = useCrm();
  const lead = row.people?.[0];
  const line = scheduledLine(row);
  return (
    <div
      className="crm-scheduled-row"
      data-opens={lead ? "" : undefined}
      onClick={
        lead ? () => crm.open({ kind: "people", id: lead.id }) : undefined
      }
    >
      <span className="crm-scheduled-date">
        {row.due_on ? dayLabel(row.due_on) : null}
      </span>
      <div className="crm-scheduled-main">
        {!!row.people?.length && (
          <span className="crm-scheduled-who">
            {row.people.map((person, index) => (
              <Fragment key={person.id}>
                {index > 0 && ", "}
                <RecordLink kind="people" id={person.id}>
                  {displayPersonName(person.name)}
                </RecordLink>
              </Fragment>
            ))}
          </span>
        )}
        <span className="crm-scheduled-what">{line.text}</span>
      </div>
      {line.meeting && (
        <span className="crm-chip crm-chip-meeting">
          <CalendarDays size={12} aria-hidden />
          Meeting
        </span>
      )}
    </div>
  );
}

/** A folded group at the side. Whether it is open is remembered. What it
 * holds loads at the first open, and then stays, hidden while folded, so a
 * reply begun in it keeps its box. */
function SideGroup({
  name,
  label,
  count,
  description,
  children,
}: {
  name: string;
  label: string;
  count?: number;
  description: string;
  children: ReactNode;
}) {
  const key = `amaru-motion-crm-side:${name}`;
  const [open, setOpen] = useState(() => {
    try {
      return window.localStorage.getItem(key) === "open";
    } catch {
      return false;
    }
  });
  const [opened, setOpened] = useState(open);
  return (
    <details
      className="crm-side-group"
      open={open}
      onToggle={(event) => {
        const now = event.currentTarget.open;
        setOpen(now);
        if (now) setOpened(true);
        try {
          window.localStorage.setItem(key, now ? "open" : "closed");
        } catch {
          // Storage blocked: it stays as it is for this visit.
        }
      }}
    >
      <summary>
        <ChevronRight size={14} aria-hidden />
        <span className="crm-side-name">{label}</span>
        {count !== undefined && <span className="crm-side-count">{count}</span>}
      </summary>
      <p className="crm-side-description">{description}</p>
      {opened && (
        <div className="crm-side-body" hidden={!open}>
          {children}
        </div>
      )}
    </details>
  );
}

/** People and organisations not contacted yet, ten at first. */
function StartList({ page }: { page: BucketPage }) {
  const rows = page.data?.items.slice(0, page.shown) ?? [];
  return (
    <>
      <ResourceError message={page.ownError} />
      {rows.length > 0 ? (
        <div className="crm-side-list">
          {rows.map((row) => (
            <StartRow key={row.id} row={row} />
          ))}
        </div>
      ) : page.data ? (
        <p className="crm-side-empty">
          Add people or import your tracker to start here.
        </p>
      ) : (
        !page.error && <p className="crm-side-empty">Loading…</p>
      )}
      <Paging page={page} />
    </>
  );
}

/** Someone to start with: their priority, their name, and their draft. The
 * whole row opens the record; the name stays a button, for keyboards. */
function StartRow({ row }: { row: TodayRow }) {
  const crm = useCrm();
  const kind = row.kind === "company" ? "companies" : "people";
  const priority = row.priority ? priorityLabel(row.priority) : undefined;
  const draftId = row.kind === "person" ? row.draft_ids?.[0] : undefined;
  return (
    <div
      className="crm-side-row"
      onClick={() => crm.open({ kind, id: row.id })}
    >
      {priority && (
        <span
          className={
            row.priority === "top10" ? "crm-chip crm-chip-top10" : "crm-chip"
          }
        >
          {priority}
        </span>
      )}
      <span className="crm-side-row-name">
        <RecordLink kind={kind} id={row.id}>
          {/* A person stored "Last, First" reads First Last; a company's name is its own. */}
          {row.kind === "person" ? displayPersonName(row.title) : row.title}
        </RecordLink>
      </span>
      {draftId && (
        <button
          type="button"
          className="crm-chip"
          title="Opens your draft in Email"
          onClick={(event) => {
            event.stopPropagation();
            crm.close();
            openCrmEmail({ draftId });
          }}
        >
          Draft ready
        </button>
      )}
    </div>
  );
}
