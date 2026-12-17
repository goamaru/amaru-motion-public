"use client";
import { useEffect, useRef, useState, type ReactNode } from "react";
import type { CrmSettings, Stage } from "@/lib/crm/types";
import type { StepLine, SyncHealth } from "@/lib/crm/sync-health";
import { redirectToGoogleReconnect } from "@/lib/google-reauth-client";
import type { WaveStatus } from "@/lib/crm/billing/status";
import { waveAccountMessage } from "@/lib/crm/billing/wave-copy";
import { timeInNewYork } from "@/lib/crm/dates";
import { crmApi } from "./api";
import { useCrm, useCrmResource, ResourceError } from "./CrmProvider";
import { buttonClass, inputClass } from "./ui/Field";
import { dateLabel } from "./ui/Badges";
interface TestResult {
  subject: string;
  threadId: string;
  people: string[];
  channel: string;
  edgeCases?: string[];
  error?: string;
  whoseMove?: string;
  durationMs?: number;
  attempts?: number;
  reasoningEffort?: "low" | "medium";
  unmeasuredAttempts?: number;
  usage?: { input_tokens: number; output_tokens: number };
  evidence: Array<{ id: string; sender: string; date: string; kind: string }>;
  classification?: {
    label: string;
    summary: string;
    relationship: string;
    wait_until: string | null;
    wait_reason: string | null;
    date_needs_review: boolean;
  };
}
interface TestRun {
  id: string;
  status: string;
  source_ids: unknown[];
  sample_scanned: number;
  next_item: number;
  results: TestResult[];
  reviewed_at: string | null;
  error_code: string | null;
  retry_after: string | null;
  lock_until?: string | null;
}
/** A row of Skipped as sales pitches: the latest email's sender (no name
 * when their email gave none), subject and time. */
interface SkippedPitch {
  conversation_id: string;
  name: string;
  email: string;
  subject: string;
  at: string;
}
interface PitchPage {
  items: SkippedPitch[];
  total: number;
}
export interface CrmStatus {
  config: CrmSettings;
  excluded: Array<{ kind: string; value: string; blocked?: boolean }>;
  usage: {
    attempts: number;
    unmeasured: number;
    measured_usd: number;
    reserved_usd: number;
    input_tokens: string;
    output_tokens: string;
  };
  testDrive: TestRun | null;
  sync: {
    state: {
      gmail_last_sync_at: string | null;
      gmail_retry_after: string | null;
      calendar_last_sync_at: string | null;
      backfill_status: string;
      last_error: string | null;
      last_run_at: string | null;
    } | null;
    queue: Array<{ status: string; count: number }>;
    channels: Array<{ channel: string; count: number }>;
    /** Missing from servers before sync health. */
    health?: SyncHealth;
    steps?: StepLine[];
  };
}
const IMPORT_WORDS: Record<string, string> = {
  not_started: "Not started",
  running: "Bringing in past email",
  done: "Done",
  failed: "Stopped",
};
/** CRM settings from Sync on; `children` show right under Sync. */
export function SyncSettings({ children }: { children?: ReactNode }) {
  const crm = useCrm(),
    resource = useCrmResource<CrmStatus>("settings"),
    [fresh, setFresh] = useState<CrmStatus | null>(null),
    [busy, setBusy] = useState(""),
    [error, setError] = useState(""),
    [now, setNow] = useState(() => Date.now()),
    abort = useRef<AbortController | null>(null);
  const data = busy && fresh ? fresh : resource.data;
  const run = data?.testDrive;
  const retryAt = Math.max(
    new Date(run?.retry_after ?? 0).getTime(),
    new Date(data?.sync.state?.gmail_retry_after ?? 0).getTime(),
  );
  const coolingDown = retryAt > now;
  useEffect(() => {
    if (!coolingDown) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [coolingDown, retryAt]);
  useEffect(() => {
    if (!busy) return;
    let live = true;
    const timer = setInterval(() => {
      crmApi<CrmStatus>("settings")
        .then((value) => {
          if (live) setFresh(value);
        })
        .catch(() => {});
    }, 4000);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [busy]);
  useEffect(() => () => abort.current?.abort(), []);
  async function act(label: string, path: string, body: unknown) {
    setBusy(label);
    setError("");
    setFresh(null);
    abort.current = new AbortController();
    try {
      let nextBody = body;
      let previous = `${run?.sample_scanned ?? 0}:${run?.next_item ?? 0}`;
      // Continue only the explicitly started test drive, through invocation
      // checkpoints. Quota/error responses stop here; no automatic Gmail retry.
      for (let batch = 0; batch < 20; batch++) {
        const result = await crmApi<TestRun>(
          path,
          nextBody,
          undefined,
          abort.current.signal,
        );
        crm.invalidate();
        if (
          path !== "test-drive" ||
          !result?.id ||
          !["sampling", "running"].includes(result.status) ||
          result.lock_until ||
          (result.error_code && result.error_code !== "deadline") ||
          new Date(result.retry_after ?? 0).getTime() > Date.now()
        )
          break;
        const progress = `${result.sample_scanned}:${result.next_item}`;
        if (progress === previous) break;
        previous = progress;
        abort.current.signal.throwIfAborted();
        nextBody = { action: "continue", id: result.id };
      }
    } catch (e) {
      setError(
        abort.current.signal.aborted
          ? "Stopped. Saved progress is available to continue."
          : (e as Error).message,
      );
      crm.invalidate();
    } finally {
      setBusy("");
      abort.current = null;
    }
  }
  if (!data)
    return (
      <>
        <ResourceError message={resource.error} />
        <p>Loading CRM settings…</p>
      </>
    );
  return (
    <>
      <section className="crm-settings-section">
        <div className="crm-section-heading">
          <h2>Sync</h2>
          <span
            className={`crm-badge ${data.config.sync_enabled ? "crm-badge-blue" : ""}`}
          >
            {data.config.sync_enabled ? "On" : "Off"}
          </span>
        </div>
        <p>
          Gmail and Calendar keep your relationships current. Review the email
          test drive first, then choose when to enable sync.
        </p>
        <div className="crm-toolbar">
          <button
            className={buttonClass(
              data.config.sync_enabled ? "secondary" : "primary",
            )}
            disabled={
              !!busy ||
              (!data.config.test_drive_done_at && !data.config.sync_enabled)
            }
            onClick={() =>
              void act("Saving sync", "settings", {
                sync_enabled: !data.config.sync_enabled,
              })
            }
          >
            {data.config.sync_enabled ? "Pause sync" : "Enable sync"}
          </button>
          <button
            className={buttonClass()}
            disabled={!!busy || coolingDown || !data.config.sync_enabled}
            onClick={() => void act("Syncing", "sync/run", {})}
          >
            Sync now
          </button>
        </div>
        {data.sync.health?.note && (
          <p className="crm-sync-note" role="status">
            <span>{data.sync.health.note}</span>
            {data.sync.health.action === "reconnect_google" && (
              <button
                type="button"
                className="crm-ink-link"
                onClick={() => void redirectToGoogleReconnect()}
              >
                Reconnect Google
              </button>
            )}
          </p>
        )}
        {/* What each step of the five-minute sync last did. */}
        {data.sync.steps && (
          <dl className="crm-sync-steps">
            {data.sync.steps.map((line) => (
              <div
                key={line.step}
                data-trouble={line.trouble ? "" : undefined}
              >
                <dt>{line.label}</dt>
                <dd>{line.text}</dd>
              </div>
            ))}
          </dl>
        )}
        <div className="crm-sync-status">
          {!data.sync.steps && (
            <>
              <span>
                Gmail:{" "}
                {data.sync.state?.gmail_last_sync_at
                  ? new Date(data.sync.state.gmail_last_sync_at).toLocaleString()
                  : "Not synced"}
              </span>
              <span>
                Calendar:{" "}
                {data.sync.state?.calendar_last_sync_at
                  ? new Date(
                      data.sync.state.calendar_last_sync_at,
                    ).toLocaleString()
                  : "Not synced"}
              </span>
            </>
          )}
          <span>
            Past email:{" "}
            {IMPORT_WORDS[data.sync.state?.backfill_status ?? "not_started"] ??
              data.sync.state?.backfill_status}
          </span>
          {data.sync.channels.map((c) => (
            <span key={c.channel}>
              {c.channel === "linkedin"
                ? "LinkedIn conversations"
                : "Email conversations"}
              : {c.count}
            </span>
          ))}
          {data.sync.queue
            .filter((q) => q.status !== "done")
            .map((q) => (
              <span key={q.status}>
                {q.count} {q.status}
              </span>
            ))}
        </div>
      </section>
      {children}
      <WaveSettings />
      <section className="crm-settings-section">
        <h2>Try it on my email</h2>
        <p>
          Evaluate 50 eligible conversations selected from up to 100 recent
          candidates and show Luna’s classifications beside source links. This
          writes test results and usage only. It does not create CRM records or
          enable sync.
        </p>
        <p className="crm-muted">
          Motion sends bounded excerpts to OpenAI. Gmail bodies are not stored
          in CRM tables. Notification text, extracted facts, test results, and
          summaries are retained. The sample prioritizes out-of-office replies,
          deferred follow-ups, and multi-person threads when available. Review
          the sampled classifications and any missing edge cases before enabling
          sync.
        </p>
        <div className="crm-toolbar">
          <button
            className={buttonClass("primary")}
            disabled={!!busy || coolingDown}
            onClick={() =>
              void act("Running email test drive", "test-drive", {
                action:
                  run && ["sampling", "running"].includes(run.status)
                    ? "continue"
                    : "start",
                ...(run ? { id: run.id } : {}),
              })
            }
          >
            {run && ["sampling", "running"].includes(run.status)
              ? "Continue test drive"
              : "Try it on my email"}
          </button>
          {run?.status === "complete" && (
            <button
              className={buttonClass()}
              disabled={!!busy}
              onClick={() =>
                void act("Repeating frozen sample", "test-drive", {
                  action: "repeat",
                  id: run.id,
                })
              }
            >
              Repeat same 50
            </button>
          )}
          {busy && (
            <button
              className={buttonClass()}
              onClick={() => abort.current?.abort()}
            >
              Stop and keep progress
            </button>
          )}
        </div>
        {run && (
          <p role="status">
            {run.status === "sampling"
              ? `${run.sample_scanned} messages checked · ${run.source_ids.length} eligible candidates · selecting 50 conversations`
              : `${run.status} · ${run.source_ids.length} / 50 sampled · ${run.next_item} / 50 evaluated`}
            {run.reviewed_at ? " · Reviewed" : ""}
          </p>
        )}
        {run?.error_code && (
          <p className="crm-error">
            {run.error_code === "fewer_than_50_eligible"
              ? "Fewer than 50 eligible conversations were found in the past year. Sync remains off."
              : run.error_code === "GMAIL_QUOTA_EXCEEDED"
                ? coolingDown
                  ? `Gmail paused requests until ${new Date(retryAt).toLocaleTimeString()}. Your progress is saved. Continue the test drive after that time.`
                  : "Gmail’s pause has ended. Continue the test drive from its saved progress."
                : run.error_code === "AI_CONFIGURATION_ERROR"
                  ? "The OpenAI connection is not configured correctly for this app. Check the OpenAI key and model settings, then continue. Your progress is saved."
                  : run.error_code === "deadline"
                    ? "Progress saved at a checkpoint. Continue the test drive when ready."
                    : `Test-drive status: ${run.error_code}. Continue when ready.`}
          </p>
        )}
        {run && run.results.length > 0 && (
          <div className="crm-table-scroll crm-test-results">
            <table className="crm-table">
              <thead>
                <tr>
                  <th>Conversation / evidence</th>
                  <th>Classification</th>
                  <th>Next move</th>
                  <th>Usage</th>
                </tr>
              </thead>
              <tbody>
                {run.results.map((result, i) => (
                  <tr key={`${result.threadId}:${i}`}>
                    <td>
                      <a
                        href={`https://mail.google.com/mail/u/0/#all/${encodeURIComponent(result.threadId)}`}
                        target="_blank"
                        rel="noreferrer"
                      >
                        {result.subject || "Open source"}
                      </a>
                      <small>
                        {result.people.join(", ")}
                        {result.edgeCases?.length ? (
                          <small>
                            {result.edgeCases.join(" · ").replaceAll("_", " ")}
                          </small>
                        ) : null}{" "}
                        · {result.channel}
                      </small>
                      <details>
                        <summary>Source evidence</summary>
                        {result.evidence.map((e) => (
                          <p key={e.id}>
                            {e.sender} · {dateLabel(e.date)} · {e.kind}
                          </p>
                        ))}
                      </details>
                    </td>
                    <td>
                      {result.error ? (
                        <span className="crm-error">
                          Could not classify: {result.error}
                        </span>
                      ) : (
                        <>
                          <strong>{result.classification?.label}</strong>
                          <p>{result.classification?.summary}</p>
                          <small>{result.classification?.relationship}</small>
                        </>
                      )}
                    </td>
                    <td>
                      {result.whoseMove || "Not sorted"}
                      {result.classification?.wait_until && (
                        <small>
                          {dateLabel(result.classification.wait_until)} ·{" "}
                          {result.classification.wait_reason?.replaceAll(
                            "_",
                            " ",
                          )}
                        </small>
                      )}
                      {result.classification?.date_needs_review && (
                        <small>Needs a date review</small>
                      )}
                    </td>
                    <td>
                      {result.reasoningEffort && (
                        <small>Reasoning: {result.reasoningEffort}</small>
                      )}
                      {result.usage ? (
                        <>
                          {result.unmeasuredAttempts ? (
                            <small>
                              Partial usage · {result.unmeasuredAttempts}{" "}
                              attempts unmeasured
                            </small>
                          ) : null}
                          {result.usage.input_tokens} in /{" "}
                          {result.usage.output_tokens} out
                          <small>
                            $
                            {(
                              (result.usage.input_tokens * 0.1 +
                                result.usage.output_tokens * 0.5) /
                              1000000
                            ).toFixed(6)}{" "}
                            measured
                          </small>
                        </>
                      ) : (
                        "Usage unavailable"
                      )}
                      <small>
                        {result.durationMs
                          ? `${(result.durationMs / 1000).toFixed(1)} s`
                          : ""}
                        {result.attempts
                          ? ` · ${result.attempts} attempt(s)`
                          : ""}
                      </small>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {run?.status === "complete" && !run.reviewed_at && (
          <button
            className={buttonClass("primary")}
            disabled={!!busy}
            onClick={() =>
              void act("Recording review", "test-drive", {
                action: "review",
                id: run.id,
              })
            }
          >
            I reviewed the 50 results
          </button>
        )}
        {run?.reviewed_at && (
          <p className="crm-muted">
            Review recorded. Enable sync above when you are ready.
          </p>
        )}
      </section>
      <section className="crm-settings-section">
        <h2>AI & usage today</h2>
        <p>
          OpenAI · GPT-6 Luna · Shared daily budget for sorting, repairs,
          summaries, test drives, and KITT steps.
        </p>
        <div className="crm-metrics">
          <div>
            <strong>${Number(data.usage.measured_usd).toFixed(4)}</strong>
            <span>Measured</span>
          </div>
          <div>
            <strong>${Number(data.usage.reserved_usd).toFixed(4)}</strong>
            <span>Conservative reservations</span>
          </div>
          <div>
            <strong>{data.usage.attempts}</strong>
            <span>Attempts today</span>
          </div>
        </div>
        <p className="crm-muted">
          {data.usage.unmeasured} attempts have unconfirmed cost and keep their
          maximum reservation. Day boundary: New York.
        </p>
        <Preferences key={JSON.stringify(data.config)} config={data.config} />
      </section>
      <NeverTrack items={data.excluded} />
      <SkippedPitches />
      <StageEditor
        key={JSON.stringify(data.config.stages)}
        initial={data.config.stages}
      />
      <ResourceError message={error} />
      {busy && (
        <p role="status" className="crm-running">
          {busy}… Progress is saved as it completes.
        </p>
      )}
    </>
  );
}
/** What Settings says about Wave: the business it reads, or what is wrong. */
function waveLine(wave: WaveStatus): string {
  if (wave.connected && wave.business)
    return `Connected to ${wave.business.name} · checked ${timeInNewYork(wave.checkedAt)}`;
  switch (wave.error) {
    case null:
      return "";
    case "choose_business":
      return "Choose which Wave business Motion reads.";
    default:
      return waveAccountMessage(wave.error, wave.checkedAt);
  }
}
function WaveSettings() {
  const [wave, setWave] = useState<WaveStatus | null>(null),
    [asked, setAsked] = useState(0),
    [picked, setPicked] = useState(""),
    [error, setError] = useState("");
  // Asked when this opens and again after a business is chosen, not on every
  // reload of the CRM: each question reaches Wave, and the line would be
  // rewritten, and read out again, every minute.
  useEffect(() => {
    const abort = new AbortController();
    crmApi<WaveStatus>("wave/status", undefined, undefined, abort.signal)
      .then((status) => {
        if (abort.signal.aborted) return;
        setWave(status);
        setError("");
        setPicked("");
      })
      .catch((e: Error) => {
        // What was known stays on screen; the error says it is out of date.
        if (abort.signal.aborted) return;
        setError(e.message);
        setPicked("");
      });
    return () => abort.abort();
  }, [asked]);
  async function choose(businessId: string) {
    // Shown, and the picker held, from the choice until Wave answers again.
    setPicked(businessId);
    setError("");
    try {
      const response = await fetch("/api/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          updates: [{ key: "wave_business_id", value: businessId }],
        }),
      });
      if (!response.ok)
        throw new Error(
          (await response.json().catch(() => null))?.error ??
            "Could not save the business. Try again.",
        );
      setAsked((n) => n + 1);
    } catch (e) {
      setError((e as Error).message);
      setPicked("");
    }
  }
  return (
    <section className="crm-settings-section">
      <h2>Wave</h2>
      {wave ? (
        <p role="status">{waveLine(wave)}</p>
      ) : (
        !error && <p className="crm-muted">Loading Wave status…</p>
      )}
      {wave?.error === "choose_business" && (
        <div className="crm-toolbar">
          <select
            aria-label="Wave business"
            className={inputClass}
            value={picked}
            disabled={picked !== ""}
            onChange={(e) => void choose(e.target.value)}
          >
            <option value="" disabled>
              Choose a business
            </option>
            {wave.businesses.map((business) => (
              <option key={business.id} value={business.id}>
                {business.name}
              </option>
            ))}
          </select>
        </div>
      )}
      <ResourceError message={error} />
    </section>
  );
}
function Preferences({ config }: { config: CrmSettings }) {
  const crm = useCrm(),
    [ai, setAi] = useState(config.ai_enabled),
    [proactive, setProactive] = useState(config.proactive_enabled),
    [limit, setLimit] = useState(config.ai_daily_limit),
    [budget, setBudget] = useState(Number(config.ai_daily_budget_usd)),
    [months, setMonths] = useState(config.backfill_months),
    [rhythm, setRhythm] = useState(config.rhythm_days.join(", ")),
    [error, setError] = useState("");
  return (
    <div className="crm-preferences">
      <label className="crm-check">
        <input
          type="checkbox"
          checked={ai}
          onChange={(e) => setAi(e.target.checked)}
        />
        Use AI to sort and summarize CRM activity
      </label>
      <label className="crm-check">
        <input
          type="checkbox"
          checked={proactive}
          onChange={(e) => setProactive(e.target.checked)}
        />
        Prepare upcoming meetings and refresh summaries automatically
      </label>
      <p className="crm-muted">
        Proactive work only prepares internal records. It never sends messages.
      </p>
      <div className="crm-form-grid">
        <label>
          Daily attempt cap
          <input
            type="number"
            min={0}
            max={10000}
            className={inputClass}
            value={limit}
            onChange={(e) => setLimit(Number(e.target.value))}
          />
        </label>
        <label>
          Daily spend cap (USD)
          <input
            type="number"
            min={0}
            max={100}
            step="0.1"
            className={inputClass}
            value={budget}
            onChange={(e) => setBudget(Number(e.target.value))}
          />
        </label>
        <label>
          Backfill months
          <input
            type="number"
            min={1}
            max={120}
            className={inputClass}
            value={months}
            onChange={(e) => setMonths(Number(e.target.value))}
          />
        </label>
        <label>
          Nudge rhythm (business days)
          <input
            className={inputClass}
            value={rhythm}
            onChange={(e) => setRhythm(e.target.value)}
          />
        </label>
      </div>
      <button
        className={buttonClass()}
        onClick={async () => {
          try {
            await crmApi("settings", {
              ai_enabled: ai,
              proactive_enabled: proactive,
              ai_daily_limit: limit,
              ai_daily_budget_usd: budget,
              backfill_months: months,
              rhythm_days: rhythm.split(",").map((v) => Number(v.trim())),
            });
            crm.invalidate();
            crm.notify("CRM preferences saved.");
          } catch (e) {
            setError((e as Error).message);
          }
        }}
      >
        Save preferences
      </button>
      <ResourceError message={error} />
    </div>
  );
}
/** The Never track list. An entry Spam on a Today card also blocked says so
 * beside it (D36); removing it is what unblocks it. One added here is never
 * blocked. */
function NeverTrack({
  items,
}: {
  items: Array<{ kind: string; value: string; blocked?: boolean }>;
}) {
  const crm = useCrm(),
    [kind, setKind] = useState("email"),
    [value, setValue] = useState(""),
    [error, setError] = useState("");
  async function save(item: { kind: string; value: string; remove?: boolean }) {
    try {
      await crmApi("never-track", item);
      crm.invalidate();
      setValue("");
    } catch (e) {
      setError((e as Error).message);
    }
  }
  return (
    <section className="crm-settings-section">
      <h2>Never track</h2>
      <p>Exclude an address or company domain from CRM sync.</p>
      <div className="crm-toolbar">
        <select
          aria-label="Exclusion type"
          className={inputClass}
          value={kind}
          onChange={(e) => setKind(e.target.value)}
        >
          <option value="email">Email</option>
          <option value="domain">Domain</option>
        </select>
        <input
          aria-label="Excluded email or domain"
          className={inputClass}
          value={value}
          onChange={(e) => setValue(e.target.value)}
        />
        <button
          className={buttonClass()}
          disabled={!value}
          onClick={() => void save({ kind, value })}
        >
          Exclude
        </button>
      </div>
      {items.some((item) => item.blocked) && (
        <p>
          Blocked: their new email also goes to Gmail&apos;s Spam. Removing one
          unblocks it.
        </p>
      )}
      {items.map((item) => (
        <p key={`${item.kind}:${item.value}`}>
          {item.value}
          {item.blocked && <small> · blocked</small>}{" "}
          <button
            className={buttonClass("link")}
            onClick={() =>
              // Only what names the entry: the server takes nothing else.
              void save({ kind: item.kind, value: item.value, remove: true })
            }
          >
            Remove exclusion
          </button>
        </p>
      ))}
      <ResourceError message={error} />
    </section>
  );
}
/** An address with a place to wrap after "@" and before each ".", so a long
 * one on a phone breaks between its parts rather than mid-word. */
function wrappable(address: string) {
  return address
    .split(/(?<=@)|(?=\.)/)
    .flatMap((part, n) => (n ? [<wbr key={n} />, part] : [part]));
}
/** Email kept out of the CRM as cold sales pitches, newest first, 20 at a
 * time. The section reads its own first page: Settings' answer is read by
 * Today and the record forms too, which have no use for it. */
function SkippedPitches() {
  const first = useCrmResource<PitchPage>("pitches?offset=0");
  return (
    <section className="crm-settings-section">
      <h2>Skipped as sales pitches</h2>
      <p>
        People you&apos;ve never written to who emailed to sell you something.
        They aren&apos;t in People or on Today. Reply to one, or press Track,
        and it&apos;s tracked like any other email.
      </p>
      {first.data && (
        <PitchList key={JSON.stringify(first.data)} first={first.data} />
      )}
      <ResourceError message={first.error} />
    </section>
  );
}
/** The rows from `first` on, with Show more and Track. Track brings one in:
 * the server keeps it, shows its people and the CRM is reloaded. A new
 * first page from the server starts the list again (the caller keys it). */
function PitchList({ first }: { first: PitchPage }) {
  const crm = useCrm(),
    [items, setItems] = useState(first.items),
    [total, setTotal] = useState(first.total),
    [working, setWorking] = useState(""),
    [error, setError] = useState("");
  const more = Math.min(20, total - items.length);
  async function showMore() {
    setWorking("more");
    setError("");
    try {
      const next = await crmApi<PitchPage>(`pitches?offset=${items.length}`);
      // One tracked meanwhile shifts the pages: nothing is listed twice.
      setItems((shown) => [
        ...shown,
        ...next.items.filter(
          (p) => !shown.some((s) => s.conversation_id === p.conversation_id),
        ),
      ]);
      setTotal(next.total);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setWorking("");
    }
  }
  async function track(id: string) {
    setWorking(id);
    setError("");
    try {
      await crmApi("pitch-track", { conversation_id: id });
      setItems((shown) => shown.filter((p) => p.conversation_id !== id));
      setTotal((n) => n - 1);
      crm.invalidate();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setWorking("");
    }
  }
  return (
    <>
      {items.length ? (
        <ul className="crm-pitch-list">
          {items.map((p) => (
            <li key={p.conversation_id}>
              <div>
                <p>
                  {p.name ? (
                    <>
                      {p.name}{" "}
                      <span className="crm-muted crm-pitch-address">
                        · <span>{wrappable(p.email)}</span>
                      </span>
                    </>
                  ) : (
                    wrappable(p.email)
                  )}
                </p>
                <p>
                  {p.subject}
                  {p.subject && dateLabel(p.at) ? " " : ""}
                  {dateLabel(p.at) && (
                    <span className="crm-pitch-when">
                      {p.subject ? "· " : ""}
                      {dateLabel(p.at)}
                    </span>
                  )}
                </p>
              </div>
              <button
                className={buttonClass()}
                disabled={!!working}
                onClick={() => void track(p.conversation_id)}
              >
                Track
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p>No pitches skipped yet.</p>
      )}
      {more > 0 && (
        <button
          className={buttonClass("link")}
          disabled={!!working}
          onClick={() => void showMore()}
        >
          Show {more} more
        </button>
      )}
      <ResourceError message={error} />
    </>
  );
}
function StageEditor({ initial }: { initial: Stage[] }) {
  const crm = useCrm(),
    [stages, setStages] = useState(initial),
    [error, setError] = useState("");
  return (
    <section className="crm-settings-section">
      <h2>Your pipeline stages</h2>
      <p>
        Order the stages here. Move existing deals before removing their stage.
      </p>
      {stages.map((stage, i) => (
        <div key={i} className="crm-stage-editor">
          <input
            aria-label={`Stage ${i + 1} key`}
            className={inputClass}
            value={stage.key}
            onChange={(e) =>
              setStages((all) =>
                all.map((s, n) =>
                  n === i ? { ...s, key: e.target.value } : s,
                ),
              )
            }
          />
          <input
            aria-label={`Stage ${i + 1} label`}
            className={inputClass}
            value={stage.label}
            onChange={(e) =>
              setStages((all) =>
                all.map((s, n) =>
                  n === i ? { ...s, label: e.target.value } : s,
                ),
              )
            }
          />
          <select
            aria-label={`Stage ${i + 1} type`}
            className={inputClass}
            value={stage.kind}
            onChange={(e) =>
              setStages((all) =>
                all.map((s, n) =>
                  n === i ? { ...s, kind: e.target.value as Stage["kind"] } : s,
                ),
              )
            }
          >
            {["open", "won", "lost", "parked"].map((k) => (
              <option key={k}>{k}</option>
            ))}
          </select>
          <button
            className={buttonClass("link")}
            disabled={i === 0}
            onClick={() =>
              setStages((all) => {
                const copy = [...all];
                [copy[i - 1], copy[i]] = [copy[i], copy[i - 1]];
                return copy;
              })
            }
          >
            ↑
          </button>
          <button
            className={buttonClass("link")}
            onClick={() => setStages((all) => all.filter((_, n) => n !== i))}
          >
            Remove
          </button>
        </div>
      ))}
      <div className="crm-toolbar">
        <button
          className={buttonClass()}
          onClick={() =>
            setStages((all) => [
              ...all,
              {
                key: `stage_${all.length + 1}`,
                label: "New stage",
                kind: "open",
              },
            ])
          }
        >
          Add stage
        </button>
        <button
          className={buttonClass("primary")}
          onClick={async () => {
            try {
              await crmApi("settings", { stages });
              crm.invalidate();
              crm.notify("Stages saved.");
            } catch (e) {
              setError((e as Error).message);
            }
          }}
        >
          Save stages
        </button>
      </div>
      <ResourceError message={error} />
    </section>
  );
}
