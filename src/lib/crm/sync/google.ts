import type { gmail_v1, calendar_v3 } from "googleapis";
import { getGmailClient } from "@/lib/google-gmail";
import { getCalendarClient } from "@/lib/google-calendar";
import { runCrmGmailRead } from "./quota";
import { htmlToPlainText } from "@/lib/email-format";
import { zonedDateTimeToDate } from "@/lib/time-zones";
import { normalizeEmail } from "../identity";
import {
  RESTORED_VERSION,
  sourceErrorCode,
  TRASHED_VERSION,
  type CrmSourceClient,
  type SourceMessage,
  type SourceEvent,
} from "./contracts";
function bodyText(part: gmail_v1.Schema$MessagePart | undefined): string {
  if (!part) return "";
  const children = part.parts ?? [];
  const plain = children
    .filter((p) => p.mimeType === "text/plain")
    .map(bodyText)
    .join("\n");
  if (plain) return plain;
  if (part.body?.data) {
    const text = Buffer.from(part.body.data, "base64url").toString("utf8");
    return part.mimeType === "text/html"
      ? htmlToPlainText(text)
      : part.mimeType === "text/plain"
        ? text
        : "";
  }
  return children.map(bodyText).filter(Boolean).join("\n");
}
export function sourceMessage(m: gmail_v1.Schema$Message): SourceMessage {
  if (!m.id || !m.threadId || !m.internalDate)
    throw new Error("Incomplete Gmail source");
  const h = new Map(
    (m.payload?.headers ?? []).map((x) => [
      x.name?.toLowerCase(),
      x.value ?? "",
    ]),
  );
  return {
    id: m.id,
    threadId: m.threadId,
    version: m.historyId ?? m.internalDate,
    labels: m.labelIds ?? [],
    sentAt: new Date(Number(m.internalDate)).toISOString(),
    headers: {
      from: h.get("from") ?? "",
      to: h.get("to") ?? "",
      cc: h.get("cc") ?? "",
      subject: h.get("subject") ?? "",
      autoSubmitted: h.get("auto-submitted"),
      precedence: h.get("precedence"),
      listUnsubscribe: h.get("list-unsubscribe"),
      contentType: h.get("content-type"),
    },
    text: bodyText(m.payload).slice(0, 120000),
  };
}
function eventDate(
  part: calendar_v3.Schema$EventDateTime | null | undefined,
): string {
  if (part?.dateTime) return new Date(part.dateTime).toISOString();
  if (part?.date) {
    const [year, month, day] = part.date.split("-").map(Number);
    return zonedDateTimeToDate(
      { year, month, day, hour: 0, minute: 0 },
      part.timeZone ?? "America/New_York",
    ).toISOString();
  }
  return "1970-01-01T00:00:00.000Z";
}
export function sourceEvent(e: calendar_v3.Schema$Event): SourceEvent {
  if (!e.id) throw new Error("Calendar event is missing its ID");
  return {
    id: e.id,
    version: e.etag ?? e.updated ?? e.status ?? "unknown",
    title: e.summary ?? "Meeting",
    startsAt: eventDate(e.start),
    endsAt: eventDate(e.end),
    status: e.status ?? "confirmed",
    organizer: normalizeEmail(e.organizer?.email ?? "") ?? "",
    organizerSelf: e.organizer?.self ?? false,
    selfResponse: e.attendees?.find((a) => a.self)?.responseStatus ?? null,
    attendees: (e.attendees ?? []).flatMap((a) => {
      const email = normalizeEmail(a.email ?? "");
      return email
        ? [
            {
              email,
              name: a.displayName ?? email.split("@")[0],
              self: !!a.self,
              resource: !!a.resource,
              response: a.responseStatus ?? "needsAction",
            },
          ]
        : [];
    }),
  };
}
// Reading, archiving, starring or labelling a message changes nothing the CRM
// keeps. These labels decide whether a message counts at all.
const COUNTED_LABELS = new Set([
  "SENT",
  "DRAFT",
  "SPAM",
  "TRASH",
  "CATEGORY_PROMOTIONS",
  "CATEGORY_SOCIAL",
  "CATEGORY_UPDATES",
  "CATEGORY_FORUMS",
]);
function threadMessages(thread: gmail_v1.Schema$Thread): SourceMessage[] {
  return (thread.messages ?? [])
    .map(sourceMessage)
    .sort((a, b) => a.sentAt.localeCompare(b.sentAt));
}
/** One thread through the CRM's share of the mailbox allowance, for a send
 * from Motion; it needs no Calendar client. */
export async function crmGmailThread(
  id: string,
  signal: AbortSignal,
): Promise<SourceMessage[]> {
  const gmail = await getGmailClient();
  const res = await runCrmGmailRead(signal, () =>
    gmail.users.threads.get(
      { userId: "me", id, format: "full" },
      { signal, timeout: 15000, retry: false },
    ),
  );
  return threadMessages(res.data);
}
export async function googleSources(
  signal: AbortSignal,
): Promise<CrmSourceClient> {
  const [gmail, calendar] = await Promise.all([
    getGmailClient(),
    getCalendarClient(),
  ]);
  const options = { signal, timeout: 15000, retry: false };
  const run = <T>(fn: () => Promise<T>) => {
    signal.throwIfAborted();
    return runCrmGmailRead(signal, fn);
  };
  return {
    async profile() {
      const profile = await run(() =>
        gmail.users.getProfile({ userId: "me" }, options),
      );
      const email = normalizeEmail(profile.data.emailAddress ?? "");
      if (!email || !profile.data.historyId)
        throw new Error("Mailbox profile is incomplete");
      return { email, historyId: profile.data.historyId, aliases: [email] };
    },
    async listMessages(after, before, pageToken) {
      const res = await run(() =>
        gmail.users.messages.list(
          {
            userId: "me",
            q: `after:${after} before:${before} -in:spam -in:trash -in:drafts`,
            maxResults: 100,
            pageToken: pageToken ?? undefined,
          },
          options,
        ),
      );
      return {
        ids: (res.data.messages ?? []).flatMap((m) => (m.id ? [m.id] : [])),
        pageToken: res.data.nextPageToken ?? null,
      };
    },
    async history(cursor, pageToken) {
      const res = await run(() =>
        gmail.users.history.list(
          {
            userId: "me",
            startHistoryId: cursor,
            maxResults: 100,
            pageToken: pageToken ?? undefined,
          },
          options,
        ),
      );
      const items = new Map<string, string>();
      for (const h of res.data.history ?? []) {
        const version = h.id ?? res.data.historyId ?? cursor;
        const note = (
          m: gmail_v1.Schema$Message | null | undefined,
          at = version,
        ) => {
          if (m?.id) items.set(m.id, at);
        };
        const counted = (labels: string[] | null | undefined) =>
          labels?.some((label) => COUNTED_LABELS.has(label));
        // Not h.messages: it lists every message touched, label changes included.
        for (const x of h.messagesAdded ?? []) note(x.message);
        for (const x of h.messagesDeleted ?? []) note(x.message);
        // Moving to Trash or Spam only stops a message counting: the history
        // says so, and its next change is downloaded as before.
        for (const x of h.labelsAdded ?? [])
          if (counted(x.labelIds))
            note(
              x.message,
              x.labelIds?.some((label) => label === "TRASH" || label === "SPAM")
                ? TRASHED_VERSION + version
                : version,
            );
        // Out of Trash or Spam is downloaded like any change, and says whose
        // doing it was: his own.
        for (const x of h.labelsRemoved ?? [])
          if (counted(x.labelIds))
            note(
              x.message,
              x.labelIds?.some((label) => label === "TRASH" || label === "SPAM")
                ? RESTORED_VERSION + version
                : version,
            );
      }
      return {
        items: [...items].map(([id, version]) => ({ id, version })),
        pageToken: res.data.nextPageToken ?? null,
        cursor: res.data.historyId ?? cursor,
      };
    },
    async message(id) {
      const res = await run(() =>
        gmail.users.messages.get({ userId: "me", id, format: "full" }, options),
      );
      return sourceMessage(res.data);
    },
    async thread(id) {
      const res = await run(() =>
        gmail.users.threads.get({ userId: "me", id, format: "full" }, options),
      );
      return threadMessages(res.data);
    },
    async moveToSpam(id) {
      // Paced and paused with the reads: it spends the same allowance.
      await run(() =>
        gmail.users.messages.modify(
          {
            userId: "me",
            id,
            requestBody: { addLabelIds: ["SPAM"], removeLabelIds: ["INBOX"] },
          },
          options,
        ),
      );
    },
    async calendarPage(input) {
      signal.throwIfAborted();
      const res = await calendar.events.list(
        {
          calendarId: "primary",
          singleEvents: true,
          showDeleted: true,
          maxResults: 100,
          pageToken: input.pageToken ?? undefined,
          ...(input.cursor
            ? { syncToken: input.cursor }
            : { timeMin: input.after, timeMax: input.before }),
        },
        options,
      );
      return {
        events: (res.data.items ?? []).map(sourceEvent),
        pageToken: res.data.nextPageToken ?? null,
        cursor: res.data.nextSyncToken ?? null,
      };
    },
    async event(id) {
      signal.throwIfAborted();
      return sourceEvent(
        (
          await calendar.events.get(
            { calendarId: "primary", eventId: id },
            options,
          )
        ).data,
      );
    },
    async draftPage(pageToken) {
      const page = await run(() =>
        gmail.users.drafts.list(
          { userId: "me", maxResults: 50, pageToken: pageToken ?? undefined },
          options,
        ),
      );
      const items: Array<{ id: string; to: string }> = [];
      for (const draft of page.data.drafts ?? []) {
        if (!draft.id) continue;
        let full;
        try {
          full = await run(() =>
            gmail.users.drafts.get(
              { userId: "me", id: draft.id!, format: "metadata" },
              options,
            ),
          );
        } catch (error) {
          // Sent or deleted since the list was read: it's no draft any more.
          if ([404, 410].includes(Number(sourceErrorCode(error)))) continue;
          throw error;
        }
        const headers = full.data.message?.payload?.headers ?? [];
        items.push({
          id: draft.id,
          to: headers
            .filter((h) => ["to", "cc"].includes(h.name?.toLowerCase() ?? ""))
            .map((h) => h.value ?? "")
            .join(","),
        });
      }
      return { items, pageToken: page.data.nextPageToken ?? null };
    },
  };
}
