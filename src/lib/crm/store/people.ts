import { createHash } from "node:crypto";
import { z } from "zod";
import type { PoolClient } from "pg";
import {
  normalizeEmail,
  normalizeIdentity,
  normalizeName,
  registrableDomain,
  workDomain,
  type Identity,
} from "../identity";
import { withCrmTransaction } from "./transaction";
import { isPlaceholderName, isRealName } from "../names";

const sourceSchema = z.enum([
  "sync",
  "import",
  "manual",
  "calendar",
  "linkedin",
]);
const evidenceSchema = z.strictObject({
  name: z.string().trim().min(1).max(300),
  identities: z
    .array(
      z.strictObject({
        kind: z.enum(["email", "linkedin", "phone"]),
        value: z.string().max(2048),
      }),
    )
    .max(20),
  source: sourceSchema,
  title: z.string().trim().max(300).optional(),
});
export type PersonEvidence = z.input<typeof evidenceSchema>;
export interface CrmPerson {
  id: string;
  user_id: string;
  name: string;
  title: string | null;
  company_id: string | null;
  hidden: boolean;
  hidden_reason: string | null;
  locked_fields: string[];
  archived_at: Date | null;
}
export type PersonResolution =
  | { status: "created" | "matched"; person: CrmPerson }
  | { status: "review"; reviewId: string }
  /** Add person or the email's card asked: someone else has the name, and
   *  none of what was typed. */
  | { status: "same_name"; person: CrmPerson }
  | {
      status: "excluded";
      /** internal: an Amaru address. never_track: an address on the Never
       *  track list (`email`), its domain (`domain` too), or a person Motion
       *  doesn't track (`people`). dismissed: let go in Needs a look before.
       *  conflict: Add person asked, and what was typed is on more than one
       *  person, or on an archived one (`people`). */
      reason: "internal" | "never_track" | "dismissed" | "conflict";
      email?: string;
      domain?: string;
      people?: CrmPerson[];
    };

/** The question Needs a look files about someone, and the key it's filed
 * under, so the same evidence asks it once. */
function question(
  reason: string,
  name: string,
  identities: Identity[],
  candidates: string[],
) {
  // Evidence metadata only; no channel bodies or arbitrary provider payloads.
  const payload = {
    reason,
    name,
    identities,
    candidate_ids: candidates.sort(),
  };
  return {
    payload,
    sourceKey: createHash("sha256")
      .update(JSON.stringify(payload))
      .digest("hex"),
  };
}

async function review(
  client: PoolClient,
  userId: string,
  kind: "identity_match",
  reason: string,
  name: string,
  identities: Identity[],
  candidates: string[],
  /** The email's card, with the user there to answer: it asks about this
   *  person itself, files nothing, and an answer given in Needs a look
   *  before stands. */
  asking?: CrmPerson,
): Promise<PersonResolution> {
  const { payload, sourceKey } = question(reason, name, identities, candidates);
  const result = await client.query<{
    id: string;
    status: string;
    payload: { resolved_person_id?: string };
  }>(
    asking
      ? "SELECT id,status,payload FROM public.crm_review_items WHERE user_id=$1 AND kind=$2 AND source_key=$3"
      : `INSERT INTO public.crm_review_items (user_id, kind, source_key, payload)
     VALUES ($1, $2, $3, $4::jsonb)
     ON CONFLICT (user_id, kind, source_key) DO UPDATE SET source_key = EXCLUDED.source_key
     RETURNING id,status,payload`,
    [userId, kind, sourceKey, ...(asking ? [] : [JSON.stringify(payload)])],
  );
  const saved = result.rows[0];
  if (saved?.status === "dismissed")
    return { status: "excluded", reason: "dismissed" };
  if (saved?.status === "resolved" && saved.payload.resolved_person_id) {
    const person = (
      await client.query<CrmPerson>(
        "SELECT * FROM crm_people WHERE user_id=$1 AND id=$2 AND archived_at IS NULL",
        [userId, saved.payload.resolved_person_id],
      )
    ).rows[0];
    if (person) return { status: "matched", person };
  }
  if (asking) return { status: "same_name", person: asking };
  return { status: "review", reviewId: saved.id };
}

/**
 * A work domain goes to the company chosen for it, by its website or for
 * someone added by hand: when no company in Motion has it, or one deleted
 * does. For someone added by hand (`orEmpty`), also when the one that has it
 * is an empty company Motion named after it, or since by its website:
 * nobody in it, no deals, and nothing on it the user's. That company stays
 * as it is.
 */
export async function claimDomain(
  client: PoolClient,
  userId: string,
  domain: string,
  companyId: string,
  { orEmpty = false } = {},
) {
  await client.query(
    `INSERT INTO public.crm_company_domains AS d (user_id, domain, company_id)
      VALUES ($1, $2, $3)
      ON CONFLICT (user_id, domain) DO UPDATE SET company_id = EXCLUDED.company_id, updated_at = now()
      WHERE EXISTS (SELECT 1 FROM public.crm_companies c WHERE c.user_id = d.user_id AND c.id = d.company_id
        AND (c.archived_at IS NOT NULL OR ($4 AND (c.name = d.domain OR EXISTS (SELECT 1 FROM public.crm_company_names n
            WHERE n.user_id = c.user_id AND n.company_id = c.id AND n.outcome = 'named' AND n.proposed_name = c.name))
          AND cardinality(c.locked_fields) = 0
          AND NOT EXISTS (SELECT 1 FROM public.crm_people p WHERE p.user_id = c.user_id AND p.company_id = c.id AND p.archived_at IS NULL)
          AND NOT EXISTS (SELECT 1 FROM public.crm_deals x WHERE x.user_id = c.user_id AND x.company_id = c.id AND x.archived_at IS NULL))))`,
    [userId, domain, companyId, orEmpty],
  );
}

/**
 * Someone who has just been given `identities`: kept off each deal an
 * email's Add to pipeline card kept those addresses off while Motion asked
 * who they are (`kept_off_deal_ids` on the question, open or set to
 * Ignore), unless they're on it already. However Motion learns who has the
 * address, under whatever name, they stay off it until a hand puts them on.
 */
export async function keepOffAsAsked(
  client: PoolClient,
  userId: string,
  personId: string,
  identities: Identity[],
) {
  if (!identities.length) return;
  await client.query(
    `INSERT INTO public.crm_deal_removed_people (user_id, deal_id, person_id)
      SELECT DISTINCT d.user_id, d.id, $2::uuid FROM public.crm_review_items r
      CROSS JOIN LATERAL jsonb_array_elements_text(r.payload->'kept_off_deal_ids') AS k(deal_id)
      JOIN public.crm_deals d ON d.user_id = r.user_id AND d.id::text = k.deal_id
      WHERE r.user_id = $1 AND r.kind = 'identity_match' AND r.status IN ('open', 'dismissed')
        AND EXISTS (SELECT 1 FROM jsonb_to_recordset($3::jsonb) AS t(kind text, value text)
          WHERE r.payload->'identities' @> jsonb_build_array(jsonb_build_object('kind', t.kind, 'value', t.value)))
        AND NOT EXISTS (SELECT 1 FROM public.crm_deal_people dp
          WHERE dp.user_id = d.user_id AND dp.deal_id = d.id AND dp.person_id = $2)
      ON CONFLICT DO NOTHING`,
    [userId, personId, JSON.stringify(identities)],
  );
}

/** Resolve exact identities atomically. Conflicts and name-only evidence never merge. */
export async function resolvePerson(
  input: PersonEvidence,
): Promise<PersonResolution> {
  return withCrmTransaction((client, userId) =>
    resolvePersonInTransaction(client, userId, input),
  );
}
export async function resolvePersonInTransaction(
  client: PoolClient,
  userId: string,
  input: PersonEvidence,
  options: {
    /** Add person: someone already in the CRM comes back as they are, with
     *  nothing that was typed written onto their record. */
    leaveExisting?: boolean;
    /** Add person, with the user there to answer, so nothing goes to Needs a
     *  look. "ask" returns someone else with the name typed as `same_name`,
     *  and what's on more than one person as a conflict. The answers: "new"
     *  adds a separate person anyway; a person ("Same person") gets the
     *  identities typed, and nothing else. Either answers the same question
     *  waiting in Needs a look. */
    sameName?: "ask" | "new" | CrmPerson;
    /** The email's card, with the user there to answer: someone else with
     *  the name comes back as `same_name` too, unless Needs a look has an
     *  answer to that question already. The rest goes there, as for the
     *  sync. */
    askByName?: boolean;
    /** Added by hand with a company: someone new goes in it, and so does
     *  their work domain unless a company has it (see claimDomain). No
     *  company is named after the domain. Called only once they're added,
     *  so a company typed in a form is added only then. */
    company?: () => Promise<string | null>;
  } = {},
): Promise<PersonResolution> {
  const evidence = evidenceSchema.parse(input);
  const normalized = evidence.identities.map(normalizeIdentity);
  if (normalized.some((identity) => !identity))
    throw new Error("Invalid CRM identity.");
  const identities = [
    ...new Map(
      (normalized as Identity[]).map((i) => [`${i.kind}:${i.value}`, i]),
    ).values(),
  ].sort((a, b) =>
    `${a.kind}:${a.value}`.localeCompare(`${b.kind}:${b.value}`),
  );
  const emails = identities
    .filter((i) => i.kind === "email")
    .map((i) => i.value);
  const domainOf = (email: string) => registrableDomain(email.split("@")[1]);
  // Internal participants are removed by the sync parser; never turn one into a prospect here.
  const internal = emails.find((email) => domainOf(email) === "goamaru.com");
  if (internal)
    return { status: "excluded", reason: "internal", email: internal };

  // A user-scoped transaction lock serializes identity/domain assignment, including
  // the no-existing-identity case. Unlike ON CONFLICT alone, this cannot orphan people.
  await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [
    `crm:identity:${userId}`,
  ]);
  const excluded = await client.query<{
    kind: "email" | "domain";
    value: string;
  }>(
    `SELECT kind, value FROM public.crm_never_track
      WHERE user_id = $1 AND ((kind = 'email' AND value = ANY($2::text[]))
        OR (kind = 'domain' AND value = ANY($3::text[]))) LIMIT 1`,
    [userId, emails, emails.map(domainOf).filter(Boolean)],
  );
  const entry = excluded.rows[0];
  if (entry)
    return entry.kind === "email"
      ? { status: "excluded", reason: "never_track", email: entry.value }
      : {
          status: "excluded",
          reason: "never_track",
          email: emails.find((email) => domainOf(email) === entry.value) ?? "",
          domain: entry.value,
        };
  const found = await client.query<CrmPerson>(
    `SELECT DISTINCT p.* FROM public.crm_people p
      JOIN public.crm_person_identities i ON i.user_id = p.user_id AND i.person_id = p.id
      JOIN jsonb_to_recordset($2::jsonb) AS incoming(kind text, value text)
        ON incoming.kind = i.kind AND incoming.value = i.value
      WHERE p.user_id = $1`,
    [userId, JSON.stringify(identities)],
  );
  if (found.rows.length > 1 || found.rows.some((p) => p.archived_at)) {
    if (options.sameName)
      return { status: "excluded", reason: "conflict", people: found.rows };
    return review(
      client,
      userId,
      "identity_match",
      "conflicting_or_archived_identity",
      evidence.name,
      identities,
      found.rows.map((p) => p.id),
    );
  }
  // "Same person": nobody has what was typed, so it goes on the one chosen.
  const chosen =
    !found.rows.length && typeof options.sameName === "object"
      ? options.sameName
      : undefined;
  let person = found.rows[0] ?? chosen;
  if (person?.hidden_reason === "never_track")
    return { status: "excluded", reason: "never_track", people: [person] };
  if (person && options.leaveExisting && !chosen)
    return { status: "matched", person };
  const created = !person;
  // Whom the user said this isn't, or is, answering "Is this someone else?".
  let answered = chosen?.id;
  if (!person) {
    const nameMatches = await client.query<CrmPerson>(
      `SELECT * FROM public.crm_people
        WHERE user_id = $1 AND normalized_name = $2 AND archived_at IS NULL LIMIT 2`,
      [userId, normalizeName(evidence.name)],
    );
    if (nameMatches.rows.length === 1 && options.sameName === "ask")
      return { status: "same_name", person: nameMatches.rows[0] };
    if (nameMatches.rows.length === 1 && options.sameName !== "new")
      return review(
        client,
        userId,
        "identity_match",
        "name_only",
        evidence.name,
        identities,
        nameMatches.rows.map((p) => p.id),
        options.askByName ? nameMatches.rows[0] : undefined,
      );
    if (nameMatches.rows.length === 1 && options.sameName === "new")
      answered = nameMatches.rows[0].id;
    const hidden = !["manual", "import", "calendar"].includes(evidence.source);
    const result = await client.query<CrmPerson>(
      `INSERT INTO public.crm_people
        (user_id, name, normalized_name, title, source, hidden, hidden_reason, locked_fields)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *`,
      [
        userId,
        evidence.name,
        normalizeName(evidence.name),
        evidence.title ?? null,
        evidence.source,
        hidden,
        hidden ? "unclassified" : null,
        // Added by hand, what was typed is the user's, but not a name that
        // only stands in for the address (its part before @, or the address
        // itself): a later email can still give the real one.
        evidence.source === "manual"
          ? [
              ...(isPlaceholderName(evidence.name, emails) ? [] : ["name"]),
              ...(evidence.title !== undefined ? ["title"] : []),
            ]
          : [],
      ],
    );
    person = result.rows[0];
  }
  const attached: Identity[] = [];
  for (const identity of identities) {
    const inserted = await client.query(
      `INSERT INTO public.crm_person_identities (user_id, person_id, kind, value, source)
        VALUES ($1, $2, $3, $4, $5) ON CONFLICT (user_id, kind, value) DO NOTHING`,
      [userId, person.id, identity.kind, identity.value, evidence.source],
    );
    if (inserted.rowCount) attached.push(identity);
  }
  // An address just theirs that an email's card kept off a deal, while
  // Motion asked who it is, keeps them off it. Before the answer below, which
  // closes that question.
  await keepOffAsAsked(client, userId, person.id, attached);
  // Answered here, the same question waiting in Needs a look is answered too.
  if (answered)
    await client.query(
      `UPDATE public.crm_review_items SET status = 'resolved', resolved_at = now(),
        payload = payload || jsonb_build_object('resolved_person_id', $3::text)
        WHERE user_id = $1 AND kind = 'identity_match' AND source_key = $2 AND status = 'open'`,
      [
        userId,
        question("name_only", evidence.name, identities, [answered]).sourceKey,
        person.id,
      ],
    );
  if (chosen) return { status: "matched", person };
  const domains = [
    ...new Set(
      emails.map(workDomain).filter((domain): domain is string => !!domain),
    ),
  ];
  // Added by hand with a company, they go in it, and so does their domain.
  // Several work domains are ambiguous. A future review/link UI can resolve them.
  let companyId = created && options.company ? await options.company() : null;
  if (companyId && domains.length === 1)
    await claimDomain(client, userId, domains[0], companyId, { orEmpty: true });
  else if (
    domains.length === 1 &&
    !person.company_id &&
    !person.locked_fields.includes("company_id")
  ) {
    const domain = domains[0];
    const existing = await client.query<{
      company_id: string;
      archived_at: Date | null;
    }>(
      `SELECT d.company_id, c.archived_at FROM public.crm_company_domains d
         JOIN public.crm_companies c ON c.user_id = d.user_id AND c.id = d.company_id
         WHERE d.user_id = $1 AND d.domain = $2`,
      [userId, domain],
    );
    if (existing.rows.length) {
      companyId = existing.rows[0].archived_at
        ? null
        : existing.rows[0].company_id;
    } else {
      const company = await client.query<{ id: string }>(
        `INSERT INTO public.crm_companies
          (user_id, name, source) VALUES ($1, $2, $3) RETURNING id`,
        [userId, domain, evidence.source],
      );
      companyId = company.rows[0].id;
      await client.query(
        `INSERT INTO public.crm_company_domains (user_id, domain, company_id)
          VALUES ($1, $2, $3)`,
        [userId, domain, companyId],
      );
    }
  }
  // A person first seen without a display name (often a calendar guest, or
  // someone added by hand from just their address) is named after their
  // address. A later real name replaces that stand-in, never a name the user
  // set or a real one.
  const realName =
    !created &&
    !person.locked_fields.includes("name") &&
    isPlaceholderName(person.name, emails) &&
    isRealName(evidence.name, emails)
      ? evidence.name.trim()
      : null;
  const result = await client.query<CrmPerson>(
    `UPDATE public.crm_people SET
      name = CASE WHEN $5::text IS NULL OR 'name' = ANY(locked_fields) THEN name ELSE $5 END,
      normalized_name = CASE WHEN $5::text IS NULL OR 'name' = ANY(locked_fields) THEN normalized_name ELSE $6 END,
      title = CASE WHEN 'title' = ANY(locked_fields) THEN title ELSE COALESCE($3, title) END,
      company_id = CASE WHEN 'company_id' = ANY(locked_fields) THEN company_id ELSE COALESCE(company_id, $4) END,
      updated_at = now() WHERE user_id = $1 AND id = $2 RETURNING *`,
    [
      userId,
      person.id,
      evidence.title ?? null,
      companyId,
      realName,
      realName ? normalizeName(realName) : null,
    ],
  );
  return { status: created ? "created" : "matched", person: result.rows[0] };
}

const emailName = z.strictObject({
  email: z.string().max(320),
  name: z.string().trim().min(1).max(300),
});
/**
 * The name an email shows for its sender, applied when that person's record
 * only has their address. Opening an email heals records that sync named
 * before it saw a real name, and people added by hand from just their
 * address.
 */
export async function adoptEmailName(
  input: unknown,
): Promise<{ renamed: boolean }> {
  const value = emailName.parse(input);
  const email = normalizeEmail(value.email);
  if (!email || !isRealName(value.name, [email])) return { renamed: false };
  return withCrmTransaction(async (client, userId) => {
    const person = (
      await client.query<CrmPerson>(
        `SELECT p.* FROM public.crm_people p
          JOIN public.crm_person_identities i ON i.user_id = p.user_id AND i.person_id = p.id
          WHERE p.user_id = $1 AND i.kind = 'email' AND i.value = $2 AND p.archived_at IS NULL
          FOR UPDATE OF p`,
        [userId, email],
      )
    ).rows[0];
    if (
      !person ||
      person.locked_fields.includes("name") ||
      !isPlaceholderName(person.name, [email])
    )
      return { renamed: false };
    await client.query(
      "UPDATE public.crm_people SET name = $3, normalized_name = $4, updated_at = now() WHERE user_id = $1 AND id = $2",
      [userId, person.id, value.name, normalizeName(value.name)],
    );
    return { renamed: true };
  });
}

export async function getPerson(id: string): Promise<CrmPerson | null> {
  z.uuid().parse(id);
  return withCrmTransaction(async (client, userId) => {
    const result = await client.query<CrmPerson>(
      "SELECT * FROM public.crm_people WHERE user_id = $1 AND id = $2",
      [userId, id],
    );
    return result.rows[0] ?? null;
  });
}

const editSchema = z.strictObject({
  name: z.string().trim().min(1).max(300).optional(),
  title: z.string().trim().max(300).nullable().optional(),
  company_id: z.uuid().nullable().optional(),
  hidden: z.boolean().optional(),
  relationship: z
    .enum([
      "prospect",
      "customer",
      "partner",
      "funder",
      "vendor",
      "personal",
      "other",
    ])
    .nullable()
    .optional(),
  category: z.string().max(150).nullable().optional(),
  priority: z
    .enum(["top10", "high", "medium", "explore"])
    .nullable()
    .optional(),
  notes: z.string().max(30000).optional(),
});

/** Explicit human edits lock their fields against later source/AI evidence. */
export async function editPerson(
  id: string,
  input: z.input<typeof editSchema>,
): Promise<CrmPerson | null> {
  z.uuid().parse(id);
  const edit = editSchema.parse(input);
  return withCrmTransaction(async (client, userId) => {
    const keys = Object.keys(edit);
    if (!keys.length) throw new Error("No CRM fields to edit.");
    const values: unknown[] = [userId, id];
    const assignments = Object.entries(edit).map(([key, value]) => {
      values.push(value);
      return `${key} = $${values.length}`;
    });
    if (edit.name !== undefined) {
      values.push(normalizeName(edit.name));
      assignments.push(`normalized_name = $${values.length}`);
    }
    if (edit.hidden !== undefined)
      assignments.push(`hidden_reason = ${edit.hidden ? "'user'" : "NULL"}`);
    values.push(keys);
    const result = await client.query<CrmPerson>(
      `UPDATE public.crm_people SET ${assignments.join(", ")},
      locked_fields = ARRAY(SELECT DISTINCT unnest(locked_fields || $${values.length}::text[])), updated_at = now()
      WHERE user_id = $1 AND id = $2 AND archived_at IS NULL RETURNING *`,
      values,
    );
    return result.rows[0] ?? null;
  });
}

export async function archivePerson(id: string): Promise<boolean> {
  z.uuid().parse(id);
  return withCrmTransaction(async (client, userId) => {
    const result = await client.query(
      `UPDATE public.crm_people SET archived_at = COALESCE(archived_at, now()),
      updated_at = now() WHERE user_id = $1 AND id = $2`,
      [userId, id],
    );
    return result.rowCount === 1;
  });
}
