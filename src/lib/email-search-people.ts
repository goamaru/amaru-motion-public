/**
 * Gmail's search matches whole words, so "ohal" finds nothing, while the
 * Gmail website, which knows your contacts, finds Robert O'Hale. Motion
 * knows the people too: the CRM keeps everyone you've traded email with in
 * the last year, and Google contacts go back further. A search therefore also
 * covers the mail of people whose names start with the words typed, and a
 * name typed after from:, to:, cc: or bcc: also covers their addresses in
 * that field. Filters like has:attachment still apply to it all.
 */
import { findSearchCandidates } from "@/lib/crm/store/search-people";
import { searchGoogleContacts } from "@/lib/google-contacts";
import { errorForLog } from "@/lib/log-error";

/** A search using these goes to Gmail exactly as typed: quotes, groups, OR,
 * AND, AROUND, a leading - or +, and an operator with nothing after its colon
 * (Gmail reads "from: ohal" as from:ohal, so it can't be split). */
const AS_TYPED = /["(){}[\]]|(?:^|\s)[-+]|:(?:\s|$)|\b(?:OR|AND|AROUND)\b/;
/** A name, not an address, after a field that holds people: from:ohal. */
const PERSON_FIELD = /^(from|to|cc|bcc):([^:@]+)$/i;
/** Past this the search goes to Gmail without whoever hasn't answered, rather than keep you waiting. */
const LOOKUP_DEADLINE_MS = 1500;
/** Google is asked one word at a time; a long search asks about its first few. */
const MAX_CONTACT_QUERIES = 3;
const MAX_PEOPLE = 5;
const MAX_ADDRESSES_EACH = 2;
/** An address Gmail's query reads as one plain term. */
const PLAIN_ADDRESS = /^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/i;

/** One typed word: as typed, and folded the way names are compared. */
export interface SearchTerm {
  typed: string;
  word: string;
}

export type PersonField = "from" | "to" | "cc" | "bcc";

/**
 * A piece of a search: all its plain words together, or one other token
 * (has:attachment, from:ohal). Only the words in its terms can name someone.
 */
export interface SearchPart {
  typed: string;
  terms: SearchTerm[];
  /** Set for a name typed after from:, to:, cc: or bcc:. */
  field?: PersonField;
}

/** Someone whose name or address starts with some of the typed words. */
export interface SearchCandidate {
  name: string;
  emails: string[];
  /** The folded words this person accounts for. */
  matched: string[];
  /** From the CRM: when you last wrote to them, and last heard either way. */
  lastOutboundAt?: string | null;
  lastContactAt?: string | null;
}

export interface SearchPerson {
  name: string;
  emails: string[];
}

/** Someone in your Google contacts, with every name Google has for them. */
export interface ContactPerson extends SearchPerson {
  names: string[];
}

/** One way to read the typed words: these people, plus the words their names leave over. */
export interface SearchReading {
  people: SearchPerson[];
  rest: string[];
}

/** Lowercase without accents: "José" and "jose" compare equal. */
export function foldForSearch(text: string): string {
  return text.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
}

/** What separates words, apostrophes and hyphens included. */
const WORD_BREAK = /[^\p{L}\p{M}\p{N}]+|\u02bc/gu;

/** A typed word as names are compared: O'Hale, O’Hale, Oʼneil and
 * Linden-Allen are one word each. Marks other scripts are written with stay,
 * as they do in the database. Empty when it has no letters or digits. */
export function foldWord(typed: string): string {
  return foldForSearch(typed).replace(WORD_BREAK, "");
}

/** One typed word, or null when it has no letters or digits. */
function searchTerm(typed: string): SearchTerm | null {
  const word = foldWord(typed);
  return word ? { typed, word } : null;
}

/**
 * The parts of a search: its plain words first, together, then every other
 * token as typed and in order. Null when the search goes to Gmail as typed,
 * or when no word in it could name someone.
 */
export function splitSearch(search: string): SearchPart[] | null {
  if (AS_TYPED.test(search)) return null;
  const words: string[] = [];
  const terms: SearchTerm[] = [];
  const others: SearchPart[] = [];
  for (const typed of search.trim().split(/\s+/)) {
    if (!/[:@]/.test(typed)) {
      words.push(typed);
      const term = searchTerm(typed);
      if (term) terms.push(term);
      continue;
    }
    const match = PERSON_FIELD.exec(typed);
    const term = match ? searchTerm(match[2]) : null;
    // A name of one or two letters (from:me) can't bring anyone in.
    others.push(
      match && term && term.word.length >= 3
        ? { typed, terms: [term], field: match[1].toLowerCase() as PersonField }
        : { typed, terms: [] },
    );
  }
  const parts = words.length > 0 ? [{ typed: words.join(" "), terms }, ...others] : others;
  return parts.some((part) => part.terms.length > 0) ? parts : null;
}

/**
 * Where words start in some names and addresses, read the way the CRM lookup
 * reads them: each word whole (O'Hale → ohale) and in pieces (o, hale).
 */
export function wordStarts(texts: string[]): string[] {
  return texts.flatMap((text) => {
    const folded = foldForSearch(text);
    return [
      ...folded.split(/\s+/).map((word) => word.replace(WORD_BREAK, "")),
      ...folded.split(WORD_BREAK),
    ].filter(Boolean);
  });
}

/**
 * Google contacts as candidates: the words each one's names, or address
 * before the @, start with. Google matches more loosely (phone numbers, its own
 * idea of a prefix), so anyone none of the words fit is left out.
 */
export function contactCandidates(words: string[], contacts: ContactPerson[]): SearchCandidate[] {
  return contacts.flatMap((contact) => {
    const starts = wordStarts([...contact.names, ...contact.emails.map((email) => email.split("@")[0])]);
    const matched = words.filter((word) => starts.some((start) => start.startsWith(word)));
    return matched.length > 0 ? [{ name: contact.name, emails: contact.emails, matched }] : [];
  });
}

/**
 * The CRM's people, then Google contacts at addresses the CRM didn't find: an
 * address is searched once, so a contact left with none drops out. Best first,
 * as choosePeople expects: most words accounted for, and the CRM's people,
 * whose last contact is known, ahead of contacts who account for as many.
 */
export function mergeCandidates(crm: SearchCandidate[], contacts: SearchCandidate[]): SearchCandidate[] {
  const seen = new Set(crm.flatMap((candidate) => candidate.emails.map((email) => email.toLowerCase())));
  const added = contacts.flatMap((candidate) => {
    const emails = candidate.emails.filter((email) => {
      const address = email.toLowerCase();
      if (seen.has(address)) return false;
      seen.add(address);
      return true;
    });
    return emails.length > 0 ? [{ ...candidate, emails }] : [];
  });
  // The sort is stable, so a tie keeps that order.
  return [...crm, ...added].sort((a, b) => b.matched.length - a.matched.length);
}

/**
 * The people each part of a search means. Candidates arrive best first: most
 * words accounted for, then most recent contact. Within a part, people who
 * account for the same of its words make one reading, and every reading is
 * kept, so whoever wrote last can't push out the person meant ("ohal jobs"
 * keeps Robert as well as a jobs@ address). Readings, across all the parts,
 * take turns adding people, up to MAX_PEOPLE places in all: someone named in
 * two parts takes two, which keeps the search Gmail is sent short.
 */
export function choosePeople(
  parts: SearchPart[],
  candidates: SearchCandidate[],
): SearchReading[][] {
  const readings = new Map<
    string,
    { part: number; words: Set<string>; queue: SearchPerson[]; people: SearchPerson[] }
  >();
  for (const candidate of candidates) {
    const emails = candidate.emails
      .filter((email) => PLAIN_ADDRESS.test(email))
      .slice(0, MAX_ADDRESSES_EACH);
    if (emails.length === 0) continue;
    parts.forEach(({ terms }, part) => {
      // A part counts only the words typed in it.
      const matched = candidate.matched.filter((word) => terms.some((term) => term.word === word));
      // "jo" alone would pull in every Joanne and Jordan.
      if (!matched.some((word) => word.length >= 3)) return;
      const key = `${part}:${[...matched].sort().join(" ")}`;
      const reading = readings.get(key) ?? { part, words: new Set(matched), queue: [], people: [] };
      reading.queue.push({ name: candidate.name, emails });
      readings.set(key, reading);
    });
  }

  // Each part's best reading goes before any part's second, so a name typed
  // after from: is never crowded out by the readings of the plain words.
  const made = parts.map(() => 0);
  const order = [...readings.values()]
    .map((reading) => ({ reading, rank: made[reading.part]++ }))
    .sort((a, b) => a.rank - b.rank)
    .map(({ reading }) => reading);

  let chosen = 0;
  for (let turn = 0; chosen < MAX_PEOPLE; turn += 1) {
    const takers = order.filter((reading) => reading.queue.length > turn);
    if (takers.length === 0) break;
    for (const reading of takers) {
      if (chosen === MAX_PEOPLE) break;
      reading.people.push(reading.queue[turn]);
      chosen += 1;
    }
  }

  return parts.map(({ terms }, part) =>
    [...readings.values()]
      .filter((reading) => reading.part === part && reading.people.length > 0)
      .map(({ words, people }) => ({
        people,
        rest: terms
          .filter((term) => !words.has(term.word) && term.word.length > 1)
          .map((term) => term.typed),
      })),
  );
}

/** Each address once, lowercased and sorted. */
function addressesOf(people: SearchPerson[]): string[] {
  return [
    ...new Set(people.flatMap((person) => person.emails.map((email) => email.toLowerCase()))),
  ].sort();
}

/**
 * The search with each part widened by its people: the plain words, or
 * anything to or from each reading's people (with the words left over); a
 * name after from:, to:, cc: or bcc:, or those people's addresses in that
 * field. Filters stay outside, so they apply to everything found.
 */
export function searchWithPeople(parts: SearchPart[], readings: SearchReading[][]): string {
  return parts
    .map(({ typed, field }, part) => {
      const found = readings[part] ?? [];
      if (found.length === 0) return typed;
      if (field) {
        const addresses = addressesOf(found.flatMap((reading) => reading.people));
        return `{${[typed, ...addresses.map((address) => `${field}:${address}`)].join(" ")}}`;
      }
      // Sorted throughout, so the same people always ask Gmail the same thing.
      const branches = found
        .map(({ people, rest }) => {
          const group = `{${addressesOf(people)
            .map((address) => `from:${address} to:${address} cc:${address} bcc:${address}`)
            .join(" ")}}`;
          return rest.length > 0 ? `(${group} ${rest.join(" ")})` : group;
        })
        .sort();
      const widened = [`(${typed})`, ...branches].join(" OR ");
      return parts.length > 1 ? `(${widened})` : widened;
    })
    .join(" ");
}

/** What one source of people found in time. One that fails or runs late is
 * gone on without, by the search and by the To box's suggestions alike. */
export async function foundInTime<T>(source: string, lookup: Promise<T[]>, deadline: Promise<"late">): Promise<T[]> {
  const outcome = await Promise.race([
    lookup.then(
      (found) => ({ found }),
      (error: unknown) => ({ error }),
    ),
    deadline,
  ]);
  if (outcome === "late") {
    console.warn(`[email-search] ${source} lookup passed its deadline; going on without it`);
    return [];
  }
  if ("error" in outcome) {
    console.error(`[email-search] ${source} lookup failed; going on without it:`, errorForLog(outcome.error));
    return [];
  }
  return outcome.found;
}

/**
 * What to ask Gmail for a typed search, and whose mail that added. The CRM
 * and Google contacts are asked at once; one that fails, or is slower than
 * LOOKUP_DEADLINE_MS, is left out, and with neither the search goes out as
 * typed: finding people never stops a search.
 */
export async function searchKnownPeople(
  search: string,
): Promise<{ q: string; people: string[] }> {
  const asTyped = { q: search, people: [] };
  const parts = splitSearch(search);
  const terms = (parts ?? []).flatMap((part) => part.terms);
  const words = [...new Set(terms.map((term) => term.word))].filter((word) => word.length >= 2);
  if (!parts || words.length === 0) return asTyped;
  // Google gets the words as typed, being its own judge of apostrophes, and
  // only those long enough to bring someone in. A number would only match
  // phone numbers, which the search doesn't use.
  const contactQueries = terms
    .filter(
      (term, index) =>
        term.word.length >= 3 && !/^\d+$/.test(term.word) && terms.findIndex((t) => t.word === term.word) === index,
    )
    .map((term) => term.typed)
    .slice(0, MAX_CONTACT_QUERIES);

  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<"late">((resolve) => {
    timer = setTimeout(() => resolve("late"), LOOKUP_DEADLINE_MS);
  });
  const [crm, contacts] = await Promise.all([
    foundInTime("CRM people", findSearchCandidates(words), deadline),
    foundInTime("Google contacts", searchGoogleContacts(contactQueries), deadline),
  ]).finally(() => clearTimeout(timer));
  const readings = choosePeople(parts, mergeCandidates(crm, contactCandidates(words, contacts)));
  const people = readings.flat().flatMap((reading) => reading.people);
  if (people.length === 0) return asTyped;
  return {
    q: searchWithPeople(parts, readings),
    // Two records can carry one name (someone's work and personal address).
    people: [...new Set(people.map((person) => person.name))],
  };
}
