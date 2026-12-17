import { withCrmRead } from "./transaction";
import type { SearchCandidate } from "@/lib/email-search-people";

// Names are compared the way foldForSearch folds typed words: no accents, no
// case, punctuation inside a word dropped. Spelled out here rather than left
// to [:alnum:], which in a "C" locale database knows only ASCII letters.
/** The accent marks NFKD splits off: "José" becomes "Jose" plus a mark. */
const ACCENT_MARKS = "[\u0300-\u036f]";
/** Inside a word these join it: O'Hale → ohale, Linden-Allen → lindenallen.
 * Besides ASCII punctuation: curly quotes, the modifier-letter apostrophe, and
 * Unicode hyphens and dashes, which a "C" locale doesn't count as punctuation. */
const WORD_PUNCTUATION = "[[:punct:]\u2018\u2019\u02bc\u2010\u2011\u2013\u2014]+";
/** The same punctuation, and spaces, as breaks: O'Hale → o hale. */
const WORD_BREAKS = "[[:space:][:punct:]\u2018\u2019\u02bc\u2010\u2011\u2013\u2014]+";
const MAX_CANDIDATES = 50;

/** A candidate as Postgres returns it, with its dates still dates. */
type CandidateRow = Omit<SearchCandidate, "lastOutboundAt" | "lastContactAt"> & {
  lastOutboundAt: Date | null;
  lastContactAt: Date | null;
};

/**
 * Each person's name and address-before-the-@ become one line of words, in
 * both forms (ohale and o hale), each word after a space; a typed word
 * matches when " word" appears, so only the start of a word can match.
 */
const SEARCH_PEOPLE_SQL = `
WITH people AS (
  SELECT p.id, p.name, p.last_contact_at, p.last_outbound_at,
         array_agg(i.value ORDER BY i.is_primary DESC, i.created_at, i.value) AS emails,
         lower(regexp_replace(normalize(p.name || ' ' || string_agg(split_part(i.value, '@', 1), ' '), NFKD), $3, '', 'g')) AS folded
    FROM crm_people p
    JOIN crm_person_identities i
      ON i.user_id = p.user_id AND i.person_id = p.id AND i.kind = 'email'
   WHERE p.user_id = $1 AND p.archived_at IS NULL
   GROUP BY p.id
), keyed AS (
  SELECT id, name, last_contact_at, last_outbound_at, emails,
         ' ' || regexp_replace(regexp_replace(folded, $4, '', 'g'), '[[:space:]]+', ' ', 'g')
         || ' ' || regexp_replace(folded, $5, ' ', 'g') AS line
    FROM people
), matched AS (
  SELECT id, name, last_contact_at, last_outbound_at, emails,
         ARRAY(SELECT w.word FROM unnest($2::text[]) WITH ORDINALITY AS w(word, n)
                WHERE strpos(line, ' ' || w.word) > 0 ORDER BY w.n) AS words
    FROM keyed
)
SELECT name, emails, words AS matched,
       last_outbound_at AS "lastOutboundAt", last_contact_at AS "lastContactAt"
  FROM matched
 WHERE EXISTS (SELECT 1 FROM unnest(words) AS w(word) WHERE length(w.word) >= 3)
 ORDER BY cardinality(words) DESC, last_contact_at DESC NULLS LAST, id
 LIMIT $6`;

/**
 * People whose names or addresses start with some of the folded words: most
 * words accounted for first, then whoever was in touch last. Each says when
 * you last wrote to them, and last heard either way. Only a word of
 * three or more letters can bring someone in ("hr" alone matches too much).
 * Deleted people, people with no email address and other users' people never
 * match.
 */
export async function findSearchCandidates(words: string[]): Promise<SearchCandidate[]> {
  return withCrmRead(async (client, userId) => {
    // The search stops waiting at 1.5 s; this frees the connection soon after.
    await client.query("SET LOCAL statement_timeout = '2s'");
    const result = await client.query<CandidateRow>(SEARCH_PEOPLE_SQL, [
      userId,
      words,
      ACCENT_MARKS,
      WORD_PUNCTUATION,
      WORD_BREAKS,
      MAX_CANDIDATES,
    ]);
    return result.rows.map((row) => ({
      ...row,
      lastOutboundAt: row.lastOutboundAt?.toISOString() ?? null,
      lastContactAt: row.lastContactAt?.toISOString() ?? null,
    }));
  });
}
