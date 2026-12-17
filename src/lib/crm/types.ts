import type { FollowupFacts, Followup } from "./followups";
// Types only, so this cycle with obligations.ts is erased when the code builds.
import type { DueReason } from "./obligations";
export interface Stage {
  key: string;
  label: string;
  kind: "open" | "won" | "lost" | "parked";
}
export interface CrmSettings {
  sync_enabled: boolean;
  test_drive_done_at: string | null;
  ai_enabled: boolean;
  proactive_enabled: boolean;
  rhythm_days: number[];
  gone_quiet_days: number;
  backfill_months: number;
  ai_daily_limit: number;
  ai_daily_budget_usd: string;
  ai_max_input_tokens: number;
  ai_max_output_tokens: number;
  stages: Stage[];
  ai_model: string;
}
export interface Person {
  id: string;
  name: string;
  title: string | null;
  company_id: string | null;
  company_name?: string | null;
  relationship: string | null;
  priority: string | null;
  category: string | null;
  notes: string;
  hidden: boolean;
  hidden_reason: string | null;
  locked_fields: string[];
  last_contact_at: string | null;
  archived_at: string | null;
  draft_ids: string[];
  identities?: Array<{ kind: string; value: string }>;
}
export interface Company {
  id: string;
  name: string;
  category: string | null;
  priority: string | null;
  website: string | null;
  notes: string;
  description: string | null;
  logo_url: string | null;
  ai_summary: string | null;
  ai_summary_at: string | null;
  people_count?: number;
  open_value?: number;
  /** Lists and its page: the domains it owns. */
  domains?: string[];
}
export interface Deal {
  id: string;
  name: string;
  /** Null for a deal with a person rather than a company: its people say who. */
  company_id: string | null;
  company_name?: string | null;
  /** Lists and the board: for a deal with no company, the first three people
   * it is with, by name. Null for a deal with a company. */
  people?: Array<{ id: string; name: string }> | null;
  stage: string;
  /** Lists: the stage's name in Settings, or its code once Settings no
   * longer has it. */
  stage_label?: string;
  /** "fixed" has one Value; "ongoing" has none and is billed as the work happens. */
  pricing: "fixed" | "ongoing";
  value_cents: number | null;
  currency: string;
  // Its Target close date and Next step date stay in the database, unseen
  // (UNSEEN_DEAL_DATES in fields.ts).
  next_step: string | null;
  notes: string;
  ai_summary: string | null;
  revision: number;
  stage_user_changed_at: string | null;
  stage_evidence_at: string | null;
  archived_at: string | null;
}
/** What an ongoing deal charges for one kind of work. Money is whole cents. */
export interface DealRate {
  id: string;
  deal_id: string;
  name: string;
  amount_cents: number;
  unit: "hour" | "session" | "client" | "flat";
}
/** A line on an ongoing deal's To bill list. It keeps the amount it was entered with. */
export interface DealWork {
  id: string;
  deal_id: string;
  /** YYYY-MM-DD */
  worked_on: string;
  description: string;
  amount_cents: number;
  currency: string;
  /** The rate and quantity the amount was filled from. Display only. */
  rate_name: string | null;
  quantity: string | null;
  /** The invoice that covers this line, or null while it is still to bill. */
  invoice_id: string | null;
  /** Set when the line was in the last Copy for Wave. */
  copied_at: string | null;
}
/** An invoice read from Wave. Motion never writes one back. */
export interface DealInvoice {
  id: string;
  deal_id: string;
  wave_invoice_id: string;
  wave_customer_id: string;
  customer_name: string;
  invoice_number: string;
  /** A calendar day, YYYY-MM-DD. Months and years are read from this text, never a Date. */
  invoice_date: string;
  due_date: string | null;
  /** Wave's own: DRAFT, SAVED, SENT, VIEWED, PARTIAL, PAID, OVERPAID, OVERDUE or UNPAID. */
  status: string;
  currency: string;
  total_cents: number;
  paid_cents: number;
  /** Negative when the invoice is overpaid. */
  due_cents: number;
  view_url: string | null;
  lines: Array<{ description: string | null; quantity: string; total_cents: number }>;
  /** The user left this invoice out of the deal's numbers. */
  left_out: boolean;
  /** Set when Wave no longer lists the invoice. */
  removed_at: string | null;
}
/** A Wave customer connected to an ongoing deal, and how its last check went. */
export interface WaveLink {
  customer_id: string;
  customer_name: string;
  last_good_at: string | null;
  last_error: "rejected" | "unavailable" | "not_found" | null;
  last_error_at: string | null;
}
/** Every number the billing screens show, worked out by summarizeBilling. */
export interface BillingSummary {
  /** Owed on counted invoices in the deal's currency. An overpaid one owes 0. */
  stillOwedCents: number;
  overdueCount: number;
  /** Work lines no invoice covers yet. */
  notBilledCents: number;
  notBilledCount: number;
  /** Billed per complete month; null until one month has finished. */
  averageMonthlyCents: number | null;
  /** YYYY-MM of the first counted invoice; null whenever the average is. */
  averageSince: string | null;
  /** Everything counted so far, in the deal's currency. */
  billedSoFarCents: number;
  /** Newest first, as are the months in each year and the invoices in each month. */
  years: Array<{
    year: string;
    billedCents: number;
    owedCents: number;
    months: Array<{ month: string; billedCents: number; invoiceIds: string[] }>;
  }>;
  /** Counted invoices in another currency, newest first. They are listed apart, never summed in. */
  otherCurrencyIds: string[];
}
export interface DealBilling {
  rates: DealRate[];
  work: DealWork[];
  invoices: DealInvoice[];
  links: WaveLink[];
  summary: BillingSummary;
}
/** What the board sends for an ongoing deal's card: its numbers, and whether it has a Wave customer. */
export interface BoardBilling {
  summary: BillingSummary;
  linked: boolean;
}
/** A deal as the Add to pipeline form names it. */
export interface PipelineDeal {
  id: string;
  name: string;
  stage: string;
  stage_label: string;
  /** Its company's name; null for a deal with no company. Missing from a
   * preview or receipt made before the form said it. */
  company_name?: string | null;
  /** New email joins it on its own: it is in an open stage, or ongoing in a
   * won one. Missing, as above, counts as true. */
  collects?: boolean;
}
/** What the Add to pipeline form opens with, for one email. */
export interface EmailPipelinePreview {
  /** The deal this email is on already, as its page shows it: a hidden email
   * is on none. */
  deal: PipelineDeal | null;
  /** Each address asked about, in the order asked, and who it is in Motion.
   * `deleted`: someone deleted from Motion has the address, so the form
   * offers to bring them back; missing when nobody deleted has it.
   * `kept_off`: the ids of the deals they're kept off, by Remove or left
   * unticked on the form, which ticks them for those only by hand; for an
   * address Motion is still asking about, the deals the form kept it off.
   * Missing when there are none. */
  people: Array<{
    email: string;
    person_id: string | null;
    name: string | null;
    deleted?: { id: string; name: string };
    kept_off?: string[];
  }>;
  /** The company asked for; else the first known person's; else the one that
   * owns the sender's work domain. */
  company: { id: string; name: string } | null;
  /** The sender's work domain; null for free mail. */
  domain: string | null;
  /** How many people Motion keeps for this email's thread, as its group rule
   * counts them (D39); null when Motion doesn't have the thread, or it was
   * deleted. Missing, from an older preview, counts as null. */
  people_count?: number | null;
  /** The company's deals that aren't lost (open, won and parked stages): those
   * that still collect email first, then the most recently changed. */
  open_deals: PipelineDeal[];
  /** Every deal that isn't lost that any of these people are on, whatever its
   * company, in the same order. `sender_on`: the sender is on it, not only
   * someone else on the email. Missing, from an older preview, counts as
   * true. */
  person_deals: Array<PipelineDeal & { sender_on?: boolean }>;
  /** Every stage, in board order: a new deal can start in any (D34). */
  stages: Array<Pick<Stage, "key" | "label" | "kind">>;
}
export interface EmailPipelineResult {
  deal_id: string;
  created_deal: boolean;
  /** This email is on the deal now. */
  attached: boolean;
  /** Not attached because Gmail couldn't be read; adding it again attaches
   * it. The sync takes it only as it takes any email: on this deal when the
   * deal collects email and is the only one it could be about. False when
   * Motion read it and doesn't keep its kind (bulk mail). */
  next_sync: boolean;
  /** Earlier conversations that joined the deal. */
  earlier: number;
  /** Addresses left out: internal ones, and ones Motion never tracks. */
  skipped: string[];
  // A receipt saved before the fields below replays without them.
  /** The deal it went on. */
  deal?: PipelineDeal;
  /** The deal this email was on before, when that was another one still in
   * Motion. */
  moved_from?: { id: string; name: string } | null;
  /** Read, and still not on the deal: why the sync leaves it out (one of
   * filterMessage's reasons, such as "bulk" or "amaru_toolkit"), or null when
   * it can't say. Null when attached or next_sync. */
  not_kept?: string | null;
  /** Each address ticked and left out, and why. yours: your own address.
   * invalid: not an email address. internal: an Amaru address. never_track:
   * on the Never track list, or someone hidden as never tracked; `entry` is
   * the list's entry when it is this address or its domain. dismissed: Motion
   * asked who they are in Needs a look, and that was set to Ignore. */
  left_out?: Array<{
    email: string;
    reason:
      | "yours"
      | "invalid"
      | "internal"
      | "never_track"
      | "dismissed"
      | "other";
    entry?: string;
  }>;
}
/** Someone in Motion with the name of a person being added by hand, as Add
 * person, Add to CRM and Add to pipeline ask "Is this someone else?" about
 * them: hidden from People or not, their company and an address of theirs. */
export interface Namesake {
  id: string;
  name: string;
  hidden: boolean;
  company_name: string | null;
  email: string | null;
}
/** Add to pipeline's answer when someone ticked, new to Motion, has the name
 * of someone in it: nothing was saved, and the card asks about each of them,
 * by the address it sent. Saved again, each answer goes with its person. */
export interface EmailPipelineSameName {
  status: "same_name";
  people: Array<{ email: string; person: Namesake }>;
}
export interface Conversation extends FollowupFacts {
  id: string;
  channel: "email" | "linkedin" | "text";
  external_id: string;
  subject: string;
  ai_label: string | null;
  ai_summary: string | null;
  source_version: string;
  revision: number;
  last_message_at: string | null;
  people?: Person[];
  deal_id: string | null;
  deal_link_source: string | null;
  ai_attempts: number;
  ai_input_hash: string | null;
  hidden_by_user: boolean;
  /** The cold-pitch verdict: "filtered" was kept out of the CRM, "kept" is a
   * pitch the user chose to keep, null has no verdict. */
  pitch: "filtered" | "kept" | null;
  /** The soonest meeting ahead with anyone in it, which dates it once it
   * waits on that meeting. */
  meeting_id?: string | null;
}
export interface FollowupContext {
  elapsed: string | null;
  summary: string | null;
  why: string;
}
/** Someone on a Today card, with the company they are with when it is on
 * record and not deleted. */
export interface TodayPerson {
  id: string;
  name: string;
  company?: { id: string; name: string } | null;
}
export interface TodayRow extends Followup {
  id: string;
  /** "upcoming_meeting" is Upcoming's one line for a meeting ahead, which
   * stands for every conversation waiting on it. */
  kind: "conversation" | "meeting" | "person" | "company" | "upcoming_meeting";
  title: string;
  channel?: string;
  external_id?: string;
  /** Lets the card re-read its email preview only when a new message lands. */
  last_message_at?: string | null;
  /** The user's latest reach-out when nothing has come back since. */
  replied_at?: string | null;
  /** That reach-out was "I replied another way", not an email. */
  replied_another_way?: boolean;
  /** The reply email itself is on the record, not just the confirmation. */
  reply_saved?: boolean;
  /** When the next reminder would come if the user replied right now. */
  reminder_if_replied?: string | null;
  /** A conversation's latest incoming message. */
  last_inbound_at?: string | null;
  /** Why the item is due, and the New York day it came due. Set on the
   * replies, reminders and follow-ups that are due; obligations.ts decides for
   * conversations, and today.ts for meeting recaps. */
  due_reason?: DueReason;
  came_due_on?: string;
  /** By name, so the card's lead person is the same on every load. */
  people?: TodayPerson[];
  not_sorted?: boolean;
  /** Needs review only: the latest message from either side. Today lists the
   * last 14 days of them, newest first. */
  activity_at?: string;
  context?: FollowupContext;
  meeting?: { starts_at: string; ends_at: string };
  /** A conversation waiting on a meeting: that meeting. */
  meeting_id?: string;
  /** An upcoming meeting's line: how many conversations wait on it. */
  conversations_waiting?: number;
  priority?: string | null;
  draft_ids?: string[];
  deal_id?: string | null;
}
/** What a card's buttons read of its row (useCardActions): enough to save a
 * press and to say which buttons the row allows. Today hands over its row;
 * Home builds one from what the briefing sends. */
export type CardActionRow = Pick<
  TodayRow,
  | "id"
  | "kind"
  | "title"
  | "channel"
  | "external_id"
  | "bucket"
  | "not_sorted"
  | "last_inbound_at"
  | "replied_at"
  | "reminder_if_replied"
  | "deal_id"
> & { people?: Array<Pick<TodayPerson, "id" | "name">> };
/** Today screen buckets, in display order. */
export const todayBuckets = [
  "your_move",
  "follow_up",
  "coming_up",
  "needs_review",
  "not_contacted",
] as const;
export interface Page<T> {
  items: T[];
  total: number;
  nextCursor: string | null;
}
export class CrmError extends Error {
  constructor(
    message: string,
    public status = 400,
  ) {
    super(message);
  }
}
