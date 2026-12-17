import { normalizeEmail, registrableDomain } from "./identity";
import { AUTO_REPLY_SUBJECT } from "./auto-replies";
export interface SourceHeaders {
  from: string;
  to: string;
  cc: string;
  subject: string;
  autoSubmitted?: string;
  precedence?: string;
  listUnsubscribe?: string;
  contentType?: string;
}
export function addresses(
  value: string,
): Array<{ email: string; name: string }> {
  return value.split(/,(?=(?:[^\"]*\"[^\"]*\")*[^\"]*$)/).flatMap((part) => {
    const match = part.match(
      /<?([A-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Z0-9.-]+\.[A-Z]{2,})>?/i,
    );
    if (!match) return [];
    try {
      const email = normalizeEmail(match[1]);
      if (!email) return [];
      return [
        {
          email,
          name:
            part
              .replace(match[0], "")
              .replace(/[<>\"]/g, "")
              .trim() || match[1].split("@")[0],
        },
      ];
    } catch {
      return [];
    }
  });
}
// Kept beside GROUP_SIZE, so the browser counts people as the server does.
export { isMachineAddress } from "./email-people";
export function messageKind(
  h: SourceHeaders,
): "human" | "out_of_office" | "delivery_report" | "automated" {
  if (
    /delivery[ -](status|failure)|undeliver|returned mail|mailer-daemon/i.test(
      h.subject + " " + h.from,
    ) ||
    /delivery-status/i.test(h.contentType ?? "")
  )
    return "delivery_report";
  if (AUTO_REPLY_SUBJECT.test(h.subject)) return "out_of_office";
  if (
    (h.autoSubmitted && h.autoSubmitted.toLowerCase() !== "no") ||
    /auto.?reply/i.test(h.from)
  )
    return "automated";
  return "human";
}
// The Amaru Career Toolkit sends its welcome, drip and account mail through
// the user's own Gmail (job-toolkit src/lib/toolkit/email.ts and
// program/communications.ts), so it reads as mail the user wrote. Each has one
// of these subjects and goes out under the name "Amaru" (a client's welcome:
// "BrightLab | Amaru Career Toolkit"; retired mail: "Amaru Toolkit"), or
// carries the toolkit's footer or its program link.
// Subjects no one but the toolkit writes, retired ones included: old threads
// keep them. The CRM stores no sender name or body, so these alone find its
// mail saved before this rule (archiveSavedToolkitThreads, in Postgres).
export const TOOLKIT_ONLY_SUBJECT =
  /^(?:you['’]re in\. here is how to use the amaru career toolkit|let['’]s break this down into one simple step|the hardest part is where the magic happens|your application memory is |your program access ends on |your (?:career hub|job search manager) is (?:still saved until|deleted on) |you['’]re approved! access the amaru career toolkit|verify your email to access the amaru career toolkit)/i;
// The program's notices, under subjects anyone could write.
const TOOLKIT_SUBJECT = new RegExp(
  `${TOOLKIT_ONLY_SUBJECT.source}|^(?:your invitation to |your request to join )`,
  "i",
);
const TOOLKIT_SENDER = /^amaru(?: toolkit)?$|\| amaru career toolkit$/i;
const TOOLKIT_TEXT =
  /amaru\. all rights reserved\.|\.goamaru\.com\/program\/join\//i;
export function isToolkitEmail(
  m: { headers: SourceHeaders; text: string },
  own: string[],
): boolean {
  const sender = addresses(m.headers.from)[0];
  return (
    !!sender &&
    (own.includes(sender.email) || sender.email.endsWith("@goamaru.com")) &&
    TOOLKIT_SUBJECT.test(m.headers.subject.trim()) &&
    (TOOLKIT_SENDER.test(sender.name) || TOOLKIT_TEXT.test(m.text))
  );
}
export function sourceChannel(from: string): "linkedin" | "email" {
  if (
    addresses(from).some((a) =>
      /@(?:[a-z0-9-]+\.)*linkedin\.com$/.test(a.email),
    )
  )
    return "linkedin";
  return "email";
}
/** Whether a Never track entry covers this address: the address itself or,
 * for a domain, anyone at it or under it. */
export function neverTracked(
  email: string,
  entry: { kind: string; value: string },
): boolean {
  return entry.kind === "email"
    ? entry.value === email
    : entry.value === registrableDomain(email.split("@")[1] ?? "") ||
        email.endsWith("@" + entry.value);
}
/** Mail the CRM never reads for its labels: a draft, or anything in Trash
 * or Spam. */
export const labelExcluded = (labels: string[]): boolean =>
  labels.some((l) => ["SPAM", "TRASH", "DRAFT"].includes(l));
export function filterMessage(
  h: SourceHeaders,
  labels: string[],
  hasSent: boolean,
  never: Array<{ kind: string; value: string }>,
  own: string[],
  toolkitThread = false,
): string | null {
  const participants = [
    ...addresses(h.from),
    ...addresses(h.to),
    ...addresses(h.cc),
  ];
  // Texts stay out of the CRM (D26): Voice relays forwarded texts and replies.
  if (participants.some((p) => p.email.endsWith("@txt.voice.google.com")))
    return "google_voice";
  // The toolkit's mail and its whole thread, replies included (user, 2026-10-20).
  if (toolkitThread) return "amaru_toolkit";
  if (participants.some((p) => never.some((n) => neverTracked(p.email, n))))
    return "never_track";
  if (
    participants.length &&
    participants.every(
      (p) => p.email.endsWith("@goamaru.com") || own.includes(p.email),
    )
  )
    return "internal";
  if (labelExcluded(labels)) return "label_excluded";
  if (
    sourceChannel(h.from) === "linkedin" &&
    !/message|invit|connect/i.test(h.subject)
  )
    return "non_message_notification";
  if (sourceChannel(h.from) !== "email") return null;
  if (messageKind(h) !== "human") return null;
  if (
    !hasSent &&
    (h.listUnsubscribe ||
      /bulk|list|junk/i.test(h.precedence ?? "") ||
      /no.?reply|noreply/i.test(h.from) ||
      labels.some((l) =>
        [
          "CATEGORY_PROMOTIONS",
          "CATEGORY_SOCIAL",
          "CATEGORY_UPDATES",
          "CATEGORY_FORUMS",
        ].includes(l),
      ))
  )
    return "bulk";
  return null;
}
