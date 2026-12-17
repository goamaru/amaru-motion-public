import { domainToASCII } from "node:url";
import { parsePhoneNumberFromString } from "libphonenumber-js/min";
import { getDomain } from "tldts";

export type IdentityKind = "email" | "linkedin" | "phone";
export interface Identity {
  kind: IdentityKind;
  value: string;
}

const FREE_MAIL = new Set([
  "gmail.com",
  "googlemail.com",
  "yahoo.com",
  "yahoo.co.uk",
  "ymail.com",
  "outlook.com",
  "hotmail.com",
  "hotmail.co.uk",
  "live.com",
  "msn.com",
  "icloud.com",
  "me.com",
  "mac.com",
  "aol.com",
  "proton.me",
  "protonmail.com",
  "pm.me",
  "comcast.net",
  "verizon.net",
  "att.net",
  "sbcglobal.net",
  "bellsouth.net",
  "cox.net",
  "charter.net",
  "earthlink.net",
  "gmx.com",
  "gmx.net",
  "mail.com",
  "fastmail.com",
  "hey.com",
  "qq.com",
  "163.com",
  "yandex.com",
  "yandex.ru",
]);

/** Accept an address, not an RFC header/display-name string. Parse headers upstream. */
export function normalizeEmail(input: string): string | null {
  if (input.length > 320) return null;
  const value = input.trim().toLowerCase();
  const parts = value.split("@");
  if (parts.length !== 2) return null;
  let [local, domain] = parts;
  domain = domainToASCII(domain);
  if (
    !local ||
    local.length > 64 ||
    /[\s<>(),:;"\\]/.test(local) ||
    !domain ||
    domain.length > 253 ||
    !domain.includes(".") ||
    domain
      .split(".")
      .some((label) => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))
  )
    return null;
  if (domain === "gmail.com" || domain === "googlemail.com") {
    domain = "gmail.com";
    local = local.split("+")[0].replaceAll(".", "");
  }
  return local ? `${local}@${domain}` : null;
}

export function normalizePhone(input: string): string | null {
  if (input.length > 80 || !/^[+\d\s().-]+$/.test(input.trim())) return null;
  const phone = parsePhoneNumberFromString(input, "US");
  return phone?.isValid() && !phone.ext ? phone.number : null;
}

export function normalizeLinkedIn(input: string): string | null {
  if (input.length > 2048) return null;
  try {
    const url = new URL(input.includes("://") ? input : `https://${input}`);
    if (
      !["https:", "http:"].includes(url.protocol) ||
      url.username ||
      url.password ||
      url.port ||
      !/^(?:[a-z]{2,3}\.)?linkedin\.com$/i.test(url.hostname)
    )
      return null;
    const path = decodeURIComponent(url.pathname).replace(/\/+$/, "");
    if (!/^\/in\/[\p{L}\p{N}_-]+$/u.test(path)) return null;
    return `https://www.linkedin.com${path.toLowerCase()}`;
  } catch {
    return null;
  }
}

export function normalizeIdentity(identity: Identity): Identity | null {
  const normalize = {
    email: normalizeEmail,
    linkedin: normalizeLinkedIn,
    phone: normalizePhone,
  };
  const value = normalize[identity.kind]?.(identity.value);
  return value ? { kind: identity.kind, value } : null;
}

export function normalizeName(name: string): string {
  return name.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
}

/** Marks written over or under a letter (the Combining Diacritical Marks
 * blocks): a name is the same name without them. */
const ACCENTS =
  "\\u0300-\\u036f\\u1ab0-\\u1aff\\u1dc0-\\u1dff\\u20d0-\\u20ff\\ufe20-\\ufe2f";
const accents = new RegExp(`[${ACCENTS}]`, "g");

/** A name as names are compared: normalizeName's, without its accents, so
 * "Alexis García" and "alexis garcia" are the same name. For comparing only:
 * never shown or saved. */
export function foldName(name: string): string {
  return normalizeName(name).normalize("NFD").replace(accents, "");
}

/** SQL: foldName of a column that holds normalizeName's result. */
export const foldNameSql = (column: string) =>
  `regexp_replace(normalize(${column},NFD),'[${ACCENTS}]','','g')`;

export function registrableDomain(input: string): string | null {
  const domain = domainToASCII(input.trim().toLowerCase());
  if (!domain || /[/:@\s]/.test(domain)) return null;
  return getDomain(domain, {
    allowPrivateDomains: true,
    validateHostname: true,
  });
}

export function workDomain(email: string): string | null {
  const normalized = normalizeEmail(email);
  if (!normalized) return null;
  const domain = registrableDomain(normalized.split("@")[1]);
  return domain && !FREE_MAIL.has(domain) && domain !== "goamaru.com"
    ? domain
    : null;
}
