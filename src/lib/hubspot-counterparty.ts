/**
 * Resolve the "counterparty" of an email — the person the email is really about,
 * i.e. the party who is NOT the account owner. Pure and unit-tested; the async
 * calendar-attendee backstop (Task 3) lives in the caller.
 */
import { extractEmail, extractDisplayName, parseAddressHeader } from "./email-addresses";

export interface Counterparty {
  email: string;
  name: string | null;
  source: "header" | "body";
}

export interface EmailParticipant {
  email: string;
  name: string | null;
}

function isSelf(email: string, myEmail: string): boolean {
  return !!email && email.trim().toLowerCase() === myEmail.trim().toLowerCase();
}

/**
 * Every non-owner person explicitly present on the email, across From, To,
 * and CC. The first occurrence wins so display names are stable and duplicate
 * recipients are never looked up or associated twice.
 */
export function resolveEmailParticipants(
  msg: { from: string; to: string; cc?: string },
  myEmail: string
): EmailParticipant[] {
  const seen = new Set<string>();
  const participants: EmailParticipant[] = [];
  for (const address of [
    ...parseAddressHeader(msg.from),
    ...parseAddressHeader(msg.to),
    ...parseAddressHeader(msg.cc ?? ""),
  ]) {
    const email = address.email.trim().toLowerCase();
    if (!email || isSelf(email, myEmail) || seen.has(email)) continue;
    seen.add(email);
    participants.push({ email, name: address.displayName });
  }
  return participants;
}

/** Gmail keeps unsent drafts inside the thread; they're never logged. */
export function isDraftMessage(labels?: string[]): boolean {
  return labels?.includes("DRAFT") ?? false;
}

/**
 * The ticked participants to send as `newContacts` when logging. A "matched"
 * person is already a HubSpot contact and is linked automatically, so ticking
 * them is a no-op; everyone else ticked — "missing", "error", or still
 * "matching" (a silent inbox refresh can reset a row to "Finding…" between the
 * tick and the click) — is sent. The server's `ensureHubSpotContacts` looks
 * people up before creating, so sending someone who turns out to already
 * exist is safe.
 */
export function tickedPeopleToAdd(
  participants: Array<{ email: string; name: string; status: string }>,
  ticked: Set<string>
): Array<{ email: string; name: string }> {
  return participants
    .filter((participant) => ticked.has(participant.email) && participant.status !== "matched")
    .map((participant) => ({ email: participant.email, name: participant.name }));
}

/**
 * Every non-owner person across a thread's From/To/CC, drafts skipped. The first
 * occurrence sets the order; a later display name fills in a bare address.
 */
export function resolveThreadParticipants(
  messages: Array<{ from: string; to: string; cc?: string; labels?: string[] }>,
  myEmail: string
): EmailParticipant[] {
  const people = new Map<string, EmailParticipant>();
  for (const message of messages) {
    if (isDraftMessage(message.labels)) continue;
    for (const person of resolveEmailParticipants(message, myEmail)) {
      const known = people.get(person.email);
      if (!known || (!known.name && person.name)) people.set(person.email, person);
    }
  }
  return Array.from(people.values());
}

/**
 * Received mail → the sender. Mail the owner sent → the first non-self recipient
 * (to, then cc). Null when every party is the owner (automated calendar mail),
 * so the caller can fall back to the body / attendees.
 */
export function resolveCounterpartyFromHeaders(
  msg: { from: string; to: string; cc?: string },
  myEmail: string
): Counterparty | null {
  const fromEmail = extractEmail(msg.from);
  if (fromEmail && !isSelf(fromEmail, myEmail)) {
    return { email: fromEmail, name: extractDisplayName(msg.from), source: "header" };
  }
  const recipients = [...parseAddressHeader(msg.to), ...parseAddressHeader(msg.cc ?? "")];
  const other = recipients.find((r) => !isSelf(r.email, myEmail));
  return other ? { email: other.email, name: other.displayName, source: "header" } : null;
}

/**
 * Best-effort counterparty from an automated email body — e.g. Google Calendar's
 * "Booked by Shirley Lin sclin12@gmail.com". Conservative on purpose: matches the
 * "Booked by NAME <email>" shape only. More patterns can be added as they show up.
 */
export function extractCounterpartyFromBody(body: string): Counterparty | null {
  if (!body) return null;
  const bookedBy = body.match(/Booked by\s+(.+?)\s+([\w.+-]+@[\w.-]+\.\w{2,})/i);
  if (bookedBy) {
    return { email: bookedBy[2].trim(), name: bookedBy[1].trim(), source: "body" };
  }
  return null;
}

/** Synchronous resolution: headers first, then body. */
export function resolveCounterparty(
  msg: { from: string; to: string; cc?: string; body?: string },
  myEmail: string
): Counterparty | null {
  return (
    resolveCounterpartyFromHeaders(msg, myEmail) ??
    (msg.body ? extractCounterpartyFromBody(msg.body) : null)
  );
}

export interface EmailLogAttribution {
  /** The `from` address to record in HubSpot's email headers. */
  from: string;
  /** The `to` address to record in HubSpot's email headers. */
  to: string;
  /** Whether the owner sent this (EMAIL) or received it (INCOMING_EMAIL). */
  direction: "EMAIL" | "INCOMING_EMAIL";
  /** The counterparty to auto-associate the logged email with — always the
   * other party, regardless of direction (so incoming mail still links to the
   * sender, not to the owner). */
  contactEmail: string;
}

export interface EmailLogAssociation {
  objectType: "contact" | "company" | "deal";
  objectId: string;
}

/** Someone on the email the user ticked to add to HubSpot. */
export interface EmailLogNewContact {
  email: string;
  firstName?: string;
  lastName?: string;
}

export interface EmailLogPayload extends EmailLogAttribution {
  subject: string;
  body: string;
  messageId: string;
  /** All non-owner people on From/To/CC. The server resolves and associates
   * every one that already exists in HubSpot at log time. */
  contactEmails: string[];
  /** Original Gmail recipients, retained in HubSpot's email headers. */
  toEmails: string[];
  ccEmails: string[];
  associations?: EmailLogAssociation[];
}

/**
 * Credentials/suffixes that ride along in a comma-separated display name
 * ("Jane Doe, PhD", "Doe, Jane, M.D.") and must never be mistaken for a first
 * or last name. Matched case-insensitively with dots stripped, so "Ph.D.",
 * "PHD" and "phd" all match the same "phd" entry.
 */
const NAME_SUFFIXES = new Set([
  "phd", "md", "mba", "mph", "jd", "esq", "jr", "sr", "ii", "iii", "iv",
]);

function isNameSuffix(part: string): boolean {
  return NAME_SUFFIXES.has(part.replace(/\./g, "").toLowerCase());
}

/**
 * Split a header display name into HubSpot's name fields. Outlook directories
 * send "Last, First"; a participant without a display name carries its address
 * as the name, which must not become a first name. Credentials/suffixes
 * ("PhD", "Jr.", …) are dropped before the name is split, so they never land
 * in firstName or lastName.
 */
export function toNewContact(person: { email: string; name?: string | null }): EmailLogNewContact {
  const email = person.email.trim().toLowerCase();
  const name = person.name?.trim() ?? "";
  if (!name || name.toLowerCase() === email) return { email };
  const parts = name
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part && !isNameSuffix(part));
  if (parts.length === 2) {
    const [lastName, firstName] = parts;
    return { email, firstName, lastName };
  }
  const [firstName, ...rest] = parts.join(" ").split(/\s+/);
  const lastName = rest.join(" ");
  return lastName ? { email, firstName, lastName } : { email, firstName };
}

/**
 * Decide how a logged email should be attributed. Received mail must log as
 * INCOMING_EMAIL with from=counterparty / to=owner; sent mail as EMAIL with
 * from=owner / to=counterparty. Either way it associates with the counterparty.
 *
 * When the owner address is unknown (no session), direction can't be judged, so
 * it falls back to outgoing (EMAIL) — the prior behavior — rather than guessing.
 */
export function buildLogAttribution(params: {
  messageFrom: string;
  counterpartyEmail: string;
  myEmail: string;
}): EmailLogAttribution {
  const me = params.myEmail.trim().toLowerCase();
  const sender = extractEmail(params.messageFrom).toLowerCase();
  const cp = params.counterpartyEmail;
  const sentByMe = !me || sender === me;
  return sentByMe
    ? { from: params.myEmail, to: cp, direction: "EMAIL", contactEmail: cp }
    : { from: cp, to: params.myEmail, direction: "INCOMING_EMAIL", contactEmail: cp };
}

/** Build the exact client payload for logging the currently-open Gmail message. */
export function buildEmailLogPayload(params: {
  message: {
    id: string;
    from: string;
    to: string;
    cc?: string;
    subject: string;
    body?: string | null;
    snippet: string;
  };
  counterpartyEmail: string;
  myEmail: string;
  associations?: EmailLogAssociation[];
}): EmailLogPayload {
  const participants = resolveEmailParticipants(params.message, params.myEmail);
  const contactEmails = participants.map((participant) => participant.email);
  const normalizedCounterparty = params.counterpartyEmail.trim().toLowerCase();
  if (normalizedCounterparty && !contactEmails.includes(normalizedCounterparty)) {
    contactEmails.push(normalizedCounterparty);
  }
  return {
    ...buildLogAttribution({
      messageFrom: params.message.from,
      counterpartyEmail: params.counterpartyEmail,
      myEmail: params.myEmail,
    }),
    subject: params.message.subject,
    body: params.message.body || params.message.snippet,
    messageId: params.message.id,
    contactEmails,
    toEmails: parseAddressHeader(params.message.to).map((address) => address.email),
    ccEmails: parseAddressHeader(params.message.cc ?? "").map((address) => address.email),
    associations: params.associations,
  };
}

/** What a thread log did, email by email (Gmail message ids). */
export interface ThreadLogResult {
  logged: Array<{ messageId: string; emailId: string }>;
  alreadyLogged: string[];
  failed: Array<{ messageId: string; from: string; date: string; error: string }>;
  associationErrors: string[];
}

function describeFailedEmail(failure: ThreadLogResult["failed"][number]): string {
  // "Thu, 27 Aug 2026 10:15:00 -0400" → "Aug 27", in the sender's own date.
  const day = failure.date.match(/\b(\d{1,2}) (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\b/);
  const sender = extractDisplayName(failure.from) ?? extractEmail(failure.from);
  return `the ${day ? `${day[2]} ${Number(day[1])} ` : ""}email from ${sender}: ${failure.error}`;
}

/** The popover's one-line summary of a thread log. */
export function describeThreadLogResult(result: ThreadLogResult): string {
  const logged = result.logged.length;
  const already = result.alreadyLogged.length;
  const failed = result.failed.length;
  const emails = (count: number) => `${count} email${count === 1 ? "" : "s"}`;

  let line: string;
  if (failed) {
    line = `Logged ${logged} of ${emails(logged + failed)}`;
    if (already) line += ` · ${already} already in HubSpot`;
    line += `. Couldn't log ${result.failed.map(describeFailedEmail).join("; ")}`;
  } else if (logged) {
    if (already) line = `Logged ${emails(logged)} · ${already} already in HubSpot`;
    else line = logged === 1 ? "Logged to HubSpot" : `Logged ${emails(logged)} to HubSpot`;
  } else if (already) {
    line = already === 1 ? "This email is already in HubSpot" : `All ${already} emails are already in HubSpot`;
  } else {
    line = "Nothing to log in this thread";
  }

  if (result.associationErrors.length) {
    const tags = result.associationErrors.join("; ");
    line += failed ? `. Some tags failed: ${tags}` : `, but some tags failed: ${tags}`;
  }
  return line;
}

/** The popover's status line, remembered with the thread it describes. */
export interface ThreadLogStatus {
  threadId: string;
  text: string;
}

/** The status line to show for the open thread — never one left over from another thread. */
export function statusForThread(
  status: ThreadLogStatus | null,
  openThreadId: string | undefined
): string | null {
  return status && status.threadId === openThreadId ? status.text : null;
}
