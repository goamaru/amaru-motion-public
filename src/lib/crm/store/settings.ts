import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { z } from "zod";
import { withCrmRead, withCrmTransaction } from "./transaction";
import { normalizeEmail, registrableDomain, workDomain } from "../identity";
import type { BlockedSender } from "../blocked-sender";
import { CrmError, type CrmSettings } from "../types";
export const stageSchema = z.strictObject({
  key: z.string().regex(/^[a-z][a-z0-9_]{0,39}$/),
  label: z.string().trim().min(1).max(50),
  kind: z.enum(["open", "won", "lost", "parked"]),
});
const settingsSchema = z.strictObject({
  sync_enabled: z.boolean().optional(),
  ai_enabled: z.boolean().optional(),
  proactive_enabled: z.boolean().optional(),
  rhythm_days: z.array(z.int().min(1).max(90)).length(3).optional(),
  gone_quiet_days: z.int().min(14).max(365).optional(),
  backfill_months: z.int().min(1).max(120).optional(),
  ai_daily_limit: z.int().min(0).max(10000).optional(),
  ai_daily_budget_usd: z.number().min(0).max(100).optional(),
  ai_max_input_tokens: z.int().min(1024).max(16000).optional(),
  ai_max_output_tokens: z.int().min(512).max(4096).optional(),
  stages: z.array(stageSchema).min(2).max(20).optional(),
});
export async function settings() {
  const existing = await withCrmRead(
    async (c, u) =>
      (
        await c.query<CrmSettings>(
          "SELECT * FROM crm_settings WHERE user_id=$1",
          [u],
        )
      ).rows[0],
  );
  if (existing) return existing;
  // First use only: the default row needs the owner's write lock.
  return withCrmTransaction(async (c, u) => {
    await c.query(
      "INSERT INTO crm_settings(user_id) VALUES($1) ON CONFLICT DO NOTHING",
      [u],
    );
    const row = await c.query<CrmSettings>(
      "SELECT * FROM crm_settings WHERE user_id=$1",
      [u],
    );
    return row.rows[0];
  });
}
export async function updateCrmSettings(input: unknown) {
  const value = settingsSchema.parse(input);
  return withCrmTransaction(async (c, u) => {
    await c.query(
      "INSERT INTO crm_settings(user_id) VALUES($1) ON CONFLICT DO NOTHING",
      [u],
    );
    const row = (
      await c.query<CrmSettings>(
        "SELECT * FROM crm_settings WHERE user_id=$1 FOR UPDATE",
        [u],
      )
    ).rows[0];
    if (value.sync_enabled && !row.test_drive_done_at)
      throw new CrmError(
        "Review a completed test drive before enabling sync.",
        409,
      );
    if (value.stages) {
      if (!value.stages.some((s) => s.kind === "open"))
        throw new CrmError("Keep at least one open deal stage.");
      if (new Set(value.stages.map((s) => s.key)).size !== value.stages.length)
        throw new CrmError("Stage keys must be unique.");
      const used = await c.query<{ stage: string }>(
        "SELECT DISTINCT stage FROM crm_deals WHERE user_id=$1 AND archived_at IS NULL",
        [u],
      );
      if (
        used.rows.some(
          (s) => !value.stages!.some((next) => next.key === s.stage),
        )
      )
        throw new CrmError(
          "Move deals out of a stage before removing it.",
          409,
        );
    }
    const entries = Object.entries(value);
    if (entries.length) {
      const args: unknown[] = [u];
      const updates = entries.map(([key, v]) => {
        args.push(key === "stages" ? JSON.stringify(v) : v);
        return `${key}=$${args.length}${key === "stages" ? "::jsonb" : ""}`;
      });
      await c.query(
        `UPDATE crm_settings SET ${updates.join(",")},updated_at=now() WHERE user_id=$1`,
        args,
      );
    }
    // New stages apply from each conversation's next sort. An answer worked
    // out with the old ones is not applied; Today keeps every card as it is.
    if (value.stages)
      await c.query(
        "UPDATE crm_conversations SET revision=revision+1 WHERE user_id=$1 AND NOT hidden_by_user",
        [u],
      );
    return { ...row, ...value };
  });
}
/** The Never track list. A blocked entry is one Spam on a Today card also
 * blocked (D36): Settings says so beside it. */
export async function neverTrack() {
  return withCrmRead(
    async (c, u) =>
      (
        await c.query<{ kind: string; value: string; blocked: boolean }>(
          "SELECT kind,value,blocked_at IS NOT NULL AS blocked FROM crm_never_track WHERE user_id=$1 ORDER BY kind,value",
          [u],
        )
      ).rows,
  );
}
/** The entries Spam blocked, and when: the mail check moves their new email
 * to Gmail's Spam (see blockedEmail). */
export async function blockedSenders(): Promise<BlockedSender[]> {
  return withCrmRead(
    async (c, u) =>
      (
        await c.query<BlockedSender>(
          "SELECT kind,value,blocked_at FROM crm_never_track WHERE user_id=$1 AND blocked_at IS NOT NULL ORDER BY kind,value",
          [u],
        )
      ).rows,
  );
}
/** Settings' Never track: adds an entry, never blocked, or removes one,
 * which also unblocks it. */
export async function setNeverTrack(input: unknown) {
  const item = z
    .strictObject({
      kind: z.enum(["email", "domain"]),
      value: z.string().max(320),
      remove: z.boolean().optional(),
      // Read and ignored: a Settings page loaded before entries said whether
      // they are blocked sends an entry back whole.
      blocked: z.boolean().optional(),
    })
    .parse(input);
  const normalized =
    item.kind === "email"
      ? normalizeEmail(item.value)
      : registrableDomain(item.value);
  if (!normalized) throw new CrmError("Enter a valid email or domain.");
  return withCrmTransaction(async (c, u) => {
    if (item.remove) {
      await c.query(
        "DELETE FROM crm_never_track WHERE user_id=$1 AND kind=$2 AND value=$3",
        [u, item.kind, normalized],
      );
      const freed = (
        await c.query<{ id: string }>(
          `UPDATE crm_people p SET hidden=true,hidden_reason='unclassified' WHERE user_id=$1 AND hidden_reason='never_track' AND NOT EXISTS(SELECT 1 FROM crm_person_identities i JOIN crm_never_track n ON n.user_id=i.user_id AND (n.kind='email' AND n.value=i.value OR n.kind='domain' AND (i.value LIKE '%@'||n.value OR i.value LIKE '%.'||n.value)) WHERE i.user_id=p.user_id AND i.person_id=p.id AND i.kind='email') RETURNING id`,
          [u],
        )
      ).rows.map((p) => p.id);
      // As a sort would have left them: shown when in a business conversation.
      await c.query(
        `UPDATE crm_people p SET hidden=false,hidden_reason=NULL WHERE user_id=$1 AND id=ANY($2::uuid[]) AND NOT('hidden'=ANY(locked_fields)) AND EXISTS(SELECT 1 FROM crm_conversation_people cp JOIN crm_conversations x ON x.user_id=cp.user_id AND x.id=cp.conversation_id WHERE cp.user_id=p.user_id AND cp.person_id=p.id AND x.is_business AND x.archived_at IS NULL AND NOT x.hidden_by_user)`,
        [u, freed],
      );
      // Their conversations come back with their last answer, so the cards
      // return where they were. Nobody else's conversations change.
      await c.query(
        `UPDATE crm_conversations x SET hidden=hidden_by_user OR is_business IS FALSE,revision=revision+1 WHERE user_id=$1 AND EXISTS(SELECT 1 FROM crm_conversation_people cp WHERE cp.user_id=x.user_id AND cp.conversation_id=x.id AND cp.person_id=ANY($2::uuid[])) AND NOT EXISTS(SELECT 1 FROM crm_conversation_people cp JOIN crm_people p ON p.user_id=cp.user_id AND p.id=cp.person_id WHERE cp.user_id=x.user_id AND cp.conversation_id=x.id AND p.hidden_reason='never_track')`,
        [u, freed],
      );
      // Revisit sources filtered before identities were created.
      await readMailboxAgain(c, u);
    } else {
      await c.query(
        "INSERT INTO crm_never_track(user_id,kind,value) VALUES($1,$2,$3) ON CONFLICT DO NOTHING",
        [u, item.kind, normalized],
      );
      await c.query(
        `UPDATE crm_people p SET hidden=true,hidden_reason='never_track',updated_at=now() WHERE user_id=$1 AND EXISTS(SELECT 1 FROM crm_person_identities i WHERE i.user_id=p.user_id AND i.person_id=p.id AND i.kind='email' AND (i.value=$3 OR ($2='domain' AND (i.value LIKE '%@'||$3 OR i.value LIKE '%.'||$3))))`,
        [u, item.kind, normalized],
      );
      await c.query(
        `UPDATE crm_conversations x SET hidden=true,revision=revision+1 WHERE user_id=$1 AND EXISTS(SELECT 1 FROM crm_conversation_people cp JOIN crm_people p ON p.user_id=cp.user_id AND p.id=cp.person_id WHERE cp.user_id=x.user_id AND cp.conversation_id=x.id AND p.hidden_reason='never_track')`,
        [u],
      );
    }
    return { ok: true };
  });
}
/** Sync skips a never-tracked address's mail without keeping it, so once
 * an entry goes, the next enabled run acquires a new recovery cursor and
 * reads the whole import window again (this also fences any in-flight
 * classifier). Gmail's search matches addresses differently from Motion
 * (dots, +tags, subdomains), so searching for one address alone could miss
 * mail. Only new content is sorted again. */
async function readMailboxAgain(c: PoolClient, u: string) {
  await c.query(
    "UPDATE crm_sync_state SET gmail_history_id=NULL,gmail_recovery_history_id=NULL,backfill_status='not_started',backfill_page_token=NULL,revision=revision+1 WHERE user_id=$1",
    [u],
  );
}
/** The people on a conversation, by name as its card lists them: every email
 * address they have, and whether they wrote any of it. */
async function conversationPeople(
  c: PoolClient,
  u: string,
  id: string,
  forUpdate = false,
) {
  const found = await c.query(
    `SELECT 1 FROM crm_conversations WHERE user_id=$1 AND id=$2 AND archived_at IS NULL${forUpdate ? " FOR UPDATE" : ""}`,
    [u, id],
  );
  if (!found.rowCount) throw new CrmError("Conversation not found.", 404);
  return (
    await c.query<{
      id: string;
      name: string;
      emails: string[];
      wrote: boolean;
    }>(
      `SELECT p.id,p.name,ARRAY(SELECT i.value FROM crm_person_identities i WHERE i.user_id=p.user_id AND i.person_id=p.id AND i.kind='email' ORDER BY i.value) AS emails,EXISTS(SELECT 1 FROM crm_messages m JOIN crm_person_identities i ON i.user_id=m.user_id AND i.person_id=p.id AND i.kind='email' AND i.value=m.from_value WHERE m.user_id=p.user_id AND m.conversation_id=$2 AND m.direction='in') AS wrote FROM crm_conversation_people cp JOIN crm_people p ON p.user_id=cp.user_id AND p.id=cp.person_id WHERE cp.user_id=$1 AND cp.conversation_id=$2 AND p.archived_at IS NULL ORDER BY p.name,p.id`,
      [u, id],
    )
  ).rows;
}
/** What Spam on a Today card offers: the people on the conversation, and
 * each of their work domains with how many other people in the CRM it would
 * take with it. Free email providers are never offered. */
export async function neverTrackChoices(conversationId: string) {
  z.uuid().parse(conversationId);
  return withCrmRead(async (c, u) => {
    const people = await conversationPeople(c, u, conversationId);
    const domains = [
      ...new Set(
        people.flatMap((p) =>
          p.emails.map(workDomain).filter((d): d is string => !!d),
        ),
      ),
    ].sort();
    const counted = domains.length
      ? (
          await c.query<{ domain: string; others: number }>(
            `SELECT d AS domain,(SELECT count(*)::int FROM crm_people p WHERE p.user_id=$1 AND NOT p.hidden AND p.archived_at IS NULL AND NOT(p.id=ANY($3::uuid[])) AND EXISTS(SELECT 1 FROM crm_person_identities i WHERE i.user_id=p.user_id AND i.person_id=p.id AND i.kind='email' AND (i.value LIKE '%@'||d OR i.value LIKE '%.'||d))) AS others FROM unnest($2::text[]) d ORDER BY d`,
            [u, domains, people.map((p) => p.id)],
          )
        ).rows
      : [];
    return { people, domains: counted };
  });
}
/** The receipt that says the block has had its say about an email: the mail
 * check moved it to Gmail's Spam, or he took it back out of Spam himself.
 * Keyed `spam_settled:<Gmail message id>`. */
const SPAM_SETTLED = "spam_settled";
/**
 * Asked just before the mail check moves an email: who is blocked at this
 * moment, and whether the block has had its say about this very email. He
 * may have pressed Undo or removed the entry since the check began. And an
 * email is moved once at most: taking it back out of Spam in Gmail is his
 * answer, so it stays out, however often the mailbox is read again.
 */
export async function spamMoveCheck(
  messageId: string,
): Promise<{ blocked: BlockedSender[]; settled: boolean }> {
  return withCrmRead(async (c, u) => ({
    blocked: (
      await c.query<BlockedSender>(
        "SELECT kind,value,blocked_at FROM crm_never_track WHERE user_id=$1 AND blocked_at IS NOT NULL ORDER BY kind,value",
        [u],
      )
    ).rows,
    settled: !!(
      await c.query(
        "SELECT 1 FROM crm_action_receipts WHERE user_id=$1 AND action_key=$2",
        [u, `${SPAM_SETTLED}:${messageId}`],
      )
    ).rowCount,
  }));
}
/** Remembers that the block has had its say about this email: the mail check
 * moved it, or he took it out of Spam himself. It is never moved after. */
export async function settleSpamMove(messageId: string): Promise<void> {
  await withCrmTransaction((c, u) =>
    c.query(
      "INSERT INTO crm_action_receipts(user_id,action_key,action,result) VALUES($1,$2,$3,'{}') ON CONFLICT DO NOTHING",
      [u, `${SPAM_SETTLED}:${messageId}`, SPAM_SETTLED],
    ),
  );
}
const spamSchema = z.strictObject({
  id: z.uuid(),
  people: z.array(z.uuid()).max(50),
  domains: z.array(z.string().max(253)).max(50),
  /** The box's tick: also block them (their new email goes to Gmail's Spam). */
  block: z.boolean().optional(),
});
/** What Spam changed, for its Undo. */
interface SpamReceipt {
  entries: Array<{ kind: "email" | "domain"; value: string }>;
  /** Entries that were on the list already, which this press blocked.
   * Missing from receipts saved before Spam could block. */
  blocked?: Array<{ kind: "email" | "domain"; value: string }>;
  people: Array<{ id: string; hidden: boolean; hidden_reason: string | null }>;
  conversations: string[];
  /** A sync held its lease at the moment of Spam. */
  sync_busy: boolean;
  undone?: boolean;
}
/**
 * Spam on a Today card: Never track for every address of the people ticked
 * and for the work domains ticked, as Settings adds them. Everyone they cover
 * is hidden and their conversations with them; it keeps how each was, so
 * Undo can put it back. With `block`, every ticked entry is also blocked from
 * now on, one already on the list included; one blocked before keeps the
 * time of its first block. Moving this conversation to Gmail's Spam is the
 * card's next step, not this one's.
 */
export async function neverTrackConversation(input: unknown) {
  const value = spamSchema.parse(input);
  return withCrmTransaction(async (c, u) => {
    const people = await conversationPeople(c, u, value.id, true);
    if (!value.people.length && !value.domains.length)
      throw new CrmError("Tick who to stop tracking.");
    const ticked = people.filter((p) => value.people.includes(p.id));
    if (ticked.length !== new Set(value.people).size)
      throw new CrmError("Pick people on this conversation.");
    const offered = new Set(people.flatMap((p) => p.emails.map(workDomain)));
    const domains = [
      ...new Set(value.domains.map((d) => registrableDomain(d))),
    ];
    if (domains.some((d) => !d || !offered.has(d)))
      throw new CrmError("Pick a domain from this conversation.");
    const wanted = [
      ...[...new Set(ticked.flatMap((p) => p.emails))].map((email) => ({
        kind: "email" as const,
        value: email,
      })),
      ...domains.map((domain) => ({ kind: "domain" as const, value: domain! })),
    ];
    if (!wanted.length)
      throw new CrmError("They have no email address to stop tracking.");
    const among = (rows: Array<{ kind: string; value: string }>) =>
      wanted.filter((e) =>
        rows.some((r) => r.kind === e.kind && r.value === e.value),
      );
    const listed = [wanted.map((e) => e.kind), wanted.map((e) => e.value)];
    // An entry already on the list stays there after Undo.
    const entries = among(
      (
        await c.query<{ kind: string; value: string }>(
          "INSERT INTO crm_never_track(user_id,kind,value,blocked_at) SELECT $1,e.kind,e.value,CASE WHEN $4 THEN now() END FROM unnest($2::text[],$3::text[]) AS e(kind,value) ON CONFLICT DO NOTHING RETURNING kind,value",
          [u, ...listed, !!value.block],
        )
      ).rows,
    );
    // One that was there and not blocked is blocked now, and Undo unblocks it.
    const alreadyListed = value.block
      ? among(
          (
            await c.query<{ kind: string; value: string }>(
              "UPDATE crm_never_track n SET blocked_at=now(),updated_at=now() FROM unnest($2::text[],$3::text[]) AS e(kind,value) WHERE n.user_id=$1 AND n.kind=e.kind AND n.value=e.value AND n.blocked_at IS NULL RETURNING n.kind,n.value",
              [u, ...listed],
            )
          ).rows,
        )
      : [];
    const blocked = value.block
      ? wanted.filter((e) => entries.includes(e) || alreadyListed.includes(e))
      : [];
    const of = (kind: string) =>
      entries.filter((e) => e.kind === kind).map((e) => e.value);
    const hidden = (
      await c.query<SpamReceipt["people"][number]>(
        `WITH hit AS (SELECT p.id,p.hidden,p.hidden_reason FROM crm_people p WHERE p.user_id=$1 AND p.hidden_reason IS DISTINCT FROM 'never_track' AND EXISTS(SELECT 1 FROM crm_person_identities i WHERE i.user_id=p.user_id AND i.person_id=p.id AND i.kind='email' AND (i.value=ANY($2::text[]) OR EXISTS(SELECT 1 FROM unnest($3::text[]) d WHERE i.value LIKE '%@'||d OR i.value LIKE '%.'||d))) FOR UPDATE)
 UPDATE crm_people p SET hidden=true,hidden_reason='never_track',updated_at=now() FROM hit WHERE p.user_id=$1 AND p.id=hit.id RETURNING hit.id,hit.hidden,hit.hidden_reason`,
        [u, of("email"), of("domain")],
      )
    ).rows;
    const conversations = (
      await c.query<{ id: string }>(
        `UPDATE crm_conversations x SET hidden=true,revision=revision+1 WHERE user_id=$1 AND NOT hidden AND EXISTS(SELECT 1 FROM crm_conversation_people cp WHERE cp.user_id=x.user_id AND cp.conversation_id=x.id AND cp.person_id=ANY($2::uuid[])) RETURNING id`,
        [u, hidden.map((p) => p.id)],
      )
    ).rows.map((x) => x.id);
    // A sync under way may already be skipping their mail.
    const busy = (
      await c.query<{ busy: boolean }>(
        "SELECT lock_owner IS NOT NULL AND lock_until>now() AS busy FROM crm_sync_state WHERE user_id=$1",
        [u],
      )
    ).rows[0]?.busy;
    const undoId = randomUUID();
    const receipt: SpamReceipt = {
      entries,
      blocked: alreadyListed,
      people: hidden,
      conversations,
      sync_busy: !!busy,
    };
    await c.query(
      "INSERT INTO crm_action_receipts(user_id,action_key,action,result) VALUES($1,$2,'never_track_undo',$3)",
      [u, undoId, JSON.stringify(receipt)],
    );
    return {
      undo_id: undoId,
      entries: entries.map((e) => e.value),
      blocked: blocked.map((e) => e.value),
    };
  });
}
/**
 * Undo for Spam: takes its entries off the list, unblocks the ones it only
 * blocked, and puts the people and conversations it hid back as they were,
 * unless another entry still covers them. If a sync may have skipped their
 * mail since, the mailbox is read again, as when an entry is removed in
 * Settings. Email the block has moved to Gmail's Spam since stays there.
 */
export async function undoNeverTrack(id: string) {
  z.uuid().parse(id);
  return withCrmTransaction(async (c, u) => {
    const saved = (
      await c.query<{ result: SpamReceipt; created_at: Date }>(
        "SELECT result,created_at FROM crm_action_receipts WHERE user_id=$1 AND action_key=$2 AND action='never_track_undo' FOR UPDATE",
        [u, id],
      )
    ).rows[0];
    if (!saved) throw new CrmError("Undo not found.", 404);
    const data = saved.result;
    if (data.undone) return { ok: true, replayed: true };
    await c.query(
      "DELETE FROM crm_never_track n USING unnest($2::text[],$3::text[]) AS e(kind,value) WHERE n.user_id=$1 AND n.kind=e.kind AND n.value=e.value",
      [u, data.entries.map((e) => e.kind), data.entries.map((e) => e.value)],
    );
    const unblock = data.blocked ?? [];
    if (unblock.length)
      await c.query(
        "UPDATE crm_never_track n SET blocked_at=NULL,updated_at=now() FROM unnest($2::text[],$3::text[]) AS e(kind,value) WHERE n.user_id=$1 AND n.kind=e.kind AND n.value=e.value",
        [u, unblock.map((e) => e.kind), unblock.map((e) => e.value)],
      );
    await c.query(
      `UPDATE crm_people p SET hidden=b.hidden,hidden_reason=b.hidden_reason,updated_at=now() FROM jsonb_to_recordset($2::jsonb) AS b(id uuid,hidden boolean,hidden_reason text) WHERE p.user_id=$1 AND p.id=b.id AND p.hidden_reason='never_track' AND NOT EXISTS(SELECT 1 FROM crm_person_identities i JOIN crm_never_track n ON n.user_id=i.user_id AND (n.kind='email' AND n.value=i.value OR n.kind='domain' AND (i.value LIKE '%@'||n.value OR i.value LIKE '%.'||n.value)) WHERE i.user_id=p.user_id AND i.person_id=p.id AND i.kind='email')`,
      [u, JSON.stringify(data.people)],
    );
    // Each was showing at the moment of Spam.
    await c.query(
      `UPDATE crm_conversations x SET hidden=hidden_by_user,revision=revision+1 WHERE user_id=$1 AND id=ANY($2::uuid[]) AND hidden AND NOT EXISTS(SELECT 1 FROM crm_conversation_people cp JOIN crm_people p ON p.user_id=cp.user_id AND p.id=cp.person_id WHERE cp.user_id=x.user_id AND cp.conversation_id=x.id AND p.hidden_reason='never_track')`,
      [u, data.conversations],
    );
    const ran = (
      await c.query<{ ran: boolean | null }>(
        "SELECT (lock_owner IS NOT NULL AND lock_until>now()) OR last_run_at>$2 AS ran FROM crm_sync_state WHERE user_id=$1",
        [u, saved.created_at],
      )
    ).rows[0]?.ran;
    const reread = data.sync_busy || !!ran;
    if (reread) await readMailboxAgain(c, u);
    await c.query(
      "UPDATE crm_action_receipts SET result=result||'{\"undone\":true}'::jsonb,updated_at=now() WHERE user_id=$1 AND action_key=$2",
      [u, id],
    );
    return { ok: true, reread };
  });
}
