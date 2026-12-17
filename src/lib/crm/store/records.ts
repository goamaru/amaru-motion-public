import { todayRows, followupAction } from "./today";
import { z } from "zod";
import type { PoolClient } from "pg";
import { withCrmRead, withCrmTransaction } from "./transaction";
import {
  CrmError,
  type Person,
  type Company,
  type Deal,
  type Namesake,
  type Page,
} from "../types";
import {
  normalizeName,
  normalizeIdentity,
  registrableDomain,
  type Identity,
} from "../identity";
import {
  claimDomain,
  resolvePersonInTransaction,
  type CrmPerson,
  type PersonResolution,
} from "./people";
import { dealBillingKinds, dealHasBilling, insertRate } from "./billing";
import {
  dealWho,
  linkEarlierThreads,
  moveStageInTransaction,
  putOnDeal,
} from "./deals";
import { insertDeal } from "./new-deal";
import { keepPitches } from "./pitches";
import { dayInNewYork } from "../dates";
import { compareObligations } from "../obligations";
export const recordKind = z.enum(["people", "companies", "deals"]);
export type RecordKind = z.infer<typeof recordKind>;
const tables = {
  people: "crm_people",
  companies: "crm_companies",
  deals: "crm_deals",
} as const;
/** The boxes an edit writes that Postgres doesn't hold as text, so what was
 * sent is compared with what's saved as that type. */
const columnTypes: Record<string, string> = {
  company_id: "uuid",
  value_cents: "bigint",
  hidden: "boolean",
};
/** "a", "a and b", "a, b and c". */
const listed = (items: string[]) =>
  items.length > 1
    ? `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`
    : items[0];
const patchCommon = {
  name: z.string().trim().min(1).max(300).optional(),
  notes: z.string().max(30000).optional(),
};
const priority = z.enum(["top10", "high", "medium", "explore"]).nullable();
export const personPatch = z.strictObject({
  ...patchCommon,
  title: z.string().trim().max(300).nullable().optional(),
  company_id: z.uuid().nullable().optional(),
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
  priority: priority.optional(),
  category: z.string().trim().max(150).nullable().optional(),
  hidden: z.boolean().optional(),
});
/** Add person: one step, with only the boxes filled in. KITT adds people with
 * it too, without `same_name`, the form's answer to its own question. */
export const personCreate = z.strictObject({
  name: z.string().trim().min(1).max(300),
  title: z.string().max(300).optional(),
  // Email, LinkedIn profile and Phone, as typed. Someone can have none.
  identities: z
    .array(
      z.strictObject({
        kind: z.enum(["email", "phone", "linkedin"]),
        value: z.string().max(2048),
      }),
    )
    .max(20)
    .default([]),
  company_id: z.uuid().nullable().optional(),
  notes: personPatch.shape.notes,
  relationship: personPatch.shape.relationship,
  category: personPatch.shape.category,
  priority: personPatch.shape.priority,
  // The Add person form, with the user there to answer: "ask" says why
  // someone can't be added, and asks about someone else with the same
  // name, instead of filing them in Needs a look. Then "new" adds them
  // anyway, and a person's id is the answer "Same person".
  same_name: z.union([z.enum(["ask", "new"]), z.uuid()]).optional(),
  // Add to CRM, on a contact card, asks the same, but says itself why it
  // adds nobody, as the email's card says it: that comes back as the answer.
  says_why: z.literal(true).optional(),
});
export const companyPatch = z.strictObject({
  ...patchCommon,
  priority: priority.optional(),
  category: z.string().trim().max(150).nullable().optional(),
  website: z.url().max(2048).nullable().optional(),
  description: z.string().max(5000).nullable().optional(),
});
/** Add company. Its form asks first ("ask") when Motion has a company by the
 * name typed, and "new" adds it anyway; KITT adds it without asking. */
const companyCreate = companyPatch.required({ name: true }).extend({
  same_name: z.enum(["ask", "new"]).optional(),
});
/** A currency as it's saved: three letters, trimmed and in capitals, so
 * " usd " is USD. Imports take it the same way. */
export const currencyCode = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z]{3}$/);
export const dealPatch = z.strictObject({
  ...patchCommon,
  // Null: the deal is with its people, not a company.
  company_id: z.uuid().nullable().optional(),
  value_cents: z.int().min(0).max(1_000_000_000_000).nullable().optional(),
  currency: currencyCode.optional(),
  next_step: z.string().max(3000).nullable().optional(),
  pricing: z.enum(["fixed", "ongoing"]).optional(),
  // A new deal starts there (insertDeal says which stages it can); an edit
  // moves the deal there, as a hand move does.
  stage: z.string().max(40).optional(),
});
type DealPatch = z.infer<typeof dealPatch>;
/** A new deal: its people come with it, so one with no company is never saved
 * with nobody on it. */
export const dealCreate = dealPatch
  .required({ name: true })
  .extend({ person_ids: z.array(z.uuid()).max(20).optional() });
/** A new deal on an email's Add to pipeline card: Add deal's boxes, but its
 * company and people come from the rest of the card. */
export const pipelineNewDeal = dealCreate.omit({
  company_id: true,
  person_ids: true,
});
export type NewDeal = z.infer<typeof pipelineNewDeal>;
/** The Company box: a company Motion has, or a name typed there, which
 * companyFor adds unless Motion has one by that name. The email's card sends
 * it as `company`. Add and Edit, for a deal or a person, take it as `company`
 * in place of company_id (null for none); their form sends a typed name so. */
export const companyChoice = z.union([
  z.strictObject({ id: z.uuid() }),
  z.strictObject({ name: z.string().trim().min(1).max(300) }),
]);
const sentCompany = { company: companyChoice.nullable().optional() };
/** A company's name in SQL as Motion matches it: in small letters, with only
 * its letters and digits, so "Acme  Inc." is "acmeinc". What's typed is
 * squashed in Postgres too, so the two lose the same characters whatever its
 * locale counts as a letter. Company search finds a name holding what's
 * typed; a company typed in a form is one Motion has by the same name. */
const squash = (text: string) =>
  `regexp_replace(lower(${text}),'[^[:alnum:]]+','','g')`;
export type RecordRow = Person | Company | Deal;
export async function getRecord(kind: RecordKind, id: string) {
  z.uuid().parse(id);
  const due = await todayRows();
  return withCrmRead(async (c, u) => {
    const row = (
      await c.query<RecordRow>(
        // A company's domains show under its name.
        `SELECT *${kind === "companies" ? ",ARRAY(SELECT domain FROM crm_company_domains WHERE user_id=$1 AND company_id=$2 ORDER BY domain) AS domains" : ""} FROM ${tables[kind]} WHERE user_id=$1 AND id=$2`,
        [u, id],
      )
    ).rows[0];
    if (!row) throw new CrmError("Record not found.", 404);
    const members =
      kind === "people"
        ? [{ id }]
        : kind === "companies"
          ? (
              await c.query(
                "SELECT id FROM crm_people WHERE user_id=$1 AND company_id=$2 AND archived_at IS NULL",
                [u, id],
              )
            ).rows
          : (
              await c.query(
                "SELECT person_id AS id FROM crm_deal_people WHERE user_id=$1 AND deal_id=$2",
                [u, id],
              )
            ).rows;
    const memberIds = new Set(members.map((p) => p.id)),
      followUps = due
        .filter((r) =>
          kind === "deals"
            ? r.deal_id === id
            : r.people?.some((p) => memberIds.has(p.id)),
        )
        // Home's order, so the first is what is due now: the most pressing
        // reason first, and within a reason whoever has waited longest.
        .sort(compareObligations(dayInNewYork()))
        .slice(0, 20);
    const companyName =
      "company_id" in row && row.company_id
        ? (
            await c.query(
              "SELECT name FROM crm_companies WHERE user_id=$1 AND id=$2",
              [u, row.company_id],
            )
          ).rows[0]?.name
        : null;
    if (kind === "people")
      return {
        ...row,
        company_name: companyName,
        followUps,
        identities: (
          await c.query(
            "SELECT kind,value,is_primary FROM crm_person_identities WHERE user_id=$1 AND person_id=$2 ORDER BY kind,value",
            [u, id],
          )
        ).rows,
        deals: (
          await c.query(
            "SELECT d.* FROM crm_deals d JOIN crm_deal_people dp ON dp.user_id=d.user_id AND dp.deal_id=d.id WHERE dp.user_id=$1 AND dp.person_id=$2 AND d.archived_at IS NULL ORDER BY d.name,d.id LIMIT 50",
            [u, id],
          )
        ).rows,
      };
    const stageEvents =
      kind === "deals"
        ? (
            await c.query(
              "SELECT * FROM crm_deal_stage_events WHERE user_id=$1 AND deal_id=$2 ORDER BY applied_revision DESC LIMIT 50",
              [u, id],
            )
          ).rows
        : [];
    // Who a deal with no company is with, for its header.
    const people =
      kind === "deals" && "company_id" in row && !row.company_id
        ? (
            await c.query<{ id: string; name: string }>(
              "SELECT p.id,p.name FROM crm_deal_people dp JOIN crm_people p ON p.user_id=dp.user_id AND p.id=dp.person_id WHERE dp.user_id=$1 AND dp.deal_id=$2 AND p.archived_at IS NULL ORDER BY lower(p.name),p.id LIMIT 3",
              [u, id],
            )
          ).rows
        : undefined;
    return {
      ...row,
      company_name: companyName,
      followUps,
      people_total: members.length,
      stageEvents,
      ...(people ? { people } : {}),
    };
  });
}
export async function snoozeRecord(
  kind: RecordKind,
  id: string,
  until: string,
) {
  z.uuid().parse(id);
  z.iso.date().parse(until);
  await getRecord(kind, id);
  return withCrmTransaction(async (c, u) => {
    const matches = (
      await c.query(
        `SELECT x.id FROM crm_conversations x WHERE x.user_id=$1 AND x.archived_at IS NULL AND ${kind === "deals" ? "x.deal_id=$2" : kind === "people" ? "EXISTS(SELECT 1 FROM crm_conversation_people cp WHERE cp.user_id=x.user_id AND cp.conversation_id=x.id AND cp.person_id=$2)" : "EXISTS(SELECT 1 FROM crm_conversation_people cp JOIN crm_people p ON p.user_id=cp.user_id AND p.id=cp.person_id WHERE cp.user_id=x.user_id AND cp.conversation_id=x.id AND p.company_id=$2)"}`,
        [u, id],
      )
    ).rows;
    if (!matches.length)
      throw new CrmError("There are no conversations to snooze yet.");
    for (const row of matches)
      await followupAction({
        kind: "conversation",
        id: row.id,
        action: "snooze",
        until,
      });
    return { ok: true, count: matches.length };
  });
}
export interface RecordFilters {
  q?: string;
  cursor?: string;
  priority?: string;
  relationship?: string;
  category?: string;
  sort?: string;
  status?: string;
  stage?: string;
  companyId?: string;
  dealId?: string;
  includeHidden?: boolean;
  ids?: string[];
  /** Names only, for pickers: skips follow-up status and its computation. */
  basic?: boolean;
}
export async function listRecords(
  kind: RecordKind,
  input: RecordFilters,
): Promise<Page<RecordRow>> {
  const asked = z
    .enum(["name", "last_contact", "next_followup"])
    .parse(input.sort ?? "name");
  // Deals have no next step's date to sort by now (it's unseen): a tab
  // opened before that asks for it gets Recently changed, and its next page
  // asks for the first again, as after any change of sort.
  const sort =
    kind === "deals" && asked === "next_followup" ? "last_contact" : asked;
  if (input.companyId) z.uuid().parse(input.companyId);
  if (input.dealId) z.uuid().parse(input.dealId);
  const due = new Map<
    string,
    { id: string; due: string | null; status: string; rank: number }
  >();
  if (kind !== "deals" && !input.basic) {
    // Each person's first item in Home's order, not Today's. `rank` is that
    // item's place in the order, so a company can take the first of its
    // people's items, which is the one its header leads with.
    const rows = (await todayRows()).sort(compareObligations(dayInNewYork()));
    for (const [rank, row] of rows.entries())
      for (const person of row.people ?? []) {
        if (row.bucket && !due.has(person.id))
          due.set(person.id, {
            id: person.id,
            due: row.due_on,
            status: row.bucket ?? "none",
            rank,
          });
      }
  }
  return withCrmRead(async (c, u) => {
    const args: unknown[] = [u, JSON.stringify([...due.values()])],
      where = ["r.user_id=$1", "r.archived_at IS NULL"];
    const add = (predicate: string, value: unknown) => {
      args.push(value);
      where.push(predicate.replaceAll("?", `$${args.length}`));
    };
    if (kind === "companies" && !input.includeHidden)
      where.push(
        "(r.source IN ('manual','import') OR EXISTS(SELECT 1 FROM crm_people p WHERE p.user_id=r.user_id AND p.company_id=r.id AND NOT p.hidden AND p.archived_at IS NULL) OR EXISTS(SELECT 1 FROM crm_deals d WHERE d.user_id=r.user_id AND d.company_id=r.id AND d.archived_at IS NULL))",
      );
    if (input.q?.trim()) {
      const q = input.q.trim().slice(0, 200);
      // A company is also found by a domain it owns, and by its name with the
      // spaces and punctuation left out of both: "Stone Field" finds
      // "StoneField, Inc." and the company the sync named "stonefield.org".
      let also = "";
      if (kind === "companies") {
        also =
          " OR EXISTS(SELECT 1 FROM crm_company_domains cd WHERE cd.user_id=r.user_id AND cd.company_id=r.id AND cd.domain ILIKE ?)";
        const squashed = q.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
        if (squashed !== q.toLowerCase()) {
          // Postgres squashes both, so they lose the same letters whatever
          // its locale counts as one, and it checks that at least three are
          // left.
          args.push(q);
          const typed = squash(`$${args.length}::text`);
          also += ` OR (char_length(${typed})>=3 AND ${squash("r.name")} LIKE '%'||${typed}||'%')`;
        }
      }
      add(
        `(r.name ILIKE ? OR r.notes ILIKE ?${also}) `,
        `%${q.replace(/[\%_]/g, "\\$&")}%`,
      );
    }
    if (kind !== "deals" && input.priority) add("r.priority=?", input.priority);
    if (kind !== "deals" && input.category) add("r.category=?", input.category);
    if (kind === "people" && input.relationship)
      add("r.relationship=?", input.relationship);
    if (kind === "people" && !input.includeHidden) where.push("NOT r.hidden");
    if (input.companyId && kind !== "companies")
      add("r.company_id=?::uuid", input.companyId);
    if (input.dealId && kind === "people")
      add(
        "EXISTS(SELECT 1 FROM crm_deal_people dp WHERE dp.user_id=r.user_id AND dp.person_id=r.id AND dp.deal_id=?::uuid)",
        input.dealId,
      );
    if (input.stage && kind === "deals") add("r.stage=?", input.stage);
    if (input.status && kind !== "deals")
      add("COALESCE(f.status,'none')=?", input.status);
    if (input.ids) add("r.id=ANY(?::uuid[])", input.ids);
    const join =
      kind === "people"
        ? "LEFT JOIN followups f ON f.id=r.id"
        : kind === "companies"
          ? "LEFT JOIN LATERAL(SELECT f.due,f.status FROM crm_people p JOIN followups f ON f.id=p.id WHERE p.user_id=r.user_id AND p.company_id=r.id ORDER BY f.rank LIMIT 1) f ON true"
          : "";
    const prefix = `WITH followups AS (SELECT * FROM jsonb_to_recordset($2::jsonb) AS f(id uuid,due text,status text,rank int))`;
    const from = `FROM ${tables[kind]} r ${join} WHERE ${where.join(" AND ")}`;
    const total = Number(
      (await c.query(prefix + ` SELECT count(*) ${from}`, args)).rows[0].count,
    );
    const contact =
      kind === "people"
        ? "r.last_contact_at"
        : kind === "companies"
          ? "(SELECT max(p.last_contact_at) FROM crm_people p WHERE p.user_id=r.user_id AND p.company_id=r.id)"
          : "r.updated_at";
    const sortExpr =
      sort === "name"
        ? "lower(r.name)"
        : sort === "last_contact"
          ? `COALESCE(to_char(${contact} AT TIME ZONE 'UTC','YYYY-MM-DD HH24:MI:SS.US'),'')`
          : "COALESCE(f.due,'9999-12-31')";
    const direction = sort === "last_contact" ? "DESC" : "ASC",
      operator = direction === "DESC" ? "<" : ">";
    let pageWhere = "";
    if (input.cursor) {
      let cursor: unknown;
      try {
        cursor = JSON.parse(Buffer.from(input.cursor, "base64url").toString());
      } catch {
        throw new CrmError("Invalid page cursor.");
      }
      const parsed = z
        .strictObject({
          sort: z.string(),
          value: z.string().max(1000),
          id: z.uuid(),
        })
        .parse(cursor);
      if (parsed.sort !== sort)
        throw new CrmError("Reset the page after changing sort.");
      args.push(parsed.value, parsed.id);
      pageWhere = ` AND (${sortExpr},r.id)${operator}($${args.length - 1}::text,$${args.length}::uuid)`;
    }
    let extra =
      kind === "deals"
        ? ""
        : ",f.due AS next_followup,COALESCE(f.status,'none') AS followup_status";
    if (kind === "people")
      extra +=
        ",(SELECT name FROM crm_companies c WHERE c.user_id=r.user_id AND c.id=r.company_id) AS company_name,(SELECT jsonb_agg(jsonb_build_object('kind',i.kind,'value',i.value)) FROM crm_person_identities i WHERE i.user_id=r.user_id AND i.person_id=r.id) AS identities";
    // A company's domains show under its name.
    if (kind === "companies")
      extra +=
        ",ARRAY(SELECT cd.domain FROM crm_company_domains cd WHERE cd.user_id=r.user_id AND cd.company_id=r.id ORDER BY cd.domain) AS domains";
    if (kind === "companies")
      extra += `,${contact} AS last_contact_at,(SELECT count(*)::int FROM crm_people p WHERE p.user_id=r.user_id AND p.company_id=r.id AND p.archived_at IS NULL) AS people_count,(SELECT COALESCE(jsonb_object_agg(currency,value), '{}'::jsonb) FROM (SELECT d.currency,sum(d.value_cents) FILTER (WHERE d.pricing='fixed') AS value FROM crm_deals d JOIN crm_settings s ON s.user_id=d.user_id WHERE d.user_id=r.user_id AND d.company_id=r.id AND d.archived_at IS NULL AND EXISTS(SELECT 1 FROM jsonb_array_elements(s.stages) AS st(value) WHERE st.value->>'key'=d.stage AND st.value->>'kind'='open') GROUP BY d.currency) totals) AS open_values`;
    // A deal with no company lists whom it is with instead. Its stage reads
    // by its name in Settings, or by its code once Settings no longer has
    // it, before the screen has Settings, and in the export.
    if (kind === "deals")
      extra += `,${dealWho("r")},COALESCE((SELECT st->>'label' FROM crm_settings s,jsonb_array_elements(s.stages) st WHERE s.user_id=r.user_id AND st->>'key'=r.stage LIMIT 1),r.stage) AS stage_label`;
    const rows = (
      await c.query<RecordRow & { sort_value: string }>(
        prefix +
          ` SELECT r.*,${sortExpr} AS sort_value${extra} ${from}${pageWhere} ORDER BY ${sortExpr} ${direction},r.id ${direction} LIMIT 51`,
        args,
      )
    ).rows;
    const items = rows.slice(0, 50),
      last = items.at(-1);
    return {
      items,
      total,
      nextCursor:
        rows.length > 50 && last
          ? Buffer.from(
              JSON.stringify({ sort, value: last.sort_value, id: last.id }),
            ).toString("base64url")
          : null,
    };
  });
}
/**
 * The companies in Motion with the name typed: the same once both are
 * squashed, so "Acme, Inc." is "Acme  Inc". A name with no letter or digit
 * left that way matches only as typed, apart from case and spaces, so it
 * isn't taken for every other such name. The oldest first, and two at most:
 * a second means Motion can't tell which one is meant.
 */
/** The companies Motion has by this name, at most two: the name's letters and
 * digits decide, whatever its case, spacing or punctuation. */
export async function companiesNamed(c: PoolClient, u: string, name: string) {
  const typed = squash("$2::text");
  return (
    await c.query<{ id: string; name: string }>(
      `SELECT id,name FROM crm_companies WHERE user_id=$1 AND archived_at IS NULL AND CASE WHEN ${typed}<>'' THEN ${squash("name")}=${typed} ELSE lower(regexp_replace(btrim(name),'\\s+',' ','g'))=lower(regexp_replace(btrim($2::text),'\\s+',' ','g')) END ORDER BY created_at,id LIMIT 2`,
      [u, name],
    )
  ).rows;
}
/**
 * The company the Company box means: the one picked, while Motion still has
 * it, or the one Motion has by the name typed. A name it doesn't have is
 * added, its name the user's as in Add company, in the caller's transaction,
 * so a save that's refused adds none. Two by that name: the save asks which.
 */
export async function companyFor(
  c: PoolClient,
  u: string,
  choice: z.infer<typeof companyChoice> | null,
): Promise<string | null> {
  if (!choice) return null;
  if ("id" in choice) {
    const found = await c.query(
      "SELECT 1 FROM crm_companies WHERE user_id=$1 AND id=$2 AND archived_at IS NULL",
      [u, choice.id],
    );
    if (!found.rowCount)
      throw new CrmError("That company isn't in Motion anymore.", 404);
    return choice.id;
  }
  const named = await companiesNamed(c, u, choice.name);
  if (named.length > 1)
    throw new CrmError(
      `Motion has more than one company called ${choice.name}. Which one is it? Pick it from the list in Company.`,
      409,
    );
  return (
    named[0] ??
    (
      await c.query<{ id: string }>(
        "INSERT INTO crm_companies(user_id,name,source,locked_fields) VALUES($1,$2,'manual','{name}') RETURNING id",
        [u, choice.name],
      )
    ).rows[0]
  ).id;
}
/**
 * The pricing rules for an edit to a deal, checked against the deal as it stands.
 * It refuses a currency change once the deal has billing, a switch back to one
 * amount while it has any, and a Value on a deal that is already ongoing,
 * because an ongoing deal has none. When a fixed deal turns ongoing, its Value
 * becomes its first rate: this returns that value (null if there is none). For
 * any other edit it returns undefined.
 */
async function dealPricingRules(
  c: PoolClient,
  u: string,
  id: string,
  edit: DealPatch,
): Promise<{ value: number | null } | undefined> {
  if (
    edit.pricing === undefined &&
    edit.currency === undefined &&
    edit.value_cents === undefined
  )
    return undefined;
  const deal = (
    await c.query<{
      pricing: Deal["pricing"];
      value_cents: string | null;
      currency: string;
    }>(
      "SELECT pricing,value_cents,currency FROM crm_deals WHERE user_id=$1 AND id=$2 AND archived_at IS NULL FOR UPDATE",
      [u, id],
    )
  ).rows[0];
  if (!deal) throw new CrmError("Record not found.", 404);
  // Billing totals are worked out in the deal's currency, so it can't change
  // once there are rates, work or invoices to add up in it.
  if (
    edit.currency !== undefined &&
    edit.currency !== deal.currency &&
    (await dealHasBilling(c, u, id))
  )
    throw new CrmError(
      `This deal already has billing in ${deal.currency}. Its currency can't change.`,
      409,
    );
  // One amount shows no billing, and a Wave customer would stop syncing yet
  // stay tied to the deal. So the switch waits until the deal's page has none,
  // which frees its currency too, and says what to clear there, in order.
  // Invoices kept with no customer ticked leave when Connect Wave customers
  // is saved.
  if (edit.pricing === "fixed" && deal.pricing === "ongoing") {
    const billing = await dealBillingKinds(c, u, id);
    const steps = [
      billing.customers
        ? "untick its Wave customers under Invoices"
        : billing.invoices
          ? "open Connect Wave customers under Invoices and save it with none ticked"
          : "",
      billing.work ? "remove its work under To bill" : "",
      billing.rates ? "remove its rates" : "",
    ].filter(Boolean);
    if (steps.length)
      throw new CrmError(
        `This deal's billing shows only while it's ongoing. To switch it to One amount, first ${listed(steps)}, or keep it ongoing.`,
        409,
      );
  }
  if ((edit.pricing ?? deal.pricing) !== "ongoing") return undefined;
  if (deal.pricing === "fixed") {
    // Turning ongoing. A value sent with the switch is the newer one; the form
    // sends none, or clears the Value it hides, so the saved one counts then.
    const saved = deal.value_cents === null ? null : Number(deal.value_cents);
    return { value: edit.value_cents ?? saved };
  }
  if (edit.value_cents != null)
    throw new CrmError(
      "An ongoing deal has no fixed value. Add a rate instead.",
      409,
    );
  return undefined;
}
export async function editRecord(kind: RecordKind, id: string, input: unknown) {
  z.uuid().parse(id);
  const edit = (
    kind === "people"
      ? personPatch.extend(sentCompany)
      : kind === "companies"
        ? companyPatch
        : dealPatch.extend(sentCompany)
  ).parse(input);
  return withCrmTransaction(async (c, u) => {
    // The Company box is the record's company_id. A name typed there is added
    // in this transaction, so an edit that's refused adds no company.
    if ("company" in edit) {
      edit.company_id = await companyFor(c, u, edit.company ?? null);
      delete edit.company;
    }
    const entries = Object.entries(edit);
    if (!entries.length) throw new CrmError("Choose a field to change.");
    const toOngoing =
      kind === "deals"
        ? await dealPricingRules(c, u, id, edit as DealPatch)
        : undefined;
    // A deal with no company is with its people, so it keeps one or the other.
    // Someone deleted doesn't count.
    if (kind === "deals" && "company_id" in edit && edit.company_id === null) {
      const deal = (
        await c.query<{ company_id: string | null; has_people: boolean }>(
          "SELECT company_id,EXISTS(SELECT 1 FROM crm_deal_people dp JOIN crm_people p ON p.user_id=dp.user_id AND p.id=dp.person_id WHERE dp.user_id=d.user_id AND dp.deal_id=d.id AND p.archived_at IS NULL) AS has_people FROM crm_deals d WHERE d.user_id=$1 AND d.id=$2 AND d.archived_at IS NULL FOR UPDATE",
          [u, id],
        )
      ).rows[0];
      if (deal?.company_id && !deal.has_people)
        throw new CrmError(
          "Add someone to this deal before removing its company.",
        );
    }
    // A deal's stage isn't written here: it moves below, as a hand move does.
    const written = entries.filter(([key]) => key !== "stage");
    const reason = "hidden" in edit && edit.hidden ? "'user'" : "NULL";
    // Only a box the edit changes becomes the user's, judged in this UPDATE
    // against the row as it was. One saved as it was stays open, so email
    // signatures, imports and the AI can still fill it in.
    const args: unknown[] = [u, id],
      assign: string[] = [],
      changed: string[] = [];
    for (const [key, value] of written) {
      // Turning ongoing clears the Value itself, whatever came with it.
      if (toOngoing && key === "value_cents") continue;
      args.push(value);
      const type = columnTypes[key] ?? "text";
      const sent = `$${args.length}::${type}`;
      assign.push(`${key}=${sent}`);
      // A box saved blank shows empty, as one with nothing in it does, so
      // sending it back either way changes nothing. Hiding someone Motion
      // keeps hidden for a reason of its own makes the reason the user's.
      const differs =
        type === "text"
          ? `NULLIF(${key},'') IS DISTINCT FROM NULLIF(${sent},'')`
          : `${key} IS DISTINCT FROM ${sent}${key === "hidden" ? ` OR hidden_reason IS DISTINCT FROM ${reason}` : ""}`;
      changed.push(`CASE WHEN ${differs} THEN '${key}' END`);
    }
    // Clearing the Value was the user's doing, so an import must not put one back.
    if (toOngoing) {
      assign.push("value_cents=NULL");
      changed.push("'value_cents'");
    }
    if (kind === "people" && edit.name !== undefined) {
      args.push(normalizeName(edit.name));
      assign.push(`normalized_name=$${args.length}`);
    }
    if (kind === "people" && "hidden" in edit)
      assign.push(`hidden_reason=${reason}`);
    assign.push(
      `locked_fields=ARRAY(SELECT DISTINCT unnest(locked_fields||array_remove(ARRAY[${changed.join(",")}]::text[],NULL)))`,
    );
    const result = await c.query(
      `UPDATE ${tables[kind]} SET ${assign.join(",")},updated_at=now() ${kind === "deals" ? ",revision=revision+1" : ""} WHERE user_id=$1 AND id=$2 AND archived_at IS NULL RETURNING *`,
      args,
    );
    if (!result.rowCount) throw new CrmError("Record not found.", 404);
    // Shown in the CRM by hand, so a pitch of theirs is kept.
    if (kind === "people" && "hidden" in edit && edit.hidden === false)
      await keepPitches(c, u, { personIds: [id] });
    if (toOngoing?.value != null)
      await insertRate(c, u, id, {
        name: "Rate",
        amount_cents: toOngoing.value,
        unit: "flat",
      });
    // The stage moves as a hand move moves it: Stage history says you moved
    // it, and the AI leaves it alone for 7 days (D16). The stage it's in
    // already is no move, even one Settings no longer has, so an edit can
    // always send it back. It's never locked: the AI's guard is the move.
    const row =
      "stage" in edit &&
      edit.stage !== undefined &&
      edit.stage !== result.rows[0].stage
        ? (await moveStageInTransaction(c, u, id, edit.stage, null)).deal
        : result.rows[0];
    // An answer the AI worked out before this edit is not applied. The last
    // finished one stays, so Today keeps the card where it is.
    await c.query(
      `UPDATE crm_conversations x SET revision=revision+1 WHERE user_id=$1 AND ${kind === "deals" ? "deal_id=$2" : kind === "people" ? "EXISTS(SELECT 1 FROM crm_conversation_people cp WHERE cp.user_id=x.user_id AND cp.conversation_id=x.id AND cp.person_id=$2)" : "EXISTS(SELECT 1 FROM crm_conversation_people cp JOIN crm_people p ON p.user_id=cp.user_id AND p.id=cp.person_id WHERE cp.user_id=x.user_id AND cp.conversation_id=x.id AND p.company_id=$2)"}`,
      [u, id],
    );
    if (kind === "companies" && "website" in edit && edit.website) {
      const domain = registrableDomain(new URL(edit.website).hostname);
      if (domain) await claimDomain(c, u, domain, id);
    }
    return row;
  });
}
/** Each kind of identity as the user reads it: its name, and what to say when
 *  what they typed isn't one. */
const identityWords = {
  email: {
    name: "email address",
    invalid: "That email address doesn't look right. Check it and try again.",
  },
  linkedin: {
    name: "LinkedIn profile",
    invalid:
      "That isn't a LinkedIn profile link. Copy it from their profile; it looks like linkedin.com/in/their-name.",
  },
  phone: {
    name: "phone number",
    invalid:
      "That phone number doesn't look right. Check it has the area code.",
  },
};
/** The identity as it's saved, or a plain error saying what's wrong with it. */
function checkedIdentity(identity: Identity): Identity {
  const normalized = normalizeIdentity({
    kind: identity.kind,
    value: identity.value.trim(),
  });
  if (!normalized) throw new CrmError(identityWords[identity.kind].invalid);
  return normalized;
}
/** Refuses an identity that is on someone else's record, and says whose. */
async function refuseOthers(
  c: PoolClient,
  u: string,
  personId: string,
  identity: Identity,
) {
  const owner = (
    await c.query<{ id: string; name: string; archived: boolean }>(
      "SELECT p.id,p.name,p.archived_at IS NOT NULL AS archived FROM crm_person_identities i JOIN crm_people p ON p.user_id=i.user_id AND p.id=i.person_id WHERE i.user_id=$1 AND i.kind=$2 AND i.value=$3",
      [u, identity.kind, identity.value],
    )
  ).rows[0];
  if (owner && owner.id !== personId)
    throw new CrmError(
      `That ${identityWords[identity.kind].name} is already on ${owner.name}'s${owner.archived ? " archived" : ""} record.`,
      409,
    );
}
/** Someone else with the name typed, as "Is this someone else?" names them:
 *  with their company and an address, to tell them apart. */
export async function namesake(
  c: PoolClient,
  u: string,
  person: CrmPerson,
): Promise<Namesake> {
  const more = (
    await c.query<{ company_name: string | null; email: string | null }>(
      "SELECT (SELECT name FROM crm_companies WHERE user_id=$1 AND id=$3) AS company_name,(SELECT value FROM crm_person_identities WHERE user_id=$1 AND person_id=$2 AND kind='email' ORDER BY is_primary DESC,value LIMIT 1) AS email",
      [u, person.id, person.company_id],
    )
  ).rows[0];
  const { id, name, hidden } = person;
  return { id, name, hidden, ...more };
}
/** Why Add person can't add someone, and what to do instead. `typed` is what
 *  was typed, in the order of `identities`, which are as Motion saves them. */
async function cantAdd(
  c: PoolClient,
  u: string,
  result: PersonResolution,
  identities: Identity[],
  typed: Identity[],
) {
  const shown = (email = "") =>
    typed[identities.findIndex((i) => i.value === email)]?.value.trim() ??
    email;
  if (result.status === "excluded" && result.reason === "internal")
    return `${shown(result.email)} is an Amaru address, and Motion keeps Amaru people out of the CRM. To add them, use an email that isn't @goamaru.com.`;
  if (result.status === "excluded" && result.email)
    return `Motion doesn't track ${shown(result.email)}: ${result.domain ?? "it"}${result.domain ? " is" : "'s"} on your Never track list in Settings. Remove it there or use another email, then Save.`;
  // Whose records have what was typed, by kind, as refuseOthers says it.
  const owners = (
    await c.query<{
      kind: Identity["kind"];
      id: string;
      name: string;
      archived: boolean;
    }>(
      "SELECT i.kind,p.id,p.name,p.archived_at IS NOT NULL AS archived FROM crm_person_identities i JOIN crm_people p ON p.user_id=i.user_id AND p.id=i.person_id JOIN jsonb_to_recordset($2::jsonb) AS t(kind text,value text) ON t.kind=i.kind AND t.value=i.value WHERE i.user_id=$1 ORDER BY i.kind,p.name",
      [u, JSON.stringify(identities)],
    )
  ).rows;
  const on = owners
    .map(
      (o, n) =>
        `${n ? "that" : "That"} ${identityWords[o.kind].name} is on ${o.name}'s${o.archived ? " deleted" : ""} record`,
    )
    .join(" and ");
  if (result.status === "excluded" && result.reason === "never_track") {
    const name = result.people?.[0]?.name ?? "them";
    // Nothing typed is on them when they were the answer "Same person".
    return on
      ? `${on}, and Motion doesn't track ${name} (see Never track in Settings).`
      : `Motion doesn't track ${name} (see Never track in Settings), so nothing was added.`;
  }
  if (new Set(owners.map((o) => o.id)).size > 1)
    return `${on}, so Motion can't tell who this is. Keep only what's this person's, then Save.`;
  return "Motion couldn't add this person. Check Today → Needs a look, then Save again.";
}
export async function createRecord(kind: RecordKind, input: unknown) {
  if (kind === "people") {
    const { company, ...value } = personCreate
      .extend(sentCompany)
      .parse(input);
    // A mistyped identity gets a plain error before anything is written.
    const identities = value.identities.map(checkedIdentity);
    return withCrmTransaction(async (c, u) => {
      const chosen =
        value.same_name === undefined ||
        value.same_name === "ask" ||
        value.same_name === "new"
          ? value.same_name
          : (
              await c.query<CrmPerson>(
                "SELECT * FROM crm_people WHERE user_id=$1 AND id=$2 AND archived_at IS NULL",
                [u, value.same_name],
              )
            ).rows[0];
      // Add to CRM, on a contact card, has no Save.
      if (!chosen && value.same_name)
        throw new CrmError(
          `That person isn't in your CRM anymore. Press ${value.says_why ? "Add to CRM" : "Save"} to check again.`,
          409,
        );
      // The company picked, or typed in Company, which is added only once
      // they are: their work domain goes to it.
      let picked: Promise<string | null> | undefined;
      const pick = () =>
        (picked ??=
          company === undefined
            ? Promise.resolve(value.company_id ?? null)
            : companyFor(c, u, company));
      const result = await resolvePersonInTransaction(
        c,
        u,
        {
          name: value.name,
          title: value.title?.trim() || undefined,
          identities,
          source: "manual",
        },
        { leaveExisting: true, sameName: chosen, company: pick },
      );
      if (result.status === "created") {
        // Only the boxes filled in are the user's. The empty ones stay open,
        // so email signatures, imports and the AI can fill them in later.
        const filled = Object.entries({
          company_id: await pick(),
          notes: value.notes,
          relationship: value.relationship,
          category: value.category,
          priority: value.priority,
        }).filter(([, v]) => !!v?.trim());
        if (!filled.length) return { ...result.person, matched: false };
        const args: unknown[] = [u, result.person.id];
        args.push(...filled.map(([, v]) => v), filled.map(([k]) => k));
        const person = (
          await c.query<CrmPerson>(
            `UPDATE crm_people SET ${filled.map(([k], n) => `${k}=$${n + 3}`).join(",")},locked_fields=ARRAY(SELECT DISTINCT unnest(locked_fields||$${args.length}::text[])) WHERE user_id=$1 AND id=$2 RETURNING *`,
            args,
          )
        ).rows[0];
        return { ...person, matched: false };
      }
      if (result.status === "matched") {
        // Already in the CRM: their record stays as it is, and the form opens
        // it instead. Someone Motion kept hidden (from an email, say) shows in
        // People now, so the person just added can be found there. "Same
        // person" put what was typed on them, so their record changed too.
        const linked =
          typeof chosen === "object" &&
          chosen.id === result.person.id &&
          identities.length > 0;
        if (!result.person.hidden && !linked)
          return { ...result.person, matched: true };
        // Shown as Show in CRM shows someone: Hidden becomes the user's box
        // when this changes it, so they are someone he has touched and the
        // AI can't hide them again.
        const shown = (
          await c.query<CrmPerson>(
            "UPDATE crm_people SET hidden=false,hidden_reason=NULL,locked_fields=CASE WHEN hidden OR hidden_reason IS NOT NULL THEN ARRAY(SELECT DISTINCT unnest(locked_fields||'{hidden}'::text[])) ELSE locked_fields END,updated_at=now() WHERE user_id=$1 AND id=$2 RETURNING *",
            [u, result.person.id],
          )
        ).rows[0];
        // Added by hand, so a pitch of theirs is kept.
        await keepPitches(c, u, { personIds: [result.person.id] });
        return {
          ...shown,
          matched: true,
          ...(result.person.hidden ? { was_hidden: true } : {}),
        };
      }
      if (result.status === "same_name")
        return {
          status: result.status,
          person: await namesake(c, u, result.person),
        };
      // Someone deleted has what was typed. As for anyone already in the CRM,
      // their record opens as it is, and it offers Bring back.
      const [deleted] =
        result.status === "excluded" &&
        result.reason === "conflict" &&
        result.people?.length === 1
          ? result.people
          : [];
      if (value.same_name && deleted?.archived_at)
        return { ...deleted, matched: true };
      // The form says why, keeps what was typed, and nothing is added. Add
      // to CRM says it itself.
      if (value.same_name && !value.says_why)
        throw new CrmError(
          await cantAdd(c, u, result, identities, value.identities),
          409,
        );
      return result;
    });
  }
  if (kind === "deals") {
    // Who a new deal is with goes in crm_deal_people, not on the deal's row.
    const { company_id, company, person_ids, ...fields } = dealCreate
      .extend(sentCompany)
      .parse(input);
    return withCrmTransaction(async (c, u) => {
      // A company typed in Company is added with the deal, or not at all.
      const row = await insertDeal(c, u, fields, {
        companyId:
          company === undefined
            ? (company_id ?? null)
            : await companyFor(c, u, company),
      });
      // Only this owner's people who are still in Motion count.
      const added = (
        await c.query<{ id: string }>(
          "SELECT id FROM crm_people WHERE user_id=$1 AND id=ANY($2::uuid[]) AND archived_at IS NULL",
          [u, person_ids ?? []],
        )
      ).rows.map((r) => r.id);
      if (!row.company_id && !added.length)
        throw new CrmError("A deal needs a company or a person.");
      // Put on it by hand, as Link person puts them.
      const deal = added.length ? await putOnDeal(c, u, row.id, added) : row;
      // A new deal starts with the older email its people are on, never its
      // company's (D39).
      await linkEarlierThreads(c, u, row.id, added);
      return deal;
    });
  }
  const { same_name, ...value } = companyCreate.parse(input);
  return withCrmTransaction(async (c, u) => {
    // Asked first, Add company adds nothing when Motion has a company by the
    // name typed, and answers with that one.
    if (same_name === "ask") {
      const [named] = await companiesNamed(c, u, value.name);
      if (named) return { status: "same_name" as const, company: named };
    }
    const entries = Object.entries(value);
    const columns = entries.map(([k]) => k);
    // As on Add person, only the boxes filled in are the user's. Read public
    // website and imports can still fill in the empty ones.
    const filled = entries.filter(([, v]) => !!v?.trim()).map(([k]) => k);
    const row = (
      await c.query(
        `INSERT INTO ${tables[kind]}(user_id,${columns.join(",")},source,locked_fields) VALUES($1,${columns.map((_, i) => `$${i + 2}`).join(",")},'manual',$${columns.length + 2}::text[]) RETURNING *`,
        [u, ...entries.map(([, v]) => v), filled],
      )
    ).rows[0];
    if (value.website) {
      const domain = registrableDomain(new URL(value.website).hostname);
      if (domain) await claimDomain(c, u, domain, row.id);
    }
    return row;
  });
}
export async function addIdentity(personId: string, input: unknown) {
  z.uuid().parse(personId);
  const value = z
    .strictObject({
      kind: z.enum(["email", "linkedin", "phone"]),
      value: z.string().max(2048),
    })
    .parse(input);
  const normalized = checkedIdentity(value);
  return withCrmTransaction(async (c, u) => {
    const person = await c.query(
      "SELECT id FROM crm_people WHERE user_id=$1 AND id=$2 AND archived_at IS NULL FOR UPDATE",
      [u, personId],
    );
    if (!person.rowCount) throw new CrmError("Person not found.", 404);
    await refuseOthers(c, u, personId, normalized);
    const inserted = await c.query(
      "INSERT INTO crm_person_identities(user_id,person_id,kind,value,source) VALUES($1,$2,$3,$4,'manual') ON CONFLICT DO NOTHING",
      [u, personId, normalized.kind, normalized.value],
    );
    if (inserted.rowCount) {
      await c.query(
        "UPDATE crm_people SET updated_at=now() WHERE user_id=$1 AND id=$2",
        [u, personId],
      );
      // As for an edit: an answer in the works is not applied; the last stays.
      await c.query(
        "UPDATE crm_conversations x SET revision=revision+1 WHERE user_id=$1 AND EXISTS(SELECT 1 FROM crm_conversation_people cp WHERE cp.user_id=x.user_id AND cp.conversation_id=x.id AND cp.person_id=$2)",
        [u, personId],
      );
    }
    return { ok: true };
  });
}
/**
 * Swaps one of a person's LinkedIn profiles or phone numbers for the one the
 * user typed. `from` is the saved one, or null to add; a blank `to` removes it.
 * Emails can't change here: sync files mail by address, so taking one off
 * would send their next email to a new record. The kind is locked afterwards,
 * so the AI reading email signatures doesn't put back what the user changed.
 */
export async function changeIdentity(personId: string, input: unknown) {
  z.uuid().parse(personId);
  const change = z
    .strictObject({
      kind: z.enum(["linkedin", "phone"]),
      from: z.string().max(2048).nullable(),
      to: z.string().max(2048).nullable(),
    })
    .parse(input);
  const to = change.to?.trim()
    ? checkedIdentity({ kind: change.kind, value: change.to })
    : null;
  return withCrmTransaction(async (c, u) => {
    const person = await c.query(
      "SELECT id FROM crm_people WHERE user_id=$1 AND id=$2 AND archived_at IS NULL FOR UPDATE",
      [u, personId],
    );
    if (!person.rowCount) throw new CrmError("Person not found.", 404);
    // The one they have, saved again (after an error, say): nothing changes.
    if (change.from === (to?.value ?? null)) return { value: change.from };
    if (to) await refuseOthers(c, u, personId, to);
    if (change.from !== null)
      await c.query(
        "DELETE FROM crm_person_identities WHERE user_id=$1 AND person_id=$2 AND kind=$3 AND value=$4",
        [u, personId, change.kind, change.from],
      );
    if (to)
      await c.query(
        "INSERT INTO crm_person_identities(user_id,person_id,kind,value,source) VALUES($1,$2,$3,$4,'manual') ON CONFLICT DO NOTHING",
        [u, personId, to.kind, to.value],
      );
    await c.query(
      "UPDATE crm_people SET locked_fields=ARRAY(SELECT DISTINCT unnest(locked_fields||$3::text[])),updated_at=now() WHERE user_id=$1 AND id=$2",
      [u, personId, [change.kind]],
    );
    // As for an edit: an answer in the works is not applied; the last stays.
    await c.query(
      "UPDATE crm_conversations x SET revision=revision+1 WHERE user_id=$1 AND EXISTS(SELECT 1 FROM crm_conversation_people cp WHERE cp.user_id=x.user_id AND cp.conversation_id=x.id AND cp.person_id=$2)",
      [u, personId],
    );
    return { value: to?.value ?? null };
  });
}
const recordIds = z.strictObject({ ids: z.array(z.uuid()).min(1).max(100) });
/** What keeps a company from being deleted: what its page lists. Someone
 * Motion keeps hidden comes off the company instead. */
const companyHas = {
  people:
    "SELECT 1 FROM crm_people p WHERE p.user_id=r.user_id AND p.company_id=r.id AND p.archived_at IS NULL AND NOT p.hidden",
  deals:
    "SELECT 1 FROM crm_deals d WHERE d.user_id=r.user_id AND d.company_id=r.id AND d.archived_at IS NULL",
};
/** A company Delete left alone, and what it still has. */
export type KeptCompany = {
  id: string;
  name: string;
  people: number;
  deals: number;
};
/**
 * Delete as you see it: the records leave every list, picker and Today card.
 * Nothing is erased (they're archived), so restoreRecords is the Undo. A
 * company that still has people or deals stays, and comes back in `kept`.
 * Deleting the last people on a deal with no company is refused (D30).
 */
export async function deleteRecords(kind: RecordKind, input: unknown) {
  const { ids } = recordIds.parse(input);
  return withCrmTransaction(async (c, u) => {
    // A deal with no company is with its people, so it keeps one of them:
    // the first deal these would leave with nobody, and who they are.
    const [alone] =
      kind === "people"
        ? (
            await c.query<{ name: string; people: string[] }>(
              "SELECT d.name,array_agg(p.name ORDER BY lower(p.name),p.id) AS people FROM crm_deals d JOIN crm_deal_people dp ON dp.user_id=d.user_id AND dp.deal_id=d.id JOIN crm_people p ON p.user_id=dp.user_id AND p.id=dp.person_id AND p.archived_at IS NULL WHERE d.user_id=$1 AND d.company_id IS NULL AND d.archived_at IS NULL AND d.id IN (SELECT deal_id FROM crm_deal_people WHERE user_id=$1 AND person_id=ANY($2::uuid[])) GROUP BY d.id,d.name HAVING bool_and(p.id=ANY($2::uuid[])) ORDER BY lower(d.name),d.id LIMIT 1",
              [u, ids],
            )
          ).rows
        : [];
    if (alone)
      throw new CrmError(
        `Add a company or someone else to ${alone.name} before deleting ${listed(alone.people)}.`,
      );
    const deleted = (
      await c.query<{ id: string; name: string }>(
        `UPDATE ${tables[kind]} r SET archived_at=now() WHERE user_id=$1 AND id=ANY($2::uuid[]) AND archived_at IS NULL${kind === "companies" ? ` AND NOT EXISTS(${companyHas.people}) AND NOT EXISTS(${companyHas.deals})` : ""} RETURNING id,name`,
        [u, ids],
      )
    ).rows;
    const kept =
      kind === "companies"
        ? (
            await c.query<KeptCompany>(
              `SELECT id,name,(SELECT count(*)::int FROM (${companyHas.people}) x) AS people,(SELECT count(*)::int FROM (${companyHas.deals}) x) AS deals FROM crm_companies r WHERE user_id=$1 AND id=ANY($2::uuid[]) AND archived_at IS NULL ORDER BY lower(name),id`,
              [u, ids],
            )
          ).rows
        : [];
    if (kind === "companies" && deleted.length)
      await c.query(
        "UPDATE crm_people SET company_id=NULL WHERE user_id=$1 AND company_id=ANY($2::uuid[])",
        [u, deleted.map((d) => d.id)],
      );
    // A deleted deal can't be opened to untick its Wave customers, so it lets
    // them go and another deal can connect them. Its invoices stay on it until
    // that deal's next refresh moves them across.
    if (kind === "deals" && deleted.length)
      await c.query(
        "DELETE FROM crm_deal_wave_customers WHERE user_id=$1 AND deal_id=ANY($2::uuid[])",
        [u, deleted.map((d) => d.id)],
      );
    return { deleted, kept };
  });
}
/** Undo for Delete. Someone merged into another stays merged, and the Wave
 * customers a deal let go aren't connected again. */
export async function restoreRecords(kind: RecordKind, input: unknown) {
  const { ids } = recordIds.parse(input);
  return withCrmTransaction(async (c, u) => ({
    restored: (
      await c.query<{ id: string; name: string }>(
        `UPDATE ${tables[kind]} SET archived_at=NULL WHERE user_id=$1 AND id=ANY($2::uuid[]) AND archived_at IS NOT NULL${kind === "people" ? " AND merged_into IS NULL" : ""} RETURNING id,name`,
        [u, ids],
      )
    ).rows,
  }));
}
