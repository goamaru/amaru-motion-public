import PizZip from "pizzip";
import type { ImportRow, ImportSource } from "./types";
import { parseCsv } from "./csv";
export { parseCsv } from "./csv";
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
function records(rows: string[][]) {
  const index = rows.findIndex((r) =>
    r.some((v) =>
      [
        "name",
        "firstname",
        "from",
        "conversationid",
        "recordid",
        "companyname",
      ].includes(norm(v)),
    ),
  );
  if (index < 0) throw new Error("No recognized header row was found.");
  const headers = rows[index].map(norm);
  return rows
    .slice(index + 1)
    .map((row) =>
      Object.fromEntries(headers.map((h, n) => [h, row[n]?.trim() ?? ""])),
    );
}
function xml(zip: PizZip, path: string) {
  const file = zip.file(path);
  if (!file) throw new Error(`Workbook is missing ${path}`);
  const text = file.asText();
  if (text.length > 20_000_000)
    throw new Error("That worksheet is too large. Export a smaller file.");
  const doc = new DOMParser().parseFromString(text, "application/xml");
  if (doc.querySelector("parsererror"))
    throw new Error("Invalid workbook XML.");
  return doc;
}
function workbook(buffer: ArrayBuffer) {
  const zip = new PizZip(buffer),
    shared = zip.file("xl/sharedStrings.xml")
      ? Array.from(
          xml(zip, "xl/sharedStrings.xml").getElementsByTagName("si"),
        ).map((si) =>
          Array.from(si.getElementsByTagName("t"))
            .map((t) => t.textContent ?? "")
            .join(""),
        )
      : [];
  const rels = new Map(
    Array.from(
      xml(zip, "xl/_rels/workbook.xml.rels").getElementsByTagName(
        "Relationship",
      ),
    ).map((r) => [r.getAttribute("Id"), r.getAttribute("Target")]),
  );
  const sheets = new Map<string, string[][]>();
  for (const sheet of Array.from(
    xml(zip, "xl/workbook.xml").getElementsByTagName("sheet"),
  )) {
    const target = rels.get(sheet.getAttribute("r:id"));
    if (!target) continue;
    const path = target.startsWith("/")
      ? target.slice(1)
      : `xl/${target.replace(/^\.\//, "")}`;
    const rows = Array.from(xml(zip, path).getElementsByTagName("row")).map(
      (row) => {
        const values: string[] = [];
        for (const cell of Array.from(row.getElementsByTagName("c"))) {
          const address = cell.getAttribute("r") ?? "A",
            letters = address.match(/^[A-Z]+/)?.[0] ?? "A";
          let col = 0;
          for (const ch of letters) col = col * 26 + ch.charCodeAt(0) - 64;
          const v = cell.getElementsByTagName("v")[0]?.textContent ?? "";
          values[col - 1] =
            cell.getAttribute("t") === "s"
              ? (shared[Number(v)] ?? "")
              : cell.getAttribute("t") === "inlineStr"
                ? (cell.getElementsByTagName("t")[0]?.textContent ?? "")
                : v;
        }
        return values;
      },
    );
    sheets.set(sheet.getAttribute("name") ?? "Sheet", rows);
  }
  return sheets;
}
export function normalizeImportRows(
  source: ImportSource,
  rows: string[][],
  ownName = "",
): ImportRow[] {
  return records(rows).map((r, n) => {
    const linkedActivity = [
      "linkedin_messages",
      "linkedin_invitations",
    ].includes(source);
    const explicitDirection = /outgoing|outbound|sent/i.test(r.direction ?? "")
      ? "out"
      : /incoming|inbound|received/i.test(r.direction ?? "")
        ? "in"
        : null;
    if (linkedActivity && !explicitDirection && !ownName.trim())
      throw new Error(
        "Enter your LinkedIn display name so sent and received messages can be matched correctly.",
      );
    const from = r.from || r.sender || "",
      to = r.to || r.recipient || "";
    const direction =
      explicitDirection ?? (norm(from) === norm(ownName) ? "out" : "in");
    if (
      linkedActivity &&
      !explicitDirection &&
      norm(from) !== norm(ownName) &&
      !to.split(/[;,]/).some((n) => norm(n) === norm(ownName))
    )
      throw new Error(
        "Your LinkedIn display name must match the From or To column. Check it before importing.",
      );
    if (linkedActivity && direction === "out" && /[;,]/.test(to))
      throw new Error(
        "This file includes a group conversation. Split group recipients into individual rows before importing so messages cannot be assigned to the wrong person.",
      );
    const name = linkedActivity
      ? direction === "out"
        ? to
        : from
      : r.name ||
        [r.firstname, r.lastname].filter(Boolean).join(" ") ||
        r.fullname ||
        r.from ||
        r.sender ||
        "";
    const company =
      r.company || r.companyname || r.organization || r.associatedcompany || "";
    const email = r.email || r.emailaddress || r.emailaddresses || "";
    const linkedin = linkedActivity
      ? (direction === "out" ? r.recipientprofileurl : r.senderprofileurl) || ""
      : r.linkedinurl || r.url || r.profileurl || "";
    let sent = r.date || r.sentat || r.sent || r.timestamp || "";
    if (sent) {
      const date = new Date(sent);
      sent = Number.isFinite(date.getTime()) ? date.toISOString() : "";
    }
    const content = r.content || r.message || r.body || "";
    // Identity/content-derived fallback keys remain stable when rows are reordered.
    const key =
      r.recordid ||
      r.messageid ||
      r.id ||
      r[""] ||
      r.number ||
      r.no ||
      [
        name,
        company,
        email,
        linkedin,
        sent,
        content,
        linkedActivity ? direction : "",
      ].join("|");
    const numeric = Number((r.value || r.dealvalue || "").replace(/[$,]/g, ""));
    return {
      key: key || `row:${n}`,
      name,
      company,
      title: r.title || r.position,
      email,
      linkedin,
      phone: r.phone || r.phonenumber,
      category: r.category,
      priority: r.priority,
      notes: [
        r.whythem,
        r.notes,
        r.status && `Imported status: ${r.status}`,
        source === "tracker" && r.message ? `Outreach note: ${r.message}` : "",
      ]
        .filter(Boolean)
        .join("\n"),
      website: r.website || r.domain,
      stage: r.stage || r.status,
      value_cents:
        r.value || r.dealvalue ? Math.round(numeric * 100) : undefined,
      currency: r.currency || undefined,
      content: source.startsWith("linkedin_") ? content : undefined,
      sent_at: sent || undefined,
      direction,
      conversation: r.conversationid || r.conversationtitle || undefined,
    };
  });
}
export async function readImportFile(
  file: File,
  source: ImportSource,
  ownName = "",
): Promise<ImportRow[]> {
  if (file.size > 20 * 1024 * 1024)
    throw new Error("Use a file smaller than 20 MB.");
  let rows: ImportRow[];
  if (/\.xlsx$/i.test(file.name)) {
    if (source !== "tracker")
      throw new Error("Use CSV for LinkedIn or Attio exports.");
    const sheets = workbook(await file.arrayBuffer());
    const playbook = sheets.get("Outreach Playbook"),
      tracker = sheets.get("Tracker");
    if (!playbook && !tracker)
      throw new Error("Expected an Outreach Playbook or Tracker worksheet.");
    const map = new Map<string, ImportRow>();
    for (const sheet of [playbook, tracker])
      if (sheet)
        for (const row of normalizeImportRows(source, sheet)) {
          const existing = map.get(row.key);
          map.set(
            row.key,
            existing
              ? {
                  ...existing,
                  ...Object.fromEntries(
                    Object.entries(row).filter(
                      ([, v]) => v !== undefined && v !== "",
                    ),
                  ),
                  notes: [existing.notes, row.notes].filter(Boolean).join("\n"),
                }
              : row,
          );
        }
    rows = [...map.values()];
  } else
    rows = normalizeImportRows(source, parseCsv(await file.text()), ownName);
  if (rows.length > 20000)
    throw new Error("Split this export into files with at most 20,000 rows.");
  return rows;
}
