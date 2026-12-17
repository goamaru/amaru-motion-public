/**
 * Every box the CRM's forms show for a deal, a person and a company, named
 * once: its key (what the server takes it as), its label, a hint the form
 * shows with it, and what to fix when the server refuses it. Each list is in
 * the order every form shows it. Add deal, Edit deal and the New deal on an
 * email's Add to pipeline card draw a deal's boxes from here, and the
 * server's schemas in store/records.ts take the same keys; a test keeps the
 * two in step.
 *
 * Shared by the server and the browser, so like names.ts it imports only
 * types: zod and the server's code never reach the browser.
 */
import type { Deal, Stage } from "./types";

type Pricing = Deal["pricing"];

/** One box on a form. */
export interface FieldInfo<Key extends string = string> {
  key: Key;
  label: string;
  /** One line the form shows with the box. */
  hint?: string;
  /** What to fix when the server refuses the box. It reads after the box's
   * label: "Check Currency: use three letters, like USD." */
  problem: string;
}

export type DealFieldKey =
  | "company_id"
  | "person_ids"
  | "pricing"
  | "name"
  | "stage"
  | "value_cents"
  | "currency"
  | "next_step"
  | "notes";
export const DEAL_FIELDS: ReadonlyArray<FieldInfo<DealFieldKey>> = [
  {
    key: "company_id",
    label: "Company (optional)",
    hint: "Leave empty if the deal is with a person.",
    problem: "pick a company from the list, or leave it empty",
  },
  { key: "person_ids", label: "People", problem: "pick up to 20 people" },
  {
    key: "pricing",
    label: "How it's priced",
    problem: "choose One amount or Ongoing",
  },
  {
    key: "name",
    label: "Deal name",
    problem: "type a name, up to 300 characters",
  },
  { key: "stage", label: "Stage", problem: "choose one of your stages" },
  {
    key: "value_cents",
    label: "Value",
    // An ongoing deal has no Value: this shows in its place.
    hint: "Ongoing deals use rates. Add them on the deal's page.",
    problem: "type an amount, like 4500 or $4,500",
  },
  {
    key: "currency",
    label: "Currency",
    problem: "use three letters, like USD",
  },
  {
    key: "next_step",
    label: "Next step",
    problem: "keep it to 3,000 characters",
  },
  { key: "notes", label: "Notes", problem: "keep it to 30,000 characters" },
];
/** The deal boxes every deal form shares, after Company and People, which
 * each form places itself. The card's New deal saves exactly these. */
export const DEAL_SECTION: ReadonlyArray<DealFieldKey> = [
  "pricing",
  "name",
  "stage",
  "value_cents",
  "currency",
  "next_step",
  "notes",
];
/** A deal's Target close date and Next step date. The owner took them off
 * deals on 2026-10-28, as nothing used them: no form, page, list or export
 * shows them, and KITT neither reads nor writes them. Deals keep the dates
 * saved before then, in these columns, unseen. */
export const UNSEEN_DEAL_DATES: ReadonlyArray<string> = [
  "close_on",
  "next_step_on",
];
/** For JSON.stringify: leaves the unseen dates out, wherever a deal is in
 * what it writes. */
export function withoutUnseenDates(key: string, value: unknown) {
  return UNSEEN_DEAL_DATES.includes(key) ? undefined : value;
}

/** A place a deal is typed in. */
export interface DealSurface {
  name: string;
  /** The boxes it shows, in DEAL_FIELDS' order. */
  fields: ReadonlyArray<DealFieldKey>;
  /** What its Stage box offers, every stage either way (D34): "start", with
   * the first open stage until another is picked; "any", with the deal's own
   * kept under its code once Settings no longer has it. */
  stages: "start" | "any";
  /** Why it leaves a box out. */
  leftOut: Partial<Record<DealFieldKey, string>>;
}
const everyDealField = DEAL_FIELDS.map((f) => f.key);
/** Where a deal is typed in. KITT's create and edit take what Add deal and
 * Edit deal take: the server checks them with the same schemas. */
export const DEAL_SURFACES: Readonly<
  Record<"add" | "edit" | "card", DealSurface>
> = {
  // The board's +, the Deals list, and a person's or company's page.
  add: {
    name: "Add deal",
    fields: everyDealField,
    stages: "start",
    leftOut: {},
  },
  edit: {
    name: "Edit deal",
    fields: everyDealField.filter((key) => key !== "person_ids"),
    stages: "any",
    leftOut: {
      person_ids:
        "People stay on the deal's page, where Link person adds someone and Remove asks what happens to their emails.",
    },
  },
  // Company and People are the card's own: the company Motion guesses and
  // the email's people, above the choice of deal.
  card: {
    name: "Add to pipeline: New deal",
    fields: everyDealField,
    stages: "start",
    leftOut: {},
  },
};

export type PersonFieldKey =
  | "name"
  | "title"
  | "company_id"
  | "email"
  | "linkedin"
  | "phone"
  | "relationship"
  | "category"
  | "priority"
  | "notes";
/** A person's boxes. Email, LinkedIn profile and Phone are the kinds of
 * identity Add person sends; a person's page adds and changes them. */
export const PERSON_FIELDS: ReadonlyArray<FieldInfo<PersonFieldKey>> = [
  { key: "name", label: "Name", problem: "type a name, up to 300 characters" },
  { key: "title", label: "Title", problem: "keep it to 300 characters" },
  {
    key: "company_id",
    label: "Company",
    problem: "pick a company from the list, or leave it empty",
  },
  {
    key: "email",
    label: "Email",
    problem: "type an address like jane@example.org",
  },
  {
    key: "linkedin",
    label: "LinkedIn profile",
    problem:
      "copy the link from their profile; it looks like linkedin.com/in/their-name",
  },
  {
    key: "phone",
    label: "Phone",
    problem: "type the number with its area code",
  },
  {
    key: "relationship",
    label: "Relationship",
    problem: "choose one from the list",
  },
  { key: "category", label: "Category", problem: "keep it to 150 characters" },
  {
    key: "priority",
    label: "Priority",
    problem: "choose Top 10, High, Medium or Explore",
  },
  { key: "notes", label: "Notes", problem: "keep it to 30,000 characters" },
];

export type CompanyFieldKey =
  "name" | "website" | "description" | "category" | "priority" | "notes";
export const COMPANY_FIELDS: ReadonlyArray<FieldInfo<CompanyFieldKey>> = [
  { key: "name", label: "Name", problem: "type a name, up to 300 characters" },
  {
    key: "website",
    label: "Website",
    problem: "type its whole address, like https://acme.com",
  },
  {
    key: "description",
    label: "What they do",
    problem: "keep it to 5,000 characters",
  },
  { key: "category", label: "Category", problem: "keep it to 150 characters" },
  {
    key: "priority",
    label: "Priority",
    problem: "choose Top 10, High, Medium or Explore",
  },
  { key: "notes", label: "Notes", problem: "keep it to 30,000 characters" },
];

/** Each kind of record's boxes, by the name the CRM's routes use for it. */
export const RECORD_FIELDS = {
  people: PERSON_FIELDS,
  companies: COMPANY_FIELDS,
  deals: DEAL_FIELDS,
} as const;

/** What to fix in a box, as the forms say it: "Check Currency: use three
 * letters, like USD." Company is just Company here, without "(optional)". */
export function checkSentence(field: FieldInfo): string {
  return `Check ${field.label.replace(/ \(optional\)$/, "")}: ${field.problem}.`;
}
/** The first of `fields` that a refusal names, in the form's order, given
 * where each refused value was in what was sent (a zod issue's path): a box
 * sits at the top, and an item of a list under its box. None when no form
 * shows what was refused. */
export function refusedField<Key extends string>(
  fields: ReadonlyArray<FieldInfo<Key>>,
  paths: ReadonlyArray<ReadonlyArray<PropertyKey>>,
): FieldInfo<Key> | undefined {
  return fields.find((f) => paths.some((path) => path[0] === f.key));
}

export type Priority = "top10" | "high" | "medium" | "explore";
export const PRIORITY_LABELS: Readonly<Record<Priority, string>> = {
  top10: "Top 10",
  high: "High",
  medium: "Medium",
  explore: "Explore",
};
export type Relationship =
  | "prospect"
  | "customer"
  | "partner"
  | "funder"
  | "vendor"
  | "personal"
  | "other";
export const RELATIONSHIP_LABELS: Readonly<Record<Relationship, string>> = {
  prospect: "Prospect",
  customer: "Customer",
  partner: "Partner",
  funder: "Funder",
  vendor: "Vendor",
  personal: "Personal",
  other: "Other",
};
/** A choice in words, or as saved when it isn't one of them. */
const choice = (labels: Readonly<Record<string, string>>, value: string) =>
  Object.hasOwn(labels, value) ? labels[value] : value;
/** A priority in words: "top10" reads "Top 10". */
export const priorityLabel = (value: string) => choice(PRIORITY_LABELS, value);
/** A relationship in words: "prospect" reads "Prospect". */
export const relationshipLabel = (value: string) =>
  choice(RELATIONSHIP_LABELS, value);
/** Currency's short list, the first by default. Other takes any three-letter
 * code; the server saves it trimmed and in capitals. */
export const CURRENCIES = ["USD", "EUR", "GBP", "CAD"] as const;
export const PRICING: Array<{ value: Pricing; label: string }> = [
  { value: "fixed", label: "One amount" },
  { value: "ongoing", label: "Ongoing, billed as you go" },
];

/** A new deal's name until one is typed: its company's, else the first
 * person's on it, else nothing. */
export function defaultDealName(
  company: { name?: string | null } | null | undefined,
  people: ReadonlyArray<{ name?: string | null }>,
): string {
  return ((company ? company.name : people[0]?.name) ?? "").trim();
}
/** A stage's name, or its code once Settings no longer has it. */
export function stageLabel(
  stages: ReadonlyArray<Pick<Stage, "key" | "label">>,
  key: string,
): string {
  return stages.find((s) => s.key === key)?.label ?? key;
}
/** Someone's name as an email gives it: the name on its address line
 * ('"Jane Doe" <jane@x.org>' gives Jane Doe), else the part of the address
 * before @. */
export function nameFromEmail(name: string, email: string): string {
  const given = name
    .replace(/<[^>]*>/g, "")
    .trim()
    .replace(/^(["'])(.*)\1$/, "$2")
    .trim();
  return given && !given.includes("@") ? given : email.trim().split("@")[0];
}
