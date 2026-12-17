import { pool, query } from "./db";
import { extractEmail, parseAddressHeader } from "./email-addresses";
import { listMessagesByFolder } from "./google-gmail";
import { schemaSetup } from "./schema-setup";
import { errorForLog } from "./log-error";
import { isMachineAddress } from "./crm/filters";
import { findSearchCandidates } from "./crm/store/search-people";
import { searchGoogleContacts } from "./google-contacts";
import { foldForSearch, foldWord, foundInTime, wordStarts } from "./email-search-people";

/** Where a suggestion came from: an address you sent to from Motion, the old
 * clients list, your mail, the CRM's people, or your Google contacts. */
export type EmailContactSource = "recent" | "client" | "mailbox" | "crm" | "contact";

export interface EmailContactSuggestion {
  email: string;
  displayName: string | null;
  source: EmailContactSource;
  useCount: number;
  lastUsedAt: string | null;
}

/** Everything one source knows about one address. */
interface RecipientCandidate {
  email: string;
  /** Every name the source has seen for the address. */
  names: string[];
  source: EmailContactSource;
  /** You've written to them: from Motion, per the CRM, or they're in your Google contacts. */
  wroteTo: boolean;
  useCount: number;
  lastUsedAt: string | null;
}

/** Past this, or once your mail has answered if that's later, the suggestions
 * go on without the CRM or Google contacts. */
const LOOKUP_DEADLINE_MS = 1500;
/** Conversations read from your mail for each search: what the box always read. */
const MAILBOX_THREADS = 24;
/** Which source an address shows as when several know it; a saved recent
 * address keeps its edit button. */
const SOURCE_ORDER: EmailContactSource[] = ["recent", "client", "crm", "contact", "mailbox"];

interface EmailContactRow {
  email: string;
  display_name: string | null;
  use_count: number;
  last_used_at: string | null;
}

interface EmailContactCandidateRow extends EmailContactRow {
  normalized_email: string;
  source: "recent" | "client";
  rank: number;
  source_priority: number;
}

const ensureTable = schemaSetup(
  {
    relations: ["email_contacts", "idx_email_contacts_last_used", "idx_email_contacts_use_count"],
  },
  createTable
);

async function createTable(): Promise<void> {
  await query(`
    CREATE TABLE IF NOT EXISTS email_contacts (
      email TEXT PRIMARY KEY,
      display_name TEXT,
      use_count INT NOT NULL DEFAULT 0,
      last_used_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);

  await query(`
    CREATE INDEX IF NOT EXISTS idx_email_contacts_last_used
      ON email_contacts(last_used_at DESC NULLS LAST)
  `);

  await query(`
    CREATE INDEX IF NOT EXISTS idx_email_contacts_use_count
      ON email_contacts(use_count DESC)
  `);
}

export async function rememberEmailRecipients(headers: Array<string | null | undefined>): Promise<void> {
  await ensureTable();

  const deduped = new Map<string, { email: string; displayName: string | null }>();

  for (const header of headers) {
    if (!header?.trim()) continue;

    for (const parsed of parseAddressHeader(header)) {
      const normalizedEmail = parsed.email.trim().toLowerCase();
      if (!normalizedEmail) continue;

      const existing = deduped.get(normalizedEmail);
      if (!existing || (!existing.displayName && parsed.displayName)) {
        deduped.set(normalizedEmail, {
          email: parsed.email.trim(),
          displayName: parsed.displayName?.trim() || null,
        });
      }
    }
  }

  for (const entry of deduped.values()) {
    await query(
      `INSERT INTO email_contacts (
         email,
         display_name,
         use_count,
         last_used_at
       )
       VALUES ($1, $2, 1, NOW())
       ON CONFLICT (email)
       DO UPDATE SET
         display_name = COALESCE(NULLIF(EXCLUDED.display_name, ''), email_contacts.display_name),
         use_count = email_contacts.use_count + 1,
         last_used_at = NOW(),
         updated_at = NOW()`,
      [entry.email, entry.displayName]
    );
  }
}

/**
 * People to suggest for what's typed in a recipient box, best first. Your
 * mail, the addresses you've sent to from Motion, the CRM and your Google
 * contacts are all asked at once; the CRM and Google contacts are left out
 * when they fail or run past LOOKUP_DEADLINE_MS. Each address shows the
 * fullest name any of them knows. No-reply and other machine addresses are
 * never suggested.
 */
export async function searchEmailContacts(search: string, limit = 8): Promise<EmailContactSuggestion[]> {
  await ensureTable();

  const typed = search.trim();
  const queryText = typed.toLowerCase();
  if (!queryText) return [];
  const rowLimit = Math.max(limit * 3, 12);
  const words = typed.split(/\s+/).map(foldWord).filter(Boolean);
  const lookupWords = [...new Set(words)].filter((word) => word.length >= 2);

  const mailboxLookup: Promise<RecipientCandidate[]> =
    queryText.length < 2 ? Promise.resolve([]) : searchMailboxContacts(queryText, MAILBOX_THREADS);
  let timer: ReturnType<typeof setTimeout> | undefined;
  // The answer waits for your mail anyway, so the CRM, which knows whom you
  // write to, gets as long as that takes.
  const deadline = Promise.all([
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, LOOKUP_DEADLINE_MS);
    }),
    mailboxLookup.catch(() => undefined),
  ]).then(() => "late" as const);
  const [local, mailbox, crm, contacts] = await Promise.all([
    searchLocalContacts(queryText, rowLimit),
    mailboxLookup,
    // The CRM only matches on a word of three letters or more.
    lookupWords.some((word) => word.length >= 3)
      ? foundInTime("CRM people for the To box", findSearchCandidates(lookupWords), deadline)
      : [],
    queryText.length >= 3
      ? foundInTime("Google contacts for the To box", searchGoogleContacts([typed]), deadline)
      : [],
  ]).finally(() => clearTimeout(timer));

  return rankRecipients(words, [
    ...local,
    ...mailbox,
    ...crm.flatMap((person) =>
      person.emails.map((email): RecipientCandidate => ({
        email,
        names: [person.name],
        source: "crm",
        wroteTo: Boolean(person.lastOutboundAt),
        useCount: 0,
        lastUsedAt: person.lastContactAt ?? person.lastOutboundAt ?? null,
      }))
    ),
    // Google's "other contacts" are the people you've written to; the rest you saved.
    ...contacts.flatMap((contact) =>
      contact.emails.map((email): RecipientCandidate => ({
        email,
        names: [contact.name, ...contact.names],
        source: "contact",
        wroteTo: true,
        useCount: 0,
        lastUsedAt: null,
      }))
    ),
  ]).slice(0, limit);
}

/** Addresses you've sent to from Motion, and the old clients list. */
async function searchLocalContacts(queryText: string, rowLimit: number): Promise<RecipientCandidate[]> {
  const prefixPattern = `${queryText}%`;
  const containsPattern = `%${queryText}%`;
  const rows = await query<EmailContactCandidateRow>(
    `WITH candidates AS (
       SELECT
         lower(email) AS normalized_email,
         email,
         display_name,
         use_count,
         last_used_at,
         'recent'::text AS source,
         0 AS source_priority,
         CASE
           WHEN lower(coalesce(display_name, '')) = $1 THEN 0
           WHEN lower(email) = $1 THEN 1
           WHEN lower(coalesce(display_name, '')) LIKE $2 THEN 2
           WHEN lower(email) LIKE $2 THEN 3
           ELSE 4
         END AS rank
       FROM email_contacts
       WHERE lower(email) LIKE $3 OR lower(coalesce(display_name, '')) LIKE $3

       UNION ALL

       SELECT
         lower(email) AS normalized_email,
         email,
         name AS display_name,
         0 AS use_count,
         updated_at AS last_used_at,
         'client'::text AS source,
         1 AS source_priority,
         CASE
           WHEN lower(coalesce(name, '')) = $1 THEN 0
           WHEN lower(email) = $1 THEN 1
           WHEN lower(coalesce(name, '')) LIKE $2 THEN 2
           WHEN lower(email) LIKE $2 THEN 3
           ELSE 4
         END AS rank
       FROM clients
       WHERE lower(email) LIKE $3 OR lower(coalesce(name, '')) LIKE $3
     ),
     deduped AS (
       SELECT DISTINCT ON (normalized_email)
         normalized_email,
         email,
         display_name,
         use_count,
         last_used_at,
         source,
         rank,
         source_priority
       FROM candidates
       ORDER BY
         normalized_email,
         rank ASC,
         source_priority ASC,
         use_count DESC,
         last_used_at DESC NULLS LAST
     )
     SELECT
       normalized_email,
       email,
       display_name,
       use_count,
       last_used_at,
       source,
       rank,
       source_priority
     FROM deduped
     ORDER BY
       rank ASC,
       source_priority ASC,
       use_count DESC,
       last_used_at DESC NULLS LAST,
       display_name NULLS LAST,
       email ASC
     LIMIT $4`,
    [queryText, prefixPattern, containsPattern, rowLimit]
  );

  return rows.map((row) => ({
    email: row.email,
    names: row.display_name ? [row.display_name] : [],
    source: row.source,
    wroteTo: row.source === "recent",
    useCount: row.use_count,
    // A client row's date is when the record was edited, not when you wrote.
    lastUsedAt: row.source === "recent" ? row.last_used_at : null,
  }));
}

/**
 * Merge what the sources know by address, drop machine addresses and anyone
 * the typed words don't fit, and order the rest: a whole-word match before a
 * name that only starts with what's typed, then people you write to, then
 * whoever you were in touch with last.
 */
function rankRecipients(words: string[], candidates: RecipientCandidate[]): EmailContactSuggestion[] {
  const merged = new Map<string, RecipientCandidate>();
  for (const candidate of candidates) {
    const key = candidate.email.trim().toLowerCase();
    if (!key || isUnreachable(key)) continue;
    const existing = merged.get(key);
    if (!existing) {
      merged.set(key, { ...candidate, names: [...candidate.names] });
      continue;
    }
    existing.names.push(...candidate.names);
    if (SOURCE_ORDER.indexOf(candidate.source) < SOURCE_ORDER.indexOf(existing.source)) {
      existing.source = candidate.source;
    }
    existing.wroteTo ||= candidate.wroteTo;
    existing.useCount = Math.max(existing.useCount, candidate.useCount);
    if (time(candidate.lastUsedAt) > time(existing.lastUsedAt)) existing.lastUsedAt = candidate.lastUsedAt;
  }

  return [...merged.values()]
    .flatMap((candidate) => {
      const tier = matchTier(words, candidate);
      return tier === null ? [] : [{ candidate, tier, name: fullestName(candidate.names, candidate.email) }];
    })
    .sort(
      (a, b) =>
        a.tier - b.tier ||
        Number(b.candidate.wroteTo) - Number(a.candidate.wroteTo) ||
        time(b.candidate.lastUsedAt) - time(a.candidate.lastUsedAt) ||
        b.candidate.useCount - a.candidate.useCount ||
        (a.name ?? a.candidate.email).localeCompare(b.name ?? b.candidate.email)
    )
    .map(({ candidate, name }) => ({
      email: candidate.email,
      displayName: name,
      source: candidate.source,
      useCount: candidate.useCount,
      lastUsedAt: candidate.lastUsedAt,
    }));
}

/**
 * How well the typed words fit someone: 0 when each is a whole word of their
 * name or address before the @, 1 when each at least starts one, 2 when each
 * at least appears in them or their whole address (a domain, ".edu"), and
 * null when one doesn't fit at all.
 */
function matchTier(words: string[], candidate: RecipientCandidate): number | null {
  const starts = wordStarts([...candidate.names, candidate.email.split("@")[0]]);
  const anywhere = foldForSearch([...candidate.names, candidate.email].join(" ")).replace(/[^\p{L}\p{M}\p{N}]+/gu, "");
  let tier = 0;
  for (const word of words) {
    if (starts.includes(word)) continue;
    if (starts.some((start) => start.startsWith(word))) tier = Math.max(tier, 1);
    else if (anywhere.includes(word)) tier = Math.max(tier, 2);
    else return null;
  }
  return tier;
}

/** A bounce, logging or no-reply address: nobody to write to. */
function isUnreachable(email: string): boolean {
  const local = email.split("@")[0] ?? "";
  return isMachineAddress(email) || /(?:^|[._+-])(?:no-?reply|do-?not-?reply)(?:$|[._+-])/.test(local);
}

function time(value: string | null): number {
  const parsed = value ? Date.parse(value) : NaN;
  return Number.isNaN(parsed) ? 0 : parsed;
}

/** What senders add to a name: "Ana Ruiz (via Google Docs)", "Ana Ruiz via
 * LinkedIn" (a lowercase via: "Maria Via Lopez" is a name), "Ana Ruiz | Acme". */
const NAME_NOTE = /\s*\((?:via|on behalf of) [^)]*\)\s*$|\s+via\s+\S.*$|\s+\|.*$/;

/**
 * The fullest of the names seen for an address: First Last ahead of Last,
 * First, then the most words, then the longest. A sender's note is dropped,
 * and a name that is only the address doesn't count.
 */
export function fullestName(names: Array<string | null | undefined>, email: string): string | null {
  const address = email.trim().toLowerCase();
  const local = address.split("@")[0];
  let best: { name: string; plain: boolean; words: number } | null = null;
  for (const raw of names) {
    const name = (raw ?? "").trim().replace(/^["']+|["']+$/g, "").replace(NAME_NOTE, "").trim().replace(/\s+/g, " ");
    const lower = name.toLowerCase();
    if (!name || name.includes("@") || lower === local || lower === address) continue;
    const next = { name, plain: !name.includes(","), words: name.split(" ").length };
    if (
      !best ||
      (next.plain && !best.plain) ||
      (next.plain === best.plain &&
        (next.words > best.words || (next.words === best.words && name.length > best.name.length)))
    ) {
      best = next;
    }
  }
  return best?.name ?? null;
}

function normalizeHeaderDate(value: string): string | null {
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? null : new Date(parsed).toISOString();
}

function formatMailboxSearchToken(value: string): string {
  return /\s/.test(value) ? `"${value.replace(/"/g, '\\"')}"` : value;
}

/** People in your mail: everyone on the latest message of the conversations
 * the typed text finds, with every name used for them there. */
async function searchMailboxContacts(
  queryText: string,
  limit: number
): Promise<RecipientCandidate[]> {
  const queryToken = formatMailboxSearchToken(queryText);
  const queryVariants = Array.from(
    new Set([
      queryText,
      `{from:${queryToken} to:${queryToken} cc:${queryToken} bcc:${queryToken}}`,
    ])
  );

  const candidates = new Map<
    string,
    {
      email: string;
      names: string[];
      useCount: number;
      lastUsedAt: string | null;
    }
  >();
  const seenMessageContacts = new Set<string>();

  // Both searches at once; their results are read in this order all the same.
  const results = await Promise.all(
    queryVariants.map(async (variant) => {
      try {
        return (await listMessagesByFolder("all", Math.max(limit, 12), variant)).messages;
      } catch (error) {
        console.error("[email-contacts] mailbox search error:", errorForLog(error));
        return [];
      }
    })
  );

  for (const messages of results) {
    for (const message of messages) {
      const messageDate = normalizeHeaderDate(message.date);
      for (const header of [message.from, message.to]) {
        for (const parsed of parseAddressHeader(header)) {
          const normalizedEmail = parsed.email.trim().toLowerCase();
          const normalizedName = parsed.displayName?.trim().toLowerCase() ?? "";
          if (
            !normalizedEmail ||
            (!normalizedEmail.includes(queryText) && !normalizedName.includes(queryText))
          ) {
            continue;
          }

          const dedupeKey = `${message.id}:${normalizedEmail}`;
          if (seenMessageContacts.has(dedupeKey)) {
            continue;
          }
          seenMessageContacts.add(dedupeKey);

          const name = parsed.displayName?.trim();
          const existing = candidates.get(normalizedEmail);
          if (!existing) {
            candidates.set(normalizedEmail, {
              email: parsed.email.trim(),
              // Newest mail comes first, and often with less of the name
              // ("Brian" now, "Brian Mulligan" before): every name is kept.
              names: name ? [name] : [],
              useCount: 1,
              lastUsedAt: messageDate,
            });
            continue;
          }

          existing.useCount += 1;
          if (name) existing.names.push(name);
          if (
            messageDate &&
            (!existing.lastUsedAt || Date.parse(messageDate) > Date.parse(existing.lastUsedAt))
          ) {
            existing.lastUsedAt = messageDate;
          }
        }
      }
    }
  }

  return Array.from(candidates.values()).map((candidate) => ({
    email: candidate.email,
    names: candidate.names,
    source: "mailbox",
    wroteTo: false,
    useCount: candidate.useCount,
    lastUsedAt: candidate.lastUsedAt,
  }));
}

function cleanStoredEmail(value: string): string {
  return extractEmail(value).trim().toLowerCase();
}

function cleanStoredDisplayName(value: string | null | undefined): string | null {
  const trimmed = value?.trim().replace(/\s+/g, " ") ?? "";
  return trimmed || null;
}

export async function updateEmailContact(
  previousEmail: string,
  nextEmail: string,
  displayName?: string | null
): Promise<EmailContactSuggestion | null> {
  await ensureTable();

  const previous = cleanStoredEmail(previousEmail);
  const next = cleanStoredEmail(nextEmail);
  const nextDisplayName = cleanStoredDisplayName(displayName);

  if (!previous || !next) {
    throw new Error("Email is required");
  }

  if (previous === next) {
    const rows = await query<EmailContactRow>(
      `UPDATE email_contacts
       SET display_name = $2,
           updated_at = NOW()
       WHERE lower(email) = $1
       RETURNING email, display_name, use_count, last_used_at`,
      [previous, nextDisplayName]
    );

    const row = rows[0];
    return row
      ? {
          email: row.email,
          displayName: row.display_name,
          source: "recent",
          useCount: row.use_count,
          lastUsedAt: row.last_used_at,
        }
      : null;
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    const existingRows = await client.query<EmailContactRow>(
      `SELECT email, display_name, use_count, last_used_at
       FROM email_contacts
       WHERE lower(email) = $1
       FOR UPDATE`,
      [previous]
    );

    const existing = existingRows.rows[0];
    if (!existing) {
      await client.query("ROLLBACK");
      return null;
    }

    const targetRows = await client.query<EmailContactRow>(
      `SELECT email, display_name, use_count, last_used_at
       FROM email_contacts
       WHERE lower(email) = $1
       FOR UPDATE`,
      [next]
    );

    const target = targetRows.rows[0];

    if (target) {
      const mergedDisplayName = nextDisplayName ?? target.display_name ?? existing.display_name ?? null;
      const mergedUseCount = Math.max(target.use_count, 0) + Math.max(existing.use_count, 0);
      const mergedLastUsedAt =
        target.last_used_at && existing.last_used_at
          ? target.last_used_at >= existing.last_used_at
            ? target.last_used_at
            : existing.last_used_at
          : target.last_used_at ?? existing.last_used_at;

      await client.query(
        `UPDATE email_contacts
         SET display_name = $2,
             use_count = $3,
             last_used_at = $4,
             updated_at = NOW()
         WHERE lower(email) = $1`,
        [next, mergedDisplayName, mergedUseCount, mergedLastUsedAt]
      );

      await client.query(`DELETE FROM email_contacts WHERE lower(email) = $1`, [previous]);
    } else {
      await client.query(
        `UPDATE email_contacts
         SET email = $2,
             display_name = $3,
             updated_at = NOW()
         WHERE lower(email) = $1`,
        [previous, next, nextDisplayName]
      );
    }

    const updatedRows = await client.query<EmailContactRow>(
      `SELECT email, display_name, use_count, last_used_at
       FROM email_contacts
       WHERE lower(email) = $1`,
      [next]
    );

    await client.query("COMMIT");

    const updated = updatedRows.rows[0];
    return updated
      ? {
          email: updated.email,
          displayName: updated.display_name,
          source: "recent",
          useCount: updated.use_count,
          lastUsedAt: updated.last_used_at,
        }
      : null;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function deleteEmailContact(email: string): Promise<boolean> {
  await ensureTable();

  const normalized = cleanStoredEmail(email);
  if (!normalized) return false;

  const rows = await query<{ email: string }>(
    `DELETE FROM email_contacts
     WHERE lower(email) = $1
     RETURNING email`,
    [normalized]
  );

  return rows.length > 0;
}
