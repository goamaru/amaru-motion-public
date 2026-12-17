import {
  linkConversationDeal,
  meetingCandidates,
  notGroup,
  takenOff,
} from "./deals";
import { createHash } from "node:crypto";
import type { PoolClient } from "pg";
import { lockLease, withSourceLease, type SourceWork } from "./source-state";
import { resolvePersonInTransaction } from "./people";
import { stillFilteredSql } from "./pitches";
import {
  addresses,
  filterMessage,
  isMachineAddress,
  isToolkitEmail,
  messageKind,
  sourceChannel,
  TOOLKIT_ONLY_SUBJECT,
} from "../filters";
import { parseLinkedIn } from "../parsers/notifications";
import type { SourceMessage, SourceEvent } from "../sync/contracts";
import { dayInNewYork, nextBusinessDay } from "../dates";
import { closedForGood, FOR_GOOD_SQL } from "../followups";
import { deletedForGood, type ThreadEmail } from "../deleted-thread";
/** Their last word as Motion knew it when conversation `x` was closed: the
 * latest email a person of theirs wrote, among those saved by then. One saved
 * later is news, however early it was sent: he pressed without it. One that
 * has since stopped counting still marks where their word was. A close made
 * for good (D36) gives way once his own email is at or after it: see where a
 * thread is filed, the one place his email can turn up. */
const THEIR_WORD_AT_CLOSE = `(SELECT max(m.sent_at) FROM crm_messages m WHERE m.user_id=x.user_id AND m.conversation_id=x.id AND m.direction='in' AND m.message_kind='human' AND m.created_at<=x.closed_at)`;
/** The receipt that says he asked to be reminded again about a conversation
 * Delete had closed (or added it to the pipeline): what is still in Trash
 * can't close it again. Keyed `deleted_kept:<conversation id>`. */
export const DELETED_KEPT = "deleted_kept";
/** Remembers that for conversation `id`. */
export async function keepDeleted(c: PoolClient, u: string, id: string) {
  await c.query(
    "INSERT INTO crm_action_receipts(user_id,action_key,action,result) VALUES($1,$2,$3,'{}') ON CONFLICT DO NOTHING",
    [u, `${DELETED_KEPT}:${id}`, DELETED_KEPT],
  );
}
export async function refreshConversation(
  c: PoolClient,
  u: string,
  id: string,
) {
  // A check-in after a long silence starts a fresh nudge cycle, including on replay.
  await c.query(
    `WITH outbound AS (SELECT sent_at,lag(sent_at) OVER(ORDER BY sent_at,id) AS previous FROM crm_messages WHERE user_id=$1 AND conversation_id=$2 AND direction='out' AND message_kind='human' AND source_available AND excluded_reason IS NULL),cycle AS (SELECT max(sent_at) AS started FROM outbound WHERE sent_at>=previous+make_interval(days=>COALESCE((SELECT gone_quiet_days FROM crm_settings WHERE user_id=$1),90))) UPDATE crm_conversations SET followup_cycle_started_at=greatest(followup_cycle_started_at,cycle.started) FROM cycle WHERE user_id=$1 AND id=$2`,
    [u, id],
  );
  // Their new email reopens a conversation he closed, unless he closed it for
  // good (No action needed, or deleted while their word was last).
  await c.query(
    `UPDATE crm_conversations x SET message_count=a.total,last_inbound_at=a.inbound,last_outbound_at=a.outbound,last_message_at=a.latest,first_message_at=a.first,
 last_direction=CASE WHEN a.inbound IS NOT NULL AND (a.outbound IS NULL OR a.inbound>a.outbound) THEN 'in' WHEN a.outbound IS NOT NULL THEN 'out' ELSE NULL END,
 human_outbound_count=(SELECT count(*) FROM crm_messages m WHERE m.user_id=x.user_id AND m.conversation_id=x.id AND m.source_available AND m.excluded_reason IS NULL AND m.message_kind='human' AND m.direction='out' AND (a.inbound IS NULL OR m.sent_at>a.inbound) AND (x.followup_cycle_started_at IS NULL OR m.sent_at>=x.followup_cycle_started_at)),
 closed_at=CASE WHEN x.closed_reason IN (${FOR_GOOD_SQL}) THEN x.closed_at WHEN a.inbound>x.closed_at THEN NULL ELSE x.closed_at END,updated_at=now()
 FROM (SELECT count(*) FILTER(WHERE source_available AND excluded_reason IS NULL)::int AS total,max(sent_at) FILTER(WHERE direction='in' AND message_kind='human' AND source_available AND excluded_reason IS NULL) AS inbound,max(sent_at) FILTER(WHERE direction='out' AND message_kind='human' AND source_available AND excluded_reason IS NULL) AS outbound,max(sent_at) FILTER(WHERE source_available AND excluded_reason IS NULL) AS latest,min(sent_at) AS first FROM crm_messages WHERE user_id=$1 AND conversation_id=$2) a WHERE x.user_id=$1 AND x.id=$2`,
    [u, id],
  );
  await c.query(
    `UPDATE crm_followup_actions a SET status='done',completed_at=now() WHERE a.user_id=$1 AND a.conversation_id=$2 AND a.status='open' AND EXISTS(SELECT 1 FROM crm_messages m WHERE m.user_id=a.user_id AND m.conversation_id=a.conversation_id AND m.direction='out' AND m.message_kind='human' AND m.source_available AND m.excluded_reason IS NULL AND m.sent_at>a.created_at)`,
    [u, id],
  );
  await c.query(
    `UPDATE crm_people p SET last_inbound_at=t.inbound,last_outbound_at=t.outbound,last_contact_at=greatest(t.inbound,t.outbound) FROM (SELECT cp.person_id,max(x.last_inbound_at) AS inbound,max(x.last_outbound_at) AS outbound FROM crm_conversation_people cp JOIN crm_conversations x ON x.user_id=cp.user_id AND x.id=cp.conversation_id WHERE cp.user_id=$1 GROUP BY cp.person_id)t WHERE p.user_id=$1 AND p.id=t.person_id`,
    [u],
  );
  await linkConversationDeal(c, u, id);
}
/** What the sorter reads of a conversation: each message, who sent it and when,
 * its text, and whether it counts. Gmail's labels and history IDs change when
 * a message is read or archived, so they are left out. */
async function contentFingerprint(c: PoolClient, u: string, id: string) {
  return (
    await c.query<{ hash: string }>(
      `SELECT md5(COALESCE(string_agg(concat_ws('|',external_id,direction,message_kind,(extract(epoch FROM sent_at)*1000)::bigint,from_value,md5(COALESCE(body_text,'')),source_available,COALESCE(excluded_reason,'')),',' ORDER BY sent_at,external_id),'')) AS hash FROM crm_messages WHERE user_id=$1 AND conversation_id=$2`,
      [u, id],
    )
  ).rows[0].hash;
}
/** A toolkit thread saved before it was recognized leaves the CRM for good:
 * archived, so nothing sorts, shows or revives it. Whoever it alone brought
 * in is hidden again, as on arrival, unless the user has touched them. */
async function archiveToolkitThread(c: PoolClient, u: string, ids: string[]) {
  await c.query(
    "UPDATE crm_conversations SET archived_at=now(),revision=revision+1,updated_at=now() WHERE user_id=$1 AND id=ANY($2::uuid[]) AND archived_at IS NULL",
    [u, ids],
  );
  await c.query(
    `UPDATE crm_people p SET hidden=true,hidden_reason='unclassified',updated_at=now() WHERE p.user_id=$1 AND NOT p.hidden AND p.source='sync' AND p.locked_fields='{}' AND p.notes=''
 AND EXISTS(SELECT 1 FROM crm_conversation_people cp WHERE cp.user_id=p.user_id AND cp.person_id=p.id AND cp.conversation_id=ANY($2::uuid[]))
 AND NOT EXISTS(SELECT 1 FROM crm_conversation_people cp JOIN crm_conversations x ON x.user_id=cp.user_id AND x.id=cp.conversation_id WHERE cp.user_id=p.user_id AND cp.person_id=p.id AND x.archived_at IS NULL AND x.message_count>0)
 AND NOT EXISTS(SELECT 1 FROM crm_meeting_people mp WHERE mp.user_id=p.user_id AND mp.person_id=p.id)
 AND NOT EXISTS(SELECT 1 FROM crm_deal_people dp WHERE dp.user_id=p.user_id AND dp.person_id=p.id)
 AND NOT EXISTS(SELECT 1 FROM crm_activity_people ap WHERE ap.user_id=p.user_id AND ap.person_id=p.id)`,
    [u, ids],
  );
}
/** Toolkit mail saved before the rule knew its subject leaves the CRM on the
 * next run, once: every thread where the user's address sent one is archived,
 * as on arrival. The receipt is keyed to the subjects, so learning a new one
 * looks again. */
export async function archiveSavedToolkitThreads(owner: string) {
  const key = `toolkit_cleanup:${createHash("sha256").update(TOOLKIT_ONLY_SUBJECT.source).digest("hex").slice(0, 16)}`;
  return withSourceLease(owner, async (c, u) => {
    const done = await c.query(
      "SELECT 1 FROM crm_action_receipts WHERE user_id=$1 AND action_key=$2",
      [u, key],
    );
    if (done.rowCount) return;
    const ids = (
      await c.query<{ id: string }>(
        "SELECT DISTINCT x.id FROM crm_conversations x JOIN crm_messages m ON m.user_id=x.user_id AND m.conversation_id=x.id WHERE x.user_id=$1 AND x.archived_at IS NULL AND m.direction='out' AND btrim(m.subject)~*$2",
        [u, TOOLKIT_ONLY_SUBJECT.source],
      )
    ).rows.map((row) => row.id);
    if (ids.length) await archiveToolkitThread(c, u, ids);
    await c.query(
      "INSERT INTO crm_action_receipts(user_id,action_key,action,result) VALUES($1,$2,'toolkit_cleanup',$3)",
      [u, key, JSON.stringify({ archived: ids.length })],
    );
  });
}
export async function ingestGmailThread(
  owner: string,
  work: SourceWork | null,
  messages: SourceMessage[],
  own: string[],
) {
  return withSourceLease(owner, async (c, u) => {
    await lockLease(c, u, owner);
    return ingestThreadMessages(c, u, work, messages, own);
  });
}
/**
 * Records one Gmail thread inside the caller's owner transaction: the sync
 * under its lease, or a send from Motion under the owner's write lock alone.
 * Returns the conversations it touched.
 */
export async function ingestThreadMessages(
  c: PoolClient,
  u: string,
  work: SourceWork | null,
  messages: SourceMessage[],
  own: string[],
): Promise<string[]> {
  const never = (
    await c.query<{ kind: string; value: string }>(
      "SELECT kind,value FROM crm_never_track WHERE user_id=$1",
      [u],
    )
  ).rows;
  own = [
    ...new Set([
      ...own,
      ...messages
        .filter((m) => m.labels.includes("SENT"))
        .flatMap((m) => addresses(m.headers.from).map((a) => a.email)),
    ]),
  ];
  const hasSent = messages.some(
    (m) =>
      m.labels.includes("SENT") ||
      addresses(m.headers.from).some((a) => own.includes(a.email)),
  );
  const toolkit = messages.some((m) => isToolkitEmail(m, own));
  /** His own email: from one of his addresses, or one Gmail holds as sent. */
  const sentByHim = (m: SourceMessage) => {
    const from = addresses(m.headers.from)[0]?.email ?? "";
    return (
      own.includes(from) ||
      from.endsWith("@goamaru.com") ||
      m.labels.includes("SENT")
    );
  };
  const touched = new Set<string>();
  // Each conversation's content before this pass, taken before its first
  // write: a replay, or a message read or archived, leaves it as it was.
  const before = new Map<string, string>();
  const remember = async (ids: string[]) => {
    for (const id of ids)
      if (!before.has(id)) before.set(id, await contentFingerprint(c, u, id));
  };
  // The oldest email of this thread's conversation that counted before this
  // pass. One older than it, counting afterwards, came back out of Trash.
  const oldestBefore = messages.length
    ? ((
        await c.query<{ oldest: Date | null }>(
          "SELECT min(m.sent_at) AS oldest FROM crm_messages m JOIN crm_conversations x ON x.user_id=m.user_id AND x.id=m.conversation_id WHERE m.user_id=$1 AND x.channel='email' AND x.external_id=$2 AND m.source_available AND m.excluded_reason IS NULL",
          [u, messages[0].threadId],
        )
      ).rows[0]?.oldest ?? null)
    : null;
  // The "Who is…?" questions this thread waits on. Answering one sends back
  // through sync only the email waiting on it.
  const waitingOn = new Set<string>();
  for (const m of messages) {
    const excluded = filterMessage(
      m.headers,
      m.labels,
      hasSent,
      never,
      own,
      toolkit,
    );
    // Texts saved before D26 stay exactly as they were.
    if (excluded === "google_voice") continue;
    // Gmail never changes a sent message, so this version stays the same when
    // the message is read or archived (its history ID and labels change).
    const sourceVersion = createHash("sha256")
      .update(JSON.stringify([m.sentAt, m.headers]))
      .digest("hex");
    if (excluded) {
      await remember(
        (
          await c.query<{ conversation_id: string }>(
            "SELECT conversation_id FROM crm_messages WHERE user_id=$1 AND external_id=$2",
            [u, m.id],
          )
        ).rows.map((row) => row.conversation_id),
      );
      const changed = await c.query<{ conversation_id: string }>(
        "UPDATE crm_messages SET source_available=true,excluded_reason=$3,source_version=$4 WHERE user_id=$1 AND external_id=$2 RETURNING conversation_id",
        [u, m.id, excluded, sourceVersion],
      );
      changed.rows.forEach((row) => touched.add(row.conversation_id));
      continue;
    }
    const source = sourceChannel(m.headers.from),
      notice =
        source === "linkedin"
          ? parseLinkedIn(m.headers.subject, m.text, m.id)
          : null;
    if (source !== "email" && !notice) throw new Error("notification_parse");
    const participants = notice
      ? []
      : [
          ...addresses(m.headers.from),
          ...addresses(m.headers.to),
          ...addresses(m.headers.cc),
        ].filter(
          (p) =>
            !own.includes(p.email) &&
            !p.email.endsWith("@goamaru.com") &&
            !isMachineAddress(p.email),
        );
    const unique = [
      ...new Map(participants.map((p) => [p.email, p])).values(),
    ].slice(0, 50);
    const people: string[] = [];
    if (notice) {
      const resolution = await resolvePersonInTransaction(c, u, {
        name: notice.name,
        identities: notice.identity ? [notice.identity] : [],
        source: "linkedin",
      });
      if (resolution.status === "review") {
        waitingOn.add(resolution.reviewId);
        continue;
      }
      if (resolution.status === "created" || resolution.status === "matched")
        people.push(resolution.person.id);
    } else
      for (const participant of unique) {
        const result = await resolvePersonInTransaction(c, u, {
          name: participant.name,
          identities: [{ kind: "email", value: participant.email }],
          source: "sync",
        });
        if (result.status === "created" || result.status === "matched")
          people.push(result.person.id);
        else if (result.status === "review") waitingOn.add(result.reviewId);
      }
    if (!people.length) continue;
    const channel = notice?.channel ?? "email",
      external = notice
        ? `${notice.identity?.value ?? notice.name.toLowerCase()}`
        : m.threadId;
    const conversation = (
      await c.query<{ id: string }>(
        `INSERT INTO crm_conversations(user_id,channel,external_id,subject) VALUES($1,$2,$3,$4) ON CONFLICT(user_id,channel,external_id) DO UPDATE SET subject=EXCLUDED.subject WHERE crm_conversations.archived_at IS NULL RETURNING id`,
        [u, channel, external, m.headers.subject.slice(0, 500)],
      )
    ).rows[0];
    if (!conversation) continue;
    await remember([conversation.id]);
    touched.add(conversation.id);
    const from = addresses(m.headers.from)[0]?.email ?? "",
      direction = notice ? "in" : sentByHim(m) ? "out" : "in";
    await c.query(
      `INSERT INTO crm_messages(user_id,conversation_id,channel,external_id,direction,sent_at,from_value,to_values,subject,body_text,message_kind,source_version,source_thread_id,provenance) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) ON CONFLICT(user_id,channel,external_id) DO UPDATE SET direction=EXCLUDED.direction,sent_at=EXCLUDED.sent_at,body_text=EXCLUDED.body_text,message_kind=EXCLUDED.message_kind,source_available=true,excluded_reason=NULL,source_version=EXCLUDED.source_version,updated_at=now()`,
      [
        u,
        conversation.id,
        channel,
        m.id,
        direction,
        m.sentAt,
        notice?.identity?.value ?? from,
        addresses(m.headers.to + "," + m.headers.cc).map((a) => a.email),
        m.headers.subject.slice(0, 500),
        notice?.text ?? null,
        notice ? "human" : messageKind(m.headers),
        sourceVersion,
        m.threadId,
        notice?.provenance ?? "source",
      ],
    );
    await c.query(
      `INSERT INTO crm_conversation_people(user_id,conversation_id,person_id) SELECT $1,$2,id FROM unnest($3::uuid[]) id ON CONFLICT DO NOTHING`,
      [u, conversation.id, people],
    );
  }
  if (messages.length) {
    const args = [u, messages[0].threadId, messages.map((m) => m.id)];
    await remember(
      (
        await c.query<{ conversation_id: string }>(
          "SELECT DISTINCT conversation_id FROM crm_messages WHERE user_id=$1 AND source_thread_id=$2 AND NOT(external_id=ANY($3::text[]))",
          args,
        )
      ).rows.map((row) => row.conversation_id),
    );
    const missing = await c.query<{ conversation_id: string }>(
      "UPDATE crm_messages SET source_available=false WHERE user_id=$1 AND source_thread_id=$2 AND NOT(external_id=ANY($3::text[])) RETURNING conversation_id",
      args,
    );
    missing.rows.forEach((m) => touched.add(m.conversation_id));
  }
  // Delete (D36): what Trash holds says whether he is finished with this
  // conversation. Read off the thread Gmail handed over, so it costs no call
  // and it doesn't matter where, or how long ago, he deleted. LinkedIn's
  // alert emails are left out: their conversation stands for the person.
  if (messages.length) {
    const emails: ThreadEmail[] = messages
      .filter((m) => sourceChannel(m.headers.from) === "email")
      .map((m) => {
        const leftOut = (labels: string[]) =>
          filterMessage(m.headers, labels, hasSent, never, own, toolkit);
        return {
          sentAt: m.sentAt,
          direction: sentByHim(m) ? "out" : "in",
          human: messageKind(m.headers) === "human",
          trashed:
            m.labels.includes("TRASH") &&
            leftOut(m.labels.filter((label) => label !== "TRASH")) === null,
          counts: leftOut(m.labels) === null,
        };
      });
    const row = (
      await c.query<{
        id: string;
        closed_at: string | null;
        closed_reason: string | null;
        reached_out: Date | null;
        their_word: Date | null;
        kept: boolean;
      }>(
        // `reached_out`: his latest reach-out that is no email. `kept`: he
        // asked to be reminded again after a Delete (see followupAction).
        `SELECT x.id,x.closed_at,x.closed_reason,GREATEST(x.reply_confirmed_at,x.replied_elsewhere_at) AS reached_out,${THEIR_WORD_AT_CLOSE} AS their_word,EXISTS(SELECT 1 FROM crm_action_receipts r WHERE r.user_id=x.user_id AND r.action_key='${DELETED_KEPT}:'||x.id::text) AS kept FROM crm_conversations x WHERE x.user_id=$1 AND x.channel='email' AND x.external_id=$2 AND x.archived_at IS NULL FOR UPDATE OF x`,
        [u, messages[0].threadId],
      )
    ).rows[0];
    if (row) {
      const words = emails.filter((m) => m.human && (m.trashed || m.counts));
      const finished = deletedForGood(emails, row.reached_out);
      // His latest email, in Trash or not: one he sent from Gmail and deleted
      // before Motion read it is never saved, and only this thread shows it.
      const his = words
        .filter((m) => m.direction === "out")
        .reduce<number | null>(
          (latest, m) => Math.max(latest ?? -Infinity, Date.parse(m.sentAt)),
          null,
        );
      const hisWordSince =
        closedForGood(row) &&
        his !== null &&
        (!row.their_word || his >= row.their_word.getTime());
      // Out of Trash: nothing of it is in Trash now, and an email older than
      // any that counted before is back. With nothing in Trash and nothing
      // older back, Gmail emptied Trash, and that undoes nothing.
      const restored =
        !words.some((m) => m.trashed) &&
        emails.some(
          (m) =>
            m.counts &&
            (!oldestBefore || Date.parse(m.sentAt) < oldestBefore.getTime()),
        );
      // Closed only once an email of theirs has arrived since: until then
      // nothing shows, and a Done he pressed before deleting stays as it was.
      // Not over a for-good close, nor after Remind me again.
      const close =
        finished &&
        words.some((m) => m.counts) &&
        !closedForGood(row) &&
        !row.kept;
      // His word is the later one, or Trash no longer says he is finished:
      // as if never closed.
      const lift =
        hisWordSince ||
        (!finished &&
          !!row.closed_at &&
          row.closed_reason === "deleted" &&
          (words.some((m) => m.trashed) || restored));
      if (close || lift) {
        await remember([row.id]);
        await c.query(
          `UPDATE crm_conversations SET closed_at=${close ? "now()" : "NULL"},closed_reason=${close ? "'deleted'" : "NULL"},revision=revision+1,updated_at=now() WHERE user_id=$1 AND id=$2`,
          [u, row.id],
        );
        touched.add(row.id);
      }
    }
  }
  await settleConversations(c, u, touched, before);
  if (toolkit && touched.size) await archiveToolkitThread(c, u, [...touched]);
  if (work)
    await c.query(
      "UPDATE crm_sync_work SET status=$3,review_ids=$4::uuid[],last_error_code=NULL,updated_at=now() WHERE user_id=$1 AND id=$2",
      [
        u,
        work.id,
        waitingOn.size ? "review" : "done",
        waitingOn.size ? [...waitingOn] : null,
      ],
    );
  return [...touched];
}
/** Each conversation a pass wrote to, given its content from before. */
async function settleConversations(
  c: PoolClient,
  u: string,
  touched: Iterable<string>,
  before: Map<string, string>,
) {
  for (const id of touched) {
    const fingerprint = await contentFingerprint(c, u, id);
    // New content goes back to the sorter; until its answer is in, the last
    // one stays in force (see sortHolds). A filtered pitch that still passes
    // the checks that need no AI, its new emails and people counted, stays
    // out while it waits, so a "just bumping this" never flashes on Today.
    // His reply, or someone known joining, shows it at once and clears the
    // mark.
    if (fingerprint !== before.get(id))
      await c.query(
        `UPDATE crm_conversations x SET source_version=$3,revision=revision+1,ai_status='pending',ai_attempts=0,ai_next_attempt_at=NULL,is_business=CASE WHEN x.is_business THEN true WHEN s.held THEN false ELSE NULL END,hidden=x.hidden_by_user OR s.held,pitch=CASE WHEN x.pitch='filtered' AND NOT s.held THEN NULL ELSE x.pitch END,updated_at=now() FROM (SELECT ${stillFilteredSql("y")} AS held FROM crm_conversations y WHERE y.user_id=$1 AND y.id=$2) s WHERE x.user_id=$1 AND x.id=$2 AND x.source_version<>$3`,
        [u, id, fingerprint],
      );
    await refreshConversation(c, u, id);
  }
}
/**
 * Mail Gmail's history says went to Trash or Spam stops counting, as reading
 * it again would make it (filterMessage), without the download. A message
 * already left out stays as it is. Gmail's later word on the same message,
 * such as a restore, stands instead of this one.
 */
export async function excludeTrashedMessage(owner: string, work: SourceWork) {
  return withSourceLease(owner, async (c, u) => {
    await lockLease(c, u, owner);
    const later = await c.query(
      "SELECT 1 FROM crm_sync_work w WHERE w.user_id=$1 AND w.source='gmail' AND w.external_id=$2 AND w.created_at>(SELECT created_at FROM crm_sync_work WHERE user_id=$1 AND id=$3) LIMIT 1",
      [u, work.external_id, work.id],
    );
    if (!later.rowCount) {
      const counting = (
        await c.query<{ conversation_id: string }>(
          "SELECT DISTINCT conversation_id FROM crm_messages WHERE user_id=$1 AND external_id=$2 AND source_available AND excluded_reason IS NULL",
          [u, work.external_id],
        )
      ).rows.map((row) => row.conversation_id);
      const before = new Map<string, string>();
      for (const id of counting)
        before.set(id, await contentFingerprint(c, u, id));
      await c.query(
        "UPDATE crm_messages SET excluded_reason='label_excluded' WHERE user_id=$1 AND external_id=$2 AND source_available AND excluded_reason IS NULL",
        [u, work.external_id],
      );
      await settleConversations(c, u, counting, before);
    }
    await c.query(
      "UPDATE crm_sync_work SET status='done',last_error_code=NULL,updated_at=now() WHERE user_id=$1 AND id=$2",
      [u, work.id],
    );
  });
}
/** Gmail no longer has the thread at all (deleted for good, say): each of its
 * emails is gone, and with none left there is nothing for the AI to sort. */
export async function markThreadUnavailable(
  owner: string,
  conversationId: string,
) {
  return withSourceLease(owner, async (c, u) => {
    await lockLease(c, u, owner);
    const gone = await c.query(
      "UPDATE crm_messages SET source_available=false WHERE user_id=$1 AND conversation_id=$2 AND channel='email' AND source_available RETURNING id",
      [u, conversationId],
    );
    if (!gone.rowCount) return;
    await c.query(
      "UPDATE crm_conversations SET revision=revision+1 WHERE user_id=$1 AND id=$2",
      [u, conversationId],
    );
    await refreshConversation(c, u, conversationId);
  });
}
export async function markSourceUnavailable(owner: string, work: SourceWork) {
  return withSourceLease(owner, async (c, u) => {
    await lockLease(c, u, owner);
    if (work.source === "gmail") {
      // Only a message that was still there changes the conversation.
      const rows = await c.query<{ conversation_id: string }>(
        "UPDATE crm_messages SET source_available=false WHERE user_id=$1 AND external_id=$2 AND source_available RETURNING conversation_id",
        [u, work.external_id],
      );
      for (const row of rows.rows) {
        await c.query(
          "UPDATE crm_conversations SET ai_status='pending',revision=revision+1 WHERE user_id=$1 AND id=$2",
          [u, row.conversation_id],
        );
        await refreshConversation(c, u, row.conversation_id);
      }
    } else {
      const rows = await c.query<{ id: string }>(
        "UPDATE crm_meetings SET eligible=false,status='cancelled' WHERE user_id=$1 AND google_event_id=$2 RETURNING id",
        [u, work.external_id],
      );
      for (const row of rows.rows)
        await c.query(
          "UPDATE crm_followup_actions SET status='cancelled' WHERE user_id=$1 AND meeting_id=$2 AND status='open'",
          [u, row.id],
        );
    }
    await c.query(
      "UPDATE crm_sync_work SET status='done',updated_at=now() WHERE user_id=$1 AND id=$2",
      [u, work.id],
    );
  });
}
export async function ingestCalendarEvent(
  owner: string,
  work: SourceWork,
  event: SourceEvent,
) {
  return withSourceLease(owner, async (c, u) => {
    await lockLease(c, u, owner);
    const external = event.attendees.filter(
      (a) =>
        !a.self &&
        !a.resource &&
        a.response !== "declined" &&
        !a.email.endsWith("@goamaru.com") &&
        !isMachineAddress(a.email),
    );
    const eligible =
      event.status !== "cancelled" &&
      (event.organizerSelf || event.selfResponse === "accepted") &&
      external.length > 0;
    const generation = work.source_version.split("|")[0];
    const previous = (
      await c.query<{ ends_at: string }>(
        "SELECT ends_at FROM crm_meetings WHERE user_id=$1 AND google_event_id=$2",
        [u, event.id],
      )
    ).rows[0];
    const row = (
      await c.query<{ id: string }>(
        `INSERT INTO crm_meetings(user_id,google_event_id,title,starts_at,ends_at,status,organizer_email,attendee_emails,eligible,sync_generation,source_version) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) ON CONFLICT(user_id,google_event_id) DO UPDATE SET title=EXCLUDED.title,starts_at=CASE WHEN EXCLUDED.starts_at>'1970-01-02' THEN EXCLUDED.starts_at ELSE crm_meetings.starts_at END,ends_at=CASE WHEN EXCLUDED.ends_at>'1970-01-02' THEN EXCLUDED.ends_at ELSE crm_meetings.ends_at END,status=EXCLUDED.status,attendee_emails=EXCLUDED.attendee_emails,eligible=EXCLUDED.eligible,sync_generation=COALESCE(EXCLUDED.sync_generation,crm_meetings.sync_generation),source_version=EXCLUDED.source_version,updated_at=now() RETURNING id`,
        [
          u,
          event.id,
          event.title.slice(0, 500),
          event.startsAt,
          event.endsAt,
          event.status,
          event.organizer,
          external.map((a) => a.email),
          eligible,
          generation === "delta" ? null : generation,
          event.version,
        ],
      )
    ).rows[0];
    await c.query(
      "DELETE FROM crm_meeting_people WHERE user_id=$1 AND meeting_id=$2",
      [u, row.id],
    );
    if (eligible)
      for (const attendee of external) {
        const result = await resolvePersonInTransaction(c, u, {
          name: attendee.name,
          identities: [{ kind: "email", value: attendee.email }],
          source: "calendar",
        });
        if (result.status === "created" || result.status === "matched") {
          await c.query(
            "INSERT INTO crm_meeting_people(user_id,meeting_id,person_id) VALUES($1,$2,$3) ON CONFLICT DO NOTHING",
            [u, row.id, result.person.id],
          );
        }
      }
    if (eligible) {
      // A meeting from before a deal was made goes on it only as the deal's
      // older email does (D39).
      const candidates = await meetingCandidates(c, u, row.id);
      if (candidates.length === 1) {
        await c.query(
          "UPDATE crm_meetings SET deal_id=COALESCE(deal_id,$3) WHERE user_id=$1 AND id=$2",
          [u, row.id, candidates[0].id],
        );
        // Its people join the deal it's on, but a group meeting's don't
        // (D39).
        await c.query(
          `INSERT INTO crm_deal_people(user_id,deal_id,person_id,role) SELECT mp.user_id,m.deal_id,mp.person_id,'involved' FROM crm_meeting_people mp JOIN crm_meetings m ON m.user_id=mp.user_id AND m.id=mp.meeting_id WHERE mp.user_id=$1 AND mp.meeting_id=$2 AND m.deal_id IS NOT NULL AND NOT ${takenOff("mp.user_id", "m.deal_id", "mp.person_id")} AND ${notGroup("meeting", "$1", "$2")} ON CONFLICT DO NOTHING`,
          [u, row.id],
        );
      }
    }
    if (!eligible)
      await c.query(
        "UPDATE crm_followup_actions SET status='cancelled' WHERE user_id=$1 AND meeting_id=$2 AND status='open'",
        [u, row.id],
      );
    else
      await c.query(
        `INSERT INTO crm_followup_actions(user_id,kind,meeting_id,source_key,due_on) VALUES($1,'meeting_recap',$2,$3,$4) ON CONFLICT(user_id,kind,source_key) DO UPDATE SET due_on=CASE WHEN crm_followup_actions.due_on>COALESCE($5::date,EXCLUDED.due_on) THEN crm_followup_actions.due_on ELSE EXCLUDED.due_on END,status=CASE WHEN crm_followup_actions.status='cancelled' THEN 'open' ELSE crm_followup_actions.status END`,
        [
          u,
          row.id,
          event.id,
          nextBusinessDay(dayInNewYork(event.endsAt)),
          previous ? nextBusinessDay(dayInNewYork(previous.ends_at)) : null,
        ],
      );
    await c.query(
      "UPDATE crm_sync_work SET status='done',updated_at=now() WHERE user_id=$1 AND id=$2",
      [u, work.id],
    );
  });
}
export async function reconcileCalendar(owner: string, work: SourceWork) {
  return withSourceLease(owner, async (c, u) => {
    const state = await lockLease(c, u, owner);
    if (state.calendar_sync_generation === work.source_version) {
      const pending = await c.query(
        "SELECT 1 FROM crm_sync_work WHERE user_id=$1 AND source='calendar' AND source_version LIKE $2 AND status<>'done' LIMIT 1",
        [u, `${work.source_version}|%`],
      );
      if (pending.rowCount) return false;
      await c.query(
        "UPDATE crm_meetings SET eligible=false,status='cancelled',updated_at=now() WHERE user_id=$1 AND starts_at>=$2 AND starts_at<$3 AND sync_generation IS DISTINCT FROM $4::uuid",
        [
          u,
          state.calendar_window_after,
          state.calendar_window_before,
          work.source_version,
        ],
      );
      await c.query(
        "UPDATE crm_followup_actions a SET status='cancelled' FROM crm_meetings m WHERE a.user_id=$1 AND m.user_id=a.user_id AND m.id=a.meeting_id AND NOT m.eligible AND a.status='open'",
        [u],
      );
    }
    await c.query(
      "UPDATE crm_sync_work SET status='done' WHERE user_id=$1 AND id=$2",
      [u, work.id],
    );
    return true;
  });
}
