import { normalizeLinkedIn } from "../identity";
export interface Notification {
  channel: "linkedin";
  identity: { kind: "linkedin"; value: string } | null;
  name: string;
  text: string;
  externalId: string;
  provenance: "notification_excerpt";
}
export function parseLinkedIn(
  subject: string,
  text: string,
  sourceId: string,
): Notification | null {
  if (!/message|invitation|connect/i.test(subject)) return null;
  const name = (
    subject.match(
      /^(.{1,120}?) (?:sent|messaged|wants|invited|has sent)/i,
    )?.[1] ??
    subject.match(/^(?:You have a |New )?message from (.{1,120})$/i)?.[1]
  )?.trim();
  if (!name) return null;
  const url = text.match(
    /https:\/\/(?:www\.)?linkedin\.com\/in\/[^\s<>"?]+/i,
  )?.[0];
  let value: string | null | undefined;
  try {
    if (url) value = normalizeLinkedIn(url);
  } catch {}
  return {
    channel: "linkedin",
    identity: value ? { kind: "linkedin", value } : null,
    name,
    text: text.trim().slice(0, 12000),
    externalId: sourceId,
    provenance: "notification_excerpt",
  };
}
