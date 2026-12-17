import { domainToUnicode } from "node:url";
import { getDomainWithoutSuffix } from "tldts";
import { decodeHtmlEntities } from "@/lib/email-body-to-paragraphs";

/**
 * The name a company's homepage gives itself, for a company Motion named
 * after a domain. No AI: the page's own name fields, in order, and the first
 * that reads as a name and fits the domain wins. Null keeps the domain.
 */
export function siteName(html: string, domain: string): string | null {
  const title = decode(
    /<title\b[^<>]*>([^<]*)<\/title>/i.exec(html.split(/<body\b/i)[0])?.[1] ?? "",
  );
  const text = pageText(html);
  if (parked(title, text, domain) || SIGN_IN.test(title)) return null;
  const labels = mainLabels(domain),
    seen = new Set<string>();
  // Each source in turn; of one source's names, the most name-like: the one
  // with the fewest other words beside the domain's.
  for (const names of candidates(html, title, text, domain)) {
    let best: { name: string; others: number } | undefined;
    for (const candidate of names) {
      const whole = clean(candidate);
      if (!whole) continue;
      // Without the words around it first: "Acme logo" gives "Acme".
      for (const name of [bare(whole), whole]) {
        if (!name || seen.has(name)) continue;
        seen.add(name);
        const others = refused(name, domain) ? null : fit(name, labels);
        if (others !== null && (!best || others < best.others))
          best = { name, others };
      }
    }
    if (best) return best.name;
  }
  return null;
}

/**
 * A name for `domain` that didn't come from the company's own page: the AI's
 * answer, where the page gave none. Tidied and turned down as a page's name
 * is. The domain's own words, spaced, need no one's word for them ("Beacon
 * Labs" for beaconlabs.example). Anything more, initials spelled out or a
 * word beside the domain's, must fit the domain as a page's name must, and
 * is taken only when `known`: the AI says it knows whose domain this is, and
 * isn't reading a name out of the letters. Two other words at most, where a
 * page may have three: an answer that hedges isn't a name. Nor is one with a
 * character that doesn't show.
 */
export function nameForDomain(
  candidate: string,
  domain: string,
  known: boolean,
): string | null {
  if (/[\p{Cc}\p{Cf}]/u.test(candidate.replace(/\s/g, " "))) return null;
  const name = clean(candidate);
  const labels = mainLabels(domain);
  if (!name || !labels.length || refused(name, domain)) return null;
  if (squash(name) === labels[0].label) return name;
  const others = known ? fit(name, labels) : null;
  return others !== null && others <= 2 ? name : null;
}

/** Each source's names, in order. */
function* candidates(
  html: string,
  title: string,
  text: string,
  domain: string,
) {
  for (const name of metas(html, ["og:site_name"])) yield parts(name);
  for (const name of organizations(html)) yield parts(name);
  for (const name of metas(html, ["application-name", "apple-mobile-web-app-title"]))
    yield parts(name);
  yield parts(title);
  for (const alt of logos(html, domain)) yield [alt];
  for (const name of copyrightNames(text)) yield [name];
}
/** A name's parts as a title has them, then the whole: "Acme | Home" gives
 * "Acme", "Home" and "Acme | Home". */
function parts(text: string) {
  const found = text.split(/\s+[|·–—-]\s+|:\s+/);
  return found.length > 1 ? [...found, text] : found;
}

/** Named and numbered entities, accented letters (&eacute;) included. */
const MARKS: Record<string, string> = {
  acute: "\u0301",
  grave: "\u0300",
  uml: "\u0308",
  circ: "\u0302",
  tilde: "\u0303",
  cedil: "\u0327",
  ring: "\u030a",
};
const decode = (text: string) =>
  decodeHtmlEntities(
    text.replace(
      /&([a-z])(acute|grave|uml|circ|tilde|cedil|ring);/gi,
      (_, letter: string, mark: string) =>
        (letter + MARKS[mark.toLowerCase()]).normalize("NFC"),
    ),
  );
/* Every pattern here stops at the next "<" (or the next of its own tag): a
   page flooded with unclosed tags is never scanned to its end from each. */
const TAG = `(?:[^<>"']|"[^"<]*"|'[^'<]*')*>`;
/** The page's words, a line for each block: no scripts, styles or tags. */
const pageText = (html: string) =>
  decode(
    html
      .replace(
        /<(script|style)\b[^<>]*>(?:[^<]|<(?!\/?\1\b))*(?:<\/\1\s*>)?/gi,
        " ",
      )
      .replace(
        /<\/?(?:p|div|br|li|tr|td|h[1-6]|section|article|header|footer|nav)\b[^<>]*>/gi,
        "\n",
      )
      .replace(/<[^<>]*>/g, ""),
  );
const tags = (html: string, name: string) =>
  html.matchAll(new RegExp(`<(/?)${name}\\b${TAG}`, "gi"));
function attributes(text: string) {
  const found: Record<string, string | undefined> = {};
  for (const m of text.matchAll(
    /(?<![\w:-])([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g,
  ))
    found[m[1].toLowerCase()] ??= m[2] ?? m[3] ?? m[4];
  return found;
}

function* metas(html: string, keys: string[]) {
  const found = [...tags(html, "meta")].map((m) => attributes(m[0]));
  for (const key of keys)
    for (const a of found)
      if ([a.property, a.name].some((k) => k?.toLowerCase() === key) && a.content)
        yield decode(a.content);
}

/** Organizations of any kind, GovernmentOrganization and LocalBusiness
 * included, at the top of a JSON-LD block or in its @graph. */
const ORGANIZATION =
  /(?:Organization|Corporation|NGO|LocalBusiness|CollegeOrUniversity|School|Consortium|OnlineBusiness|ProfessionalService|LibrarySystem|WorkersUnion|PerformingGroup|SportsTeam|Airline)$/;
function* organizations(html: string) {
  for (const m of html.matchAll(
    /<script\b[^<>]*application\/ld\+json[^<>]*>((?:[^<]|<(?!\/?script\b))*)<\/script>/gi,
  )) {
    let data: unknown;
    try {
      data = JSON.parse(m[1]);
    } catch {
      continue;
    }
    const items = ([data].flat() as Array<Record<string, unknown> | null>)
      .flatMap((item) =>
        Array.isArray(item?.["@graph"]) ? [item, ...item["@graph"]] : [item],
      )
      .filter((item): item is Record<string, unknown> => !!item);
    for (const item of items)
      if (
        typeof item.name === "string" &&
        [item["@type"]]
          .flat()
          .some((type) => typeof type === "string" && ORGANIZATION.test(type))
      )
        yield decode(item.name);
  }
}

/**
 * The site's own logo text: the alt of an image in the page's header, of an
 * image linking to the home page, or of an image whose class, id or src says
 * logo or seal. Never an image linking to another site, nor one marked as a
 * partner's, a sponsor's or the press's, by its class, id, src or link:
 * those are other organizations'.
 */
function* logos(html: string, domain: string) {
  const linkAt = holder(links(html)),
    headerAt = holder(headers(html));
  const images = [...tags(html, "img")]
    .map((m) => {
      const a = attributes(m[0]),
        link = linkAt(m.index)?.href;
      return {
        alt: a.alt,
        says: [a.class, a.id, a.src].join(" "),
        theirs: theirs([a.class, a.id, path(a.src), path(link)].join(" ")),
        link,
        header: !!headerAt(m.index),
      };
    })
    .filter(
      (image): image is typeof image & { alt: string } =>
        !!image.alt &&
        !image.theirs &&
        (!image.link || linkTo(image.link, domain) !== "other"),
    );
  for (const image of images) if (image.header) yield decode(image.alt);
  for (const image of images)
    if (image.link && linkTo(image.link, domain) === "home")
      yield decode(image.alt);
  for (const image of images)
    if (/logo|seal/i.test(image.says)) yield decode(image.alt);
}
/** Words that mark another organization's logo, each a word of its own or
 * the start of one: "partner-logo", "/press", "sponsorsGrid". */
const THEIRS =
  /^(?:partner|sponsor|funder|award|badge|certif|accredit|member)|^(?:press|clients?)$/;
const theirs = (text: string) =>
  text
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z]+/)
    .some((word) => THEIRS.test(word));
/** A link's path, without its site: a site named for the press is its own. */
const path = (href = "") => href.replace(/^(?:[a-z][\w+.-]*:)?\/\/[^/?#]*/i, "");
/** Whether a link goes to this site's home page, elsewhere on it, or to
 * another site. */
function linkTo(href: string, domain: string) {
  let url: URL;
  try {
    url = new URL(decode(href), `https://${domain}/`);
  } catch {
    return "page";
  }
  const host = url.hostname.toLowerCase();
  if (!["http:", "https:"].includes(url.protocol)) return "page";
  if (host !== domain && !host.endsWith(`.${domain}`)) return "other";
  return [domain, `www.${domain}`].includes(host) &&
    /^\/(?:index\.\w+|home)?$/i.test(url.pathname)
    ? "home"
    : "page";
}
type Span = { from: number; to: number };
/** Each link, from <a> to </a>; a link left open ends where the next
 * starts, as in a browser. */
function links(html: string) {
  const found: Array<Span & { href?: string }> = [];
  for (const m of tags(html, "a")) {
    const last = found.at(-1);
    if (last && last.to < 0) last.to = m.index;
    if (!m[1])
      found.push({ from: m.index, to: -1, href: attributes(m[0]).href });
  }
  const last = found.at(-1);
  if (last && last.to < 0) last.to = html.length;
  return found;
}
/** The page's own header: its first <header> that isn't an article's or a
 * section's, and the first element marked role="banner", each up to its
 * own end tag. */
function headers(html: string) {
  const within = holder(
    ["article", "main", "section"]
      .flatMap((name) => spans(html, name))
      .sort((a, b) => a.from - b.from),
  );
  const found = spans(html, "header")
    .filter((header) => !within(header.from))
    .slice(0, 1);
  const banner =
    /<(\w+)\b[^<>]*\brole\s*=\s*["']?banner\b[^<>]*>/i.exec(html);
  const [own] = banner ? spans(html.slice(banner.index), banner[1]) : [];
  if (banner && own) found.push({ from: banner.index, to: banner.index + own.to });
  return found.sort((a, b) => a.from - b.from);
}
/** Each outermost element by this name, nested ones of the same name
 * counted, up to its end tag or the page's end. */
function spans(html: string, name: string) {
  const found: Span[] = [];
  let depth = 0;
  for (const m of tags(html, name))
    if (!m[1]) {
      if (!depth++) found.push({ from: m.index, to: html.length });
    } else if (depth && !--depth) found[found.length - 1].to = m.index;
  return found;
}
/** A span holding each position, asked in the page's order: the spans,
 * sorted by where they start, are walked once. */
function holder<T extends Span>(found: T[]) {
  let i = 0;
  return (at: number) => {
    while (i < found.length && found[i].to <= at) i++;
    return found[i] && found[i].from <= at ? found[i] : undefined;
  };
}

/** The name on each line marked as a copyright line, in turn: "© 2026 City
 * of Northwind. All rights reserved." gives "City of Northwind". A "(c)"
 * that follows a letter, a digit or ")" marks none: "501(c)(3)". */
function* copyrightNames(text: string) {
  const mark = /©|(?<![\w)])\(c\)|\bcopyright\b/i;
  for (const line of text.split("\n")) {
    const at = line.search(mark);
    if (at < 0) continue;
    yield line
      .slice(at)
      .replace(
        /©|(?<![\w)])\(c\)|\bcopyright\b|\b(?:19|20)\d\d\b(?:\s*[-–—]\s*(?:(?:19|20)\d\d|present)\b)?/gi,
        " ",
      )
      .split(
        /all rights reserved|\s[|·•]\s|\s[-–—]\s|(?<!\b(?:inc|co|corp|ltd|llc|bros|intl|assn))\.(?:\s|$)/i,
      )[0]
      .replace(/^[\s,.:]*(?:by\s+)?/i, "")
      .replace(/[\s,;:]+$/, "");
  }
}

/** Spaces collapsed and quotes taken off, at most 80 characters: a longer
 * one is a sentence, and a name cut short is a wrong one. */
function clean(text: string) {
  const name = text
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^["'“”‘’]+|["'“”‘’]+$/g, "");
  return name.length <= 80 && !/[<>{}\uFFFD]|&#?\w+;/.test(name) ? name : null;
}
/** Words that stand around a name, taken off it: "Welcome to the Acme
 * website", "Seal of the City of Northwind", "Acme's logo", "Return to
 * Acme homepage". A "the" left in front goes too, unless it's written as
 * part of the name: "The Acme Club". */
const LEAD =
  /^(?:(?:go|return|back|welcome) to|(?:the\s+)?official\s+(?:web\s?site|site|home\s?page)\s+(?:of|for)|(?:the\s+)?(?:official\s+)?(?:seal|logo|emblem)\s+(?:of|for))\s+/i;
const TAIL =
  /(?:['’]s)?[\s,|:·–—-]+(?:official\s+(?:web\s?)?site|web\s?site|home\s?page|logo|seal|emblem)\.?$/i;
function bare(name: string) {
  const lead = LEAD.exec(name);
  return (lead ? name.slice(lead[0].length).replace(/^the\s+/, "") : name)
    .replace(TAIL, "")
    .trim();
}

const letters = (text: string) =>
  text
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replaceAll("&", " and ");
const squash = (text: string) => letters(text).replace(/[^\p{L}\p{N}]+/gu, "");
const GENERIC = new Set(
  [
    "home",
    "home page",
    "welcome",
    "index",
    "untitled",
    "coming soon",
    "just another wordpress site",
    "official website",
    "official site",
    "website",
    "main page",
    "default",
    "under construction",
    "page not found",
    "not found",
    "error",
    "logo",
    "seal",
    "skip to main content",
    "skip to content",
    "welcome to nginx",
    "my blog",
    "my site",
  ].map(squash),
);
/** A registrar or a domain market: someone's parked domain. */
const REGISTRAR =
  /\b(?:godaddy|namecheap|sedo|dan\.com|afternic|hugedomains|bodis|parkingcrew|above\.com|dynadot|porkbun|namesilo|uniregistry)\b/i;
const SIGN_IN =
  /\b(?:sign|log)[\s-]?(?:in|on)\b|\blogin\b|\bauthenticat|\baccess denied\b|\bforbidden\b|\bunauthori[sz]ed\b|\bjust a moment\b|\battention required\b|\bverify(?:ing)? you are (?:a )?human\b|\bcaptcha\b|\bpassword protected\b/i;
/** A for-sale notice, after the domain or a word for it within the line:
 * "This domain may be for sale", "goacme.example is for sale". */
const FOR_SALE = /\b(?:is|may be)(?: now)?(?: available)? for sale\b/i;
function parked(title: string, text: string, domain: string) {
  const page = `${title}\n${text}`;
  return (
    REGISTRAR.test(title) ||
    // A parking page's own title: "goacme.example - goacme Resources and
    // Information.", "The Leading Goacme Site on the Net".
    /\bresources and information\b|\bsite on the net\b/i.test(title) ||
    /\bdomain(?: name)?(?: is| may be)? for sale\b|\bbuy (?:this|the) domain\b|\b(?:this|the) domain (?:is|has been) parked\b|\bparked (?:domain|free|page|by)\b|\bdomain parking\b|\bthis domain (?:has )?expired\b/i.test(
      page,
    ) ||
    page.split("\n").some((line) => {
      const at = line.search(FOR_SALE);
      if (at < 0) return false;
      const before = line.slice(Math.max(0, at - 60), at);
      return /\b(?:domain|web ?site|site)\b/i.test(before) || namesDomain(before, domain);
    })
  );
}
function refused(name: string, domain: string) {
  return (
    !/\p{L}/u.test(name) ||
    GENERIC.has(squash(name)) ||
    // The domain written as a name, or any other host name.
    namesDomain(name, domain) ||
    /^[\w-]+(?:\.[\w-]+)+\/?$/.test(name) ||
    REGISTRAR.test(name) ||
    SIGN_IN.test(name)
  );
}
/** Whether a name is the domain or holds it as a host name: "NORTHWIND.GOV",
 * "www.northwind.gov", "Northwind.gov Home". A domain is written with its
 * dots, so "Acme AI" isn't acme.ai. */
function namesDomain(text: string, domain: string) {
  const hosts = [domain, domainToUnicode(domain)]
    .map((host) => host.toLowerCase())
    .flatMap((host) => [host, `www.${host}`]);
  return [text.replace(/\s+/g, ""), ...text.split(/[^\p{L}\p{N}.-]+/u)].some(
    (word) => hosts.includes(word.toLowerCase().replace(/^[.-]+|[.-]+$/g, "")),
  );
}

const PREFIXES = ["go", "get", "try", "join", "my", "the"];
const SMALL = new Set(
  ["a", "an", "and", "at", "de", "du", "et", "for", "in", "la", "le", "of", "on", "the", "to"],
);
/** Legal forms, which never count as other words: "Acme, Inc.". */
const LEGAL = new Set(["inc", "llc", "ltd", "co", "corp", "plc", "llp", "gmbh"]);
/**
 * How many other words stand beside the domain's main label in a name that
 * fits it, or null for a name that doesn't: the label (goacme, for
 * goacme.example) is spelled by consecutive words of the name, each giving
 * all its letters or its first, passing over small words like "of". So the
 * name holds the label ("City of Northwind" for northwind) or initials match
 * ("Acme Community Development Corporation" for acmecdc), with at most three
 * other words beside it, so a sentence that mentions the name doesn't fit.
 * The label holds the name only less a prefix such as go or my and with no
 * other word: "Acme" fits goacme, "Health Insurance Plans" isn't myhealth's.
 * Part of a word never counts; small words and legal forms aren't others.
 */
function fit(name: string, labels: ReturnType<typeof mainLabels>) {
  const words = letters(name)
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
  let fewest: number | null = null;
  for (const { label, most } of labels)
    for (let start = 0; start < words.length; start++)
      for (const end of spelled(words, start, label)) {
        const others = words.filter(
          (w, i) => (i < start || i >= end) && !SMALL.has(w) && !LEGAL.has(w),
        ).length;
        if (others <= most && (fewest === null || others < fewest))
          fewest = others;
      }
  return fewest;
}
/** The domain's main label, with three other words at most beside it, and
 * it less each prefix that leaves three letters or more, with none. None
 * under two letters. */
function mainLabels(domain: string) {
  const main = squash(
    domainToUnicode(
      getDomainWithoutSuffix(domain, { allowPrivateDomains: true }) ?? "",
    ),
  );
  if (main.length < 2) return [];
  return [
    { label: main, most: 3 },
    ...PREFIXES.filter(
      (prefix) => main.startsWith(prefix) && main.length - prefix.length >= 3,
    ).map((prefix) => ({ label: main.slice(prefix.length), most: 0 })),
  ];
}
/** Where a run of words from `start` that spells `label` can end. */
function spelled(words: string[], start: number, label: string) {
  const ends = new Set<number>(),
    seen = new Set<string>();
  const step = (i: number, at: number) => {
    if (at === label.length) return void ends.add(i);
    if (i >= words.length || seen.has(`${i}:${at}`)) return;
    seen.add(`${i}:${at}`);
    const word = words[i];
    if (label.startsWith(word, at)) step(i + 1, at + word.length);
    if (label[at] === word[0]) step(i + 1, at + 1);
    if (at > 0 && SMALL.has(word)) step(i + 1, at);
  };
  step(start, 0);
  return [...ends];
}
