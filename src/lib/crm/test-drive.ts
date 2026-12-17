import { gmailRetryAfter } from "@/lib/gmail-quota";
import { assertOpenAIConfigured, OpenAIConfigurationError } from "@/lib/openai-responses";
import { ClassificationError, classificationFailure } from "./ai/sorter";
import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { z } from "zod";
import { withCrmRead, withCrmTransaction } from "./store/transaction";
import { neverTrack } from "./store/settings";
import {
  classify,
  PROMPT_VERSION,
  SCHEMA_VERSION,
  CLASSIFICATION_EFFORT,
  type SortInput,
  type Classification,
} from "./ai/sorter";
import { googleSources } from "./sync/google";
import {
  sourceErrorCode,
  type CrmSourceClient,
  type SourceMessage,
} from "./sync/contracts";
import {
  addresses,
  filterMessage,
  isToolkitEmail,
  messageKind,
  sourceChannel,
} from "./filters";
import { parseLinkedIn } from "./parsers/notifications";
import { dayInNewYork, addDays } from "./dates";
import { CrmError } from "./types";
interface Evidence {
  id: string;
  version: string;
  date: string;
  sender: string;
  kind: string;
}
interface Sample {
  threadId: string;
  subject: string;
  channel: string;
  people: string[];
  evidence: Evidence[];
  edgeCases?: string[];
}
interface TestRun {
  id: string;
  status: string;
  source_ids: Sample[];
  results: unknown[];
  next_item: number;
  sample_page_token: string | null;
  sample_queue: string[];
  sample_seen: string[];
  sample_exhausted: boolean;
  sample_scanned: number;
}
export async function currentTestDrive() {
  return withCrmRead(
    async (c, u) =>
      (
        await c.query(
          "SELECT * FROM crm_test_runs WHERE user_id=$1 ORDER BY started_at DESC,id DESC LIMIT 1",
          [u],
        )
      ).rows[0] ?? null,
  );
}
export async function startTestDrive(repeatId?: string) {
  if (repeatId) z.uuid().parse(repeatId);
  return withCrmTransaction(async (c, u) => {
    await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [
      `crm:test-drive:${u}`,
    ]);
    const active = (
      await c.query(
        "SELECT * FROM crm_test_runs WHERE user_id=$1 AND status IN ('sampling','running') ORDER BY started_at DESC LIMIT 1",
        [u],
      )
    ).rows[0];
    if (active) return active;
    let sources: Sample[] = [];
    if (repeatId) {
      const prior = (
        await c.query<TestRun>(
          "SELECT * FROM crm_test_runs WHERE user_id=$1 AND id=$2",
          [u, repeatId],
        )
      ).rows[0];
      if (!prior || prior.source_ids.length !== 50)
        throw new CrmError("Choose a completed 50-conversation sample.");
      sources = prior.source_ids;
    }
    return (
      await c.query(
        "INSERT INTO crm_test_runs(user_id,prompt_version,schema_version,source_ids,status) VALUES($1,$2,$3,$4,$5) RETURNING *",
        [
          u,
          PROMPT_VERSION,
          SCHEMA_VERSION,
          JSON.stringify(sources),
          sources.length ? "running" : "sampling",
        ],
      )
    ).rows[0];
  });
}
export async function reviewTestDrive(id: string) {
  z.uuid().parse(id);
  return withCrmTransaction(async (c, u) => {
    const run = await c.query(
      "UPDATE crm_test_runs SET reviewed_at=now() WHERE user_id=$1 AND id=$2 AND status='complete' AND jsonb_array_length(source_ids)=50 AND jsonb_array_length(results)=50 RETURNING id",
      [u, id],
    );
    if (!run.rowCount)
      throw new CrmError(
        "Finish the 50-conversation test drive before marking it reviewed.",
        409,
      );
    await c.query(
      "INSERT INTO crm_settings(user_id,test_drive_done_at) VALUES($1,now()) ON CONFLICT(user_id) DO UPDATE SET test_drive_done_at=now()",
      [u],
    );
    return { ok: true };
  });
}
export function sampleInput(
  messages: SourceMessage[],
  own: string[],
  excluded: Array<{ kind: string; value: string }>,
): { sample: Sample; input: SortInput } | null {
  const aliases = [
    ...own,
    ...messages
      .filter((m) => m.labels.includes("SENT"))
      .flatMap((m) => addresses(m.headers.from).map((a) => a.email)),
  ];
  const toolkit = messages.some((m) => isToolkitEmail(m, aliases));
  const allowed = messages.filter(
    (m) =>
      !filterMessage(
        m.headers,
        m.labels,
        messages.some((x) => x.labels.includes("SENT")),
        excluded,
        aliases,
        toolkit,
      ),
  );
  if (!allowed.length) return null;
  const participants = new Map<string, { name: string; email: string }>();
  let channel = "email";
  const selected = allowed.slice(-5),
    parts: SortInput["messages"] = [];
  for (const m of selected) {
    const source = sourceChannel(m.headers.from);
    let text = m.text,
      sender = m.headers.from,
      kind = messageKind(m.headers);
    if (source !== "email") {
      const parsed = parseLinkedIn(m.headers.subject, text, m.id);
      if (!parsed) continue;
      channel = parsed.channel;
      text = parsed.text;
      sender = parsed.name;
      kind = "human";
      participants.set(parsed.name, { name: parsed.name, email: "" });
    } else
      for (const person of [
        ...addresses(m.headers.from),
        ...addresses(m.headers.to),
        ...addresses(m.headers.cc),
      ])
        if (
          !aliases.includes(person.email) &&
          !person.email.endsWith("@goamaru.com")
        )
          participants.set(person.email, person);
    parts.push({
      direction:
        m.labels.includes("SENT") ||
        addresses(m.headers.from).some(
          (a) => aliases.includes(a.email) || a.email.endsWith("@goamaru.com"),
        )
          ? "out"
          : "in",
      kind,
      date: m.sentAt,
      sender,
      text,
    });
  }
  if (!parts.length || !participants.size) return null;
  return {
    sample: {
      threadId: allowed[0].threadId,
      subject: allowed.at(-1)!.headers.subject,
      channel,
      people: [...participants.values()].map((p) => p.name),
      edgeCases: [
        allowed.some((m) => messageKind(m.headers) === "out_of_office")
          ? "out_of_office"
          : "",
        parts.some((m) =>
          /circle back|reach (?:back )?out|follow up|after the|next (?:week|month)|in (?:january|february|march|april|may|june|july|august|september|october|november|december)/i.test(
            m.text,
          ),
        )
          ? "deferred_followup"
          : "",
        participants.size > 1 ? "multiple_people" : "",
        new Set([...participants.values()].map((p) => p.name.toLowerCase()))
          .size < participants.size
          ? "ambiguous_name"
          : "",
      ].filter(Boolean),
      evidence: selected.map((m) => ({
        id: m.id,
        version: m.version,
        date: m.sentAt,
        sender: m.headers.from,
        kind: messageKind(m.headers),
      })),
    },
    input: { participants: [...participants.values()], messages: parts },
  };
}
/** Only test-run metadata and usage reservations are written. No ingestion calls. */
export async function runTestDrive(
  id: string,
  options: {
    client?: CrmSourceClient;
    signal?: AbortSignal;
    deadline?: number;
  } = {},
) {
  z.uuid().parse(id);
  const owner = randomUUID();
  const run = await withCrmTransaction(
    async (c, u) =>
      (
        await c.query<TestRun>(
          "UPDATE crm_test_runs SET lock_owner=$3,lock_until=clock_timestamp()+interval '6 minutes',retry_after=NULL,error_code=NULL,updated_at=now() WHERE user_id=$1 AND id=$2 AND status IN ('sampling','running') AND (lock_until IS NULL OR lock_until<=clock_timestamp()) AND (retry_after IS NULL OR retry_after<=clock_timestamp()) RETURNING *",
          [u, id, owner],
        )
      ).rows[0],
  );
  if (!run) return currentTestDrive();
  const deadline = options.deadline ?? Date.now() + 235000,
    signal = AbortSignal.any([
      AbortSignal.timeout(Math.max(1, deadline - Date.now())),
      ...(options.signal ? [options.signal] : []),
    ]),
    canStart = () => !signal.aborted && Date.now() < deadline - 15000;
  const commit = async <T>(work: (c: PoolClient, u: string) => Promise<T>) =>
    withCrmTransaction(async (c, u) => {
      const locked = await c.query(
        "SELECT id FROM crm_test_runs WHERE user_id=$1 AND id=$2 AND lock_owner=$3 AND lock_until>clock_timestamp() FOR UPDATE",
        [u, id, owner],
      );
      if (!locked.rowCount)
        throw new CrmError("Test drive is running elsewhere.", 409);
      const result = await work(c, u);
      const valid = await c.query(
        "SELECT 1 FROM crm_test_runs WHERE user_id=$1 AND id=$2 AND lock_owner=$3 AND lock_until>clock_timestamp()",
        [u, id, owner],
      );
      if (!valid.rowCount) throw new CrmError("Test-drive lease expired.", 409);
      return result;
    });
  try {
    // A missing connection is a paused run, not 50 failed classifications.
    // Check before spending mailbox quota, even while collecting the sample.
    await assertOpenAIConfigured();
    const source = options.client ?? (await googleSources(signal)),
      profile = await source.profile(),
      exclusions = await neverTrack();
    while (run.status === "sampling" && canStart()) {
      if (
        run.source_ids.length >= 100 ||
        (run.source_ids.length >= 50 &&
          (run.sample_scanned >= 500 ||
            (run.sample_exhausted && !run.sample_queue.length)))
      ) {
        // Select edge cases first from a bounded recent candidate pool, then fill
        // chronologically. Only these 50 immutable IDs are sent for evaluation.
        const chosen = new Map<string, Sample>();
        for (const tag of [
          "out_of_office",
          "deferred_followup",
          "multiple_people",
          "ambiguous_name",
        ])
          for (const sample of run.source_ids
            .filter((s) => s.edgeCases?.includes(tag))
            .slice(0, 5))
            chosen.set(sample.threadId, sample);
        for (const sample of run.source_ids) {
          if (chosen.size >= 50) break;
          chosen.set(sample.threadId, sample);
        }
        run.source_ids = [...chosen.values()].slice(0, 50);
        await commit((c, u) =>
          c.query(
            "UPDATE crm_test_runs SET updated_at=now(),status='running',sample_queue='[]',source_ids=$3 WHERE user_id=$1 AND id=$2",
            [u, id, JSON.stringify(run.source_ids)],
          ),
        );
        run.status = "running";
        break;
      }
      if (!run.sample_queue.length) {
        if (run.sample_exhausted) {
          await commit((c, u) =>
            c.query(
              "UPDATE crm_test_runs SET updated_at=now(),status='failed',error_code='fewer_than_50_eligible' WHERE user_id=$1 AND id=$2",
              [u, id],
            ),
          );
          break;
        }
        const page = await source.listMessages(
          addDays(dayInNewYork(), -365),
          addDays(dayInNewYork(), 1),
          run.sample_page_token,
        );
        run.sample_queue = page.ids;
        run.sample_page_token = page.pageToken;
        run.sample_exhausted = !page.pageToken;
        await commit((c, u) =>
          c.query(
            "UPDATE crm_test_runs SET updated_at=now(),sample_queue=$3,sample_page_token=$4,sample_exhausted=$5 WHERE user_id=$1 AND id=$2",
            [
              u,
              id,
              JSON.stringify(run.sample_queue),
              page.pageToken,
              run.sample_exhausted,
            ],
          ),
        );
        if (!page.ids.length) continue;
      }
      const next = run.sample_queue[0];
      let sample: Sample | null = null;
      try {
        const message = await source.message(next);
        if (!run.sample_seen.includes(message.threadId)) {
          const messages = await source.thread(message.threadId);
          sample =
            sampleInput(messages, profile.aliases, exclusions)?.sample ?? null;
          run.sample_seen.push(message.threadId);
        }
      } catch (error) {
        if (sourceErrorCode(error) !== 404) throw error;
      }
      if (sample) run.source_ids.push(sample);
      run.sample_queue.shift();
      run.sample_scanned++;
      await commit((c, u) =>
        c.query(
          "UPDATE crm_test_runs SET updated_at=now(),source_ids=$3,sample_queue=$4,sample_seen=$5,sample_scanned=$6 WHERE user_id=$1 AND id=$2",
          [
            u,
            id,
            JSON.stringify(run.source_ids),
            JSON.stringify(run.sample_queue),
            JSON.stringify(run.sample_seen),
            run.sample_scanned,
          ],
        ),
      );
    }
    while (
      run.status === "running" &&
      run.next_item < run.source_ids.length &&
      canStart()
    ) {
      const sample = run.source_ids[run.next_item];
      let result: unknown;
      try {
        const current = (await source.thread(sample.threadId)).filter((m) =>
          sample.evidence.some((e) => e.id === m.id),
        );
        if (
          current.length !== sample.evidence.length ||
          current.some(
            (m) =>
              !sample.evidence.some(
                (e) => e.id === m.id && e.version === m.version,
              ),
          )
        )
          throw new CrmError(
            "The sampled source changed; repeat with a fresh sample.",
            409,
          );
        const eligible = sampleInput(current, profile.aliases, exclusions);
        if (!eligible) throw new CrmError("Source no longer eligible.");
        const output = await classify(eligible.input, "test_drive", signal);
        const v: Classification = output.value;
        result = {
          ...sample,
          classification: v,
          whoseMove: v.wait_until
            ? "Scheduled"
            : v.needs_reply
              ? "Your move"
              : eligible.input.messages.at(-1)?.direction === "out"
                ? "Waiting"
                : "None",
          usage: output.usage ?? null,
          usageId: output.usageId,
          usageIds: output.usageIds,
          unmeasuredAttempts: output.unmeasuredAttempts,
          durationMs: output.durationMs,
          reasoningEffort: output.reasoningEffort,
          attempts: output.attempts,
        };
      } catch (error) {
        if (signal.aborted) break;
        const cause =
          error instanceof ClassificationError ? error.reason : error;
        if (cause instanceof OpenAIConfigurationError) throw cause;
        // A mailbox pause is not a classification result. Keep the current item
        // and all later items pending so Continue retries the same evidence.
        if (
          !(error instanceof ClassificationError) &&
          gmailRetryAfter(error) !== null
        )
          throw error;
        result = {
          ...sample,
          error:
            cause instanceof CrmError
              ? cause.message
              : error instanceof ClassificationError
                ? classificationFailure(cause)
                : String(sourceErrorCode(cause)),
          reasoningEffort: CLASSIFICATION_EFFORT,
        };
      }
      run.results.push(result);
      run.next_item++;
      await commit((c, u) =>
        c.query(
          "UPDATE crm_test_runs SET updated_at=now(),results=$3,next_item=$4,status=CASE WHEN $4=50 THEN 'complete' ELSE 'running' END,completed_at=CASE WHEN $4=50 THEN now() ELSE NULL END,error_code=NULL WHERE user_id=$1 AND id=$2",
          [u, id, JSON.stringify(run.results), run.next_item],
        ),
      );
    }
  } catch (error) {
    await commit((c, u) =>
      c.query(
        "UPDATE crm_test_runs SET error_code=$3,retry_after=CASE WHEN $4::float8 IS NULL THEN NULL ELSE clock_timestamp()+$4*interval '1 second' END,updated_at=now() WHERE user_id=$1 AND id=$2",
        [
          u,
          id,
          signal.aborted ? "deadline" : String(sourceErrorCode(error)),
          gmailRetryAfter(error),
        ],
      ),
    );
  } finally {
    await withCrmTransaction((c, u) =>
      c.query(
        "UPDATE crm_test_runs SET lock_owner=NULL,lock_until=NULL WHERE user_id=$1 AND id=$2 AND lock_owner=$3 AND lock_until>clock_timestamp()",
        [u, id, owner],
      ),
    );
  }
  return currentTestDrive();
}
