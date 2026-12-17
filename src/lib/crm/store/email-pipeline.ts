import { z } from "zod";
import type { PoolClient } from "pg";
import { gmailRetryAfter } from "@/lib/gmail-quota";
import {
  addresses,
  filterMessage,
  isMachineAddress,
  isToolkitEmail,
} from "../filters";
import { normalizeEmail, registrableDomain, workDomain } from "../identity";
import type { SourceMessage } from "../sync/contracts";
import { crmGmailThread } from "../sync/google";
import {
  COLLECTS_EMAIL,
  linkEarlierThreads,
  peopleOn,
  putOnDeal,
} from "./deals";
import { FOR_GOOD_SQL } from "../followups";
import { ingestThreadMessages, keepDeleted } from "./ingest";
import { insertDeal } from "./new-deal";
import {
  claimDomain,
  resolvePersonInTransaction,
  type CrmPerson,
  type PersonEvidence,
  type PersonResolution,
} from "./people";
import {
  companyChoice,
  companyFor,
  namesake,
  pipelineNewDeal,
} from "./records";
import { settings } from "./settings";
import { withCrmRead, withCrmTransaction } from "./transaction";
import {
  CrmError,
  type Deal,
  type EmailPipelinePreview,
  type EmailPipelineResult,
  type EmailPipelineSameName,
  type PipelineDeal,
  type Stage,
} from "../types";
import { errorForLog } from "@/lib/log-error";

/** A deal `d` as the form names it, given its owner's settings `s`: its
 * columns, its company's name, and whether new email joins it on its own. */
const NAMED_DEAL = `d.*,(SELECT name FROM crm_companies c WHERE c.user_id=d.user_id AND c.id=d.company_id) AS company_name,${COLLECTS_EMAIL} AS collects`;
type NamedDeal = Deal & { collects: boolean };
/** A deal `d` that isn't lost, given its owner's settings `s`. A stage that
 * isn't in them anymore isn't lost either. */
const NOT_LOST =
  "NOT EXISTS(SELECT 1 FROM jsonb_array_elements(s.stages) st WHERE st->>'key'=d.stage AND st->>'kind'='lost')";
function named(deal: NamedDeal, stages: Stage[]): PipelineDeal {
  return {
    id: deal.id,
    name: deal.name,
    stage: deal.stage,
    stage_label: stages.find((s) => s.key === deal.stage)?.label ?? deal.stage,
    company_name: deal.company_name ?? null,
    collects: deal.collects,
  };
}
type Found = { id: string; name: string } | null;
async function liveCompany(c: PoolClient, u: string, id: string): Promise<Found> {
  return (
    (
      await c.query<{ id: string; name: string }>(
        "SELECT id,name FROM crm_companies WHERE user_id=$1 AND id=$2 AND archived_at IS NULL",
        [u, id],
      )
    ).rows[0] ?? null
  );
}

const previewInput = z.strictObject({
  thread: z.string().min(1).max(200),
  emails: z.array(z.string().max(320)).max(20),
  company: z.uuid().nullable().optional(),
});
/**
 * What the Add to pipeline form needs for one email: the deal it is on, who
 * its people are in Motion and which deals each is kept off (D31), a company
 * guess with that company's deals, every deal those people are on, whatever
 * its company, and whether the sender is on each, and every stage, as a new
 * deal can start in any (D34). Lost deals aren't offered. Won and parked
 * ones are, as a hand can put an email on any deal, but those that still
 * collect email come first. `emails` lists the sender first.
 */
export async function emailPipelinePreview(input: {
  thread: string;
  emails: string[];
  company?: string | null;
}): Promise<EmailPipelinePreview> {
  const value = previewInput.parse(input);
  // First use creates the default stages; everything after is a read.
  const { stages } = await settings();
  return withCrmRead(async (c, u) => {
    // A hidden email isn't on its deal's page, so it reads as on none.
    const onDeal = (
      await c.query<NamedDeal>(
        `SELECT ${NAMED_DEAL} FROM crm_conversations x JOIN crm_deals d ON d.user_id=x.user_id AND d.id=x.deal_id JOIN crm_settings s ON s.user_id=d.user_id WHERE x.user_id=$1 AND x.channel='email' AND x.external_id=$2 AND x.archived_at IS NULL AND NOT x.hidden AND d.archived_at IS NULL`,
        [u, value.thread],
      )
    ).rows[0];
    // How many people Motion keeps for the thread, as its group rule counts
    // them (D39): they join the deal with the email, so the card goes by
    // this where Motion has the thread. A deleted one gets null: filing
    // skips it.
    const peopleCount =
      (
        await c.query<{ n: number }>(
          `SELECT ${peopleOn("conversation", "x.user_id", "x.id")}::int AS n FROM crm_conversations x WHERE x.user_id=$1 AND x.channel='email' AND x.external_id=$2 AND x.archived_at IS NULL`,
          [u, value.thread],
        )
      ).rows[0]?.n ?? null;
    const asked = value.emails.map((email) => ({
      email: email.trim(),
      normalized: normalizeEmail(email),
    }));
    const known = (
      await c.query<{
        value: string;
        id: string;
        name: string;
        company_id: string | null;
        deleted: boolean;
        kept_off: string[];
      }>(
        "SELECT i.value,p.id,p.name,p.company_id,p.archived_at IS NOT NULL AS deleted,ARRAY(SELECT r.deal_id::text FROM crm_deal_removed_people r WHERE r.user_id=p.user_id AND r.person_id=p.id ORDER BY r.deal_id) AS kept_off FROM crm_person_identities i JOIN crm_people p ON p.user_id=i.user_id AND p.id=i.person_id WHERE i.user_id=$1 AND i.kind='email' AND i.value=ANY($2::text[])",
        [u, asked.flatMap((a) => (a.normalized ? [a.normalized] : []))],
      )
    ).rows;
    // An address nobody in Motion has, which Motion is asking about: the
    // deals the form kept it off meanwhile, as whoever has it will be.
    const unknown = asked.flatMap((a) =>
      a.normalized && !known.some((k) => k.value === a.normalized)
        ? [a.normalized]
        : [],
    );
    const asking = unknown.length
      ? (
          await c.query<{ value: string; kept_off: string[] }>(
            "SELECT t.value,ARRAY(SELECT DISTINCT k.deal_id FROM crm_review_items r CROSS JOIN LATERAL jsonb_array_elements_text(r.payload->'kept_off_deal_ids') k(deal_id) WHERE r.user_id=$1 AND r.kind='identity_match' AND r.status IN ('open','dismissed') AND r.payload->'identities' @> jsonb_build_array(jsonb_build_object('kind','email','value',t.value)) ORDER BY k.deal_id) AS kept_off FROM unnest($2::text[]) t(value)",
            [u, unknown],
          )
        ).rows
      : [];
    // Someone deleted isn't in Motion: they only show as deleted, for the
    // form to offer to bring them back.
    const people = asked.map((a) =>
      known.find((k) => k.value === a.normalized && !k.deleted),
    );
    const deleted = asked.map((a) =>
      known.find((k) => k.value === a.normalized && k.deleted),
    );
    const domain = value.emails[0] ? workDomain(value.emails[0]) : null;
    let company: Found = null;
    if (value.company) company = await liveCompany(c, u, value.company);
    else {
      for (const person of people)
        if (!company && person?.company_id)
          company = await liveCompany(c, u, person.company_id);
      if (!company && domain)
        company =
          (
            await c.query<{ id: string; name: string }>(
              "SELECT c.id,c.name FROM crm_company_domains d JOIN crm_companies c ON c.user_id=d.user_id AND c.id=d.company_id WHERE d.user_id=$1 AND d.domain=$2 AND c.archived_at IS NULL",
              [u, domain],
            )
          ).rows[0] ?? null;
    }
    const openDeals = company
      ? (
          await c.query<NamedDeal>(
            `SELECT ${NAMED_DEAL} FROM crm_deals d JOIN crm_settings s ON s.user_id=d.user_id WHERE d.user_id=$1 AND d.company_id=$2 AND d.archived_at IS NULL AND ${NOT_LOST} ORDER BY collects DESC,d.updated_at DESC,d.id`,
            [u, company.id],
          )
        ).rows
      : [];
    // The deals they are on, with any company or none: the sync may have
    // filed them under another company than the deal's. Each says whether
    // the sender is on it, or only someone copied in.
    const knownIds = people.flatMap((person) => (person ? [person.id] : []));
    const personDeals = knownIds.length
      ? (
          await c.query<NamedDeal & { sender_on: boolean }>(
            `SELECT ${NAMED_DEAL},EXISTS(SELECT 1 FROM crm_deal_people sp WHERE sp.user_id=d.user_id AND sp.deal_id=d.id AND sp.person_id=$3::uuid) AS sender_on FROM crm_deals d JOIN crm_settings s ON s.user_id=d.user_id WHERE d.user_id=$1 AND d.archived_at IS NULL AND ${NOT_LOST} AND EXISTS(SELECT 1 FROM crm_deal_people dp WHERE dp.user_id=d.user_id AND dp.deal_id=d.id AND dp.person_id=ANY($2::uuid[])) ORDER BY collects DESC,d.updated_at DESC,d.id`,
            [u, knownIds, people[0]?.id ?? null],
          )
        ).rows
      : [];
    return {
      deal: onDeal ? named(onDeal, stages) : null,
      people: asked.map((a, i) => {
        const gone = deleted[i];
        const keptOff =
          people[i]?.kept_off ??
          asking.find((q) => q.value === a.normalized)?.kept_off ??
          [];
        return {
          email: a.email,
          person_id: people[i]?.id ?? null,
          name: people[i]?.name ?? null,
          ...(gone ? { deleted: { id: gone.id, name: gone.name } } : {}),
          ...(keptOff.length ? { kept_off: keptOff } : {}),
        };
      }),
      company,
      domain,
      people_count: peopleCount,
      open_deals: openDeals.map((d) => named(d, stages)),
      person_deals: personDeals.map((d) => ({
        ...named(d, stages),
        sender_on: d.sender_on,
      })),
      stages: stages.map((s) => ({ key: s.key, label: s.label, kind: s.kind })),
    };
  });
}

const saveInput = z.strictObject({
  action_key: z.uuid(),
  thread_id: z.string().min(1).max(200),
  /** "ask": the card asks "Is this someone else?" itself, beside anyone
   * new with the name of someone in Motion, as Add person asks. A card from
   * before it could sends none, and takes any answer for a save, so Needs a
   * look asks instead and the save is refused, as before. */
  same_name: z.literal("ask").optional(),
  /** The sender first. `same_name` answers the card's "Is this someone
   * else?" about them: "new", or the id of the person in Motion they are. */
  people: z
    .array(
      z.strictObject({
        email: z.string().trim().min(1).max(320),
        name: z.string().max(300),
        same_name: z.union([z.literal("new"), z.uuid()]).optional(),
      }),
    )
    .min(1)
    .max(20),
  /** Everyone else on the email, left unticked, as the email names them:
   * kept off the deal. A form from before ticks meant that sends none. */
  unticked: z
    .array(
      z.strictObject({
        email: z.string().trim().min(1).max(320),
        name: z.string().max(300),
      }),
    )
    .max(20)
    .optional(),
  /** Null: the deal is with the people, not a company. */
  company: companyChoice.nullable(),
  /** A deal Motion has, or a new one with Add deal's boxes. */
  deal: z.union([z.strictObject({ id: z.uuid() }), pipelineNewDeal]),
});
type SaveInput = z.infer<typeof saveInput>;

/** A person Motion can't tell apart from someone it has. The save is undone,
 * which takes the question with it, so it is asked again on its own. */
class NeedsReview extends Error {
  constructor(
    readonly evidence: PersonEvidence,
    readonly who: string,
  ) {
    super("A person needs review.");
  }
}
/** People ticked and new to Motion with the name of someone in it. The save
 * is undone, and the card asks about each of them. */
class SameName extends Error {
  constructor(readonly people: EmailPipelineSameName["people"]) {
    super("Someone has the name of someone in Motion.");
  }
}

type LeftOut = NonNullable<EmailPipelineResult["left_out"]>[number];
/** Why resolvePersonInTransaction left out an address ticked in the form,
 * with the Never track entry that is this address or its domain. Someone
 * hidden as never tracked for another of their addresses has none. */
function excludedAs(
  email: string,
  result: Extract<PersonResolution, { status: "excluded" }>,
): LeftOut {
  if (result.reason === "never_track") {
    const entry = result.domain ?? result.email;
    return entry
      ? { email, reason: "never_track", entry }
      : { email, reason: "never_track" };
  }
  return {
    email,
    reason:
      result.reason === "internal" || result.reason === "dismissed"
        ? result.reason
        : "other",
  };
}
/**
 * Every Never track entry that keeps the address `email` out: the address
 * itself, its domain, and any that keep the person who has it hidden, for
 * another address of theirs (as Settings frees them once none is left).
 * This address first, then its domain, then the rest.
 */
async function neverTrackEntries(c: PoolClient, u: string, email: string) {
  const domain = registrableDomain(email.split("@")[1] ?? "");
  return (
    await c.query<{ value: string }>(
      "SELECT n.value FROM crm_never_track n WHERE n.user_id=$1 AND ((n.kind='email' AND n.value=$2) OR (n.kind='domain' AND n.value=$3) OR EXISTS(SELECT 1 FROM crm_person_identities mine JOIN crm_people p ON p.user_id=mine.user_id AND p.id=mine.person_id AND p.hidden_reason='never_track' AND p.archived_at IS NULL JOIN crm_person_identities i ON i.user_id=p.user_id AND i.person_id=p.id AND i.kind='email' WHERE mine.user_id=n.user_id AND mine.kind='email' AND mine.value=$2 AND (n.kind='email' AND n.value=i.value OR n.kind='domain' AND (i.value LIKE '%@'||n.value OR i.value LIKE '%.'||n.value)))) ORDER BY n.value<>$2,n.value IS DISTINCT FROM $3,n.value",
      [u, email, domain],
    )
  ).rows.map((n) => n.value);
}
/** "a", "a and b", "a, b and c". */
const listed = (items: string[]) =>
  items.length > 1
    ? `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`
    : items[0];
/** What the form says when everyone ticked is left out: the first of them,
 * as typed, why, and what to do about it. `never` holds the Never track
 * entries that keep them out, all of them, so one trip to Settings does. */
function nobodyLeft({ email, reason }: LeftOut, never: string[]) {
  if (reason === "never_track") {
    if (!never.length)
      // Hidden as never tracked, though no entry on the list says so now.
      return `Motion doesn't track ${email}: another address of theirs, or its domain, is on your Never track list in Settings. Remove it there, then add this email again.`;
    const one = never.length === 1;
    return `Motion doesn't track ${email}: ${one && never[0] === normalizeEmail(email) ? "it's" : `${listed(never)} ${one ? "is" : "are"}`} on your Never track list in Settings. Remove ${one ? "it" : "them"} there, then add this email again.`;
  }
  if (reason === "internal")
    return `${email} is an Amaru address, and Motion keeps Amaru people out of the CRM.`;
  // An Ignore answers that question for good. Add person asks it again there
  // and then, or opens the deleted person who has the address to bring back.
  if (reason === "dismissed")
    return `Motion asked who ${email} is in Today → Needs a look, and that was set to Ignore. Add them with People → Add person, then add this email again.`;
  if (reason === "yours") return `${email} is your own address.`;
  if (reason === "invalid")
    return `${email} isn't an email address Motion can use.`;
  return `Motion doesn't track ${email}.`;
}
/**
 * Why the sync leaves out a thread Motion read and kept nothing of: the first
 * reason filterMessage gives one of its messages, or null when it gives none.
 * It hands filterMessage what ingestThreadMessages does: keep the two in step.
 */
async function notKept(
  c: PoolClient,
  u: string,
  messages: SourceMessage[],
  own: string[],
) {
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
  for (const m of messages) {
    const reason = filterMessage(
      m.headers,
      m.labels,
      hasSent,
      never,
      own,
      toolkit,
    );
    if (reason) return reason;
  }
  return null;
}
/**
 * Everyone left unticked on the card is kept off the deal, as Remove keeps
 * someone off it (D31): no email puts them on it until a hand does, and their
 * own email stops coming to it. Someone already on it stays on it. Someone new
 * to Motion is added first, just as the sync adds anyone on an email it reads
 * (named as the email names them, hidden until the AI sorts it, filed by
 * their work domain), so there is someone to keep off. An address the sync
 * never makes a person of is left alone. When Motion has to ask who someone
 * is, or was told to Ignore that, its questions about the address carry the
 * deal: whoever it turns out to be is kept off too, under any name, however
 * Motion learns it (keepOffAsAsked).
 */
async function keepOff(
  c: PoolClient,
  u: string,
  dealId: string,
  unticked: Array<{ email: string; name: string }>,
  {
    ticked,
    own,
    messages,
  }: {
    ticked: Array<string | null>;
    own: string | null;
    messages: SourceMessage[];
  },
) {
  // The sync's own addresses, and its names for the rest, from the thread.
  const mine = [
    own,
    ...messages
      .filter((m) => m.labels.includes("SENT"))
      .flatMap((m) => addresses(m.headers.from).map((a) => a.email)),
  ];
  const named = new Map<string, string>();
  for (const m of messages)
    for (const a of addresses(
      `${m.headers.from},${m.headers.to},${m.headers.cc}`,
    ))
      if (!named.has(a.email)) named.set(a.email, a.name);
  const off = new Map<string, string>();
  for (const asked of unticked) {
    const email = normalizeEmail(asked.email);
    if (email && !ticked.includes(email) && !mine.includes(email))
      off.set(
        email,
        named.get(email) ?? (asked.name.trim() || email.split("@")[0]),
      );
  }
  if (!off.size) return;
  const known = new Set(
    (
      await c.query<{ value: string }>(
        "SELECT value FROM crm_person_identities WHERE user_id=$1 AND kind='email' AND value=ANY($2::text[])",
        [u, [...off.keys()]],
      )
    ).rows.map((i) => i.value),
  );
  for (const [email, name] of off) {
    if (known.has(email) || isMachineAddress(email)) continue;
    const result = await resolvePersonInTransaction(c, u, {
      name,
      identities: [{ kind: "email", value: email }],
      source: "sync",
    });
    if (
      result.status === "review" ||
      (result.status === "excluded" && result.reason === "dismissed")
    )
      await c.query(
        "UPDATE crm_review_items SET payload=jsonb_set(payload,'{kept_off_deal_ids}',(COALESCE(payload->'kept_off_deal_ids','[]')-$3::text)||to_jsonb($3::text)) WHERE user_id=$1 AND kind='identity_match' AND status IN ('open','dismissed') AND payload->'identities' @> $2::jsonb",
        [u, JSON.stringify([{ kind: "email", value: email }]), dealId],
      );
  }
  await c.query(
    "INSERT INTO crm_deal_removed_people(user_id,deal_id,person_id) SELECT DISTINCT i.user_id,$2::uuid,i.person_id FROM crm_person_identities i WHERE i.user_id=$1 AND i.kind='email' AND i.value=ANY($3::text[]) AND NOT EXISTS(SELECT 1 FROM crm_deal_people dp WHERE dp.user_id=i.user_id AND dp.deal_id=$2 AND dp.person_id=i.person_id) ON CONFLICT DO NOTHING",
    [u, dealId, [...off.keys()]],
  );
}

/**
 * Add to pipeline, from an open email: its people ticked (the sender first)
 * join a deal, new or any one already in Motion, and that company when there
 * is one, and those left unticked are kept off it; this email and their
 * earlier ones, but never their company's (D39), go on the deal. The
 * email is put there by hand, so it moves off any other deal it was on and
 * stays, at any stage. Earlier ones come only as the sync would bring them.
 * A deal with no company is with its people. One save; a retry with the same
 * action_key returns the first answer. Gmail is read before the save, as for
 * a reply sent from Motion; when it can't be read, the deal is still saved
 * without the email, and adding it again puts it there. The sync takes it
 * only as it takes any email: on this deal when the deal collects email and
 * is the only one it could be about. The answer says what happened, for the
 * form to tell. Someone ticked and new to Motion with the name of someone in
 * it is asked about on a card that asks, as Add person asks: nothing is saved
 * until the card sends its answer.
 */
export async function addEmailToPipeline(
  input: unknown,
  deps: {
    thread?: (id: string, signal: AbortSignal) => Promise<SourceMessage[]>;
    signal?: AbortSignal;
  } = {},
): Promise<EmailPipelineResult | EmailPipelineSameName> {
  const value = saveInput.parse(input);
  let messages: SourceMessage[] = [];
  try {
    messages = await (deps.thread ?? crmGmailThread)(
      value.thread_id,
      deps.signal ?? AbortSignal.timeout(20000),
    );
  } catch (error) {
    if (gmailRetryAfter(error) === null)
      console.warn("[crm] Could not read a thread added to the pipeline:", errorForLog(error));
  }
  try {
    return await withCrmTransaction((c, u) => save(c, u, value, messages));
  } catch (error) {
    if (error instanceof SameName)
      return { status: "same_name", people: error.people };
    if (!(error instanceof NeedsReview)) throw error;
    await withCrmTransaction((c, u) =>
      resolvePersonInTransaction(c, u, error.evidence),
    );
    throw new CrmError(
      `Motion isn't sure who ${error.who} is yet. Sort it out in Today → Needs a look, then add them again.`,
      409,
    );
  }
}

async function save(
  c: PoolClient,
  u: string,
  value: SaveInput,
  messages: SourceMessage[],
): Promise<EmailPipelineResult> {
  // Every CRM write holds the owner's lock, so a double click's second
  // request waits here and finds the first one's answer.
  const receipt = (
    await c.query<{ result: EmailPipelineResult }>(
      "SELECT result FROM crm_action_receipts WHERE user_id=$1 AND action_key=$2 AND action='email_pipeline'",
      [u, value.action_key],
    )
  ).rows[0];
  if (receipt) return receipt.result;
  await c.query(
    "INSERT INTO crm_settings(user_id) VALUES($1) ON CONFLICT DO NOTHING",
    [u],
  );
  const stages = (
    await c.query<{ stages: Stage[] }>(
      "SELECT stages FROM crm_settings WHERE user_id=$1",
      [u],
    )
  ).rows[0].stages;
  const self = (
    await c.query<{ email: string | null }>(
      "SELECT email FROM public.users WHERE id=$1",
      [u],
    )
  ).rows[0]?.email;
  const own = self ? normalizeEmail(self) : null;

  // The company picked, or the one typed: a company Motion has by that name
  // is used rather than a second copy, and with two the save asks which, as
  // Add deal's does. None: the deal is with its people.
  const companyId = await companyFor(c, u, value.company);
  // The sender's work domain goes to this company unless another has it, so
  // the sender and their colleagues land in it. Nothing already filed moves.
  const domain = workDomain(value.people[0].email);
  if (domain && companyId)
    await claimDomain(c, u, domain, companyId, { orEmpty: true });
  // Only people at the sender's work domain or at one the company has, and
  // those with a personal address, go in it (the owner's call, October 28).
  // Someone copied in from another firm joins the deal, filed by their own
  // firm as the sync files anyone, and their domain stays out of it.
  const ours = new Set(
    companyId
      ? [
          ...(domain ? [domain] : []),
          ...(
            await c.query<{ domain: string }>(
              "SELECT domain FROM crm_company_domains WHERE user_id=$1 AND company_id=$2",
              [u, companyId],
            )
          ).rows.map((d) => d.domain),
        ]
      : [],
  );
  const inCompany = (email: string) => {
    const at = workDomain(email);
    return !!companyId && (!at || ours.has(at));
  };

  let dealId: string;
  const created = !("id" in value.deal);
  if ("id" in value.deal) {
    const deal = (
      await c.query<Deal>(
        "SELECT * FROM crm_deals WHERE user_id=$1 AND id=$2 AND archived_at IS NULL FOR UPDATE",
        [u, value.deal.id],
      )
    ).rows[0];
    if (!deal) throw new CrmError("That deal isn't open anymore.", 404);
    dealId = deal.id;
  } else {
    // Made as Add deal and KITT make one.
    const deal = await insertDeal(c, u, value.deal, { companyId });
    dealId = deal.id;
  }

  const ids: string[] = [],
    filed: string[] = [],
    skipped: string[] = [],
    leftOut: LeftOut[] = [],
    questions: EmailPipelineSameName["people"] = [];
  // Added in this save, so not in Motion yet: nobody asks if it's them.
  const added = new Set<string>();
  for (const asked of value.people) {
    const email = normalizeEmail(asked.email);
    if (!email || email === own) {
      skipped.push(asked.email);
      leftOut.push({
        email: asked.email,
        reason: email ? "yours" : "invalid",
      });
      continue;
    }
    // Only the address to go on: named after it, which a later email can
    // still change, as a stand-in name isn't locked.
    const name = asked.name.trim() || email.split("@")[0];
    const evidence: PersonEvidence = {
      name,
      identities: [{ kind: "email", value: email }],
      source: "manual",
    };
    // The card's answer: someone new, or the person in Motion they are,
    // while Motion still has them. Without one, a card that asks does.
    const answer =
      asked.same_name === "new"
        ? "new"
        : asked.same_name &&
          (
            await c.query<CrmPerson>(
              "SELECT * FROM crm_people WHERE user_id=$1 AND id=$2 AND archived_at IS NULL",
              [u, asked.same_name],
            )
          ).rows[0];
    const options: Parameters<typeof resolvePersonInTransaction>[3] = {
      ...(answer
        ? { sameName: answer }
        : { askByName: value.same_name === "ask" }),
      company: inCompany(email) ? async () => companyId : undefined,
    };
    let result = await resolvePersonInTransaction(c, u, evidence, options);
    if (result.status === "same_name" && added.has(result.person.id))
      result = await resolvePersonInTransaction(c, u, evidence, {
        ...options,
        sameName: "new",
      });
    if (result.status === "same_name") {
      questions.push({
        email: asked.email,
        person: await namesake(c, u, result.person),
      });
      continue;
    }
    // What's on someone deleted, or on more than one person, is still for
    // Needs a look.
    if (
      result.status === "review" ||
      (result.status === "excluded" && result.reason === "conflict")
    )
      throw new NeedsReview(evidence, `${name} (${email})`);
    if (result.status === "excluded") {
      skipped.push(asked.email);
      leftOut.push(excludedAs(asked.email, result));
      continue;
    }
    if (result.status === "created") {
      added.add(result.person.id);
      // New to Motion and at the company's address, or a personal one: they
      // belong to the company picked, as Add person files them, even where
      // another company has their work domain. Otherwise, or with none
      // picked, a later email may still say where they work.
      const locks = new Set(result.person.locked_fields);
      if (inCompany(email)) locks.add("company_id");
      await c.query(
        "UPDATE crm_people SET company_id=COALESCE($3::uuid,company_id),locked_fields=$4 WHERE user_id=$1 AND id=$2",
        [u, result.person.id, inCompany(email) ? companyId : null, [...locks]],
      );
    }
    ids.push(result.person.id);
    if (inCompany(email)) filed.push(result.person.id);
  }
  if (questions.length) throw new SameName(questions);
  if (!ids.length) {
    const first = leftOut[0];
    throw new CrmError(
      nobodyLeft(
        first,
        first.reason === "never_track"
          ? await neverTrackEntries(c, u, normalizeEmail(first.email) ?? "")
          : [],
      ),
    );
  }
  // Ticked by hand: on the deal, shown in Motion and given a relationship,
  // as anywhere someone is put on a deal by hand.
  await putOnDeal(c, u, dealId, ids);
  // Only here, beside the Company box, do they go in this company too,
  // unless they have one or are from another firm.
  if (filed.length)
    await c.query(
      "UPDATE crm_people SET company_id=$3 WHERE user_id=$1 AND id=ANY($2::uuid[]) AND company_id IS NULL AND NOT('company_id'=ANY(locked_fields))",
      [u, filed, companyId],
    );
  // Left unticked: kept off it before this email, or earlier ones, can put
  // them on it.
  await keepOff(c, u, dealId, value.unticked ?? [], {
    ticked: value.people.map((p) => normalizeEmail(p.email)),
    own,
    messages,
  });

  // The deal this email is on before the save. Read now: reading the thread
  // again below can take it off that deal.
  const was = (
    await c.query<{ id: string; name: string }>(
      "SELECT d.id,d.name FROM crm_conversations x JOIN crm_deals d ON d.user_id=x.user_id AND d.id=x.deal_id WHERE x.user_id=$1 AND x.channel='email' AND x.external_id=$2 AND x.archived_at IS NULL AND d.archived_at IS NULL",
      [u, value.thread_id],
    )
  ).rows[0];
  if (messages.length)
    await ingestThreadMessages(c, u, null, messages, own ? [own] : []);
  // The user's own link: the sync and the AI keep it, and it stays business.
  // It is also the way back for an email he had closed for good (D36), as it
  // was for one he had hidden: on a deal, their next email reminds him.
  // A filtered pitch is kept, whoever was ticked.
  const conversation = (
    await c.query<{ id: string; was_deleted: boolean }>(
      `WITH old AS (SELECT id,closed_at,closed_reason FROM crm_conversations WHERE user_id=$1 AND channel='email' AND external_id=$2 AND archived_at IS NULL FOR UPDATE)
 UPDATE crm_conversations x SET deal_id=$3,deal_link_source='user',is_business=true,hidden=false,hidden_by_user=false,
 pitch=CASE WHEN x.pitch='filtered' THEN 'kept' ELSE x.pitch END,
 closed_at=CASE WHEN x.closed_reason IN (${FOR_GOOD_SQL}) THEN NULL ELSE x.closed_at END,closed_reason=CASE WHEN x.closed_reason IN (${FOR_GOOD_SQL}) THEN NULL ELSE x.closed_reason END,
 revision=x.revision+1,updated_at=now() FROM old WHERE x.user_id=$1 AND x.id=old.id RETURNING x.id,COALESCE(old.closed_at IS NOT NULL AND old.closed_reason='deleted',false) AS was_deleted`,
      [u, value.thread_id, dealId],
    )
  ).rows[0];
  // What is still in Trash can't close it again at the next mail check.
  if (conversation?.was_deleted) await keepDeleted(c, u, conversation.id);
  if (conversation)
    // That answers "Which deal is this about?" for this email.
    await c.query(
      "UPDATE crm_review_items SET status='resolved',resolved_at=now() WHERE user_id=$1 AND kind='deal_choice' AND source_key=$2 AND status='open'",
      [u, conversation.id],
    );
  // Only the rule brings earlier email, so a deal that doesn't collect email
  // takes none. It comes through these people only, never the company, for
  // a new deal as for one Motion has, as with Link person (D39).
  const earlier = await linkEarlierThreads(c, u, dealId, ids);
  const deal = (
    await c.query<NamedDeal>(
      `SELECT ${NAMED_DEAL} FROM crm_deals d JOIN crm_settings s ON s.user_id=d.user_id WHERE d.user_id=$1 AND d.id=$2`,
      [u, dealId],
    )
  ).rows[0];
  const result: EmailPipelineResult = {
    deal_id: dealId,
    created_deal: created,
    attached: !!conversation,
    // Read and still not kept: the sync leaves its kind out too.
    next_sync: !conversation && !messages.length,
    earlier,
    skipped,
    deal: named(deal, stages),
    moved_from: was && was.id !== dealId ? was : null,
    not_kept:
      conversation || !messages.length
        ? null
        : await notKept(c, u, messages, own ? [own] : []),
    left_out: leftOut,
  };
  await c.query(
    "INSERT INTO crm_action_receipts(user_id,action_key,action,result) VALUES($1,$2,'email_pipeline',$3)",
    [u, value.action_key, JSON.stringify(result)],
  );
  return result;
}
