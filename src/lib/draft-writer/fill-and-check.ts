import { formatSlotLabel, type OfferedOption, type TimesPlan } from "@/lib/draft-writer/find-times";
import type { TheirTimeCheck } from "@/lib/draft-writer/their-times";
import type { TimesState, WrittenReply } from "@/lib/draft-writer/write-pass";

export interface FilledReply {
  before: string;
  offer: string;
  after: string;
  draft: string;
  usedOptions: OfferedOption[];
  accepted?: TheirTimeCheck;
}

export type FillResult = { ok: true; filled: FilledReply } | { ok: false; problems: string[] };

/** What the draft may repeat: the conversation and his notes, and the links he shares. */
interface Allowed {
  texts: string[];
  urls: string[];
}

/** How a problem says to fix a stray: by marker where the reply has one for it, otherwise by leaving it out. */
interface Wording {
  /** The reply can offer the calendar link as {{LINK}}. */
  linkMarker: boolean;
  /** The reply can offer times by marker. */
  timeMarkers: boolean;
}

const PARTS = ["before", "offer", "after"] as const;
const MARKER = /\{\{([^{}]*)\}\}/g;
const KNOWN_MARKER = /^(?:T[1-3]|P[1-3]|LINK)$/i;
const LEAVE_OFFER_EMPTY = "Leave the offer paragraph empty; no times can be offered here.";

// The plan's patterns (the domain one ends at a word boundary, so "example.community" is no link).
// In the scan, earlier ones win where two matches overlap, so "3:00 PM" is one time.
const AM_PM = /\b(1[0-2]|0?[1-9])(?::([0-5]\d))?\s?(a\.?m\.?|p\.?m\.?)(?![a-z])/gi;
const CLOCK = /\b([01]?\d|2[0-3]):([0-5]\d)\b/g;
const NOON = /\bnoon\b/gi;
const O_CLOCK = /\b(1[0-2]|[1-9])\s*o['’]clock\b/gi;
// A bare hour is a time only with a word after it that makes it one, like "at 3 or" or "at 3 ET".
const AT_HOUR = /\bat\s+(1[0-2]|[1-9])(?=\s*(?:[.,;!?)](?!\d)|$)|\s+(?:or|instead|works?|doesn't|on|then|tomorrow|today|next|this|et|est|edt|ct|cst|cdt|mt|mst|mdt|pt|pst|pdt|eastern|central|mountain|pacific)\b)/gim;
// "around 2 tomorrow" or "by 5." is a time; "after 2 years" and "around 5 people" aren't.
const NEAR_HOUR = /\b(?:around|about|after|before|by|until|till|near)\s+(1[0-2]|[1-9])(?=\s*(?:[.,;!?)](?!\d)|$|[ap]\.?m\b|o['’]clock\b)|\s+(?:or|on|tomorrow|today|tonight|next|this|work|works|et|est|edt|ct|cst|cdt|mt|mst|mdt|pt|pst|pdt|eastern|central|mountain|pacific)\b)/gim;
// Their times are read more widely: reading more of theirs only lets the draft repeat more of them.
// Any "at 2", "from 2" or "between 2"; the 2 in "2-4pm", "2 to 4 pm" or "2 or 3pm"; the 3 in "at 2 or 3" or "from 2 to 3".
const THEIR_HOUR = /\b(?:at(?=\s+(?:1[0-2]|[1-9])\b(?![.,]\d|\s*%|\s+of\b))|(?:from|between)(?=\s+(?:1[0-2]|[1-9])(?::[0-5]\d)?\s*(?:-|–|—|to|and)\s*(?:1[0-2]|0?[1-9])(?::[0-5]\d)?(?:\s?[ap]\.?m\b|\s*o['’]clock|\s*(?:[.,;!?)](?!\d)|$)|\s+(?:or|on|works?|tomorrow|today|next|this|et|est|edt|ct|cst|cdt|mt|mst|mdt|pt|pst|pdt|eastern|central|mountain|pacific)\b)))\s+(1[0-2]|[1-9])\b/gim;
const THEIR_RANGE_START = /\b(1[0-2]|0?[1-9])(?=\s*(?:-|–|—|to|or|and)\s*(?:1[0-2]|0?[1-9])(?::[0-5]\d)?\s?[ap]\.?m\b)/gi;
const THEIR_RANGE_END = /(?<=\b(?:at|from|between)\s+(?:1[0-2]|[1-9])(?::[0-5]\d)?\s*(?:-|–|—|to|or|and)\s*)(1[0-2]|0?[1-9])\b(?=\s*(?:[ap]\.?m\b|o['’]clock|[.,;!?)](?!\d)|$)|\s+(?:or|on|works?|tomorrow|today|next|this|et|est|edt|ct|cst|cdt|mt|mst|mdt|pt|pst|pdt|eastern|central|mountain|pacific)\b)/gim;
const WEEKDAY = /\b(mon|tues|wednes|thurs|fri|satur|sun)days?\b/gi;
// Mon to Fri only: "sat" and "sun" are everyday words, and "c'mon" isn't Monday.
const SHORT_WEEKDAY = /(?<!['’])\b(mon|tues?|wed|thu(?:rs?)?|fri)\b/gi;
const SHORT_WEEKDAYS: Record<string, string> = { mon: "mon", tue: "tues", wed: "wednes", thu: "thurs", fri: "fri" };
// "today" is left out: a reply says it for other reasons.
const RELATIVE_DAYS = ["later this week", "early next week", "this morning", "this afternoon", "this evening", "this week", "next week", "tomorrow", "tonight"];
// Longest first, so "early next week" is one phrase.
const RELATIVE_DAY = new RegExp(String.raw`\b(?:${RELATIVE_DAYS.map((phrase) => phrase.replace(/ /g, String.raw`\s+`)).join("|")})\b`, "gi");
const MONTH_DATE = /\b(jan(uary)?|feb(ruary)?|mar(ch)?|apr(il)?|may|june?|july?|aug(ust)?|sep(t(ember)?)?|oct(ober)?|nov(ember)?|dec(ember)?)\.?\s+(\d{1,2})(st|nd|rd|th)?\b/gi;
// The second day in "Dec 16 or 17" or "Dec 16–17".
const MONTH_DATE_AND = /(?<=\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?\s+\d{1,2}(?:st|nd|rd|th)?\s*(?:-|–|—|or|and|to|&)\s*)(\d{1,2})(?:st|nd|rd|th)?\b/gi;
// "16 Dec" or "16th of December"; "3 may join" is no date.
const DAY_MONTH = /\b(\d{1,2})(?:st|nd|rd|th)?\s+(?:of\s+)?(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may(?![ \t]+[a-z])|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\b/gi;
const DAY_OF_MONTH = /\b(?:on|by|before|after|until)\s+the\s+(\d{1,2})(st|nd|rd|th)\b/gi;
// "Does the 16th work?" or "the week of the 14th"; before any other word it's no day, like "the 2nd year" or "the 3rd party".
const THE_ORDINAL = /\bthe\s+(3[01]|[12]\d|0?[1-9])(?:st|nd|rd|th)\b(?=\s*(?:[.,;:!?)\]"'”’—–-]|$)|\s+(?:work|works|at|or|and|from|through|to|between|in|is|would|could|instead|morning|afternoon|evening)\b)/gim;
// 12/16, 12/16/26 or 12/16/2026; "24/7", "3/4 of the team" and "1/2%" are no dates.
const NUMBER_DATE = /(?<![/.])\b(1[0-2]|0?[1-9])\/(3[01]|[12]\d|0?[1-9])(?:\/(?:\d{4}|\d{2}))?\b(?!\/|[.,]\d|\s*%|\s+of\b)/gi;
const ISO_DATE = /\b\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])(?!\d)/g;
// A link ends at a space, a quote, an angle or square bracket, a dash or an ellipsis: "…/post-a-job—it" is "…/post-a-job".
const URL = /https?:\/\/[^\s"'<>\]”’—–…]+/gi;
const WWW = /\bwww\.[^\s"'<>\]”’—–…]+/gi;
const DOMAIN = /\b[a-z0-9-]+(\.[a-z0-9-]+)*\.(com|org|net|io|co|edu|gov|ai|app|me|us)\b(\/[^\s"'<>\]”’—–…]*)?/gi;
// A path makes a dotted word a link on any ending, like "bit.ly/3xYz" or "amaru.dev/jobs". The name before the
// ending has two letters or more and the ending is letters, so "M.Sc/MBA" and "4.5/5" stay words; "js" and "ts"
// are code, not domains, so "Node.js/React" does too.
const PATH_LINK = /\b(?:[a-z0-9-]+\.)*[a-z0-9-]{2,}\.(?!(?:js|ts)\/)[a-z]{2,}\/[^\s"'<>\]”’—–…]*/gi;
const EMAIL = /(?<![a-z0-9._%+-])[a-z0-9._%+-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+/gi;
const WORD = /[a-z0-9.-]+/gi;
const TRAILING = /[.,;:!?)]+$/;
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

interface Span {
  index: number;
  end: number;
}

type Finding =
  | { kind: "time"; index: number; typed: string; minutes: number[] }
  | { kind: "day"; index: number; typed: string; day: string }
  | { kind: "date"; index: number; typed: string; month: number | null; date: number }
  /** bare: a domain-like word with no scheme, "www." or path, like "ASP.NET" or "acme.org". */
  | { kind: "link"; index: number; typed: string; bare: boolean };

const overlaps = (a: Span, b: Span) => a.index < b.end && b.index < a.end;
const spanOf = (match: RegExpExecArray): Span => ({ index: match.index, end: match.index + match[0].length });
const unique = (items: string[]) => [...new Set(items)];

/** An hour written without am or pm could be either. */
const eitherHalf = (hour: number, minute: number) => [(hour % 12) * 60 + minute, (hour % 12 + 12) * 60 + minute];

/** Clock times, days and dates outside the blocked spans; theirs also reads their times more widely. */
function scan(text: string, blocked: Span[], theirs = false): Finding[] {
  const taken = [...blocked];
  const found: Finding[] = [];
  const read = (pattern: RegExp, toFinding: (match: RegExpExecArray) => Finding) => {
    for (const match of text.matchAll(pattern)) {
      const span = spanOf(match);
      if (taken.some((other) => overlaps(span, other))) continue;
      taken.push(span);
      found.push(toFinding(match));
    }
  };
  const time = (match: RegExpExecArray, minutes: number[], typed = match[0]): Finding => ({ kind: "time", index: match.index, typed, minutes });
  const hour = (match: RegExpExecArray) => time(match, eitherHalf(Number(match[1]), 0));
  const day = (match: RegExpExecArray, key: string): Finding => ({ kind: "day", index: match.index, typed: match[0], day: key });
  const date = (match: RegExpExecArray, month: string | null, dayOfMonth: number, typed = match[0]): Finding => ({
    kind: "date", index: match.index, typed, month: month ? MONTHS.indexOf(month.slice(0, 3).toLowerCase()) + 1 : null, date: dayOfMonth,
  });

  read(AM_PM, (m) => time(
    m,
    [(Number(m[1]) % 12 + (/^p/i.test(m[3]) ? 12 : 0)) * 60 + Number(m[2] ?? 0)],
    // "3pm." quotes as "3pm": the period is the sentence's. "3 p.m." keeps its own.
    /[ap]m\.$/i.test(m[0]) ? m[0].slice(0, -1) : m[0],
  ));
  read(CLOCK, (m) => {
    const hours = Number(m[1]);
    const minute = Number(m[2]);
    return time(m, hours >= 1 && hours <= 12 ? eitherHalf(hours, minute) : [hours * 60 + minute]);
  });
  read(NOON, (m) => time(m, [12 * 60]));
  read(O_CLOCK, hour);
  read(AT_HOUR, hour);
  read(NEAR_HOUR, hour);
  read(WEEKDAY, (m) => day(m, m[1].toLowerCase()));
  read(SHORT_WEEKDAY, (m) => day(m, SHORT_WEEKDAYS[m[1].slice(0, 3).toLowerCase()]));
  read(RELATIVE_DAY, (m) => day(m, m[0].toLowerCase().replace(/\s+/g, " ")));
  read(MONTH_DATE, (m) => date(m, m[1], parseInt(m[0].replace(/^\D+/, ""), 10)));
  read(MONTH_DATE_AND, (m) => date(m, m[1], Number(m[2])));
  read(DAY_MONTH, (m) => date(m, m[2], Number(m[1])));
  // Quoted as "the 16th", without the word before it.
  read(DAY_OF_MONTH, (m) => date(m, null, Number(m[1]), m[0].replace(/^\S+\s+/, "")));
  read(THE_ORDINAL, (m) => date(m, null, Number(m[1])));
  read(NUMBER_DATE, (m) => date(m, MONTHS[Number(m[1]) - 1], Number(m[2])));
  read(ISO_DATE, (m) => date(m, MONTHS[Number(m[1]) - 1], Number(m[2])));
  // Last, so their wider reading only adds to what the draft's reading of the same text finds: "Dec 9 - 10am" keeps Dec 9.
  if (theirs) [THEIR_HOUR, THEIR_RANGE_START, THEIR_RANGE_END].forEach((pattern) => read(pattern, hour));
  return found;
}

function emailsIn(text: string): Span[] {
  return [...text.matchAll(EMAIL)].map(spanOf);
}

interface FoundLink extends Span {
  link: string;
  bare: boolean;
}

/**
 * Links as typed, trailing punctuation trimmed. A domain inside a link is no link of its own, nor is a bare one
 * inside an email address; a link with a path stays a link even when an address sits in it.
 */
function findLinks(text: string, emails: Span[]): FoundLink[] {
  const found: FoundLink[] = [];
  for (const pattern of [URL, WWW, DOMAIN, PATH_LINK]) {
    for (const match of text.matchAll(pattern)) {
      const span = spanOf(match);
      const link = match[0].replace(TRAILING, "");
      const bare = pattern === DOMAIN && !link.replace(/\/$/, "").includes("/");
      if (found.some((other) => overlaps(span, other))) continue;
      if (bare && (text[match.index - 1] === "@" || emails.some((email) => overlaps(span, email)))) continue;
      found.push({ ...span, link, bare });
    }
  }
  return found.sort((a, b) => a.index - b.index);
}

/** The dotted words a text uses, like "asp.net" or "acme.org", compared the way links are. */
function dottedWordsIn(text: string): string[] {
  return [...text.matchAll(WORD)]
    .map((match) => normalizeLink(match[0].replace(/^[.-]+|[.-]+$/g, "")))
    .filter((word) => word.includes("."));
}

export function linksIn(text: string): string[] {
  return unique(findLinks(text, emailsIn(text)).map((found) => found.link));
}

/** Without the scheme, the trailing punctuation or slash, and www; the host lowercased, the path as typed. */
function normalizeLink(link: string): string {
  const bare = link.replace(TRAILING, "").replace(/\/$/, "").replace(/^https?:\/\//i, "");
  const pathStart = bare.search(/[/?#]/);
  const host = (pathStart < 0 ? bare : bare.slice(0, pathStart)).toLowerCase().replace(/^www\./, "");
  return pathStart < 0 ? host : host + bare.slice(pathStart);
}

function problemFor(finding: Finding, wording: Wording): string {
  switch (finding.kind) {
    case "time":
      return wording.timeMarkers
        ? `"${finding.typed}" isn't one of the times given. Offer times only by marker.`
        : `"${finding.typed}" isn't a time the conversation or his notes mention. Leave it out.`;
    case "day":
    case "date":
      return wording.timeMarkers
        ? `"${finding.typed}" isn't a day the conversation mentions. Offer days only by marker.`
        : `"${finding.typed}" isn't a day the conversation or his notes mention. Leave it out.`;
    case "link":
      return wording.linkMarker
        ? `The link "${finding.typed}" isn't one Arturo shares. Use {{LINK}} or a link from About you.`
        : `The link "${finding.typed}" isn't one Arturo shares. Use only a link from About you or his notes.`;
  }
}

/** Reads the allowed text once, for checking any number of texts against it. */
function strayCheck(allowed: Allowed, wording: Wording): (text: string) => string[] {
  const minutes = new Set<number>();
  const days = new Set<string>();
  const dates = new Set<string>();
  // No link spans here: a time inside one of their links only widens what may be repeated.
  for (const finding of allowed.texts.flatMap((text) => scan(text.toLowerCase(), [], true))) {
    if (finding.kind === "time") finding.minutes.forEach((minute) => minutes.add(minute));
    if (finding.kind === "day") {
      days.add(finding.day);
      // "early next week" also says "next week".
      RELATIVE_DAYS.filter((phrase) => finding.day.includes(phrase)).forEach((phrase) => days.add(phrase));
    }
    if (finding.kind === "date") {
      dates.add(`${finding.date}`);
      if (finding.month) dates.add(`${finding.month}/${finding.date}`);
    }
  }
  const urls = new Set(allowed.urls.map(normalizeLink));
  const words = new Set(allowed.texts.flatMap(dottedWordsIn));

  const isAllowed = (finding: Finding): boolean => {
    switch (finding.kind) {
      case "time":
        return finding.minutes.some((minute) => minutes.has(minute));
      case "day":
        return days.has(finding.day);
      case "date":
        return dates.has(finding.month ? `${finding.month}/${finding.date}` : `${finding.date}`);
      case "link": {
        const link = normalizeLink(finding.typed);
        // A bare one the allowed text uses is a word, like "ASP.NET"; a scheme, "www." or a path makes it a link.
        return urls.has(link) || (finding.bare && words.has(link));
      }
    }
  };

  return (text) => {
    const emails = emailsIn(text);
    const links = findLinks(text, emails);
    const findings: Finding[] = [
      ...scan(text, [...emails, ...links]),
      ...links.map((found): Finding => ({ kind: "link", index: found.index, typed: found.link, bare: found.bare })),
    ].sort((a, b) => a.index - b.index);
    return unique(findings.filter((finding) => !isAllowed(finding)).map((finding) => problemFor(finding, wording)));
  };
}

/**
 * Each time, day, date or link the text types that the conversation, his notes and his links don't have.
 * A link problem points to {{LINK}} unless linkMarker is false, for a reply that can't offer the calendar link;
 * a time or day problem points to the markers unless timeMarkers is false, for a reply that can't offer times.
 */
export function findStrayTimesAndLinks(text: string, allowed: Allowed, options?: { linkMarker?: boolean; timeMarkers?: boolean }): string[] {
  return strayCheck(allowed, { linkMarker: options?.linkMarker ?? true, timeMarkers: options?.timeMarkers ?? true })(text);
}

interface Marker {
  index: number;
  typed: string;
  /** "T1" to "T3", "P1" to "P3" or "LINK"; null for an unknown marker. */
  ref: string | null;
  inOffer: boolean;
}

/** Each part's markers in order. A word with a brace outside a whole marker, like "{T1}" or "{{T1}", is an unknown one. */
function markersIn(reply: WrittenReply): Marker[] {
  return PARTS.flatMap((part) => {
    const text = reply[part];
    const inOffer = part === "offer";
    const whole = [...text.matchAll(MARKER)];
    const markers: Marker[] = whole.map((match) => ({
      index: match.index, typed: match[0], ref: KNOWN_MARKER.test(match[1]) ? match[1].toUpperCase() : null, inOffer,
    }));
    const strayBraces = [...text.matchAll(/[{}]/g)].map(spanOf).filter((brace) => !whole.some((match) => overlaps(brace, spanOf(match))));
    if (strayBraces.length > 0) {
      for (const word of text.matchAll(/\S+/g)) {
        if (!strayBraces.some((brace) => overlaps(brace, spanOf(word)))) continue;
        markers.push({ index: word.index, typed: word[0].replace(/^\(+/, "").replace(TRAILING, ""), ref: null, inOffer });
      }
    }
    return markers.sort((a, b) => a.index - b.index);
  });
}

const acceptable = (check: TheirTimeCheck) => check.status === "free" || check.status === "held_for_them";

function markerProblems(reply: WrittenReply, times: TimesState, markers: Marker[]): string[] {
  const problems = markers.filter((marker) => !marker.ref).map((marker) => `Unknown marker ${marker.typed}. Use only the markers given.`);
  const known = markers.filter((marker) => marker.ref);
  const hasOffer = reply.offer.trim() !== "";
  if (times.kind !== "plan") {
    if (hasOffer || known.length > 0) problems.push(LEAVE_OFFER_EMPTY);
    return problems;
  }

  const { plan } = times;
  const refs = unique(markers.flatMap((marker) => (marker.ref ? [marker.ref] : [])));
  const timesUsed = refs.filter((ref) => ref.startsWith("T"));
  const theirsUsed = refs.filter((ref) => ref.startsWith("P"));
  const offeredUsed = timesUsed.filter((ref) => plan.options.some((option) => option.ref === ref));
  const hasLink = refs.includes("LINK");

  if (known.some((marker) => !marker.inOffer)) problems.push("Put every marker in the offer paragraph.");
  for (const ref of timesUsed) {
    if (!offeredUsed.includes(ref)) problems.push(`{{${ref}}} isn't one of the times given.`);
  }
  for (const ref of theirsUsed) {
    const check = plan.theirTimes.find((theirs) => theirs.ref === ref);
    if (!check || !acceptable(check)) problems.push(`{{${ref}}} doesn't work for Arturo; don't accept it.`);
  }
  if (theirsUsed.length > 1) problems.push("Accept only one of their times.");
  // Only where times are on offer: accepting their time needs no link, and the link alone has its own row.
  if (timesUsed.length > 0 && plan.options.length > 0 && plan.bookingLink && !hasLink) problems.push("Add {{LINK}} after the times.");
  if (timesUsed.length > 0 && plan.options.length >= 2 && offeredUsed.length < 2) problems.push("Offer at least two of the times.");
  if (plan.linkOnly && !hasLink) problems.push("Offer {{LINK}} in the offer paragraph.");
  if ((plan.options.length > 0 || plan.theirTimes.some(acceptable)) && !hasOffer) {
    problems.push("Answer the meeting request in the offer paragraph.");
  }
  if (hasLink && !plan.bookingLink) problems.push("There's no calendar link to offer; leave {{LINK}} out.");
  return problems;
}

// A scheme typed before {{LINK}}, and time markers with only spaces between them (M5).
const SCHEME_BEFORE_LINK = /\b[a-z][a-z0-9+.-]*:\/\/(?=\{\{link\}\})/gi;
const GLUED_TIMES = /(\{\{[tp][1-3]\}\})[^\S\r\n]*(?=\{\{[tp][1-3]\}\})/gi;
const HAS_SCHEME = /^[a-z][a-z0-9+.-]*:\/\//i;

function markerValue(plan: TimesPlan, ref: string, timeZone: string): string | undefined {
  if (ref === "LINK") return plan.bookingLink || undefined;
  const slot = [...plan.options, ...plan.theirTimes].find((candidate) => candidate.ref === ref);
  return slot && formatSlotLabel(slot.start, timeZone);
}

/** Checks the writer's markers against the plan and its text for stray times and links, then fills the markers. */
export function fillReply(reply: WrittenReply, times: TimesState, timeZone: string, allowed: Allowed): FillResult {
  const plan = times.kind === "plan" ? times.plan : null;
  const markers = markersIn(reply);
  const strayIn = strayCheck(allowed, {
    linkMarker: plan !== null && plan.bookingLink !== "",
    timeMarkers: plan !== null && (plan.options.length > 0 || plan.theirTimes.some(acceptable)),
  });
  const problems = unique([
    ...markerProblems(reply, times, markers),
    ...PARTS.flatMap((part) => strayIn(reply[part].replace(MARKER, " "))),
  ]);
  if (problems.length > 0) return { ok: false, problems };

  // A passing reply has markers only with a plan, and every one of them names something in it.
  const used = new Set(markers.map((marker) => marker.ref));
  // The link shows once, whatever scheme the AI typed before it; times it ran together go on their own lines.
  const linkHasScheme = HAS_SCHEME.test(plan?.bookingLink ?? "");
  const fill = (text: string) =>
    text
      .replace(SCHEME_BEFORE_LINK, (scheme) => (linkHasScheme ? "" : scheme))
      .replace(GLUED_TIMES, "$1\n")
      .replace(MARKER, (typed, name: string) => (plan && markerValue(plan, name.toUpperCase(), timeZone)) || typed)
      .trim();
  const [before, offer, after] = PARTS.map((part) => fill(reply[part]));
  const accepted = plan?.theirTimes.find((check) => used.has(check.ref));
  return {
    ok: true,
    filled: {
      before,
      offer,
      after,
      draft: [before, offer, after].filter(Boolean).join("\n\n"),
      usedOptions: plan ? plan.options.filter((option) => used.has(option.ref)) : [],
      ...(accepted ? { accepted } : {}),
    },
  };
}
