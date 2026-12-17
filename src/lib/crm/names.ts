/**
 * A stand-in name: the address itself, or its part before "@" (what sync uses
 * when a calendar guest or an email header carries no display name).
 * Gmail addresses are stored without dots or +tags, so compare loosely.
 * Shared by the server and the record bubble, so it has no dependencies.
 */
export function isPlaceholderName(name: string, emails: string[]): boolean {
  const value = name.trim().toLowerCase();
  if (!value || value.includes("@")) return true;
  if (/\s/.test(value)) return false;
  const loose = (s: string) => s.replace(/\+.*$/, "").replace(/\./g, "");
  return emails.some(
    (email) => loose(value) === loose(email.toLowerCase().split("@")[0]),
  );
}
/** A name worth keeping over a placeholder: has letters and isn't one itself. */
export function isRealName(name: string, emails: string[]): boolean {
  return /\p{L}/u.test(name) && !isPlaceholderName(name, emails);
}
