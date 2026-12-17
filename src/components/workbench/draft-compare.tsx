"use client";

import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { CHECKS } from "@/lib/draft-writer/compare-checks";
import type { CompareCase, CompareDraft, CompareResult } from "@/lib/draft-writer/compare";

const STORAGE_KEY = "motion.draftCompare.threads";
const FAILED = "The comparison didn't finish. Try again.";

type Effort = "low" | "medium";
interface Sample {
  id: string;
  title: string;
  row: string;
}
/** One case in the list: waiting its turn, running, finished, failed or stopped. */
interface Entry {
  key: number;
  title: string;
  isSample: boolean;
  status: "running" | "done" | "failed" | "stopped";
  result?: CompareResult;
  error?: string;
}

/** One line per thread: `threadId` or `threadId/messageId`, then optionally ` | notes`. */
export function parseThreadLines(text: string): CompareCase[] {
  const cases: CompareCase[] = [];
  for (const line of text.split("\n")) {
    const bar = line.indexOf("|");
    const ids = (bar < 0 ? line : line.slice(0, bar)).trim();
    const notes = bar < 0 ? "" : line.slice(bar + 1).trim();
    const slash = ids.indexOf("/");
    const threadId = (slash < 0 ? ids : ids.slice(0, slash)).trim();
    const messageId = slash < 0 ? "" : ids.slice(slash + 1).trim();
    if (!threadId) continue;
    cases.push({ kind: "thread", threadId, ...(messageId ? { messageId } : {}), ...(notes ? { notes } : {}) });
  }
  return cases;
}

const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`;

function median(values: number[]): string {
  if (!values.length) return "—";
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return seconds(sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2);
}

const failedCheck = (draft: CompareDraft, name: string) =>
  draft.checks.some((check) => check.name === name && !check.ok);
const countDrafts = (drafts: CompareDraft[], name: string) => drafts.filter((d) => failedCheck(d, name)).length;
const finished = (drafts: CompareDraft[]) => drafts.filter((d) => !d.error);

function summaryLine(results: CompareResult[], failed: number, counted: number): string {
  const old = results.map((r) => r.old);
  const fresh = results.map((r) => r.new);
  const cost = results.reduce((sum, r) => sum + (r.new.costUsd ?? 0), 0);
  const medians = (pick: (d: CompareDraft) => number) =>
    `${median(finished(old).map(pick))} today, ${median(finished(fresh).map(pick))} new`;
  const errors = [old, fresh].map((drafts) => drafts.filter((d) => d.error).length);
  return [
    `${counted} ${counted === 1 ? "case" : "cases"}`,
    ...(failed ? [`${failed} failed`] : []),
    `invented times or links ${countDrafts(old, CHECKS.strays)} today, ${countDrafts(fresh, CHECKS.strays)} new`,
    `voice problems ${countDrafts(old, CHECKS.voice)} today, ${countDrafts(fresh, CHECKS.voice)} new`,
    `median first text ${medians((d) => d.firstTextMs)}`,
    `median done ${medians((d) => d.ms)}`,
    `new writer $${cost.toFixed(4)}`,
    ...(errors[0] || errors[1] ? [`errors ${errors[0]} today, ${errors[1]} new`] : []),
  ].join(" · ");
}

function DraftColumn({ label, draft, isNew }: { label: string; draft: CompareDraft; isNew?: boolean }) {
  return (
    <section className="min-w-0 space-y-2">
      <h3 className="text-sm font-semibold text-foreground">{label}</h3>
      <div className="whitespace-pre-wrap break-words text-sm text-foreground">{draft.draft}</div>
      {draft.heldTimes.length > 0 && (
        <div className="text-xs text-muted-foreground">
          <div className="font-medium">Held times</div>
          <ul>
            {draft.heldTimes.map((time, at) => (
              <li key={at}>{time}</li>
            ))}
          </ul>
        </div>
      )}
      {draft.notice && <div className="text-xs text-muted-foreground">{draft.notice}</div>}
      {draft.error && (
        <div className="set-row-error" role="alert">
          {draft.error}
        </div>
      )}
      {draft.checks.length > 0 && (
        <ul className="space-y-1 text-xs">
          {draft.checks.map((check) => (
            <li key={check.name} className={check.ok ? "text-muted-foreground" : "text-destructive"}>
              {check.ok ? "✓" : "✗"} {check.name}
              {check.detail ? ` — ${check.detail}` : ""}
            </li>
          ))}
        </ul>
      )}
      <div className="text-xs text-muted-foreground">
        First text {seconds(draft.firstTextMs)} · Done {seconds(draft.ms)}
        {isNew && draft.tokens ? ` · ${draft.tokens.input} in, ${draft.tokens.output} out tokens` : ""}
        {isNew && draft.costUsd !== undefined ? ` · $${draft.costUsd.toFixed(4)}` : ""}
      </div>
    </section>
  );
}

function ResultCard({ entry }: { entry: Entry }) {
  const { result } = entry;
  return (
    <Card>
      <CardContent className="space-y-4 py-4">
        <div>
          <h2 className="text-base font-semibold text-foreground">{result?.title ?? entry.title}</h2>
          {result && (
            <p className="text-xs text-muted-foreground">
              Answering {result.replyingTo.from} · {result.replyingTo.subject} · {result.replyingTo.date} · replayed as of{" "}
              {result.asOf}
            </p>
          )}
        </div>
        {entry.status === "running" && <p className="text-sm text-muted-foreground">Running…</p>}
        {entry.status === "stopped" && <p className="text-sm text-muted-foreground">Stopped</p>}
        {entry.status === "failed" && (
          <div className="set-row-error" role="alert">
            {entry.error}
          </div>
        )}
        {result && (
          <div className="grid gap-4 md:grid-cols-3">
            <section className="min-w-0 space-y-2">
              <h3 className="text-sm font-semibold text-foreground">What you sent</h3>
              <div className="whitespace-pre-wrap break-words text-sm text-foreground">
                {result.sent ?? (entry.isSample ? "Nothing sent (made-up case)" : "You didn't reply to this one")}
              </div>
            </section>
            <DraftColumn label="Today's writer" draft={result.old} />
            <DraftColumn label="New writer" draft={result.new} isNew />
          </div>
        )}
      </CardContent>
    </Card>
  );
}

export function DraftCompare() {
  const [samples, setSamples] = useState<Sample[]>([]);
  const [samplesFailed, setSamplesFailed] = useState(false);
  const [threads, setThreads] = useState("");
  const [effort, setEffort] = useState<Effort>("low");
  const [entries, setEntries] = useState<Entry[]>([]);
  const [running, setRunning] = useState(false);
  const controller = useRef<AbortController | null>(null);
  const stopped = useRef(false);

  useEffect(() => {
    // After mount, so the server-rendered box and the first client render match.
    void Promise.resolve().then(() => {
      try {
        setThreads(localStorage.getItem(STORAGE_KEY) ?? "");
      } catch {
        // Private browsing: the list just isn't kept.
      }
    });
    fetch("/api/draft-compare")
      .then((response) => (response.ok ? response.json() : null))
      .then((body: { samples?: Sample[] } | null) => {
        if (body?.samples) setSamples(body.samples);
        else setSamplesFailed(true);
      })
      .catch(() => setSamplesFailed(true));
  }, []);

  useEffect(() => () => controller.current?.abort(), []);

  function changeThreads(value: string) {
    setThreads(value);
    try {
      localStorage.setItem(STORAGE_KEY, value);
    } catch {
      // Not kept; the box still works.
    }
  }

  const threadCases = parseThreadLines(threads);

  async function run(cases: { case: CompareCase; title: string }[]) {
    if (running || !cases.length) return;
    setRunning(true);
    setEntries([]);
    stopped.current = false;
    const update = (key: number, change: Partial<Entry>) =>
      setEntries((all) => all.map((entry) => (entry.key === key ? { ...entry, ...change } : entry)));
    for (const [key, { case: compareCase, title }] of cases.entries()) {
      if (stopped.current) break;
      setEntries((all) => [...all, { key, title, isSample: compareCase.kind === "sample", status: "running" }]);
      const abort = new AbortController();
      controller.current = abort;
      try {
        const response = await fetch("/api/draft-compare", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ case: compareCase, effort }),
          signal: abort.signal,
        });
        if (response.status === 499) {
          update(key, { status: "stopped" });
          break;
        }
        const body = (await response.json().catch(() => null)) as (CompareResult & { error?: string }) | null;
        if (response.ok && body) {
          update(key, { status: "done", result: body });
        } else {
          const error = typeof body?.error === "string" && body.error ? body.error : FAILED;
          update(key, { status: "failed", error });
          if (response.status === 401 || response.status === 403) break;
        }
      } catch {
        if (stopped.current || abort.signal.aborted) {
          update(key, { status: "stopped" });
          break;
        }
        update(key, { status: "failed", error: FAILED });
      }
    }
    controller.current = null;
    setRunning(false);
  }

  function stop() {
    stopped.current = true;
    controller.current?.abort();
  }

  const results = entries.flatMap((entry) => (entry.result ? [entry.result] : []));
  const failedCount = entries.filter((entry) => entry.status === "failed").length;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-[-0.04em] text-foreground">Compare drafts</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Replays each email as of the day it arrived, through today&apos;s writer and the new one. Nothing is sent and no
          times are held.
        </p>
      </div>

      <div className="space-y-4">
        <div className="space-y-1.5">
          <label htmlFor="draft-compare-threads" className="text-sm font-medium text-foreground">
            Threads to compare
          </label>
          <textarea
            id="draft-compare-threads"
            className="set-textarea"
            rows={5}
            value={threads}
            placeholder="threadId, or threadId/messageId, then | notes if you want them used"
            onChange={(event) => changeThreads(event.target.value)}
          />
          <p className="text-xs text-muted-foreground">One thread per line. Kept in this browser only.</p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <label htmlFor="draft-compare-effort" className="text-sm font-medium text-foreground">
            Writer thinking
          </label>
          <select
            id="draft-compare-effort"
            className="set-input"
            style={{ width: "auto" }}
            value={effort}
            onChange={(event) => setEffort(event.target.value as Effort)}
          >
            <option value="low">Low</option>
            <option value="medium">Medium</option>
          </select>
          <Button
            disabled={running || !samples.length}
            onClick={() => run(samples.map((sample) => ({ case: { kind: "sample", id: sample.id }, title: sample.title })))}
          >
            Run made-up cases
          </Button>
          <Button
            variant="outline"
            disabled={running || !threadCases.length}
            onClick={() =>
              run(threadCases.map((threadCase) => ({ case: threadCase, title: (threadCase as { threadId: string }).threadId })))
            }
          >
            Run my threads
          </Button>
          <Button variant="outline" disabled={!running} onClick={stop}>
            Stop
          </Button>
          {samplesFailed && (
            <span className="set-row-error" role="alert">
              Couldn&apos;t load the made-up cases. Reload the page to try again.
            </span>
          )}
        </div>
      </div>

      {results.length + failedCount > 0 && (
        <p className="text-sm text-foreground">{summaryLine(results, failedCount, results.length + failedCount)}</p>
      )}
      <div className="space-y-4">
        {entries.map((entry) => (
          <ResultCard key={entry.key} entry={entry} />
        ))}
      </div>
    </div>
  );
}
