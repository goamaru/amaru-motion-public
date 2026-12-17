/**
 * Pure helpers for resolving a counterparty from an automated calendar email
 * when the headers are all-self. The async event lookup that uses these lives in
 * the component (needs the calendar API).
 */

export function pickNonSelfAttendee(attendees: string[], myEmail: string): string | null {
  const me = myEmail.trim().toLowerCase();
  for (const a of attendees) {
    const email = a.trim();
    if (email && email.toLowerCase() !== me) return email;
  }
  return null;
}

/** Extract a Google Meet code (e.g. "bdh-nznm-jww") from an email body, if any. */
export function extractMeetCode(body: string): string | null {
  const m = body.match(/meet\.google\.com\/([a-z]{3}-[a-z]{4}-[a-z]{3})/i);
  return m ? m[1] : null;
}
