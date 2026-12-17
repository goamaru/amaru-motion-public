import type { PoolClient } from "pg";
import { z } from "zod";
import { dayInNewYork } from "../dates";
import { nameForDomain, siteName } from "../site-name";
import { withCrmRead, withCrmTransaction } from "./transaction";

/** Reads a public page, as enrichment's publicHtml does. Tests pass their
 * own, so they never read a real website. */
export type PageReader = (url: URL, signal: AbortSignal) => Promise<string>;

/** A site that couldn't be read is tried again after this many days, and no
 * more than this many times in all. */
const RETRY_DAYS = 3,
  TRIES = 3;
/** What asks the AI whose domain it is, as askCompanyName does: its answer,
 * or "later" when it can't be asked for now. Tests pass their own, so they
 * never call a real one. */
export type NameAsker = (
  domain: string,
  signal: AbortSignal,
) => Promise<{ name: string | null; known: boolean } | "later">;
/** No more questions than this are put in a day, nor than a tenth of the
 * day's AI allowance, which sorting email needs. */
const ASKS_A_DAY = 100;
/**
 * A live company (c) named after one of its own domains (d), ignoring case,
 * whose name isn't the user's: Motion made it from someone's work address.
 * Only one Companies shows, as its list does, and never for a domain on the
 * Never track list.
 */
const NAMED_AFTER_DOMAIN = `c.archived_at IS NULL AND NOT 'name'=ANY(c.locked_fields) AND lower(btrim(c.name))=lower(d.domain)
 AND (c.source IN ('manual','import') OR EXISTS(SELECT 1 FROM crm_people p WHERE p.user_id=c.user_id AND p.company_id=c.id AND NOT p.hidden AND p.archived_at IS NULL) OR EXISTS(SELECT 1 FROM crm_deals x WHERE x.user_id=c.user_id AND x.company_id=c.id AND x.archived_at IS NULL))
 AND NOT EXISTS(SELECT 1 FROM crm_never_track t WHERE t.user_id=c.user_id AND t.kind='domain' AND t.value=d.domain)`;
const COMPANY_DOMAIN =
  "crm_companies c JOIN crm_company_domains d ON d.user_id=c.user_id AND d.company_id=c.id";
/** A name as two companies called Acme are told apart: letters and digits
 * only, ignoring case. */
const squashed = (name: string) =>
  `regexp_replace(lower(${name}),'[^[:alnum:]]+','','g')`;

/**
 * A step of the CRM sync's cron: a few companies Motion named after a domain
 * take the name their homepage gives itself (siteName), oldest first, each
 * read once. One Motion made before this only gets the name proposed, for
 * Settings → Tidy up. A site that can't be read is tried again days later.
 * No Gmail, no AI; it starts nothing it can't finish by `deadline`.
 */
export async function nameCompaniesFromWebsites(
  read: PageReader,
  options: {
    deadline: number;
    signal?: AbortSignal;
    limit?: number;
    /** How long one address may take to answer. */
    readMs?: number;
  },
) {
  const { deadline, signal, limit = 5, readMs = 5000 } = options;
  const done = { checked: 0, named: 0, proposed: 0 };
  while (
    done.checked < limit &&
    Date.now() < deadline - 2 * readMs &&
    !signal?.aborted
  ) {
    // Counted as a try before it's read: a run cut off mid-read is one.
    const company = await withCrmTransaction(async (c, u) => {
      const due = (
        await c.query<{ id: string; domain: string }>(
          `SELECT c.id,d.domain FROM ${COMPANY_DOMAIN} LEFT JOIN crm_company_names n ON n.user_id=c.user_id AND n.company_id=c.id
           WHERE c.user_id=$1 AND ${NAMED_AFTER_DOMAIN}
           AND (n.company_id IS NULL OR n.outcome IS NULL OR (n.outcome='unreadable' AND n.tries<$2 AND n.checked_at<=now()-make_interval(days=>$3)))
           ORDER BY n.existed IS TRUE,c.created_at,c.id LIMIT 1`,
          [u, TRIES, RETRY_DAYS],
        )
      ).rows[0];
      if (!due) return null;
      const { existed } = (
        await c.query<{ existed: boolean }>(
          "INSERT INTO crm_company_names(user_id,company_id,outcome,tries,checked_at) VALUES($1,$2,'unreadable',1,now()) ON CONFLICT(user_id,company_id) DO UPDATE SET outcome='unreadable',tries=crm_company_names.tries+1,checked_at=now() RETURNING existed",
          [u, due.id],
        )
      ).rows[0];
      return { ...due, existed };
    });
    if (!company) break;
    done.checked++;
    // The domain's homepage, outside any transaction, else www.'s: when the
    // domain can't be read, or its page gives no name, as a server's default
    // page doesn't. Unreadable only when neither could be read.
    let opened = false,
      name: string | null = null;
    for (const host of [company.domain, `www.${company.domain}`]) {
      let html: string;
      try {
        html = await within(
          (bounded) => read(new URL(`https://${host}/`), bounded),
          readMs,
          signal,
        );
      } catch {
        continue;
      }
      opened = true;
      name = siteName(html, company.domain);
      if (name) break;
    }
    if (!opened) continue;
    const outcome = await withCrmTransaction(async (c, u) => {
      if (!name) {
        await c.query(
          "UPDATE crm_company_names SET outcome='no_name' WHERE user_id=$1 AND company_id=$2",
          [u, company.id],
        );
        return "no_name";
      }
      return settle(c, u, company, name, false);
    });
    if (outcome === "named") done.named++;
    if (outcome === "proposed") done.proposed++;
  }
  return done;
}

/**
 * A step of the CRM sync's cron, after the websites: a few companies still
 * named after a domain, whose website gave no name or couldn't be opened in
 * its three tries, are asked of the AI, each by its domain alone. The answer
 * is taken only as nameForDomain takes it, and then as a website's name is:
 * a company Motion made since is renamed, an older one only gets the name
 * proposed for Settings → Tidy up. Those the sync just made go first, then
 * the oldest.
 *
 * A company is asked about until the AI answers, with a name or without, and
 * never after. A question that fails (the AI out of reach, no answer in
 * time) ends the run and is put again days later, after the companies not
 * yet tried: an outage costs a question a run and gives up on no one. When
 * the AI can't be asked for now ("later"), or the run is cut off, the company
 * is left as it was. It starts no question it can't finish by `deadline`.
 */
export async function nameCompaniesByAsking(
  ask: NameAsker,
  options: {
    deadline: number;
    signal?: AbortSignal;
    limit?: number;
    /** How long one question may take to be answered. */
    askMs?: number;
  },
) {
  const { deadline, signal, limit = 5, askMs = 20000 } = options;
  const done = { asked: 0, named: 0, proposed: 0 };
  while (
    done.asked < limit &&
    Date.now() < deadline - askMs &&
    !signal?.aborted
  ) {
    // Marked as tried before it's asked, so no other run asks about it too.
    const company = await withCrmTransaction(async (c, u) => {
      const { room } = (
        await c.query<{ room: boolean }>(
          `SELECT (SELECT count(*) FROM crm_company_names WHERE user_id=$1 AND ask_tried_at>=($2::date::timestamp AT TIME ZONE 'America/New_York'))
           < LEAST($3::int,COALESCE((SELECT ai_daily_limit FROM crm_settings WHERE user_id=$1),3000)/10) AS room`,
          [u, dayInNewYork(), ASKS_A_DAY],
        )
      ).rows[0];
      if (!room) return null;
      const due = (
        await c.query<{
          id: string;
          domain: string;
          existed: boolean;
          tried_at: string | null;
        }>(
          `SELECT c.id,d.domain,n.existed,n.ask_tried_at::text AS tried_at FROM ${COMPANY_DOMAIN} JOIN crm_company_names n ON n.user_id=c.user_id AND n.company_id=c.id
           WHERE c.user_id=$1 AND ${NAMED_AFTER_DOMAIN}
           AND (n.outcome='no_name' OR (n.outcome='unreadable' AND n.tries>=$2)) AND n.asked_at IS NULL
           AND (n.ask_tried_at IS NULL OR n.ask_tried_at<=now()-make_interval(days=>$3))
           ORDER BY n.ask_tried_at NULLS FIRST,n.existed,c.created_at,c.id LIMIT 1`,
          [u, TRIES, RETRY_DAYS],
        )
      ).rows[0];
      if (!due) return null;
      await c.query(
        "UPDATE crm_company_names SET ask_tried_at=now() WHERE user_id=$1 AND company_id=$2",
        [u, due.id],
      );
      return due;
    });
    if (!company) break;
    /** The question wasn't put after all: the company is as it was. */
    const unasked = () =>
      withCrmTransaction((c, u) =>
        c.query(
          "UPDATE crm_company_names SET ask_tried_at=$3::timestamptz WHERE user_id=$1 AND company_id=$2",
          [u, company.id, company.tried_at],
        ),
      );
    let answer: Awaited<ReturnType<NameAsker>>;
    try {
      answer = await within(
        (bounded) => ask(company.domain, bounded),
        askMs,
        signal,
      );
    } catch (error) {
      // The run was cut off: that isn't a question the AI failed to answer.
      if (signal?.aborted) await unasked();
      throw error;
    }
    if (answer === "later") {
      // The AI is off or its allowance is used up, for every company.
      await unasked();
      break;
    }
    done.asked++;
    const name =
      answer.name === null
        ? null
        : nameForDomain(answer.name, company.domain, answer.known);
    const outcome = await withCrmTransaction(async (c, u) => {
      if (name) return settle(c, u, company, name, true);
      // No name, or one that doesn't fit the domain: the domain stays.
      await c.query(
        "UPDATE crm_company_names SET asked_at=now() WHERE user_id=$1 AND company_id=$2",
        [u, company.id],
      );
      return null;
    });
    if (outcome === "named") done.named++;
    if (outcome === "proposed") done.proposed++;
  }
  return done;
}

/** One read or question, given up after `ms` even while its address is
 * still being looked up. */
function within<T>(
  run: (signal: AbortSignal) => Promise<T>,
  ms: number,
  signal?: AbortSignal,
) {
  const bounded = AbortSignal.any([
    AbortSignal.timeout(ms),
    ...(signal ? [signal] : []),
  ]);
  return new Promise<T>((resolve, reject) => {
    if (bounded.aborted) return reject(bounded.reason);
    bounded.addEventListener("abort", () => reject(bounded.reason), {
      once: true,
    });
    run(bounded).then(resolve, reject);
  });
}

/**
 * Records the name found for a company still named after `domain`, from its
 * website or from the AI, and gives it where Motion may: only to a company
 * Motion made after this, and only when no other company has the name, since
 * a second Acme is the user's call. Otherwise the name is only proposed.
 * asked_at stays set only on a name the AI gave (`byAi`), which is how Tidy
 * up tells the AI's names from the websites'.
 */
async function settle(
  c: PoolClient,
  u: string,
  company: { id: string; domain: string; existed: boolean },
  name: string,
  byAi: boolean,
) {
  const named =
    !company.existed &&
    !(
      await c.query(
        `SELECT 1 FROM crm_companies WHERE user_id=$1 AND id<>$2 AND archived_at IS NULL AND ${squashed("name")}=${squashed("$3::text")}`,
        [u, company.id, name],
      )
    ).rowCount &&
    !!(await takeName(c, u, company.id, company.domain, name));
  await c.query(
    "UPDATE crm_company_names SET outcome=$3,proposed_name=$4,asked_at=CASE WHEN $5 THEN now() END WHERE user_id=$1 AND company_id=$2",
    [u, company.id, named ? "named" : "proposed", name, byAi],
  );
  return named ? ("named" as const) : ("proposed" as const);
}

/**
 * Gives a company the name its website gives itself, and the website when it
 * has none and Website isn't the user's. Fills nothing else, and leaves the
 * name open: it's Motion's guess, so the user can still change it. Only while
 * the company is still named after `domain`; null when it isn't.
 */
async function takeName(
  c: PoolClient,
  u: string,
  id: string,
  domain: string,
  name: string,
) {
  return (
    (
      await c.query<{ version: string }>(
        `UPDATE crm_companies c SET name=$4,website=CASE WHEN COALESCE(btrim(c.website),'')='' AND NOT 'website'=ANY(c.locked_fields) THEN 'https://'||d.domain ELSE c.website END,updated_at=now()
       FROM crm_company_domains d WHERE d.user_id=c.user_id AND d.company_id=c.id AND c.user_id=$1 AND c.id=$2 AND d.domain=$3 AND ${NAMED_AFTER_DOMAIN}
       RETURNING c.updated_at::text AS version`,
        [u, id, domain, name],
      )
    ).rows[0] ?? null
  );
}

/**
 * Settings → Tidy up: the names proposed for companies Motion made before it
 * named them from their websites, each with the company's updated_at as text
 * (`version`) to confirm it by, and the company that already has that name,
 * if one does. Then how many of those are still to be read (`checking`), and
 * how many couldn't be and will be tried again (`retrying`). `paused`: the
 * sync's cron passes this owner by, sync and proactive work both off, so no
 * website is read until one is on.
 */
export async function companyNameProposals() {
  return withCrmRead(async (c, u) => {
    const rows = (
      await c.query<{
        id: string;
        name: string;
        proposed_name: string | null;
        version: string;
        outcome: string | null;
        namesake: string | null;
        asked: boolean;
      }>(
        `SELECT c.id,c.name,n.proposed_name,c.updated_at::text AS version,n.outcome,n.asked_at IS NOT NULL AS asked,
         (SELECT o.name FROM crm_companies o WHERE o.user_id=c.user_id AND o.id<>c.id AND o.archived_at IS NULL AND ${squashed("o.name")}=${squashed("n.proposed_name")} ORDER BY o.created_at,o.id LIMIT 1) AS namesake
         FROM ${COMPANY_DOMAIN} JOIN crm_company_names n ON n.user_id=c.user_id AND n.company_id=c.id
         WHERE c.user_id=$1 AND ${NAMED_AFTER_DOMAIN}
         AND (n.outcome='proposed' OR (n.existed AND (n.outcome IS NULL OR (n.outcome='unreadable' AND n.tries<$2))))
         ORDER BY lower(c.name),c.id`,
        [u, TRIES],
      )
    ).rows;
    const on = await c.query(
      "SELECT 1 FROM crm_settings WHERE user_id=$1 AND (sync_enabled OR proactive_enabled)",
      [u],
    );
    return {
      proposals: rows
        .filter((r) => r.outcome === "proposed")
        .map(({ id, name, proposed_name, version, namesake, asked }) => ({
          id,
          name,
          proposed_name: proposed_name!,
          version,
          namesake,
          /** The AI gave the name: the website gave none. */
          asked,
        })),
      checking: rows.filter((r) => r.outcome === null).length,
      retrying: rows.filter((r) => r.outcome === "unreadable").length,
      paused: !on.rowCount,
    };
  });
}

/**
 * Of the names Tidy up showed, the companies whose name can still be
 * confirmed or turned down as shown: unchanged since (`version`), the name
 * still proposed, and the company still named after its domain. Each is held
 * until the transaction ends.
 */
export async function proposedAsShown(
  shown: Array<{ id: string; version: string }>,
) {
  return withCrmTransaction(
    async (c, u) =>
      new Set(
        (
          await c.query<{ id: string }>(
            `SELECT c.id FROM ${COMPANY_DOMAIN} JOIN crm_company_names n ON n.user_id=c.user_id AND n.company_id=c.id JOIN jsonb_to_recordset($2::jsonb) AS s(id uuid,version text) ON s.id=c.id AND s.version=c.updated_at::text
             WHERE c.user_id=$1 AND n.outcome='proposed' AND ${NAMED_AFTER_DOMAIN} FOR UPDATE OF c`,
            [u, JSON.stringify(shown)],
          )
        ).rows.map((r) => r.id),
      ),
  );
}

/**
 * Confirms a proposed name as Tidy up showed it: the company takes it as one
 * Motion makes now does. Null, and nothing changed, when the company changed
 * since (`version`) or is no longer named after its domain. Otherwise its
 * name and website before, for Undo, and its new version.
 */
export async function confirmCompanyName(id: string, version: string) {
  z.uuid().parse(id);
  return withCrmTransaction(async (c, u) => {
    const before = (
      await c.query<{
        name: string;
        website: string | null;
        domain: string;
        proposed_name: string;
      }>(
        `SELECT c.name,c.website,d.domain,n.proposed_name FROM ${COMPANY_DOMAIN} JOIN crm_company_names n ON n.user_id=c.user_id AND n.company_id=c.id
         WHERE c.user_id=$1 AND c.id=$2 AND c.updated_at::text=$3 AND n.outcome='proposed' AND ${NAMED_AFTER_DOMAIN} FOR UPDATE OF c`,
        [u, id, version],
      )
    ).rows[0];
    if (!before) return null;
    const after = await takeName(c, u, id, before.domain, before.proposed_name);
    if (!after) return null;
    await c.query(
      "UPDATE crm_company_names SET outcome='named' WHERE user_id=$1 AND company_id=$2",
      [u, id],
    );
    return {
      name: before.name,
      website: before.website,
      version: after.version,
    };
  });
}
