import { lookup } from "node:dns/promises";
import { request } from "node:https";
import { BlockList, isIP } from "node:net";
import { z } from "zod";
import { withCrmTransaction } from "./store/transaction";
import { CrmError } from "./types";
import { htmlToPlainText } from "@/lib/email-format";
const blocked = new BlockList();
for (const [address, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.168.0.0", 16],
  ["192.0.2.0", 24],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 3],
] as const)
  blocked.addSubnet(address, prefix, "ipv4");
export function publicAddress(address: string) {
  const family = isIP(address);
  if (family === 4) return !blocked.check(address, "ipv4");
  if (family === 6) {
    const first = parseInt(address.split(":")[0], 16);
    return (
      first >= 0x2000 &&
      first <= 0x3fff &&
      !/^2001:(?:0*:|0*db8:)|^2002:/i.test(address)
    );
  }
  return false;
}
export function websiteUrl(input: string) {
  const url = new URL(input.includes("://") ? input : `https://${input}`);
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    (url.port && url.port !== "443") ||
    url.hostname.endsWith(".local") ||
    url.hostname === "localhost" ||
    url.hash
  )
    throw new CrmError("Use a public HTTPS company website.");
  return url;
}
export async function publicHtml(
  url: URL,
  signal: AbortSignal,
  redirects = 0,
): Promise<string> {
  const hosts = await lookup(url.hostname, { all: true });
  if (!hosts.length || hosts.some((h) => !publicAddress(h.address)))
    throw new CrmError("This website is not a public internet address.");
  const host = hosts[0];
  return new Promise((resolve, reject) => {
    const req = request(
      url,
      {
        method: "GET",
        family: host.family,
        signal,
        timeout: 8000,
        headers: {
          "User-Agent": "AmaruMotion/1.0 (+https://motion.goamaru.com)",
          Accept: "text/html",
        },
        lookup: (_hostname, _options, callback) =>
          callback(null, host.address, host.family),
      },
      (res) => {
        if ([301, 302, 303, 307, 308].includes(res.statusCode ?? 0)) {
          res.resume();
          if (redirects >= 3 || !res.headers.location) {
            reject(new CrmError("Too many website redirects."));
            return;
          }
          try {
            const next = websiteUrl(new URL(res.headers.location, url).href);
            resolve(publicHtml(next, signal, redirects + 1));
          } catch (error) {
            reject(error);
          }
          return;
        }
        if (
          res.statusCode !== 200 ||
          !res.headers["content-type"]?.includes("text/html")
        ) {
          res.resume();
          reject(
            new CrmError("The website did not return a public HTML page."),
          );
          return;
        }
        let size = 0;
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => {
          size += chunk.length;
          if (size > 512000) {
            res.destroy();
            reject(new CrmError("Website page is too large."));
          } else chunks.push(chunk);
        });
        res.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
        res.on("error", reject);
      },
    );
    req.on("timeout", () => req.destroy(new Error("Website timed out")));
    req.on("error", reject);
    req.end();
  });
}
export function websiteMetadata(html: string, origin: URL) {
  const attrs = (tag: string) =>
    Object.fromEntries(
      [...tag.matchAll(/([\w:-]+)\s*=\s*["']([^"']*)["']/g)].map((m) => [
        m[1].toLowerCase(),
        m[2],
      ]),
    );
  let description = "",
    logo = "";
  for (const match of html.matchAll(/<meta\b[^>]*>/gi)) {
    const a = attrs(match[0]);
    if (["description", "og:description"].includes(a.name ?? a.property))
      description =
        description || htmlToPlainText(a.content ?? "").slice(0, 500);
    if (a.property === "og:image") logo = a.content ?? logo;
  }
  if (!logo)
    for (const match of html.matchAll(/<link\b[^>]*>/gi)) {
      const a = attrs(match[0]);
      if (/(?:^|\s)(?:icon|apple-touch-icon)(?:\s|$)/i.test(a.rel ?? "")) {
        logo = a.href ?? "";
        break;
      }
    }
  let logoUrl: string | null = null;
  try {
    const url = websiteUrl(new URL(logo || "/favicon.ico", origin).href);
    if (url.origin === origin.origin) logoUrl = url.href;
  } catch {}
  return { description: description || null, logo_url: logoUrl };
}
export async function enrichCompany(
  id: string,
  signal?: AbortSignal,
  /** Tests pass their own, so they never read a real website. */
  read: (url: URL, signal: AbortSignal) => Promise<string> = publicHtml,
) {
  z.uuid().parse(id);
  // updated_at as text: a JavaScript date drops its microseconds, and the
  // save below would never find the company as it was.
  const company = await withCrmTransaction(
    async (c, u) =>
      (
        await c.query(
          "SELECT website,updated_at::text AS version FROM crm_companies WHERE user_id=$1 AND id=$2 AND archived_at IS NULL",
          [u, id],
        )
      ).rows[0],
  );
  if (!company?.website) throw new CrmError("Add the company's website first.");
  const url = websiteUrl(company.website),
    bounded = AbortSignal.any([
      AbortSignal.timeout(12000),
      ...(signal ? [signal] : []),
    ]),
    meta = websiteMetadata(await read(url, bounded), url);
  return withCrmTransaction(async (c, u) => {
    const row = await c.query(
      "UPDATE crm_companies SET description=CASE WHEN 'description'=ANY(locked_fields) THEN description ELSE COALESCE($3,description) END,logo_url=$4,updated_at=now() WHERE user_id=$1 AND id=$2 AND updated_at::text=$5 RETURNING description,logo_url",
      [u, id, meta.description, meta.logo_url, company.version],
    );
    if (!row.rowCount)
      throw new CrmError("Company changed; refresh before trying again.", 409);
    return row.rows[0];
  });
}
