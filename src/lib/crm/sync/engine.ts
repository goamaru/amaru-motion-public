import { automaticSummaries } from "../summaries";
import {
  blockedSenders,
  settings,
  settleSpamMove,
  spamMoveCheck,
} from "../store/settings";
import {
  claimSyncLease,
  releaseSyncLease,
  commitSourcePage,
  CrmLeaseLostError,
} from "../store/sync";
import {
  syncState,
  beginGmailRecovery,
  commitBackfill,
  beginCalendarRecovery,
  commitCalendarPage,
  pendingSourceWork,
  sourceWorkFailed,
  saveSyncReport,
  withSourceLease,
  type SourceWork,
} from "../store/source-state";
import {
  archiveSavedToolkitThreads,
  excludeTrashedMessage,
  ingestGmailThread,
  ingestCalendarEvent,
  markSourceUnavailable,
  markThreadUnavailable,
  reconcileCalendar,
} from "../store/ingest";
import {
  pendingClassifications,
  classificationContext,
  inputFromContext,
  applyClassification,
  classificationFailed,
  rulesOnlyFallback,
  reuseClassification,
  rememberClassificationInput,
} from "../store/classification";
import { queuePitchRecheck, releaseStalePitches } from "../store/pitches";
import { queueIntroLookback } from "../store/intro-reads";
import { runIntroReads } from "./intro-pass";
import {
  classify,
  classificationHash,
  ClassificationError,
} from "../ai/sorter";
import { googleSources } from "./google";
import {
  RESTORED_VERSION,
  sourceErrorCode,
  TRASHED_VERSION,
  type CrmSourceClient,
  type SourceMessage,
} from "./contracts";
import { GMAIL_QUOTA_CODE, gmailRetryAfter } from "@/lib/gmail-quota";
import { OpenAIConfigurationError } from "@/lib/openai-responses";
import { addresses } from "../filters";
import { blockedEmail, type BlockedSender } from "../blocked-sender";
import { CrmError, type Conversation } from "../types";
import {
  nextReport,
  SYNC_STEPS,
  type RunOutcome,
  type RunStep,
  type SyncRunReport,
  type SyncChore,
  type SyncStep,
} from "../sync-health";
/** Sorting gets the first share of every run, before mail is downloaded or
 * drafts are read, so an import or a long list of drafts can't starve it. */
export const CRM_SORT_SHARE = 0.4;
/** A settled conversation keeps its card while it waits (see sortHolds). After
 * an AI update they are sorted again a few per run, newest first, so they
 * don't spend the day's AI budget before new mail is sorted. */
export const CRM_SETTLED_SORTS_PER_RUN = 5;
export interface SyncResult {
  enabled: boolean;
  locked: boolean;
  queued: number;
  processed: number;
  classified: number;
  errors: number;
  /** This run alone, step by step: what the five-minute job logs. Missing
   * while sync is off or another run holds the lease. */
  run?: RunOutcome;
  /** The run laid over the last report, as Today and Settings read it. */
  report?: SyncRunReport;
}
/** One invocation-wide deadline is passed through source, model and user work.
 *
 * Each step (email, meetings, drafts, sorting, summaries) works or fails on
 * its own: a Calendar error doesn't stop email, a Gmail pause doesn't stop
 * meetings, and one draft gone missing doesn't stop sorting. A Google sign-out
 * stops every Google step for the run, but leaves sync on: the first run after
 * Google is reconnected works again. */
export async function runCrmSync(
  options: {
    signal?: AbortSignal;
    deadline?: number;
    client?: CrmSourceClient;
  } = {},
): Promise<SyncResult> {
  const config = await settings(),
    result: SyncResult = {
      enabled: config.sync_enabled,
      locked: false,
      queued: 0,
      processed: 0,
      classified: 0,
      errors: 0,
    };
  if (!config.sync_enabled) return result;
  const lease = await claimSyncLease();
  if (!lease) {
    result.locked = true;
    return result;
  }
  const owner = lease.owner;
  const startedAt = new Date().toISOString();
  const deadline = options.deadline ?? Date.now() + 235000;
  const signal = AbortSignal.any([
    AbortSignal.timeout(Math.max(1, deadline - Date.now())),
    ...(options.signal ? [options.signal] : []),
  ]);
  const canStart = () => !signal.aborted && Date.now() < deadline - 15000;
  // This run's outcome, step by step. A step keeps its first trouble.
  const steps: Partial<Record<SyncStep, RunStep>> = {};
  const trouble = (
    step: SyncStep,
    status: "failed" | "waiting",
    code: string,
    until?: string,
  ) => {
    if (!steps[step] || steps[step].status === "ok")
      steps[step] = { status, code, ...(until ? { until } : {}) };
  };
  const worked = (step: SyncStep) => {
    if (!steps[step]) steps[step] = { status: "ok" };
  };
  // Chores (the pitch and look-back ones before the steps, the introduction
  // reader last) fail alone, as a step does: the run goes on.
  const chores: Partial<Record<SyncChore, string>> = {};
  const chore = async (name: SyncChore, work: () => Promise<unknown>) => {
    try {
      await work();
    } catch (error) {
      if (error instanceof CrmLeaseLostError) throw error;
      if (!signal.aborted) chores[name] = String(sourceErrorCode(error));
    }
  };
  // Whether each Google step can still run this run.
  let gmail = true,
    calendar = true,
    sortErrors = 0,
    sourceErrors = 0,
    spamMoved = 0,
    spamMoveErrors = 0,
    sortCode: string | undefined,
    sortingRan = false,
    fatal: string | undefined,
    previous: SyncRunReport | null = null;
  /** What Google's refusal means for this run's Google steps. */
  const google = (error: unknown, step: "gmail" | "calendar") => {
    if (error instanceof CrmLeaseLostError) throw error;
    const code = String(sourceErrorCode(error));
    if (code === "reconnect_google" || code === "401") {
      // One Google sign-in serves both: a sign-out stops both.
      gmail = calendar = false;
      trouble("gmail", "failed", "reconnect_google");
      trouble("calendar", "failed", "reconnect_google");
      return;
    }
    // Cut off at the run's time limit: unfinished, not failing. What it did
    // before still counts, and canStart() ends the run's loops.
    if (signal.aborted) return;
    if (step === "gmail") gmail = false;
    else calendar = false;
    const retry = gmailRetryAfter(error);
    if (retry !== null)
      trouble(
        step,
        "waiting",
        step === "gmail" ? GMAIL_QUOTA_CODE : "429",
        new Date(Date.now() + retry * 1000).toISOString(),
      );
    else trouble(step, "failed", code);
  };
  try {
    previous = (await syncState())?.last_run_report ?? null;
    // Before anything sorts them; it needs no Google, only what is saved.
    await archiveSavedToolkitThreads(owner);
    // A filtered pitch the user has since answered elsewhere, drafted to or
    // put the sender's company on a deal comes back. Then, once, email saved
    // before pitches were asked about is asked again.
    await chore("pitch_release", () => releaseStalePitches(owner));
    await chore("pitch_recheck", () => queuePitchRecheck(owner));
    // Once, after he presses Start: email since August 1 waits to be read
    // for introductions.
    await chore("intro_lookback", () => queueIntroLookback(owner));
    let source: CrmSourceClient | null = null;
    try {
      source = options.client ?? (await googleSources(signal));
    } catch (error) {
      google(error, "gmail");
      // Without a client neither can run, whatever Google said.
      calendar = false;
      trouble(
        "calendar",
        steps.gmail?.status === "waiting" ? "waiting" : "failed",
        steps.gmail?.code ?? String(sourceErrorCode(error)),
      );
    }
    let profile: Awaited<ReturnType<CrmSourceClient["profile"]>> | null = null;
    if (source && gmail)
      try {
        profile = await source.profile();
      } catch (error) {
        google(error, "gmail");
      }
    let settledLeft = CRM_SETTLED_SORTS_PER_RUN,
      sortingStopped = !config.ai_enabled;
    await rulesOnlyFallback(owner);
    // Sorting's share of the run comes first, before any downloads.
    await sortConversations(
      Date.now() + CRM_SORT_SHARE * Math.max(0, deadline - 15000 - Date.now()),
    );
    let gmailFinished = !gmail,
      calendarFinished = !calendar,
      gmailRead = false,
      calendarRead = false;
    for (
      let page = 0;
      page < 100 && canStart() && (!gmailFinished || !calendarFinished);
      page++
    ) {
      let state = await syncState();
      if (!gmailFinished && gmail && source && profile) {
        try {
          if (!state.gmail_history_id) {
            if (
              state.backfill_status !== "running" ||
              !state.gmail_recovery_history_id
            ) {
              await beginGmailRecovery(
                owner,
                profile.historyId,
                config.backfill_months,
              );
              state = await syncState();
            }
            const data = await source.listMessages(
              String(state.backfill_after).slice(0, 10),
              String(state.backfill_before).slice(0, 10),
              state.backfill_page_token,
            );
            await commitBackfill(
              owner,
              state.revision,
              data.ids,
              data.pageToken,
            );
            result.queued += data.ids.length;
          } else {
            const data = await source.history(
              state.gmail_history_id,
              state.gmail_history_page_token,
            );
            await commitSourcePage(
              owner,
              {
                source: "gmail",
                cursor: data.pageToken ? null : data.cursor,
                pageToken: data.pageToken,
                expectedRevision: state.revision,
              },
              data.items.map((item) => ({
                externalId: item.id,
                version: item.version,
              })),
            );
            result.queued += data.items.length;
            gmailFinished = !data.pageToken;
          }
          gmailRead = true;
        } catch (error) {
          if (sourceErrorCode(error) === 404) {
            try {
              const fresh = await source.profile();
              await beginGmailRecovery(
                owner,
                fresh.historyId,
                config.backfill_months,
              );
            } catch (recovery) {
              google(recovery, "gmail");
            }
          } else google(error, "gmail");
        }
        if (!gmail) gmailFinished = true;
      }
      if (!canStart()) break;
      if (!calendarFinished && calendar && source) {
        state = await syncState();
        try {
          if (
            !state.calendar_sync_generation ||
            (!state.calendar_page_token &&
              state.calendar_window_refreshed_at &&
              new Date(state.calendar_window_refreshed_at).getTime() <
                Date.now() - 86400000)
          ) {
            await beginCalendarRecovery(owner, config.backfill_months);
            state = await syncState();
          }
          const data = await source.calendarPage({
            cursor: state.calendar_full_sync ? null : state.calendar_sync_token,
            pageToken: state.calendar_page_token,
            after: new Date(state.calendar_window_after!).toISOString(),
            before: new Date(state.calendar_window_before!).toISOString(),
          });
          result.queued += await commitCalendarPage(
            owner,
            state.revision,
            data.events.map((e) => ({
              id: e.id,
              version: e.version,
              status: e.status,
            })),
            data.pageToken,
            data.cursor,
          );
          calendarFinished = !data.pageToken;
          calendarRead = true;
        } catch (error) {
          if (sourceErrorCode(error) === 410)
            await beginCalendarRecovery(owner, config.backfill_months);
          else google(error, "calendar");
        }
        if (!calendar) calendarFinished = true;
      }
      // Process each page before discovery can monopolize the invocation.
      await processWork();
    }
    for (let batch = 0; batch < 20 && canStart(); batch++) {
      if (!(await processWork())) break;
    }
    if (gmail && gmailRead) worked("gmail");
    if (calendar && calendarRead) worked("calendar");
    if (gmail && source && canStart()) {
      try {
        if (await refreshDrafts()) worked("drafts");
      } catch (error) {
        if (error instanceof CrmLeaseLostError) throw error;
        const code = sourceErrorCode(error);
        if (
          gmailRetryAfter(error) !== null ||
          code === "reconnect_google" ||
          code === 401
        ) {
          google(error, "gmail");
          trouble("drafts", "waiting", "gmail");
        } else if (!signal.aborted) trouble("drafts", "failed", String(code));
      }
    }
    await rulesOnlyFallback(owner);
    // Then what this run brought in, with the time that is left.
    await sortConversations(deadline - 15000);
    if (config.ai_enabled) {
      if (!steps.sorting) {
        if (sortErrors > 0 && result.classified === 0)
          trouble("sorting", "failed", sortCode ?? "source_error");
        else if (sortingRan) worked("sorting");
      }
      if (canStart())
        try {
          await automaticSummaries(owner, signal, canStart);
          worked("summaries");
        } catch (error) {
          if (error instanceof CrmLeaseLostError) throw error;
          // Like sorting: a spent budget or missing setup waits, it doesn't fail.
          if (!signal.aborted) {
            if (error instanceof OpenAIConfigurationError)
              trouble("summaries", "waiting", "ai_setup");
            else if (
              error instanceof CrmError &&
              [409, 429].includes(error.status)
            )
              trouble(
                "summaries",
                "waiting",
                error.status === 429 ? "budget" : "ai_off",
              );
            else
              trouble("summaries", "failed", String(sourceErrorCode(error)));
          }
        }
    }
    // Last, on whatever time is left: conversations waiting to be read for
    // introductions, from Gmail's copy. Sorting and summaries never wait for it.
    if (config.ai_enabled && gmail && source && profile) {
      const client = source,
        aliases = profile.aliases;
      await chore("intro_reads", () =>
        runIntroReads(owner, client, aliases, canStart, signal),
      );
    }
    async function sortConversations(until: number) {
      // Email is sorted from Gmail's copy: without Gmail it waits as it is.
      if (sortingStopped) return;
      if (!gmail || !source || !profile) {
        trouble("sorting", "waiting", "gmail", steps.gmail?.until);
        return;
      }
      sortingRan = true;
      const open = () =>
        !sortingStopped && gmail && !signal.aborted && Date.now() < until;
      // Once a pass: an answer that came back stale waits for the next one.
      const tried = new Set<string>();
      while (open()) {
        const rows = await pendingClassifications(10, {
          skip: [...tried],
          settled: settledLeft > 0,
        });
        if (!rows.length) return;
        for (const row of rows) {
          if (!open()) return;
          if (row.settled) {
            if (settledLeft <= 0) continue;
            settledLeft--;
          }
          tried.add(row.id);
          await sortConversation(row, source, profile);
        }
      }
    }
    async function sortConversation(
      row: Conversation,
      source: CrmSourceClient,
      profile: { aliases: string[] },
    ) {
      let expectedRevision = row.revision;
      try {
        const texts = new Map<string, string>();
        if (row.channel === "email") {
          let messages;
          try {
            messages = await source.thread(row.external_id);
          } catch (error) {
            // Deleted from Gmail for good: its emails go, and with them
            // anything to sort. Not the AI's failure, and not one to retry.
            if ([404, 410].includes(Number(sourceErrorCode(error)))) {
              await markThreadUnavailable(owner, row.id);
              return;
            }
            throw error;
          }
          if (!messages.length) {
            await markThreadUnavailable(owner, row.id);
            return;
          }
          // Reconcile the complete source before selecting model input. Using
          // fresh bodies with stale stored message IDs silently drops replies.
          await ingestGmailThread(owner, null, messages, profile.aliases);
          for (const m of messages) texts.set(m.id, m.text);
        }
        const context = await classificationContext(row.id);
        // Reading it again showed a thread the CRM leaves out (a toolkit
        // email): nothing in it is left to ask the AI about.
        if (context.conversation.archived_at) return;
        expectedRevision = context.conversation.revision;
        const input = inputFromContext(context, texts);
        // Nothing the AI reads has changed since its last answer: keep it.
        if (
          await reuseClassification(
            owner,
            row.id,
            expectedRevision,
            classificationHash(input),
          )
        ) {
          result.classified++;
          return;
        }
        const sorted = await classify(
          input,
          "sorter",
          signal,
          5 - row.ai_attempts,
        );
        if (
          await applyClassification(
            owner,
            row.id,
            expectedRevision,
            sorted.value,
            sorted.inputHash,
            sorted.attempts,
          )
        ) {
          result.classified++;
          const settled = await classificationContext(row.id);
          await rememberClassificationInput(
            owner,
            row.id,
            settled.conversation.revision,
            classificationHash(inputFromContext(settled, texts)),
          );
        }
      } catch (error) {
        if (error instanceof CrmLeaseLostError) throw error;
        if (signal.aborted) {
          sortingStopped = true;
          return;
        }
        // Gmail paused, or signed out: the rest of sorting waits for it.
        if (!(error instanceof ClassificationError)) {
          const code = sourceErrorCode(error);
          if (
            gmailRetryAfter(error) !== null ||
            code === "reconnect_google" ||
            code === 401
          ) {
            google(error, "gmail");
            sortingStopped = true;
            trouble("sorting", "waiting", "gmail", steps.gmail?.until);
            return;
          }
        }
        // The day's AI budget is spent, or AI is off or not set up: every
        // other conversation would fail the same way. They wait, as they are.
        if (
          error instanceof ClassificationError &&
          ((error.reason instanceof CrmError &&
            [409, 429].includes(error.reason.status)) ||
            error.reason instanceof OpenAIConfigurationError)
        ) {
          sortingStopped = true;
          trouble(
            "sorting",
            "waiting",
            error.reason instanceof OpenAIConfigurationError
              ? "ai_setup"
              : (error.reason as CrmError).status === 429
                ? "budget"
                : "ai_off",
          );
          return;
        }
        result.errors++;
        const code = String(
          sourceErrorCode(
            error instanceof ClassificationError ? error.reason : error,
          ),
        );
        // Only the AI's own failures count against AI sorting. Anything else
        // (saving the thread, say) counts as one attempt, so it backs off
        // instead of coming round every run.
        if (error instanceof ClassificationError) {
          sortErrors++;
          sortCode = code;
        } else sourceErrors++;
        await classificationFailed(
          owner,
          row.id,
          expectedRevision,
          error instanceof ClassificationError ? error.attempts : 1,
          code,
        );
      }
    }
    async function processWork() {
      const sources = [
        ...(gmail && profile ? (["gmail"] as const) : []),
        ...(calendar ? (["calendar"] as const) : []),
      ];
      if (!source || !sources.length) return 0;
      const work = await pendingSourceWork(owner, 20, [...sources]);
      // Who Spam blocked, read once for the batch when an email needs it.
      let blocked: BlockedSender[] | undefined;
      let processed = 0;
      for (const item of work) {
        if (!canStart()) break;
        // Its source stopped earlier in this batch: it stays queued.
        if (item.source === "gmail" ? !gmail : !calendar) continue;
        try {
          if (item.source === "gmail") {
            // Gmail's history already said this went to Trash or Spam: a
            // download would cost its message and whole thread over again.
            if (item.source_version.startsWith(TRASHED_VERSION))
              await excludeTrashedMessage(owner, item);
            else {
              const message = await source.message(item.external_id);
              const messages = await source.thread(message.threadId);
              // Spam blocked who sent it (D36): it goes to Gmail's Spam first.
              // Filed, it is left out as their mail always was.
              blocked ??= await blockedSenders();
              await moveIfBlocked(item, message, messages, blocked);
              await ingestGmailThread(owner, item, messages, profile!.aliases);
            }
          } else if (item.external_id === "__reconcile__") {
            if (!(await reconcileCalendar(owner, item))) continue;
          } else
            await ingestCalendarEvent(
              owner,
              item,
              await source.event(item.external_id),
            );
          result.processed++;
          processed++;
        } catch (error) {
          if (error instanceof CrmLeaseLostError) throw error;
          const code = sourceErrorCode(error);
          if (code === 404 || code === 410) {
            await markSourceUnavailable(owner, item);
            processed++;
            continue;
          }
          if (
            gmailRetryAfter(error) !== null ||
            code === "reconnect_google" ||
            code === 401
          ) {
            google(error, item.source);
            continue;
          }
          if (signal.aborted) break;
          await sourceWorkFailed(owner, item, String(code));
          result.errors++;
          sourceErrors++;
        }
      }
      return processed;
    }
    /**
     * Moves a blocked sender's new email to Gmail's Spam (D36). `blocked` is
     * the batch's list, a first sieve. An email Gmail's history says he took
     * back out of Spam or Trash is his answer, whoever had put it there: it
     * stays, and that is remembered. Otherwise a yes is asked again of what
     * is saved now: he may have pressed Undo or removed the entry since this
     * check began, and an email the block has had its say about is never
     * moved, however often the mailbox is read again.
     *
     * A refusal is thrown on and handled as a failed read is: Gmail's pause,
     * a sign-out and the run's end leave the email queued for the next run,
     * and anything else is tried again with the queue's back-off. After a
     * few tries the email stays in the Inbox, and is filed as before.
     */
    async function moveIfBlocked(
      item: SourceWork,
      message: SourceMessage,
      messages: SourceMessage[],
      blocked: BlockedSender[],
    ) {
      const own = profile!.aliases;
      if (!blockedEmail(message, blocked, own, messages)) return;
      if (item.source_version.startsWith(RESTORED_VERSION)) {
        await settleSpamMove(message.id);
        return;
      }
      const now = await spamMoveCheck(message.id);
      if (now.settled || !blockedEmail(message, now.blocked, own, messages))
        return;
      try {
        await source!.moveToSpam(message.id);
      } catch (error) {
        const code = sourceErrorCode(error);
        if (
          item.attempts < 4 ||
          error instanceof CrmLeaseLostError ||
          signal.aborted ||
          gmailRetryAfter(error) !== null ||
          code === "reconnect_google" ||
          code === 401
        )
          throw error;
        spamMoveErrors++;
        return;
      }
      await settleSpamMove(message.id);
      spamMoved++;
    }
    /** Reads every draft again, at most hourly; true once a pass is done. */
    async function refreshDrafts(): Promise<boolean> {
      // Every page and snapshot generation are durable. An interrupted run resumes.
      // A finished pass stands for an hour: each draft is a Gmail read.
      const started = await withSourceLease(owner, async (c, u) => {
        const due = (
          await c.query<{ due: boolean }>(
            "SELECT draft_page_token IS NOT NULL OR drafts_refreshed_at IS NULL OR drafts_refreshed_at<now()-interval '1 hour' AS due FROM crm_sync_state WHERE user_id=$1",
            [u],
          )
        ).rows[0]?.due;
        if (!due) return null;
        await c.query(
          "UPDATE crm_sync_state SET draft_generation=COALESCE(draft_generation,gen_random_uuid()) WHERE user_id=$1",
          [u],
        );
        return (
          await c.query<{
            draft_generation: string;
            draft_page_token: string | null;
          }>(
            "SELECT draft_generation,draft_page_token FROM crm_sync_state WHERE user_id=$1",
            [u],
          )
        ).rows[0];
      });
      if (!started) return false;
      let draftState = started;
      for (let page = 0; page < 100 && canStart(); page++) {
        const data = await source!.draftPage(draftState.draft_page_token);
        await withSourceLease(owner, async (c, u) => {
          for (const draft of data.items)
            await c.query(
              "INSERT INTO crm_drafts(user_id,id,generation,recipients) VALUES($1,$2,$3,$4) ON CONFLICT(user_id,id) DO UPDATE SET generation=EXCLUDED.generation,recipients=EXCLUDED.recipients",
              [
                u,
                draft.id,
                draftState.draft_generation,
                addresses(draft.to).map((a) => a.email),
              ],
            );
          if (!data.pageToken) {
            await c.query(
              "DELETE FROM crm_drafts WHERE user_id=$1 AND generation<>$2",
              [u, draftState.draft_generation],
            );
            await c.query(
              "UPDATE crm_people p SET draft_ids=ARRAY(SELECT DISTINCT d.id FROM crm_drafts d JOIN crm_person_identities i ON i.user_id=d.user_id AND i.kind='email' AND i.value=ANY(d.recipients) WHERE d.user_id=p.user_id AND i.person_id=p.id) WHERE p.user_id=$1",
              [u],
            );
          }
          await c.query(
            "UPDATE crm_sync_state SET draft_page_token=$2,draft_generation=CASE WHEN $2::text IS NULL THEN NULL ELSE draft_generation END,drafts_refreshed_at=CASE WHEN $2::text IS NULL THEN now() ELSE drafts_refreshed_at END WHERE user_id=$1",
            [u, data.pageToken],
          );
        });
        if (!data.pageToken) return true;
        draftState = { ...draftState, draft_page_token: data.pageToken };
      }
      return false;
    }
  } catch (error) {
    // Outside any one step: the database, or another run took the lease.
    result.errors++;
    if (!signal.aborted) fatal = String(sourceErrorCode(error));
  } finally {
    const run: RunOutcome = {
      started_at: startedAt,
      finished_at: new Date().toISOString(),
      out_of_time: signal.aborted || Date.now() >= deadline - 15000,
      steps,
      counts: {
        queued: result.queued,
        filed: result.processed,
        sorted: result.classified,
        sort_errors: sortErrors,
        source_errors: sourceErrors,
        ...(spamMoved ? { spam_moved: spamMoved } : {}),
        ...(spamMoveErrors ? { spam_move_errors: spamMoveErrors } : {}),
      },
      ...(fatal ? { fatal } : {}),
      ...(Object.keys(chores).length ? { chores } : {}),
    };
    const report = nextReport(previous, run);
    result.run = run;
    result.report = report;
    // Best effort: a run that lost its lease leaves the report to the next.
    await saveSyncReport(owner, report, mainTrouble(run)).catch(() => {});
    await releaseSyncLease(owner);
  }
  return result;
}
/** A run's main trouble, as last_error: a sign-out first, then the first
 * step in order that failed, then a step that waits. */
function mainTrouble(run: RunOutcome): string | null {
  const troubled = SYNC_STEPS.map((step) => run.steps[step]).filter(
    (s): s is RunStep => !!s && s.status !== "ok",
  );
  return (
    (troubled.some((s) => s.code === "reconnect_google")
      ? "reconnect_google"
      : undefined) ??
    run.fatal ??
    troubled.find((s) => s.status === "failed")?.code ??
    troubled.find((s) => s.status === "waiting" && s.code !== "gmail")?.code ??
    null
  );
}
