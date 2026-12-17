/**
 * Who on an email or a meeting counts toward a deal (D39). This module
 * imports nothing, so the browser's Add to pipeline card counts people as
 * the server does: never a machine address, and a group by GROUP_SIZE.
 *
 * A group is an email or a meeting with more than GROUP_SIZE people Motion
 * keeps for it, the owner not counted: a city's addendum to its plan
 * holders, or a webinar's attendees. It can still go on a deal, but none of
 * its people join the deal on their own; only a pick by hand puts them on
 * it. Exactly GROUP_SIZE people isn't a group.
 */
export const GROUP_SIZE = 10;
// Sending services' own domains: no one has an address there.
const MACHINE_HOSTS = [
  "amazonses.com",
  "bounces.google.com",
  "hubspotemail.net",
  "bcc.hubspot.com",
  "forward.hubspot.com",
  "squarespace-mail.com",
];
/**
 * A bounce, logging or no-reply address that a sending service made up, so
 * never a person. Only shapes no real address has: a real person, however
 * odd their address, must never be dropped.
 */
export function isMachineAddress(email: string): boolean {
  const [local = "", host = ""] = email.toLowerCase().split("@");
  return (
    MACHINE_HOSTS.some((h) => host === h || host.endsWith(`.${h}`)) ||
    // The recipient's own address written into a bounce address (VERP).
    /=[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}(?:=|$)/.test(local) ||
    /[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/.test(local) ||
    /[0-9a-f]{24}/.test(local) ||
    // Marketo's start with the sender's account ID: 251-OLR-958.0.114586…
    /^\d{3}-[a-z]{3}-\d{3}\.\d/.test(local) ||
    /^(?:no|do[-_.]?not)[-_.]?reply/.test(local) ||
    ["mailer-daemon", "postmaster"].includes(local)
  );
}
