// What one CRM sync run did, step by step, and what Today and Settings say
// about it. Pure, for the server and the screens alike: the sync engine builds
// the report, Today and Settings read it, and the five-minute job logs it.
import { GMAIL_QUOTA_CODE } from "@/lib/gmail-quota";
import { addDays, dayInNewYork } from "./dates";

/** A sync run's steps, in the order they run. */
export const SYNC_STEPS = [
  "gmail",
  "calendar",
  "drafts",
  "sorting",
  "summaries",
] as const;
export type SyncStep = (typeof SYNC_STEPS)[number];
/** Chores a run does besides its steps (reading for introductions comes after
 * sorting; the rest before the steps, on what is already saved). Each fails
 * alone: the run goes on without it, and tries again next time. Today and
 * Settings don't show them; the run's log line does. */
export const SYNC_CHORES = [
  "pitch_release",
  "pitch_recheck",
  "intro_lookback",
  "intro_reads",
] as const;
export type SyncChore = (typeof SYNC_CHORES)[number];

/** How one step went in one run. */
export interface RunStep {
  status: "ok" | "failed" | "waiting";
  /** Why it failed or waits: Google's or OpenAI's status (403, 500…), or
   * reconnect_google, GMAIL_QUOTA_EXCEEDED, budget, ai_off, ai_setup, or gmail
   * (a step that needs Gmail while Gmail is down). */
  code?: string;
  /** Waiting until then: the retry time Gmail named. */
  until?: string;
}
/** A step as the last report keeps it: its latest outcome, how long it has
 * been in trouble, and when it last worked. */
export interface StepOutcome extends RunStep {
  /** Failing or waiting without a break since then. */
  since?: string;
  /** The end of the last run in which it worked. */
  ok_at?: string;
}
export interface SyncCounts {
  /** New Gmail and Calendar items found. */
  queued: number;
  /** Items filed into the CRM. */
  filed: number;
  /** Conversations sorted, or kept as they were. */
  sorted: number;
  /** Conversations the AI couldn't sort this run. */
  sort_errors: number;
  /** Emails or events that couldn't be filed this run (they retry). */
  source_errors: number;
  /** Blocked senders' new emails moved to Gmail's Spam this run (D36).
   * Left out when none. */
  spam_moved?: number;
  /** Those Gmail refused to move, after the tries a queued email gets: they
   * stay in the Inbox. Left out when none. */
  spam_move_errors?: number;
}
/** One run's own outcome, before it is laid over the last report. */
export interface RunOutcome {
  started_at: string;
  finished_at: string;
  /** The run used all its time with work left over: normal during an import. */
  out_of_time: boolean;
  steps: Partial<Record<SyncStep, RunStep>>;
  counts: SyncCounts;
  /** A failure outside the steps: the database, or a lost lease. */
  fatal?: string;
  /** Each chore that failed this run, by its code. */
  chores?: Partial<Record<SyncChore, string>>;
}
/** The last run, with each step's history carried over. Saved as
 * crm_sync_state.last_run_report. */
export interface SyncRunReport {
  started_at: string;
  finished_at: string;
  out_of_time: boolean;
  steps: Partial<Record<SyncStep, StepOutcome>>;
  counts: SyncCounts;
  fatal?: string;
  fatal_since?: string;
}

/** This run over the last report. A step this run didn't reach (out of time,
 * or waiting on a step before it) keeps what the last report said. */
export function nextReport(
  previous: SyncRunReport | null | undefined,
  run: RunOutcome,
): SyncRunReport {
  const steps: Partial<Record<SyncStep, StepOutcome>> = {
    ...(previous?.steps ?? {}),
  };
  for (const step of SYNC_STEPS) {
    const now = run.steps[step];
    if (!now) continue;
    const before = previous?.steps?.[step];
    // The same kind of trouble as before (failing, or waiting) keeps its
    // start; a new kind, or anything after a sign-out, starts its own.
    const same =
      before &&
      before.status === now.status &&
      (before.code === "reconnect_google") === (now.code === "reconnect_google");
    steps[step] =
      now.status === "ok"
        ? { status: "ok", ok_at: run.finished_at }
        : {
            ...now,
            since: same ? (before.since ?? run.finished_at) : run.finished_at,
            ...(before?.ok_at ? { ok_at: before.ok_at } : {}),
          };
  }
  return {
    started_at: run.started_at,
    finished_at: run.finished_at,
    out_of_time: run.out_of_time,
    steps,
    counts: run.counts,
    ...(run.fatal
      ? {
          fatal: run.fatal,
          fatal_since: previous?.fatal
            ? (previous.fatal_since ?? run.finished_at)
            : run.finished_at,
        }
      : {}),
  };
}

/** Whether a run went wrong: a step or a chore failed, or the run broke off.
 * Waiting (for Gmail's pause, or tomorrow's AI budget) isn't failing. */
export function runFailed(run: RunOutcome): boolean {
  return (
    !!run.fatal ||
    SYNC_STEPS.some((step) => run.steps[step]?.status === "failed") ||
    SYNC_CHORES.some((chore) => run.chores?.[chore] !== undefined)
  );
}
/** A run for the log: codes and counts only, never a name or an address. */
export function runLogFields(run: RunOutcome) {
  return {
    steps: Object.fromEntries(
      SYNC_STEPS.flatMap((step) => {
        const s = run.steps[step];
        return s
          ? [[step, s.status === "ok" ? "ok" : `${s.status}:${s.code ?? "?"}`]]
          : [];
      }),
    ),
    ...(SYNC_CHORES.some((chore) => run.chores?.[chore] !== undefined)
      ? {
          chores: Object.fromEntries(
            SYNC_CHORES.flatMap((chore) =>
              run.chores?.[chore] !== undefined
                ? [[chore, `failed:${run.chores[chore]}`]]
                : [],
            ),
          ),
        }
      : {}),
    ...run.counts,
    out_of_time: run.out_of_time,
    ...(run.fatal ? { fatal: run.fatal } : {}),
    ms: Date.parse(run.finished_at) - Date.parse(run.started_at),
  };
}

/** What Today and Settings know about sync. */
export interface SyncHealthInput {
  sync_enabled: boolean;
  test_drive_done: boolean;
  ai_enabled: boolean;
  report: SyncRunReport | null;
  /** When the last run started. */
  last_run_at: string | null;
  gmail_last_sync_at: string | null;
  calendar_last_sync_at: string | null;
  drafts_refreshed_at: string | null;
  /** Gmail's retry time, while Gmail has asked Motion to wait. */
  gmail_retry_after: string | null;
}
export interface SyncHealth {
  /** One plain sentence for Today while sync needs attention; null when it's fine. */
  note: string | null;
  /** The note's button. */
  action: "reconnect_google" | "open_settings" | null;
}
/** The health input from the CRM's settings and its crm_sync_state row, as
 * the database returns them (timestamps as Date or text). */
export function syncHealthInput(
  config: {
    sync_enabled: boolean;
    ai_enabled: boolean;
    test_drive_done_at: string | Date | null;
  } | null,
  state: Record<string, unknown> | null | undefined,
): SyncHealthInput {
  const iso = (value: unknown) =>
    value instanceof Date
      ? value.toISOString()
      : typeof value === "string" && value
        ? new Date(value).toISOString()
        : null;
  return {
    sync_enabled: !!config?.sync_enabled,
    test_drive_done: !!config?.test_drive_done_at,
    ai_enabled: !!config?.ai_enabled,
    report: (state?.last_run_report as SyncRunReport | null) ?? null,
    last_run_at: iso(state?.last_run_at),
    gmail_last_sync_at: iso(state?.gmail_last_sync_at),
    calendar_last_sync_at: iso(state?.calendar_last_sync_at),
    drafts_refreshed_at: iso(state?.drafts_refreshed_at),
    gmail_retry_after: iso(state?.gmail_retry_after),
  };
}
/** One bad run isn't news: a step says so on Today once it has failed this long. */
export const STEP_GRACE_MS = 15 * 60_000;
/** The AI's failures wait longer: OpenAI's hiccups pass, and the cards wait as they are. */
export const SORTING_GRACE_MS = 30 * 60_000;
/** Runs come every five minutes: this long without one finishing means they've stopped. */
export const STALE_MS = 20 * 60_000;
/** Gmail's short pauses pass by themselves; a longer one is worth saying. */
export const GMAIL_WAIT_NOTE_MS = 5 * 60_000;

/** Today's note about sync, the most important trouble first. */
export function syncHealth(
  input: SyncHealthInput,
  now: Date = new Date(),
): SyncHealth {
  if (!input.sync_enabled)
    return input.test_drive_done
      ? {
          note: "CRM sync is off, so new email and meetings aren't reaching Today.",
          action: "open_settings",
        }
      : { note: null, action: null };
  const report = input.report,
    steps = report?.steps ?? {};
  const { gmail, calendar, sorting } = steps;
  const troubleFor = (s?: StepOutcome) =>
    s && s.status !== "ok" && s.since
      ? now.getTime() - Date.parse(s.since)
      : 0;
  // Google's own answer: no grace, nothing else can work until it's fixed.
  if (
    [gmail, calendar].some(
      (s) => s && s.status !== "ok" && s.code === "reconnect_google",
    )
  )
    return {
      note: "Google signed Motion out, so new email and meetings aren't reaching the CRM. Reconnect Google, and sync picks up again within five minutes.",
      action: "reconnect_google",
    };
  if (gmail?.status === "failed" && troubleFor(gmail) >= STEP_GRACE_MS)
    return {
      note: `${stopped("Email hasn't", "Email isn't", input.gmail_last_sync_at ?? gmail.ok_at, now)}: ${why(gmail.code, "Google")}. Motion keeps trying.`,
      action: "open_settings",
    };
  if (gmail?.status === "waiting") {
    const until = Math.max(
      Date.parse(gmail.until ?? "") || 0,
      Date.parse(input.gmail_retry_after ?? "") || 0,
    );
    if (until - now.getTime() >= GMAIL_WAIT_NOTE_MS)
      return {
        note: `Gmail asked Motion to slow down, so new email will come in after ${clockLabel(new Date(until))}.`,
        action: null,
      };
  }
  if (calendar?.status === "failed" && troubleFor(calendar) >= STEP_GRACE_MS)
    return {
      note: `${stopped("Meetings haven't", "Meetings aren't", input.calendar_last_sync_at ?? calendar.ok_at, now)}: ${why(calendar.code, "Google")}. ${gmail?.status === "ok" ? "Email is still coming in." : "Motion keeps trying."}`,
      action: "open_settings",
    };
  if (input.ai_enabled && sorting?.status === "waiting") {
    if (sorting.code === "budget")
      return {
        note: "Today's AI budget is used up, so new email waits in Review suggestions until tomorrow.",
        action: "open_settings",
      };
    if (sorting.code === "ai_setup")
      return {
        note: "The AI isn't set up, so new email waits in Review suggestions.",
        action: "open_settings",
      };
  }
  if (
    input.ai_enabled &&
    sorting?.status === "failed" &&
    troubleFor(sorting) >= SORTING_GRACE_MS
  )
    return {
      note: `${sorting.ok_at ? `The AI hasn't sorted new email since ${sinceLabel(sorting.ok_at, now)}` : "The AI isn't sorting new email"}: ${why(sorting.code, "OpenAI")}. Motion keeps trying.`,
      action: "open_settings",
    };
  if (
    report?.fatal &&
    report.fatal_since &&
    now.getTime() - Date.parse(report.fatal_since) >= STEP_GRACE_MS
  )
    return {
      note: `Sync keeps stopping with an error (${report.fatal}). Motion keeps trying.`,
      action: "open_settings",
    };
  const started = Date.parse(input.last_run_at ?? "") || 0;
  const finished = report ? Date.parse(report.finished_at) || 0 : started;
  if (finished && now.getTime() - finished >= STALE_MS)
    return {
      note:
        report && now.getTime() - started < STALE_MS
          ? "Sync keeps stopping before it finishes, so Today may be missing new email."
          : `Sync hasn't run since ${sinceLabel(new Date(finished).toISOString(), now)}, so Today may be missing new email.`,
      action: "open_settings",
    };
  return { note: null, action: null };
}

/** One line per step for Settings: what it last did, in plain words. */
export interface StepLine {
  step: SyncStep;
  label: string;
  text: string;
  trouble: boolean;
}
const LABELS: Record<SyncStep, string> = {
  gmail: "Email",
  calendar: "Meetings",
  drafts: "Gmail drafts",
  sorting: "AI sorting",
  summaries: "Summaries",
};
export function syncStepLines(
  input: SyncHealthInput,
  now: Date = new Date(),
): StepLine[] {
  const steps = input.report?.steps ?? {};
  const line = (step: SyncStep, text: string, trouble = false): StepLine => ({
    step,
    label: LABELS[step],
    text,
    trouble,
  });
  const troubleText = (s: StepOutcome, who: "Google" | "OpenAI") =>
    s.code === "reconnect_google"
      ? "Google needs to be reconnected"
      : s.status === "waiting"
        ? s.code === "gmail"
          ? "Waiting for Gmail"
          : s.code === GMAIL_QUOTA_CODE || s.code === "429"
            ? `${who} asked Motion to slow down${s.until ? ` until ${clockLabel(new Date(s.until))}` : ""}`
            : s.code === "budget"
              ? "Paused until tomorrow: today's AI budget is used up"
              : s.code === "ai_setup"
                ? "Paused: the AI isn't set up"
                : `Waiting (${s.code ?? "?"})`
        : `Not working since ${sinceLabel(s.since, now)}: ${why(s.code, who)}`;
  const source = (
    step: "gmail" | "calendar" | "drafts",
    at: string | null,
    done: string,
  ) => {
    const s = steps[step];
    if (s && s.status !== "ok") return line(step, troubleText(s, "Google"), true);
    const when = at ?? s?.ok_at;
    return line(step, when ? `${done} ${agoLabel(when, now)}` : "Not yet");
  };
  const lines = [
    source("gmail", input.gmail_last_sync_at, "Synced"),
    source("calendar", input.calendar_last_sync_at, "Synced"),
    source("drafts", input.drafts_refreshed_at, "Checked"),
  ];
  if (!input.ai_enabled) lines.push(line("sorting", "Off"));
  else {
    const s = steps.sorting;
    lines.push(
      s && s.status !== "ok"
        ? line("sorting", troubleText(s, "OpenAI"), true)
        : line(
            "sorting",
            !s
              ? "Not yet"
              : input.report?.counts.sorted
                ? `Sorted ${input.report.counts.sorted} in the last run`
                : "Up to date",
          ),
    );
    const summaries = steps.summaries;
    if (summaries && summaries.status !== "ok")
      lines.push(line("summaries", troubleText(summaries, "OpenAI"), true));
  }
  return lines;
}

/** "Email hasn't synced since 2:10 PM", or "Email isn't syncing" when it never has. */
function stopped(
  since: string,
  never: string,
  at: string | null | undefined,
  now: Date,
): string {
  return at
    ? `${since} synced since ${sinceLabel(at, now)}`
    : `${never} syncing`;
}
/** Why a step failed, in words: Google's or OpenAI's status, or the CRM's own code. */
function why(code: string | undefined, who: "Google" | "OpenAI"): string {
  const status = Number(code);
  if (code === "403") return `${who} refused access`;
  if (code === "429" || code === GMAIL_QUOTA_CODE)
    return `${who} asked Motion to slow down`;
  if (status >= 500 && status < 600) return `${who} had a problem on its end`;
  if (code === "deadline") return "it ran out of time";
  if (code === "AI_OUTPUT_LIMIT") return "the AI's answers came back cut off";
  return code ? `it hit an error (${code})` : "it hit an error";
}
const CLOCK = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York",
  hour: "numeric",
  minute: "2-digit",
});
const WEEKDAY = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York",
  weekday: "short",
});
const MONTH_DAY = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York",
  month: "short",
  day: "numeric",
});
/** "3:42 PM", New York time. */
export function clockLabel(at: Date): string {
  return CLOCK.format(at);
}
/** When something last happened: "2:10 PM" today, "yesterday 2:10 PM",
 * "Tue 2:10 PM" this week, "Oct 20" before that. */
export function sinceLabel(at: string | null | undefined, now: Date): string {
  const date = at ? new Date(at) : null;
  if (!date || Number.isNaN(date.getTime())) return "a while ago";
  const day = dayInNewYork(date),
    today = dayInNewYork(now);
  if (day === today) return clockLabel(date);
  if (day === addDays(today, -1)) return `yesterday ${clockLabel(date)}`;
  if (day > addDays(today, -7))
    return `${WEEKDAY.format(date)} ${clockLabel(date)}`;
  return MONTH_DAY.format(date);
}
/** How long ago: "just now", "3 min ago", "2 hr ago", "on Oct 20". */
export function agoLabel(at: string, now: Date): string {
  const minutes = (now.getTime() - Date.parse(at)) / 60_000;
  if (!Number.isFinite(minutes)) return "";
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${Math.floor(minutes)} min ago`;
  if (minutes < 24 * 60) return `${Math.floor(minutes / 60)} hr ago`;
  return `on ${MONTH_DAY.format(new Date(at))}`;
}
