import { describe, expect, it } from "vitest";
import {
  nextReport,
  runFailed,
  runLogFields,
  syncHealth,
  syncHealthInput,
  syncStepLines,
  type RunOutcome,
  type SyncHealthInput,
  type SyncRunReport,
} from "../sync-health";

// Monday Oct 26 2026, 3:00 PM in New York.
const NOW = new Date("2026-10-26T19:00:00Z");
const ago = (minutes: number) =>
  new Date(NOW.getTime() - minutes * 60_000).toISOString();
const counts = {
  queued: 0,
  filed: 0,
  sorted: 0,
  sort_errors: 0,
  source_errors: 0,
};
const run = (patch: Partial<RunOutcome> = {}): RunOutcome => ({
  started_at: ago(1),
  finished_at: ago(0),
  out_of_time: false,
  steps: {},
  counts,
  ...patch,
});
const report = (
  steps: SyncRunReport["steps"],
  patch: Partial<SyncRunReport> = {},
): SyncRunReport => ({
  started_at: ago(2),
  finished_at: ago(1),
  out_of_time: false,
  steps,
  counts,
  ...patch,
});
const input = (patch: Partial<SyncHealthInput> = {}): SyncHealthInput => ({
  sync_enabled: true,
  test_drive_done: true,
  ai_enabled: true,
  report: report({
    gmail: { status: "ok", ok_at: ago(1) },
    calendar: { status: "ok", ok_at: ago(1) },
  }),
  last_run_at: ago(2),
  gmail_last_sync_at: ago(1),
  calendar_last_sync_at: ago(1),
  drafts_refreshed_at: ago(20),
  gmail_retry_after: null,
  ...patch,
});

describe("a sync run's report", () => {
  it("marks when each step last worked, and keeps a step this run didn't reach", () => {
    const first = nextReport(null, run({
      finished_at: ago(10),
      steps: { gmail: { status: "ok" }, calendar: { status: "ok" } },
    }));
    expect(first.steps.gmail).toEqual({ status: "ok", ok_at: ago(10) });
    // The next run ran out of time before Calendar.
    const second = nextReport(first, run({ steps: { gmail: { status: "ok" } } }));
    expect(second.steps.gmail).toEqual({ status: "ok", ok_at: ago(0) });
    expect(second.steps.calendar).toEqual({ status: "ok", ok_at: ago(10) });
  });

  it("counts a step's trouble from its first bad run, and forgets it once it works", () => {
    const fine = nextReport(null, run({
      finished_at: ago(30),
      steps: { calendar: { status: "ok" } },
    }));
    const bad = nextReport(fine, run({
      finished_at: ago(20),
      steps: { calendar: { status: "failed", code: "403" } },
    }));
    const worse = nextReport(bad, run({
      finished_at: ago(10),
      steps: { calendar: { status: "failed", code: "500" } },
    }));
    expect(worse.steps.calendar).toEqual({
      status: "failed",
      code: "500",
      since: ago(20),
      ok_at: ago(30),
    });
    const better = nextReport(worse, run({ steps: { calendar: { status: "ok" } } }));
    expect(better.steps.calendar).toEqual({ status: "ok", ok_at: ago(0) });
  });

  it("gives a new kind of trouble its own grace: after a sign-out, or a wait turning into a failure", () => {
    const signedOut = nextReport(null, run({
      finished_at: ago(3 * 24 * 60),
      steps: { gmail: { status: "failed", code: "reconnect_google" } },
    }));
    const blip = nextReport(signedOut, run({
      steps: { gmail: { status: "failed", code: "500" } },
    }));
    expect(blip.steps.gmail).toMatchObject({ code: "500", since: ago(0) });
    expect(syncHealth(input({ report: blip }), NOW).note).toBeNull();
    const paused = nextReport(null, run({
      finished_at: ago(120),
      steps: { gmail: { status: "waiting", code: "GMAIL_QUOTA_EXCEEDED" } },
    }));
    const failing = nextReport(paused, run({
      steps: { gmail: { status: "failed", code: "500" } },
    }));
    expect(failing.steps.gmail?.since).toBe(ago(0));
  });

  it("keeps when a run-wide failure started, and drops it once a run finishes cleanly", () => {
    const one = nextReport(null, run({ finished_at: ago(20), fatal: "57P01" }));
    const two = nextReport(one, run({ fatal: "57P01" }));
    expect(two).toMatchObject({ fatal: "57P01", fatal_since: ago(20) });
    expect(nextReport(two, run()).fatal).toBeUndefined();
  });

  it("calls a run failed only when a step failed or it broke off, not when it waits", () => {
    expect(runFailed(run({ steps: { gmail: { status: "waiting", code: "GMAIL_QUOTA_EXCEEDED" } } }))).toBe(false);
    expect(runFailed(run({ steps: { calendar: { status: "failed", code: "403" } } }))).toBe(true);
    expect(runFailed(run({ fatal: "57P01" }))).toBe(true);
  });

  it("calls a run failed when a chore before its steps failed, and logs the chore's code", () => {
    const troubled = run({
      steps: { gmail: { status: "ok" } },
      chores: { pitch_release: "57014" },
    });
    expect(runFailed(troubled)).toBe(true);
    expect(runLogFields(troubled)).toEqual({
      steps: { gmail: "ok" },
      chores: { pitch_release: "failed:57014" },
      ...counts,
      out_of_time: false,
      ms: 60_000,
    });
    expect(runFailed(run({ chores: {} }))).toBe(false);
    expect(runLogFields(run())).not.toHaveProperty("chores");
  });

  it("logs codes and counts, never what was in the mail", () => {
    expect(
      runLogFields(
        run({
          steps: {
            gmail: { status: "ok" },
            calendar: { status: "failed", code: "403" },
            sorting: { status: "waiting", code: "budget" },
          },
          counts: { ...counts, filed: 3, sorted: 2 },
        }),
      ),
    ).toEqual({
      steps: { gmail: "ok", calendar: "failed:403", sorting: "waiting:budget" },
      ...counts,
      filed: 3,
      sorted: 2,
      out_of_time: false,
      ms: 60_000,
    });
  });
});

describe("Today's note about sync", () => {
  it("says nothing while every step works", () => {
    expect(syncHealth(input(), NOW)).toEqual({ note: null, action: null });
  });

  it("says when sync is off, and stays quiet before it was ever set up", () => {
    expect(syncHealth(input({ sync_enabled: false }), NOW)).toEqual({
      note: "CRM sync is off, so new email and meetings aren't reaching Today.",
      action: "open_settings",
    });
    expect(
      syncHealth(input({ sync_enabled: false, test_drive_done: false }), NOW),
    ).toEqual({ note: null, action: null });
  });

  it("asks for Google to be reconnected at once after a sign-out", () => {
    const signedOut = input({
      report: report({
        gmail: { status: "failed", code: "reconnect_google", since: ago(1) },
        calendar: { status: "failed", code: "reconnect_google", since: ago(1) },
      }),
    });
    expect(syncHealth(signedOut, NOW)).toEqual({
      note: "Google signed Motion out, so new email and meetings aren't reaching the CRM. Reconnect Google, and sync picks up again within five minutes.",
      action: "reconnect_google",
    });
  });

  it("says email stopped syncing once a failure has lasted 15 minutes", () => {
    const failing = (minutes: number) =>
      input({
        gmail_last_sync_at: ago(80),
        report: report({
          gmail: { status: "failed", code: "403", since: ago(minutes), ok_at: ago(80) },
          calendar: { status: "ok", ok_at: ago(1) },
        }),
      });
    expect(syncHealth(failing(10), NOW).note).toBeNull();
    expect(syncHealth(failing(15), NOW)).toEqual({
      note: "Email hasn't synced since 1:40 PM: Google refused access. Motion keeps trying.",
      action: "open_settings",
    });
  });

  it("only says email still comes in when email is syncing", () => {
    expect(
      syncHealth(
        input({
          report: report({
            gmail: { status: "failed", code: "500", since: ago(9) },
            calendar: { status: "failed", code: "403", since: ago(20) },
          }),
        }),
        NOW,
      ).note,
    ).toBe(
      "Meetings haven't synced since 2:59 PM: Google refused access. Motion keeps trying.",
    );
  });

  it("says a step isn't syncing when it never has", () => {
    expect(
      syncHealth(
        input({
          gmail_last_sync_at: null,
          calendar_last_sync_at: null,
          report: report({
            gmail: { status: "ok", ok_at: ago(1) },
            calendar: { status: "failed", code: "403", since: ago(20) },
          }),
        }),
        NOW,
      ).note,
    ).toBe(
      "Meetings aren't syncing: Google refused access. Email is still coming in.",
    );
  });

  it("names a long Gmail pause, and lets a short one pass", () => {
    const waiting = (minutes: number) =>
      input({
        report: report({
          gmail: {
            status: "waiting",
            code: "GMAIL_QUOTA_EXCEEDED",
            since: ago(1),
            until: new Date(NOW.getTime() + minutes * 60_000).toISOString(),
          },
        }),
      });
    expect(syncHealth(waiting(1), NOW).note).toBeNull();
    expect(syncHealth(waiting(42), NOW)).toEqual({
      note: "Gmail asked Motion to slow down, so new email will come in after 3:42 PM.",
      action: null,
    });
  });

  it("says when meetings stopped syncing, and that email still comes in", () => {
    const note = syncHealth(
      input({
        calendar_last_sync_at: "2026-10-23T18:10:00Z",
        report: report({
          gmail: { status: "ok", ok_at: ago(1) },
          calendar: { status: "failed", code: "500", since: ago(60) },
        }),
      }),
      NOW,
    ).note;
    expect(note).toBe(
      "Meetings haven't synced since Fri 2:10 PM: Google had a problem on its end. Email is still coming in.",
    );
  });

  it("says when the AI budget or setup holds sorting, but not when AI is off on purpose", () => {
    const sorting = (code: string, ai_enabled = true) =>
      syncHealth(
        input({
          ai_enabled,
          report: report({
            gmail: { status: "ok", ok_at: ago(1) },
            sorting: { status: "waiting", code, since: ago(1) },
          }),
        }),
        NOW,
      ).note;
    expect(sorting("budget")).toBe(
      "Today's AI budget is used up, so new email waits in Review suggestions until tomorrow.",
    );
    expect(sorting("ai_setup")).toBe(
      "The AI isn't set up, so new email waits in Review suggestions.",
    );
    expect(sorting("budget", false)).toBeNull();
  });

  it("gives the AI half an hour before saying it can't sort", () => {
    const failing = (minutes: number) =>
      syncHealth(
        input({
          report: report({
            gmail: { status: "ok", ok_at: ago(1) },
            sorting: { status: "failed", code: "503", since: ago(minutes), ok_at: ago(minutes + 5) },
          }),
        }),
        NOW,
      ).note;
    expect(failing(20)).toBeNull();
    expect(failing(30)).toBe(
      "The AI hasn't sorted new email since 2:25 PM: OpenAI had a problem on its end. Motion keeps trying.",
    );
  });

  it("says when runs stop finishing, or stop coming at all", () => {
    expect(
      syncHealth(input({ report: report({}, { finished_at: ago(40) }), last_run_at: ago(41) }), NOW).note,
    ).toBe("Sync hasn't run since 2:20 PM, so Today may be missing new email.");
    expect(
      syncHealth(input({ report: report({}, { finished_at: ago(40) }), last_run_at: ago(3) }), NOW).note,
    ).toBe("Sync keeps stopping before it finishes, so Today may be missing new email.");
    // Before the first report: when a run last started.
    expect(syncHealth(input({ report: null, last_run_at: ago(30) }), NOW).note).toBe(
      "Sync hasn't run since 2:30 PM, so Today may be missing new email.",
    );
  });

  it("reads the settings and sync rows as the database returns them", () => {
    expect(
      syncHealthInput(
        { sync_enabled: true, ai_enabled: false, test_drive_done_at: new Date(NOW) },
        { last_run_at: new Date(NOW), gmail_retry_after: null, last_run_report: null },
      ),
    ).toEqual({
      sync_enabled: true,
      test_drive_done: true,
      ai_enabled: false,
      report: null,
      last_run_at: NOW.toISOString(),
      gmail_last_sync_at: null,
      calendar_last_sync_at: null,
      drafts_refreshed_at: null,
      gmail_retry_after: null,
    });
  });
});

describe("Settings' line for each sync step", () => {
  it("says what each step last did, in words", () => {
    const lines = syncStepLines(
      input({
        report: report(
          {
            gmail: { status: "ok", ok_at: ago(1) },
            calendar: { status: "failed", code: "403", since: ago(90) },
            sorting: { status: "waiting", code: "budget", since: ago(5) },
            summaries: { status: "ok", ok_at: ago(1) },
          },
          { counts: { ...counts, sorted: 4 } },
        ),
        gmail_last_sync_at: ago(3),
      }),
      NOW,
    );
    expect(lines.map(({ label, text, trouble }) => [label, text, trouble])).toEqual([
      ["Email", "Synced 3 min ago", false],
      ["Meetings", "Not working since 1:30 PM: Google refused access", true],
      ["Gmail drafts", "Checked 20 min ago", false],
      ["AI sorting", "Paused until tomorrow: today's AI budget is used up", true],
    ]);
  });

  it("says a sign-out needs Google reconnected, and that AI sorting is off", () => {
    const lines = syncStepLines(
      input({
        ai_enabled: false,
        report: report({
          gmail: { status: "failed", code: "reconnect_google", since: ago(1) },
        }),
      }),
      NOW,
    );
    expect(lines[0]).toMatchObject({ label: "Email", text: "Google needs to be reconnected", trouble: true });
    expect(lines.at(-1)).toMatchObject({ label: "AI sorting", text: "Off", trouble: false });
  });
});
