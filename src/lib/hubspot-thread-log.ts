/**
 * Log a whole Gmail thread to HubSpot: every non-draft email, oldest first, at
 * the time it was sent, skipping emails HubSpot already has. Server-only — it
 * loads attachments from Gmail.
 */
import { htmlToPlainText } from "./email-format";
import type { FullMessage } from "./google-gmail";
import { ensureHubSpotContacts, logEmailToHubSpot, searchLoggedEmails } from "./hubspot";
import type { HubSpotAssociationInput } from "./hubspot-associations";
import {
  buildEmailLogPayload,
  isDraftMessage,
  resolveCounterparty,
  resolveEmailParticipants,
  toNewContact,
  type ThreadLogResult,
} from "./hubspot-counterparty";
import { loadGmailAttachmentsForHubSpot } from "./hubspot-email-attachments";

const DAY_MS = 24 * 60 * 60 * 1000;
/** Reaches into each reply's quote header, so replies in one thread differ. */
const MATCH_KEY_LENGTH = 300;

function matchKey(plainText: string): string {
  return plainText.replace(/\s+/g, " ").trim().toLowerCase().slice(0, MATCH_KEY_LENGTH);
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Gmail ids of the messages HubSpot already has, matched by subject and text. */
async function findMessagesAlreadyInHubSpot(messages: FullMessage[]): Promise<Set<string>> {
  // HubSpot can't search for an empty subject; those emails are always logged.
  const checkable = messages.filter((message) => message.subject.trim());
  if (checkable.length === 0) return new Set();

  const sentTimes = checkable.map((message) => Date.parse(message.date)).filter(Number.isFinite);
  // Anything logged from this thread was logged after its first email was sent.
  const since = sentTimes.length ? new Date(Math.min(...sentTimes) - DAY_MS) : null;
  const found = await searchLoggedEmails(
    Array.from(new Set(checkable.map((message) => message.subject))),
    since
  );
  // Motion's logs store plain text; HubSpot's own logs only HTML. Stored text
  // must not go through htmlToPlainText again — it would strip quoted
  // "<name@domain>" addresses and the keys would never match.
  const loggedKeys = new Set(
    found.map((email) => matchKey(email.text || htmlToPlainText(email.html))).filter(Boolean)
  );
  return new Set(
    checkable
      .filter((message) => {
        const key = matchKey(htmlToPlainText(message.body || message.snippet));
        return key !== "" && loggedKeys.has(key);
      })
      .map((message) => message.id)
  );
}

export async function logThreadToHubSpot({
  messages,
  myEmail,
  fallbackCounterpartyEmail,
  associations = [],
  newContacts = [],
  skipMessageIds = [],
}: {
  /** The thread, oldest first, as `getThread` returns it. */
  messages: FullMessage[];
  myEmail: string;
  /** The counterparty the popover resolved, for mail whose headers are all the owner (calendar bookings). */
  fallbackCounterpartyEmail: string;
  /** Tags for every email in the thread. */
  associations?: HubSpotAssociationInput[];
  /** People ticked in the popover; each is linked only to the emails they're on. */
  newContacts?: Array<{ email: string; name?: string | null }>;
  /** Emails logged moments ago, which HubSpot's search may not show yet. */
  skipMessageIds?: string[];
}): Promise<ThreadLogResult | { error: string }> {
  const loggable = messages.filter((message) => !isDraftMessage(message.labels));

  let alreadyLogged: Set<string>;
  try {
    alreadyLogged = await findMessagesAlreadyInHubSpot(loggable);
  } catch (err) {
    return { error: `Couldn't check which emails are already in HubSpot: ${errorMessage(err)}` };
  }
  for (const id of skipMessageIds) alreadyLogged.add(id);

  let tickedContactIds: Map<string, string>;
  try {
    tickedContactIds = await ensureHubSpotContacts(newContacts.map(toNewContact));
  } catch (err) {
    return { error: errorMessage(err) };
  }

  const result: ThreadLogResult = { logged: [], alreadyLogged: [], failed: [], associationErrors: [] };
  for (const message of loggable) {
    if (alreadyLogged.has(message.id)) {
      result.alreadyLogged.push(message.id);
      continue;
    }
    try {
      const onThisEmail = new Set(
        resolveEmailParticipants(message, myEmail).map((person) => person.email)
      );
      const payload = buildEmailLogPayload({
        message,
        counterpartyEmail: resolveCounterparty(message, myEmail)?.email ?? fallbackCounterpartyEmail,
        myEmail,
        associations: [
          ...associations,
          // By id: HubSpot's search doesn't show a just-created contact yet.
          ...Array.from(tickedContactIds)
            .filter(([email]) => onThisEmail.has(email))
            .map(([, objectId]) => ({ objectType: "contact" as const, objectId })),
        ],
      });
      const sentAt = Date.parse(message.date);
      const logged = await logEmailToHubSpot({
        to: payload.to,
        from: payload.from,
        subject: payload.subject,
        body: payload.body,
        direction: payload.direction,
        contactEmail: payload.contactEmail,
        contactEmails: payload.contactEmails,
        toEmails: payload.toEmails,
        ccEmails: payload.ccEmails,
        associations: payload.associations,
        timestamp: Number.isFinite(sentAt) ? new Date(sentAt).toISOString() : undefined,
        attachments: await loadGmailAttachmentsForHubSpot(message.id),
      });
      if (logged.success && logged.emailId) {
        result.logged.push({ messageId: message.id, emailId: logged.emailId });
        result.associationErrors.push(...(logged.associationErrors ?? []));
      } else {
        result.failed.push({
          messageId: message.id,
          from: message.from,
          date: message.date,
          error: logged.error ?? "Failed to log",
        });
      }
    } catch (err) {
      result.failed.push({
        messageId: message.id,
        from: message.from,
        date: message.date,
        error: errorMessage(err),
      });
    }
  }
  return result;
}
