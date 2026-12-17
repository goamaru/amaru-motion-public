import type { PoolClient } from "pg";
import { z } from "zod";
import { OpenAIConfigurationError } from "@/lib/openai-responses";
import { displayPersonName } from "@/lib/person-names";
import {
  plainText,
  readIntroductions,
  type FoundIntro,
} from "../ai/intro-reader";
import { dayInNewYork } from "../dates";
import { isMachineAddress } from "../filters";
import {
  foldName,
  foldNameSql,
  normalizeEmail,
  normalizeName,
} from "../identity";
import { stageRank } from "../intro-status";
import { CrmError } from "../types";
import { mergePersonLinks, showOnMap, type MapData } from "./links";
import { neverTrackedOnSql } from "./pitches";
import { companiesNamed } from "./records";
import { settings } from "./settings";
import { withSourceLease } from "./source-state";
import { withCrmRead, withCrmTransaction } from "./transaction";
import {
  sourceErrorCode,
  type CrmSourceClient,
  type SourceMessage,
} from "../sync/contracts";
import { googleSources } from "../sync/google";
import {
  aiFailure,
  gmailFailure,
  ownAddresses,
  readerView,
  userName,
} from "../sync/intro-pass";

/** Conversations older than this are only read by the look-back. */
export const LOOKBACK_FROM = "2026-08-01";

/** Inside a transaction: mark this conversation for the reader. A conversation already marked goes back to pending with attempts 0; its origin is kept. */
export async function queueIntroRead(
  c: PoolClient,
  u: string,
  conversationId: string,
): Promise<void> {
  await c.query(
    `INSERT INTO crm_intro_reads(user_id,conversation_id,origin) VALUES ($1,$2,'flag')
     ON CONFLICT (user_id,conversation_id) DO UPDATE SET status='pending',attempts=0,next_attempt_at=NULL,last_error=NULL,updated_at=now()`,
    [u, conversationId],
  );
}

/**
 * SQL: conversation `x` may still put introductions on the map: an email,
 * not deleted or hidden by him, not a filtered pitch, with a message a person
 * wrote, and nobody in it on Never track.
 */
export const introEligibleSql = (x: string) =>
  `(${x}.channel='email' AND ${x}.archived_at IS NULL AND NOT ${x}.hidden_by_user AND ${x}.pitch IS DISTINCT FROM 'filtered'
    AND EXISTS(SELECT 1 FROM crm_messages m WHERE m.user_id=${x}.user_id AND m.conversation_id=${x}.id AND m.message_kind='human')
    AND NOT ${neverTrackedOnSql(x)})`;

export interface IntroThread {
  /** Every From, To and Cc address in the conversation, normalised. */
  addresses: string[];
  /** Who is on From, To and Cc of each message the reader was given: the
   * display name as written ("" when there is none) and the address,
   * normalised (readerView). A name the email writes another way is looked
   * for here (onTheLines). */
  entries: Array<{ name: string; email: string }>;
  /** The user's own addresses, normalised. */
  userEmails: string[];
  /** The user's name (public.users), or null when Motion doesn't have it. */
  userName: string | null;
  /** The conversation as the reader was given it (introReaderText): a name
   * it finds must be in here. */
  text: string;
  /** The conversation read: a line found in it before wins a tie (see lineByName). */
  conversationId?: string;
}
/** Someone new, by name only: the reader never makes a person from an address. */
type NewPerson = { name: string; company: string | null };
export type IntroVerdict =
  | {
      ok: true;
      introducer: string;
      introduced: { id: string } | NewPerson;
      stage: FoundIntro["stage"];
      /** Present, and false, when the name was neither in the email as
       * written nor on the person's own From, To or Cc lines (an address
       * decided): the line is drawn, but the name isn't kept on it. */
      remember?: false;
    }
  | {
      ok: false;
      reason:
        | "not_in_thread"
        | "is_user"
        | "machine"
        | "same_person"
        | "no_name"
        | "introducer_unknown"
        | "never_track"
        | "hidden_by_user"
        | "removed"
        | "not_in_text";
    };
type Refusal = Extract<IntroVerdict, { ok: false }>["reason"];
const no = (reason: Refusal): IntroVerdict => ({ ok: false, reason });

interface Holder {
  id: string;
  hidden: boolean;
  hidden_reason: string | null;
  locked_fields: string[];
  archived_at: Date | null;
}
const HOLDER = "p.id,p.hidden,p.hidden_reason,p.locked_fields,p.archived_at";

/** The person holding this email address, deleted or not. */
async function holderOf(c: PoolClient, u: string, email: string) {
  return (
    await c.query<Holder>(
      `SELECT ${HOLDER} FROM crm_people p
         JOIN crm_person_identities i ON i.user_id=p.user_id AND i.person_id=p.id
        WHERE p.user_id=$1 AND i.kind='email' AND i.value=$2`,
      [u, email],
    )
  ).rows[0];
}

/** Whether Never track covers this address, by itself or by its domain (as
 * settings.ts matches it: anyone at the domain or under it). */
async function onNeverTrack(c: PoolClient, u: string, email: string) {
  return !!(
    await c.query(
      `SELECT 1 FROM crm_never_track
        WHERE user_id=$1 AND ((kind='email' AND value=$2)
           OR (kind='domain' AND ($2 LIKE '%@'||value OR $2 LIKE '%.'||value)))
        LIMIT 1`,
      [u, email],
    )
  ).rowCount;
}

/** A saved name as the reader compares names: in the order people say it
 * ("García, Alexis" is "Alexis García", see displayPersonName) and with its
 * accents set aside. */
const nameKey = (name: string) => foldName(displayPersonName(name));
/** The same with its accents: a name as the email writes it. */
const asSaid = (name: string) => normalizeName(displayPersonName(name));
/** A name's first word. */
const firstOf = (name: string) => name.split(" ")[0];

/** One of an introducer's lines, with the person it goes to. */
interface Line extends Holder {
  normalized_name: string;
  found_names: string[];
  line_removed: boolean;
  /** Found in the conversation being read. */
  here: boolean;
}

/** Every introduction line from this introducer, whatever became of it or of
 * its person, newest first. */
async function introducersLines(
  c: PoolClient,
  u: string,
  introducerId: string,
  conversationId: string | undefined,
): Promise<Line[]> {
  return (
    await c.query<Line>(
      `SELECT ${HOLDER},p.normalized_name,l.found_names,l.removed_at IS NOT NULL AS line_removed,
              coalesce(l.source_conversation_id=$3::uuid,false) AS here
         FROM crm_person_links l
         JOIN crm_people p ON p.user_id=l.user_id AND p.id=l.to_person_id
        WHERE l.user_id=$1 AND l.kind='intro' AND l.from_person_id=$2
        ORDER BY l.created_at DESC,l.id DESC`,
      [u, introducerId, conversationId ?? null],
    )
  ).rows;
}

/**
 * The line this introducer was already found introducing someone on under
 * this name, the person deleted or not, the line taken off or not.
 * Re-reading a conversation must find the same person and line, not draw new
 * ones: the line remembers the names the reader found it under, so a merge
 * or a rename doesn't lose it. Names are compared as nameKey compares them:
 * "Alexis Garcia" finds the line under "Alexis García". Of several, one under
 * the name as written, then the line found in this conversation, then the
 * newest.
 */
function lineByName(lines: Line[], name: string): Line | undefined {
  const key = nameKey(name);
  const written = normalizeName(name);
  return lines
    .filter(
      (l) =>
        nameKey(l.normalized_name) === key ||
        l.found_names.some((n) => nameKey(n) === key),
    )
    .map((l) => ({
      l,
      asWritten:
        asSaid(l.normalized_name) === written ||
        l.found_names.some((n) => asSaid(n) === written),
    }))
    .sort((a, b) => +b.asWritten - +a.asWritten || +b.l.here - +a.l.here)[0]
    ?.l;
}

/**
 * For a first name alone: the one person this introducer has a line to with
 * that first name ("Alexis" for "García, Alexis" too), whatever became of the
 * line or the person (the usual checks follow). Null when there is nobody,
 * or two.
 */
function byFirstName(lines: Line[], name: string): Holder | null {
  const first = nameKey(name);
  const people = new Map(
    lines
      .filter((l) => firstOf(nameKey(l.normalized_name)) === first)
      .map((l) => [l.id, l]),
  );
  return people.size === 1 ? [...people.values()][0] : null;
}

/**
 * The people of this conversation, other than the introducer, whom a name
 * with no address could mean: those with that name, or, for a one-word
 * name, with that first name, compared as nameKey compares them. Those
 * written as the email writes the name count first: "José" is the José there
 * even when a Jose is there too. At most two: one is the person, two is
 * nobody in particular. Someone deleted counts, so they aren't made again.
 */
async function inConversation(
  c: PoolClient,
  u: string,
  conversationId: string,
  introducerId: string,
  name: string,
): Promise<Holder[]> {
  const people = (
    await c.query<Holder & { normalized_name: string }>(
      `SELECT ${HOLDER},p.normalized_name FROM crm_conversation_people cp
         JOIN crm_people p ON p.user_id=cp.user_id AND p.id=cp.person_id
        WHERE cp.user_id=$1 AND cp.conversation_id=$2 AND p.id<>$3
        ORDER BY p.id`,
      [u, conversationId, introducerId],
    )
  ).rows;
  const key = nameKey(name);
  const written = normalizeName(name);
  const oneWord = !key.includes(" ");
  const is = (saved: string, wanted: string) =>
    (oneWord ? firstOf(saved) : saved) === wanted;
  const fits = people.filter((p) => is(nameKey(p.normalized_name), key));
  const asWritten = fits.filter((p) => is(asSaid(p.normalized_name), written));
  return (asWritten.length ? asWritten : fits).slice(0, 2);
}

/**
 * The people now in the CRM with this full name, at most two: those written
 * as the name is written, else those with it once accents are set aside.
 */
async function namesakesOf(
  c: PoolClient,
  u: string,
  name: string,
): Promise<Holder[]> {
  const asWritten = (
    await c.query<Holder>(
      `SELECT ${HOLDER} FROM crm_people p
        WHERE p.user_id=$1 AND p.normalized_name=$2 AND p.archived_at IS NULL LIMIT 2`,
      [u, normalizeName(name)],
    )
  ).rows;
  if (asWritten.length) return asWritten;
  return (
    await c.query<Holder>(
      `SELECT ${HOLDER} FROM crm_people p
        WHERE p.user_id=$1 AND ${foldNameSql("p.normalized_name")}=$2 AND p.archived_at IS NULL LIMIT 2`,
      [u, foldName(name)],
    )
  ).rows;
}

/**
 * For a full name nobody in the CRM holds now, accents set aside: what became
 * of the people who did. "deleted" when he deleted one of them (the name is
 * never made again).
 * The record kept when they were all merged away into one person, following
 * each merge on to the last record kept; that record may itself be deleted
 * or hidden, which the usual checks catch. Null when nobody held the name,
 * or they were kept as different people.
 */
async function goneNamesake(
  c: PoolClient,
  u: string,
  name: string,
): Promise<Holder | "deleted" | null> {
  const gone = (
    await c.query<{ id: string; merged_into: string | null }>(
      `SELECT p.id,p.merged_into FROM crm_people p
        WHERE p.user_id=$1 AND ${foldNameSql("p.normalized_name")}=$2 AND p.archived_at IS NOT NULL
        ORDER BY p.archived_at DESC,p.id LIMIT 20`,
      [u, foldName(name)],
    )
  ).rows;
  if (gone.some((p) => !p.merged_into)) return "deleted";
  const kept = new Map<string, Holder>();
  for (const p of gone) {
    let at: string | null = p.merged_into;
    let last: Holder | undefined;
    // A merge can't loop, but a bound costs nothing.
    for (let hop = 0; at && hop < 20; hop++) {
      const next: (Holder & { merged_into: string | null }) | undefined = (
        await c.query<Holder & { merged_into: string | null }>(
          `SELECT ${HOLDER},p.merged_into FROM crm_people p WHERE p.user_id=$1 AND p.id=$2`,
          [u, at],
        )
      ).rows[0];
      if (!next) break;
      last = next;
      at = next.merged_into;
    }
    if (!last) return null;
    kept.set(last.id, last);
  }
  return kept.size === 1 ? [...kept.values()][0] : null;
}

/** A name's words as the From, To and Cc lines are matched: small letters
 * without accents, split on anything that isn't a letter or a digit. */
const wordsOf = (words: string): string[] =>
  words
    .toLowerCase()
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);

/**
 * The addresses on the thread's From, To and Cc lines whose entry (its name
 * as written and the part of its address before the @) holds every word of
 * this name, whole: "Cole Ashby" for "Ashby, Cole" <cole@…>, "Cole J.
 * Ashby" or cole.ashby@…. Only a name of two different words or more (a
 * word said twice counts once); never the introducer's address or one of
 * his own.
 */
function fittingAddresses(
  name: string,
  thread: IntroThread,
  introducerEmail: string,
): string[] {
  const want = [...new Set(wordsOf(name))];
  if (want.length < 2) return [];
  return [
    ...new Set(
      thread.entries
        .filter((e) => {
          if (e.email === introducerEmail || thread.userEmails.includes(e.email))
            return false;
          const has = new Set([
            ...wordsOf(e.name),
            ...wordsOf(e.email.split("@")[0]),
          ]);
          return want.every((w) => has.has(w));
        })
        .map((e) => e.email),
    ),
  ];
}

/**
 * For a name the email writes another way: the one CRM person holding an
 * address that fits it on the thread's lines (fittingAddresses), other than
 * the introducer; deleted or not, so the usual checks see them. An address
 * nobody holds is nobody. Null when it is nobody, or two people.
 */
async function onTheLines(
  c: PoolClient,
  u: string,
  name: string,
  thread: IntroThread,
  introducerEmail: string,
): Promise<Holder | null> {
  const emails = fittingAddresses(name, thread, introducerEmail);
  if (!emails.length) return null;
  // Several addresses of one person count once; the introducer's other
  // addresses are hers.
  const people = (
    await c.query<Holder>(
      `SELECT ${HOLDER} FROM crm_people p
        WHERE p.user_id=$1
          AND EXISTS(SELECT 1 FROM crm_person_identities i
                      WHERE i.user_id=p.user_id AND i.person_id=p.id AND i.kind='email' AND i.value=ANY($2::text[]))
          AND NOT EXISTS(SELECT 1 FROM crm_person_identities i
                      WHERE i.user_id=p.user_id AND i.person_id=p.id AND i.kind='email' AND i.value=$3)
        ORDER BY p.id LIMIT 2`,
      [u, emails, introducerEmail],
    )
  ).rows;
  return people.length === 1 ? people[0] : null;
}

/** Whether this person holds one of these addresses. */
async function holdsOneOf(
  c: PoolClient,
  u: string,
  personId: string,
  emails: string[],
): Promise<boolean> {
  return (
    emails.length > 0 &&
    !!(
      await c.query(
        "SELECT 1 FROM crm_person_identities WHERE user_id=$1 AND person_id=$2 AND kind='email' AND value=ANY($3::text[]) LIMIT 1",
        [u, personId, emails],
      )
    ).rowCount
  );
}

/** Why Motion mustn't put this person on the map, or null. */
function keptOff(p: Holder): Refusal | null {
  // He put them on Never track: Motion doesn't track them at all.
  if (p.hidden_reason === "never_track") return "never_track";
  // He deleted them, hid them, or locked them hidden: never brought back.
  if (
    p.archived_at ||
    p.hidden_reason === "user" ||
    (p.hidden && p.locked_fields.includes("hidden"))
  )
    return "hidden_by_user";
  return null;
}

/**
 * Whether one introduction the reader found may go on the map, and whom it
 * joins. Read-only: it writes nothing, not even a new person. A wrong line is
 * worse than a missing one, so any doubt is a refusal.
 */
export async function judgeIntroduction(
  c: PoolClient,
  u: string,
  found: FoundIntro,
  thread: IntroThread,
): Promise<IntroVerdict> {
  // 1. The introducer must be someone in this conversation, and not him.
  const introducerEmail = normalizeEmail(found.introducer_email);
  if (!introducerEmail || !thread.addresses.includes(introducerEmail))
    return no("not_in_thread");
  if (thread.userEmails.includes(introducerEmail)) return no("is_user");

  // 2. The address given for the person introduced must be someone else's: not
  //    his, not a sending service's, not the introducer's. One that isn't an
  //    address at all is left out and the name decides.
  const email = found.introduced_email
    ? normalizeEmail(found.introduced_email)
    : null;
  if (email) {
    if (thread.userEmails.includes(email)) return no("is_user");
    if (isMachineAddress(email)) return no("machine");
    if (email === introducerEmail) return no("same_person");
  }

  // 3. Without a name there is no one to draw. His own name is him, whatever
  //    address came with it, and so is his first name alone (too likely to
  //    be him to draw), compared as nameKey compares names. A name over 120
  //    characters isn't a name. And the name must be in what the reader was
  //    given: one that is only in its answer was made up, or put there by an
  //    email's words, and never becomes a person.
  const name = found.introduced_name.trim();
  if (!name) return no("no_name");
  const given = nameKey(name);
  const his = thread.userName ? nameKey(thread.userName) : "";
  if (
    his &&
    (given === his || (!given.includes(" ") && given === his.split(" ")[0]))
  )
    return no("is_user");
  const plain = plainText(name);
  if (plain.length > 120) return no("not_in_text");
  //    Unless the thread's own lines say who it is, for an email that writes
  //    the name another way: the address given is on its From, To or Cc and
  //    a CRM person holds it (that person, step 5); else one CRM person on
  //    those lines fits every word of a full name (onTheLines). An address
  //    only in the email's words never decides, and neither does a person
  //    the lines name when that address is someone else's.
  let onLines: Holder | null = null;
  const written = thread.text.includes(plain);
  if (!written) {
    const held = email ? await holderOf(c, u, email) : undefined;
    if (!(email && held && thread.addresses.includes(email))) {
      onLines = await onTheLines(c, u, name, thread, introducerEmail);
      if (!onLines || (held && held.id !== onLines.id))
        return no("not_in_text");
    }
  }

  // 4. The introducer must already be in the CRM, and not someone he keeps off it.
  const introducer = await holderOf(c, u, introducerEmail);
  if (!introducer) return no("introducer_unknown");
  const introducerOff = keptOff(introducer);
  if (introducerOff) return no(introducerOff);

  // 5. The person introduced: whoever holds the address, else whoever the
  //    From, To and Cc lines named (step 3). An address nobody holds never
  //    makes a person: refused if he put it on Never track, else left out
  //    so the name decides.
  //    A company the reader wasn't given is left off, not refused.
  const named = found.introduced_company?.trim() || null;
  const company =
    named && thread.text.includes(plainText(named)) ? named : null;
  const holder = email ? await holderOf(c, u, email) : undefined;
  if (email && !holder && (await onNeverTrack(c, u, email)))
    return no("never_track");
  const known = holder ?? onLines;
  let introduced: { id: string } | NewPerson;
  // The name is kept on the line only when it was checked: in the email as
  // written, or fitting the person's own entry on the lines.
  let remember = true;
  if (known) {
    const off = keptOff(known);
    if (off) return no(off);
    // Two addresses of the same person.
    if (known.id === introducer.id) return no("same_person");
    // A line this introducer has under that name that he removed stays
    // removed, even when it went to another record (a name-only one made
    // before). A live one, or one whose person he deleted or hid, doesn't
    // change who this is.
    const before = lineByName(
      await introducersLines(c, u, introducer.id, thread.conversationId),
      name,
    );
    if (before?.line_removed) return no("removed");
    introduced = { id: known.id };
    remember =
      written ||
      known === onLines ||
      (await holdsOneOf(
        c,
        u,
        known.id,
        fittingAddresses(name, thread, introducerEmail),
      ));
  } else {
    // By name, accents set aside. First the one person in this conversation
    // with that name, or that first name: the email's "meet Cole" is the
    // Cole on its Cc line, even when an earlier email from this introducer
    // made a name-only "Cole" (who joins them once the line is drawn, see
    // joinEarlierNameOnly). A line under that name he removed still stays
    // removed. Then whoever this introducer was already found introducing
    // under it, so a re-read can't draw them again, nor undo his removal or
    // deletion. Then a first name alone is the one person this introducer
    // has by it, and a full name the one person in the CRM with it: a first
    // name alone is too common to pin on anyone in the whole CRM, and so is
    // a name two people share. Else someone new.
    const lines = await introducersLines(
      c,
      u,
      introducer.id,
      thread.conversationId,
    );
    const before = lineByName(lines, name);
    const here = thread.conversationId
      ? await inConversation(
          c,
          u,
          thread.conversationId,
          introducer.id,
          name,
        )
      : [];
    if (here.length === 1) {
      const off = keptOff(here[0]);
      if (off) return no(off);
      if (before?.line_removed) return no("removed");
      introduced = { id: here[0].id };
    } else if (before) {
      const off = keptOff(before);
      if (off) return no(off);
      if (before.line_removed) return no("removed");
      introduced = { id: before.id };
    } else {
      const full = name.split(/\s+/).length >= 2;
      // A first name alone: the one person this introducer already has by
      // it ("Time set w/Alexis?" is the Alexis they introduced).
      const theirs = full ? null : byFirstName(lines, name);
      const namesakes = full ? await namesakesOf(c, u, name) : [];
      // Nobody has the full name now: someone who had it may have been
      // merged into another record (that record is the person) or deleted
      // (never made again).
      const gone =
        full && !namesakes.length ? await goneNamesake(c, u, name) : null;
      if (gone === "deleted") return no("hidden_by_user");
      const one = theirs ?? (namesakes.length === 1 ? namesakes[0] : gone);
      if (one) {
        const off = keptOff(one);
        if (off) return no(off);
        if (one.id === introducer.id) return no("same_person");
        introduced = { id: one.id };
      } else introduced = { name, company };
    }
  }

  // 6. A line he took off the map stays off.
  if ("id" in introduced) {
    const removed = await c.query(
      `SELECT 1 FROM crm_person_links
        WHERE user_id=$1 AND kind='intro' AND from_person_id=$2 AND to_person_id=$3 AND removed_at IS NOT NULL`,
      [u, introducer.id, introduced.id],
    );
    if (removed.rowCount) return no("removed");
  }
  return {
    ok: true,
    introducer: introducer.id,
    introduced,
    stage: found.stage,
    ...(remember ? {} : { remember: false as const }),
  };
}

/** The person a verdict names, made now when they're new; null when they can't be. */
async function introducedPerson(
  c: PoolClient,
  u: string,
  introduced: { id: string } | NewPerson,
): Promise<string | null> {
  if ("id" in introduced) return introduced.id;
  // Made directly, as the sync makes someone new (hidden until shown), so
  // nothing about it touches his questions in Needs a look.
  const name = introduced.name.trim();
  const person = (
    await c.query<{ id: string }>(
      `INSERT INTO crm_people(user_id,name,normalized_name,title,source,hidden,hidden_reason,locked_fields)
        VALUES ($1,$2,$3,NULL,'sync',true,'unclassified','{}') RETURNING id`,
      [u, name, normalizeName(name)],
    )
  ).rows[0];
  if (introduced.company) {
    // The one company he has by that name, matched as the Company box
    // matches. None: the reader adds its own, as the sync adds one (not his,
    // nothing locked, never a row on Today). Two: which one is his call, so
    // none.
    const named = await companiesNamed(c, u, introduced.company);
    const companyId =
      named.length > 1
        ? null
        : (
            named[0] ??
            (
              await c.query<{ id: string }>(
                "INSERT INTO crm_companies(user_id,name,source,locked_fields) VALUES($1,$2,'sync','{}') RETURNING id",
                [u, introduced.company],
              )
            ).rows[0]
          ).id;
    if (companyId)
      await c.query(
        "UPDATE crm_people SET company_id=$3,updated_at=now() WHERE user_id=$1 AND id=$2 AND company_id IS NULL",
        [u, person.id, companyId],
      );
  }
  return person.id;
}

/** SQL: person `p` is someone the reader made by name only and nobody has
 * touched since: no address, phone or LinkedIn, nothing typed or chosen for
 * them, on no deal, in no conversation, meeting or activity, not deleted,
 * hidden by him or on Never track, and never asked about in a "Who is…?"
 * question (he may have answered that they are someone else). */
const untouchedNameOnly = (p: string) => {
  const none = (table: string, column = "person_id", also = "") =>
    `NOT EXISTS(SELECT 1 FROM ${table} x WHERE x.user_id=${p}.user_id AND x.${column}=${p}.id${also})`;
  return `(${p}.source='sync' AND ${p}.archived_at IS NULL AND ${p}.locked_fields='{}' AND ${p}.notes=''
    AND ${p}.title IS NULL AND ${p}.relationship IS NULL AND ${p}.category IS NULL AND ${p}.priority IS NULL
    AND (${p}.hidden_reason IS NULL OR ${p}.hidden_reason IN ('unclassified','personal'))
    AND ${[
      "crm_person_identities",
      "crm_conversation_people",
      "crm_meeting_people",
      "crm_activity_people",
      "crm_deal_people",
      "crm_deal_removed_people",
    ]
      .map((table) => none(table))
      .join(" AND ")}
    AND ${none("crm_external_refs", "record_id", " AND x.record_type='person'")}
    AND NOT EXISTS(SELECT 1 FROM crm_review_items r WHERE r.user_id=${p}.user_id AND r.kind='identity_match'
                     AND ${p}.id::text IN (SELECT jsonb_array_elements_text(r.payload->'candidate_ids'))))`;
};

/** Whether moving removeId's lines onto keepId would bring back a line he
 * took off: one of removeId's on the map lands where keepId's line is
 * removed (in a merge the live one stands). */
async function bringsBackRemoved(
  c: PoolClient,
  u: string,
  keepId: string,
  removeId: string,
): Promise<boolean> {
  return !!(
    await c.query(
      `SELECT 1 FROM crm_person_links a
        CROSS JOIN LATERAL (SELECT CASE WHEN a.from_person_id=$3 THEN $2::uuid ELSE a.from_person_id END AS f,
                                   CASE WHEN a.to_person_id=$3 THEN $2::uuid ELSE a.to_person_id END AS t) m
         JOIN crm_person_links b ON b.user_id=a.user_id AND b.kind=a.kind AND b.removed_at IS NOT NULL
          AND b.from_person_id=CASE WHEN a.kind='knows' THEN least(m.f,m.t) ELSE m.f END
          AND b.to_person_id=CASE WHEN a.kind='knows' THEN greatest(m.f,m.t) ELSE m.t END
        WHERE a.user_id=$1 AND a.removed_at IS NULL AND (a.from_person_id=$3 OR a.to_person_id=$3)
        LIMIT 1`,
      [u, keepId, removeId],
    )
  ).rowCount;
}

/**
 * After a line from this introducer to `personId` is drawn or found again:
 * a name-only person the reader made for an earlier email from the same
 * introducer, and that nobody has touched since, joins that person when its
 * name is theirs, or is their first name alone, compared as nameKey compares
 * names, and nobody else this introducer has could be meant by it: no one
 * else with that name, or that first name. "Time set w/Alexis?", read before
 * the introduction of Alexis García, made an "Alexis": the same person.
 * Never one filed under another company than theirs, one whose line he took
 * off, or one whose lines would bring back a line of theirs he took off.
 * Its lines move to the person as Same person as… moves them (two that
 * become one keep the further stage, the earlier dates and every name), and
 * it is kept as merged into them.
 */
async function joinEarlierNameOnly(
  c: PoolClient,
  u: string,
  introducerId: string,
  personId: string,
): Promise<void> {
  const people = (
    await c.query<{
      id: string;
      normalized_name: string;
      company_id: string | null;
      joins: boolean;
    }>(
      `SELECT p.id,p.normalized_name,p.company_id,(l.removed_at IS NULL AND ${untouchedNameOnly("p")}) AS joins
         FROM crm_person_links l
         JOIN crm_people p ON p.user_id=l.user_id AND p.id=l.to_person_id
        WHERE l.user_id=$1 AND l.kind='intro' AND l.from_person_id=$2
        ORDER BY p.id`,
      [u, introducerId],
    )
  ).rows.map((p) => ({ ...p, key: nameKey(p.normalized_name) }));
  const person = people.find((p) => p.id === personId);
  if (!person) return;
  const twins: typeof people = [];
  // Their name, then their first name alone.
  for (const name of new Set([person.key, firstOf(person.key)])) {
    const oneWord = !name.includes(" ");
    // Everyone else this introducer has whom the name could mean.
    const meant = people.filter(
      (p) =>
        p.id !== personId &&
        !twins.includes(p) &&
        (oneWord ? firstOf(p.key) : p.key) === name,
    );
    const placeholders = meant.filter(
      (p) =>
        p.joins &&
        p.key === name &&
        (!p.company_id ||
          !person.company_id ||
          p.company_id === person.company_id),
    );
    if (placeholders.length === meant.length) twins.push(...placeholders);
  }
  for (const twin of twins) {
    if (await bringsBackRemoved(c, u, personId, twin.id)) continue;
    await mergePersonLinks(c, u, personId, twin.id);
    await c.query(
      "UPDATE crm_people SET archived_at=now(),merged_into=$3,updated_at=now() WHERE user_id=$1 AND id=$2",
      [u, twin.id, personId],
    );
  }
}

/**
 * Puts on the map every introduction found in this conversation that passes
 * judgeIntroduction. A new line is dated by the conversation's first day; a
 * line already there only moves forward, and not past a stage he set unless
 * the conversation went on after. A name-only person an earlier email from
 * the same introducer made joins the person the line goes on, when it is
 * them (joinEarlierNameOnly). Nothing else about the conversation changes.
 */
export async function applyIntroductions(
  owner: string,
  conversationId: string,
  found: FoundIntro[],
  thread: IntroThread,
): Promise<{ added: number; moved: number; skipped: number }> {
  return withSourceLease(owner, async (c, u) => {
    const counts = { added: 0, moved: 0, skipped: 0 };
    const conv = (
      await c.query<{
        first_message_at: Date | null;
        last_message_at: Date | null;
      }>(
        `SELECT x.first_message_at,x.last_message_at FROM crm_conversations x
          WHERE x.user_id=$1 AND x.id=$2 AND ${introEligibleSql("x")}`,
        [u, conversationId],
      )
    ).rows[0];
    if (!conv?.first_message_at || !conv.last_message_at)
      return { ...counts, skipped: found.length };
    const lastAt = conv.last_message_at;
    const firstDay = dayInNewYork(conv.first_message_at);
    const lastDay = dayInNewYork(lastAt);

    for (const f of found) {
      const verdict = await judgeIntroduction(c, u, f, {
        ...thread,
        conversationId,
      });
      if (!verdict.ok) {
        counts.skipped++;
        continue;
      }
      const to = await introducedPerson(c, u, verdict.introduced);
      if (!to || to === verdict.introducer) {
        counts.skipped++;
        continue;
      }
      const from = verdict.introducer;
      const stage = verdict.stage;
      // The name it was found under, which the line keeps (see lineByName),
      // unless the judge couldn't check it.
      const foundName =
        verdict.remember === false ? null : normalizeName(f.introduced_name);
      const line = (
        await c.query<{
          id: string;
          stage: FoundIntro["stage"] | "met";
          stage_set_at: Date | null;
          removed_at: Date | null;
        }>(
          `SELECT id,stage,stage_set_at,removed_at FROM crm_person_links
            WHERE user_id=$1 AND kind='intro' AND from_person_id=$2 AND to_person_id=$3 FOR UPDATE`,
          [u, from, to],
        )
      ).rows[0];
      let changed = true;
      if (!line) {
        await c.query(
          `INSERT INTO crm_person_links(user_id,kind,from_person_id,to_person_id,stage,offered_on,introduced_on,source,source_conversation_id,found_names)
            VALUES ($1,'intro',$2,$3,$4,$5,$6,'ai',$7,$8::text[])`,
          [
            u,
            from,
            to,
            stage,
            stage === "introduced" ? null : firstDay,
            stage === "introduced" ? firstDay : null,
            conversationId,
            foundName ? [foundName] : [],
          ],
        );
        counts.added++;
      } else if (line.removed_at) {
        // A line he took off stays off (judged above; this is the same line).
        counts.skipped++;
        continue;
      } else {
        const remember = `found_names=CASE WHEN $3::text IS NULL OR $3::text=ANY(found_names) THEN found_names ELSE array_append(found_names,$3::text) END`;
        if (
          // Only forward, and a stage he set holds until the conversation goes on.
          stageRank(stage) > stageRank(line.stage) &&
          (!line.stage_set_at || lastAt > line.stage_set_at)
        ) {
          await c.query(
            `UPDATE crm_person_links SET stage=$4,
                introduced_on=CASE WHEN introduced_on IS NULL AND $4='introduced' THEN $5::date ELSE introduced_on END,
                source_conversation_id=coalesce(source_conversation_id,$6::uuid),${remember},updated_at=now()
              WHERE user_id=$1 AND id=$2`,
            [u, line.id, foundName, stage, lastDay, conversationId],
          );
          counts.moved++;
        } else {
          // Nothing to move, but the line still learns the name.
          if (foundName)
            await c.query(
              `UPDATE crm_person_links SET ${remember} WHERE user_id=$1 AND id=$2 AND NOT ($3::text=ANY(found_names))`,
              [u, line.id, foundName],
            );
          counts.skipped++;
          changed = false;
        }
      }
      // The line is on the map: a name-only record an earlier email from
      // this introducer made for the same person joins them, even when
      // nothing about the line moved.
      await joinEarlierNameOnly(c, u, from, to);
      if (changed) await showOnMap(c, u, [from, to], "ai");
    }
    return counts;
  });
}

const START_KEY = "intro_reading:start";
/** A read is still to do: pending, or failed fewer than five times. */
const OPEN_READ = "(r.status='pending' OR (r.status='failed' AND r.attempts<5))";

/** He pressed Start: from now on the sync reads for introductions and the
 * look-back runs once. Safe to press twice. */
export async function startIntroReading(): Promise<{ ok: true }> {
  return withCrmTransaction(async (c, u) => {
    await c.query(
      "INSERT INTO crm_action_receipts(user_id,action_key,action,result) VALUES($1,$2,'intro_reading_start','{}') ON CONFLICT DO NOTHING",
      [u, START_KEY],
    );
    return { ok: true as const };
  });
}

/** He pressed Stop: nothing more is read for introductions until he
 * presses Start again. Only the start is taken back; the look-back's
 * receipt and the queue stay, so Start goes on from where it was. Safe to
 * press twice. */
export async function stopIntroReading(): Promise<{ ok: true }> {
  return withCrmTransaction(async (c, u) => {
    await c.query(
      "DELETE FROM crm_action_receipts WHERE user_id=$1 AND action_key=$2 AND action='intro_reading_start'",
      [u, START_KEY],
    );
    return { ok: true as const };
  });
}

/** Whether he has pressed Start, and not Stop since. Nothing is read otherwise. */
export async function introReadingStarted(
  c: PoolClient,
  u: string,
): Promise<boolean> {
  return !!(
    await c.query(
      "SELECT 1 FROM crm_action_receipts WHERE user_id=$1 AND action_key=$2",
      [u, START_KEY],
    )
  ).rowCount;
}

/**
 * Once per user, only after the start: every eligible conversation with a
 * message on or after LOOKBACK_FROM (New York) gets a 'lookback' row unless
 * it has a row already. Receipt action_key `intro_lookback:${LOOKBACK_FROM}`,
 * result { queued }.
 */
const LOOKBACK_KEY = `intro_lookback:${LOOKBACK_FROM}`;
export async function queueIntroLookback(owner: string): Promise<void> {
  const key = LOOKBACK_KEY;
  await withSourceLease(owner, async (c, u) => {
    if (!(await introReadingStarted(c, u))) return;
    const done = await c.query(
      "SELECT 1 FROM crm_action_receipts WHERE user_id=$1 AND action_key=$2",
      [u, key],
    );
    if (done.rowCount) return;
    const queued =
      (
        await c.query(
          `INSERT INTO crm_intro_reads(user_id,conversation_id,origin)
           SELECT x.user_id,x.id,'lookback' FROM crm_conversations x
            WHERE x.user_id=$1 AND x.last_message_at>=($2::timestamp AT TIME ZONE 'America/New_York') AND ${introEligibleSql("x")}
           ON CONFLICT (user_id,conversation_id) DO NOTHING`,
          [u, LOOKBACK_FROM],
        )
      ).rowCount ?? 0;
    await c.query(
      "INSERT INTO crm_action_receipts(user_id,action_key,action,result) VALUES($1,$2,'intro_lookback',$3)",
      [u, key, JSON.stringify({ queued })],
    );
  });
}

/**
 * Reads that are due, on conversations that may still put introductions on
 * the map: flagged ones first, then the look-back's (only when `lookback`),
 * newest conversation first.
 */
export async function pendingIntroReads(
  owner: string,
  limit: number,
  options: { lookback: boolean },
): Promise<
  Array<{
    conversation_id: string;
    external_id: string;
    origin: "flag" | "lookback";
  }>
> {
  return withSourceLease(
    owner,
    async (c, u) =>
      (
        await c.query<{
          conversation_id: string;
          external_id: string;
          origin: "flag" | "lookback";
        }>(
          `SELECT r.conversation_id,x.external_id,r.origin FROM crm_intro_reads r
             JOIN crm_conversations x ON x.user_id=r.user_id AND x.id=r.conversation_id
            WHERE r.user_id=$1 AND ${OPEN_READ}
              AND (r.next_attempt_at IS NULL OR r.next_attempt_at<=now())
              AND ($3::boolean OR r.origin='flag')
              AND ${introEligibleSql("x")}
            ORDER BY r.origin='flag' DESC,x.last_message_at DESC NULLS LAST,r.conversation_id
            LIMIT $2`,
          [u, limit, options.lookback],
        )
      ).rows,
  );
}

/** The reader has read this conversation. */
export async function introReadDone(
  owner: string,
  conversationId: string,
): Promise<void> {
  await withSourceLease(owner, (c, u) =>
    c.query(
      "UPDATE crm_intro_reads SET status='done',read_at=now(),next_attempt_at=NULL,last_error=NULL,updated_at=now() WHERE user_id=$1 AND conversation_id=$2",
      [u, conversationId],
    ),
  );
}

/** One failed read: tried again after a minute, doubling, at most an hour
 * apart; given up after five. `code` is a status or a short name, never
 * an error's message. */
export async function introReadFailed(
  owner: string,
  conversationId: string,
  code: string,
): Promise<void> {
  await withSourceLease(owner, (c, u) =>
    c.query(
      `UPDATE crm_intro_reads SET attempts=attempts+1,status='failed',
          next_attempt_at=now()+make_interval(secs=>least(3600,60*power(2,attempts))),
          last_error=left($3,100),updated_at=now()
        WHERE user_id=$1 AND conversation_id=$2`,
      [u, conversationId, code],
    ),
  );
}

/** A read put off without counting a try: the AI wasn't answering, or the
 * same failure hit three reads in a row. It isn't due for 15 minutes, so the
 * next run starts with a different read. */
export async function introReadDeferred(
  owner: string,
  conversationId: string,
): Promise<void> {
  await withSourceLease(owner, (c, u) =>
    c.query(
      "UPDATE crm_intro_reads SET next_attempt_at=now()+interval '15 minutes',updated_at=now() WHERE user_id=$1 AND conversation_id=$2",
      [u, conversationId],
    ),
  );
}

/** What the map says about reading: off until Start and after Stop,
 * whatever is queued; otherwise how many reads are left. A read on a
 * conversation that can no longer put anything on the map
 * is never taken, so it isn't counted. Between Start and the look-back
 * (queued by the next sync run) nothing is queued yet, but reading has
 * begun: running, with none left counted. */
export async function readingState(
  c: PoolClient,
  u: string,
): Promise<MapData["reading"]> {
  if (!(await introReadingStarted(c, u))) return { state: "off", left: 0 };
  const left = (
    await c.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM crm_intro_reads r
         JOIN crm_conversations x ON x.user_id=r.user_id AND x.id=r.conversation_id
        WHERE r.user_id=$1 AND ${OPEN_READ} AND ${introEligibleSql("x")}`,
      [u],
    )
  ).rows[0].n;
  if (left) return { state: "running", left };
  const lookedBack = await c.query(
    "SELECT 1 FROM crm_action_receipts WHERE user_id=$1 AND action_key=$2",
    [u, LOOKBACK_KEY],
  );
  return lookedBack.rowCount
    ? { state: "done", left: 0 }
    : { state: "running", left: 0 };
}

/** Conversations a sample reads, at most. */
export const SAMPLE_SIZE = 10;
export interface IntroSample {
  rows: Array<{
    subject: string;
    /** The conversation's last New York day. */
    day: string;
    found: Array<{
      introducer: string;
      introduced: string;
      company: string | null;
      stage: FoundIntro["stage"];
      adds: boolean;
      /** It would add someone Motion doesn't have, by name only. */
      new_person: boolean;
      reason?: Refusal;
    }>;
    /** Gmail or the reader couldn't read this one (gone, empty, or an
     * answer that failed for it alone): `found` is empty but says nothing. */
    unread?: true;
  }>;
  /** Why the sample ended before its last conversation: Gmail paused or
   * signed out, the day's AI budget spent, the AI off or not answering, or
   * out of time. */
  stopped?: "gmail" | "budget" | "ai" | "time";
}
const sampleInput = z.strictObject({ q: z.string().trim().max(100).optional() });
/** A sample gives up after this long, keeping what it read. */
const SAMPLE_TIME_MS = 240_000;

/** `q` as an ILIKE pattern matching it anywhere: its own %, _ and \ are plain characters. */
const containing = (q: string) => `%${q.replace(/[\\%_]/g, "\\$&")}%`;

type SampleStop = NonNullable<IntroSample["stopped"]>;

/** A sample that stopped before reading anything: what he's told. A spent
 * budget, AI off or not set up say so in their own words. */
function stoppedError(stop: SampleStop, error: unknown): unknown {
  if (stop === "time")
    return new CrmError("Reading took too long. Try again.", 504);
  if (stop === "gmail")
    return sourceErrorCode(error) === "reconnect_google" ||
      sourceErrorCode(error) === 401
      ? new CrmError(
          "Google signed Motion out. Reconnect Google, then try again.",
          503,
        )
      : new CrmError(
          "Gmail isn't answering right now. Try again in a few minutes.",
          503,
        );
  if (
    (error instanceof CrmError && [409, 429].includes(error.status)) ||
    error instanceof OpenAIConfigurationError
  )
    return error;
  return new CrmError(
    "The AI isn't answering right now. Try again in a few minutes.",
    503,
  );
}

/**
 * Writes nothing. Picks up to SAMPLE_SIZE eligible conversations with a
 * message on or after LOOKBACK_FROM, newest first: those whose subject
 * contains "intro", "connect" or "meet" (any case), or, when `q` is given,
 * whose subject or a participant's name contains it. Each is read by the
 * reader and judged as the sync would, and nothing is applied. Only the
 * subject goes back to the browser, never the email's words.
 *
 * It stops on the failures that stop the reader pass (gmailFailure,
 * aiFailure), and on its own time limit: with something read, the rows so
 * far come back with `stopped`; with nothing read, it throws why. A failure
 * that is one conversation's own (a thread that's gone or empty, an AI
 * answer invalid for it) makes that row `unread`, and the sample goes on.
 */
export async function introSample(
  input: unknown,
  client?: CrmSourceClient,
): Promise<IntroSample> {
  const { q } = sampleInput.parse(input);
  // Each read is its own short snapshot: the reader reserves AI usage, a
  // write, so no snapshot stays open across a Gmail fetch or an AI call.
  const { conversations, name } = await withCrmRead(async (c, u) => {
    const values: unknown[] = [u, LOOKBACK_FROM, SAMPLE_SIZE];
    let matches = `(x.subject ILIKE '%intro%' OR x.subject ILIKE '%connect%' OR x.subject ILIKE '%meet%')`;
    if (q) {
      values.push(containing(q));
      matches = `(x.subject ILIKE $4 OR EXISTS(
        SELECT 1 FROM crm_conversation_people cp
          JOIN crm_people p ON p.user_id=cp.user_id AND p.id=cp.person_id
         WHERE cp.user_id=x.user_id AND cp.conversation_id=x.id AND p.name ILIKE $4))`;
    }
    const rows = (
      await c.query<{
        id: string;
        external_id: string;
        subject: string;
        last_message_at: Date;
      }>(
        `SELECT x.id,x.external_id,x.subject,x.last_message_at FROM crm_conversations x
          WHERE x.user_id=$1 AND x.last_message_at>=($2::timestamp AT TIME ZONE 'America/New_York')
            AND ${introEligibleSql("x")} AND ${matches}
          ORDER BY x.last_message_at DESC,x.id
          LIMIT $3`,
        values,
      )
    ).rows;
    return { conversations: rows, name: await userName(c, u) };
  });
  if (!conversations.length) return { rows: [] };
  const limit = (await settings()).ai_max_input_tokens;

  const signal = AbortSignal.timeout(SAMPLE_TIME_MS);
  let stop: { kind: SampleStop; error: unknown } | undefined;
  /** Gmail failed: stop as the reader pass would, or out of time. */
  const gmailStop = (error: unknown): SampleStop | null =>
    signal.aborted ? "time" : gmailFailure(error) === "stop" ? "gmail" : null;
  let source: CrmSourceClient;
  let own: string[];
  try {
    source = client ?? (await googleSources(signal));
    own = ownAddresses((await source.profile()).aliases);
  } catch (error) {
    const kind = gmailStop(error);
    throw kind ? stoppedError(kind, error) : error;
  }
  const rows: IntroSample["rows"] = [];
  // Conversations the reader answered for.
  let read = 0;
  for (const conversation of conversations) {
    const row: IntroSample["rows"][number] = {
      subject: conversation.subject,
      day: dayInNewYork(conversation.last_message_at),
      found: [],
    };
    let messages: SourceMessage[];
    try {
      messages = await source.thread(conversation.external_id);
    } catch (error) {
      const kind = gmailStop(error);
      if (kind) {
        stop = { kind, error };
        break;
      }
      rows.push({ ...row, unread: true });
      continue;
    }
    // Nothing in it the reader may see (empty, or only drafts, Trash, Spam).
    const view = readerView(messages, { name, emails: own }, limit);
    if (!view) {
      rows.push({ ...row, unread: true });
      continue;
    }
    let found: FoundIntro[];
    try {
      found = await readIntroductions(view.input, "intro_sample", signal);
    } catch (error) {
      if (signal.aborted || aiFailure(error) === "stop") {
        stop = {
          kind: signal.aborted
            ? "time"
            : error instanceof CrmError && error.status === 429
              ? "budget"
              : "ai",
          error,
        };
        break;
      }
      rows.push({ ...row, unread: true });
      continue;
    }
    read++;
    const thread: IntroThread = {
      ...view.thread,
      conversationId: conversation.id,
    };
    row.found = await withCrmRead(async (c, u) => {
      const nameOf = async (id: string) =>
        (
          await c.query<{ name: string }>(
            "SELECT name FROM crm_people WHERE user_id=$1 AND id=$2",
            [u, id],
          )
        ).rows[0]?.name;
      const holderName = async (address: string) =>
        (
          await c.query<{ name: string }>(
            `SELECT p.name FROM crm_people p
               JOIN crm_person_identities i ON i.user_id=p.user_id AND i.person_id=p.id
              WHERE p.user_id=$1 AND i.kind='email' AND i.value=$2 LIMIT 1`,
            [u, address],
          )
        ).rows[0]?.name;
      const out: IntroSample["rows"][number]["found"] = [];
      for (const f of found) {
        const verdict = await judgeIntroduction(c, u, f, thread);
        const address = normalizeEmail(f.introducer_email);
        const introducer =
          (verdict.ok
            ? await nameOf(verdict.introducer)
            : address && (await holderName(address))) || f.introducer_email;
        const introduced =
          (verdict.ok && "id" in verdict.introduced
            ? await nameOf(verdict.introduced.id)
            : undefined) ||
          f.introduced_name.trim() ||
          f.introduced_email ||
          "";
        out.push({
          introducer,
          introduced,
          company: f.introduced_company?.trim() || null,
          stage: f.stage,
          adds: verdict.ok,
          new_person: verdict.ok && !("id" in verdict.introduced),
          ...(verdict.ok ? {} : { reason: verdict.reason }),
        });
      }
      return out;
    });
    rows.push(row);
  }
  if (stop) {
    if (!read) throw stoppedError(stop.kind, stop.error);
    return { rows, stopped: stop.kind };
  }
  return { rows };
}
