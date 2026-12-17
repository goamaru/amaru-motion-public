import { randomUUID } from "node:crypto";
import { z } from "zod";
import { CrmError } from "../types";
import { isPlaceholderName } from "../names";
import { withCrmRead, withCrmTransaction } from "./transaction";
import { recordKind, type RecordKind } from "./records";
import {
  companyNameProposals,
  confirmCompanyName,
  proposedAsShown,
} from "./company-names";

const tables = {
  people: "crm_people",
  companies: "crm_companies",
  deals: "crm_deals",
} as const;
/**
 * The boxes each kind's forms show that can be empty, in the forms' order.
 * Until Edit locked only what it changed (October 27), Save made every one of
 * them the user's, empty or not; crm_frozen_boxes notes those that were when
 * this shipped. Tidy up opens only these: LinkedIn profile and Phone are
 * locked only by a change, and Stop tracking is the user's own choice, so
 * their locks stay.
 */
const BOXES: Record<RecordKind, string[]> = {
  people: [
    "title",
    "company_id",
    "relationship",
    "category",
    "priority",
    "notes",
  ],
  companies: ["website", "description", "category", "priority", "notes"],
  deals: ["company_id", "value_cents", "next_step", "notes"],
};
/** Record r's boxes ($2) noted as frozen when this shipped (f) that are
 * still locked and empty, nothing in them but spaces. A box emptied on
 * purpose since isn't noted, so it stays the user's. An ongoing deal's Value
 * stays the user's too: the switch to Ongoing cleared it on purpose. */
const frozen = (kind: RecordKind) =>
  `ARRAY(SELECT k FROM unnest($2::text[]) WITH ORDINALITY AS b(k,n) WHERE k=ANY(f.boxes) AND k=ANY(r.locked_fields) AND NULLIF(btrim(to_jsonb(r)->>k),'') IS NULL${kind === "deals" ? " AND NOT (k='value_cents' AND r.pricing='ongoing')" : ""} ORDER BY n)`;
/** Record r's note of frozen boxes, f, by its kind ($3). */
const noted =
  "crm_frozen_boxes f ON f.user_id=r.user_id AND f.kind=$3 AND f.record_id=r.id";
/** A person's addresses, for telling a name that only stands in for one. */
const emails =
  "ARRAY(SELECT i.value FROM crm_person_identities i WHERE i.user_id=r.user_id AND i.person_id=r.id AND i.kind='email' ORDER BY i.is_primary DESC,i.value)";

/**
 * Settings → Tidy up: what's left to tidy, each record with its updated_at as
 * text (`version`), so nothing changed since it was shown is touched.
 * - `boxes`: live records whose empty boxes past Edits froze, by kind.
 * - `names`: people whose locked name only stands in for their address, but
 *   for those kept as they are in an earlier tidy up.
 * - `companies`: names proposed from websites; how many companies are still
 *   `checking` or `retrying`, and whether reading is `paused`.
 */
export async function tidyUp() {
  return withCrmRead(async (c, u) => {
    const boxes = {} as Record<
      RecordKind,
      Array<{ id: string; name: string; boxes: string[]; version: string }>
    >;
    for (const kind of recordKind.options)
      boxes[kind] = (
        await c.query(
          `SELECT * FROM (SELECT r.id,r.name,${frozen(kind)} AS boxes,r.updated_at::text AS version FROM ${tables[kind]} r JOIN ${noted} WHERE r.user_id=$1 AND r.archived_at IS NULL) x WHERE cardinality(boxes)>0 ORDER BY lower(name),id`,
          [u, BOXES[kind], kind],
        )
      ).rows;
    const names = (
      await c.query<{
        id: string;
        name: string;
        emails: string[];
        version: string;
      }>(
        `SELECT r.id,r.name,${emails} AS emails,r.updated_at::text AS version FROM crm_people r WHERE r.user_id=$1 AND r.archived_at IS NULL AND 'name'=ANY(r.locked_fields) AND NOT EXISTS(SELECT 1 FROM crm_kept_names k WHERE k.user_id=r.user_id AND k.person_id=r.id) ORDER BY lower(r.name),r.id`,
        [u],
      )
    ).rows
      .filter((p) => isPlaceholderName(p.name, p.emails))
      .map(({ id, name, emails, version }) => ({
        id,
        name,
        email: emails[0] ?? null,
        version,
      }));
    const { proposals, checking, retrying, paused } =
      await companyNameProposals();
    return {
      boxes,
      names,
      companies: proposals,
      checking,
      retrying,
      paused,
    };
  });
}
export type TidyUpList = Awaited<ReturnType<typeof tidyUp>>;

const shown = { id: z.uuid(), version: z.string().max(64) };
const boxesShown = z
  .array(
    z.strictObject({
      ...shown,
      kind: recordKind,
      boxes: z.array(z.string().max(40)).min(1).max(10),
    }),
  )
  .max(10000);
const recordsShown = z.array(z.strictObject(shown)).max(10000);
/** What Tidy up showed and was ticked, and what was left unticked: `keep`. */
const tidySchema = z.strictObject({
  boxes: boxesShown,
  names: recordsShown,
  companies: recordsShown,
  keep: z
    .strictObject({
      boxes: boxesShown,
      names: recordsShown,
      companies: recordsShown,
    })
    .optional(),
});
/** What a tidy up changed, for its Undo: each record's version after it,
 * its locks before it opened any and the frozen boxes it opened, and a
 * company's name and website before it renamed it. And what it kept as it
 * was: frozen boxes no longer offered, and a person's stand-in name or a
 * company's proposed name (`name`). */
interface TidyReceipt {
  records: Array<{
    kind: RecordKind;
    id: string;
    version: string;
    locked?: string[];
    boxes?: string[];
    name?: string;
    website?: string | null;
  }>;
  kept?: Array<{
    kind: RecordKind;
    id: string;
    boxes?: string[];
    name?: boolean;
  }>;
  undone?: boolean;
}
/** What Tidy up's notice says. */
export interface TidyUpDone {
  undo_id: string | null;
  /** Empty boxes opened, and on how many records. */
  boxes: number;
  records: number;
  /** People whose stand-in name a later email can now replace. */
  names: number;
  renamed: number;
  /** Records left unticked and otherwise unchanged: kept as they were, and
   * not offered again. */
  kept: number;
  /** Records changed since the list was shown, left as they are. */
  skipped: number;
}

/**
 * Tidy up's confirm (ruling 7): opens the empty boxes ticked, lets go of the
 * stand-in names ticked, and renames the companies ticked, in one step. What
 * was left unticked (`keep`) stays as it is and isn't offered again. A
 * record changed since the list was shown is left as it is and counted, as
 * is one asked to open a box that isn't empty, or that wasn't frozen when
 * this shipped or was opened since, and a company whose name can no longer
 * be confirmed or turned down as shown.
 */
export async function applyTidyUp(input: unknown): Promise<TidyUpDone> {
  const sent = tidySchema.parse(input),
    keep = sent.keep ?? { boxes: [], names: [], companies: [] };
  return withCrmTransaction(async (c, u) => {
    // What changed and what was kept, by record ("people:<id>"), and what
    // was left alone.
    const done = new Map<string, TidyReceipt["records"][number]>(),
      kept = new Map<string, NonNullable<TidyReceipt["kept"]>[number]>(),
      skipped = new Set<string>();
    let boxes = 0,
      records = 0,
      names = 0,
      renamed = 0;
    // A company's name only as shown, checked before its boxes open: a
    // record skipped is never partly changed.
    const proposals = [...sent.companies, ...keep.companies],
      asShown = await proposedAsShown(proposals);
    for (const p of proposals)
      if (!asShown.has(p.id)) skipped.add(`companies:${p.id}`);
    for (const kind of recordKind.options) {
      // Each record's boxes ticked to open and left to keep, and for people
      // their name, let go or kept.
      const asked = new Map<
        string,
        {
          version: string;
          open: string[];
          keep: string[];
          name?: "open" | "keep";
        }
      >();
      const ask = (id: string, version: string) => {
        const a = asked.get(id) ?? { version, open: [], keep: [] };
        if (a.version !== version) skipped.add(`${kind}:${id}`);
        asked.set(id, a);
        return a;
      };
      for (const b of sent.boxes)
        if (b.kind === kind) ask(b.id, b.version).open.push(...b.boxes);
      for (const b of keep.boxes)
        if (b.kind === kind) ask(b.id, b.version).keep.push(...b.boxes);
      if (kind === "people") {
        for (const n of sent.names) ask(n.id, n.version).name = "open";
        for (const n of keep.names) ask(n.id, n.version).name ??= "keep";
      }
      if (!asked.size) continue;
      const rows = (
        await c.query<{
          id: string;
          name: string;
          locked_fields: string[];
          boxes: string[];
          emails?: string[];
          version: string;
        }>(
          `SELECT r.id,r.name,r.locked_fields,${frozen(kind)} AS boxes${kind === "people" ? `,${emails} AS emails` : ""},r.updated_at::text AS version FROM ${tables[kind]} r LEFT JOIN ${noted} WHERE r.user_id=$1 AND r.id=ANY($4::uuid[]) AND r.archived_at IS NULL FOR UPDATE OF r`,
          [u, BOXES[kind], kind, [...asked.keys()]],
        )
      ).rows;
      const now = new Map(rows.map((row) => [row.id, row])),
        open: Array<{ id: string; opened: string[] }> = [],
        // Boxes no longer offered: opened, or kept as they are.
        offered: Array<{ id: string; opened: string[] }> = [];
      for (const [id, a] of asked) {
        const row = now.get(id);
        const standIn = () =>
          !!row &&
          row.locked_fields.includes("name") &&
          isPlaceholderName(row.name, row.emails ?? []);
        // As it was shown: unchanged, each box ticked still locked and
        // empty, and the name, ticked, still locked and only their address.
        if (
          !row ||
          skipped.has(`${kind}:${id}`) ||
          row.version !== a.version ||
          !a.open.every((box) => row.boxes.includes(box)) ||
          (a.name === "open" && !standIn())
        ) {
          skipped.add(`${kind}:${id}`);
          continue;
        }
        if (a.open.length || a.name === "open") {
          open.push({
            id,
            opened: [...a.open, ...(a.name === "open" ? ["name"] : [])],
          });
          done.set(`${kind}:${id}`, {
            kind,
            id,
            version: "",
            locked: row.locked_fields,
            boxes: a.open,
          });
          boxes += a.open.length;
          if (a.open.length) records++;
          if (a.name === "open") names++;
        }
        // Kept: what's still offered of it.
        const held = {
          kind,
          id,
          boxes: a.keep.filter(
            (box) => row.boxes.includes(box) && !a.open.includes(box),
          ),
          name: a.name === "keep" && standIn(),
        };
        if (held.boxes.length || held.name) kept.set(`${kind}:${id}`, held);
        if (a.open.length || held.boxes.length)
          offered.push({ id, opened: [...a.open, ...held.boxes] });
      }
      if (open.length) {
        const after = (
          await c.query<{ id: string; version: string }>(
            `UPDATE ${tables[kind]} r SET locked_fields=ARRAY(SELECT k FROM unnest(r.locked_fields) WITH ORDINALITY AS l(k,n) WHERE NOT k=ANY(o.opened) ORDER BY n),updated_at=now() FROM jsonb_to_recordset($2::jsonb) AS o(id uuid,opened text[]) WHERE r.user_id=$1 AND r.id=o.id RETURNING r.id,r.updated_at::text AS version`,
            [u, JSON.stringify(open)],
          )
        ).rows;
        for (const row of after)
          done.get(`${kind}:${row.id}`)!.version = row.version;
      }
      // Offered once: emptied on purpose later, a box opened stays the
      // user's, and one kept isn't offered again.
      if (offered.length)
        await c.query(
          "UPDATE crm_frozen_boxes f SET boxes=ARRAY(SELECT k FROM unnest(f.boxes) AS k WHERE NOT k=ANY(o.opened)) FROM jsonb_to_recordset($2::jsonb) AS o(id uuid,opened text[]) WHERE f.user_id=$1 AND f.kind=$3 AND f.record_id=o.id",
          [u, JSON.stringify(offered), kind],
        );
      const standIns = [...kept.values()]
        .filter((k) => k.kind === kind && k.name)
        .map((k) => k.id);
      if (kind === "people" && standIns.length)
        await c.query(
          "INSERT INTO crm_kept_names(user_id,person_id) SELECT $1,unnest($2::uuid[]) ON CONFLICT DO NOTHING",
          [u, standIns],
        );
    }
    for (const p of sent.companies) {
      if (skipped.has(`companies:${p.id}`)) continue;
      // Opened above, the company is as shown but for that.
      const record = done.get(`companies:${p.id}`);
      const before = await confirmCompanyName(
        p.id,
        record?.version ?? p.version,
      );
      if (!before) {
        skipped.add(`companies:${p.id}`);
        continue;
      }
      renamed++;
      const named = { name: before.name, website: before.website };
      if (record) Object.assign(record, named, { version: before.version });
      else
        done.set(`companies:${p.id}`, {
          kind: "companies",
          id: p.id,
          version: before.version,
          ...named,
        });
    }
    // A name left unticked is turned down: the domain stays, and the name
    // isn't proposed again.
    const turnedDown = keep.companies
      .map((p) => p.id)
      .filter((id) => !skipped.has(`companies:${id}`));
    if (turnedDown.length)
      for (const { company_id: id } of (
        await c.query<{ company_id: string }>(
          "UPDATE crm_company_names SET outcome='kept' WHERE user_id=$1 AND company_id=ANY($2::uuid[]) AND outcome='proposed' RETURNING company_id",
          [u, turnedDown],
        )
      ).rows)
        kept.set(`companies:${id}`, {
          ...(kept.get(`companies:${id}`) ?? { kind: "companies", id }),
          name: true,
        });
    let undoId: string | null = null;
    if (done.size || kept.size) {
      undoId = randomUUID();
      const receipt: TidyReceipt = {
        records: [...done.values()],
        kept: [...kept.values()],
      };
      await c.query(
        "INSERT INTO crm_action_receipts(user_id,action_key,action,result) VALUES($1,$2,'tidy_up_undo',$3)",
        [u, undoId, JSON.stringify(receipt)],
      );
    }
    return {
      undo_id: undoId,
      boxes,
      records,
      names,
      renamed,
      kept: [...kept.keys()].filter((key) => !done.has(key)).length,
      skipped: skipped.size,
    };
  });
}

/**
 * Undo for Tidy up: each record it changed gets back its locks, but on a box
 * filled since, as a signature or the AI fills one without marking the
 * record changed, and a company its name and website, with its name proposed
 * again. What it kept as it was is offered again. A record changed since is
 * left as it is, and counted.
 */
export async function undoTidyUp(id: string) {
  z.uuid().parse(id);
  return withCrmTransaction(async (c, u) => {
    const saved = (
      await c.query<{ result: TidyReceipt }>(
        "SELECT result FROM crm_action_receipts WHERE user_id=$1 AND action_key=$2 AND action='tidy_up_undo' FOR UPDATE",
        [u, id],
      )
    ).rows[0];
    if (!saved) throw new CrmError("Undo not found.", 404);
    const data = saved.result;
    if (data.undone) return { ok: true, replayed: true };
    let back = 0;
    for (const kind of recordKind.options) {
      const records = data.records.filter((r) => r.kind === kind),
        kept = (data.kept ?? []).filter((r) => r.kind === kind);
      // A box as it is after Undo: a company's website is its own again.
      const after =
        kind === "companies"
          ? "(to_jsonb(r)||CASE WHEN b.name IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('website',b.website) END)"
          : "to_jsonb(r)";
      const put = records.length
        ? (
            await c.query<{ id: string; renamed: boolean; boxes: string[] }>(
              `UPDATE ${tables[kind]} r SET locked_fields=CASE WHEN b.locked IS NULL THEN r.locked_fields ELSE ARRAY(SELECT k FROM unnest(b.locked) WITH ORDINALITY AS l(k,n) WHERE NOT (k=ANY(COALESCE(b.boxes,'{}')) AND NULLIF(btrim(${after}->>k),'') IS NOT NULL) ORDER BY n) END${kind === "companies" ? ",name=COALESCE(b.name,r.name),website=CASE WHEN b.name IS NULL THEN r.website ELSE b.website END" : ""},updated_at=now() FROM jsonb_to_recordset($2::jsonb) AS b(id uuid,version text,locked text[],boxes text[],name text,website text) WHERE r.user_id=$1 AND r.id=b.id AND r.updated_at::text=b.version RETURNING r.id,b.name IS NOT NULL AS renamed,ARRAY(SELECT k FROM unnest(COALESCE(b.boxes,'{}')) AS k WHERE k=ANY(r.locked_fields)) AS boxes`,
              [u, JSON.stringify(records)],
            )
          ).rows
        : [];
      back += put.length;
      // Offered again: the boxes locked again, and those kept.
      await c.query(
        "INSERT INTO crm_frozen_boxes(user_id,kind,record_id,boxes) SELECT $1,$2,b.id,b.boxes FROM jsonb_to_recordset($3::jsonb) AS b(id uuid,boxes text[]) WHERE cardinality(b.boxes)>0 ON CONFLICT(user_id,kind,record_id) DO UPDATE SET boxes=ARRAY(SELECT DISTINCT unnest(crm_frozen_boxes.boxes||EXCLUDED.boxes))",
        [u, kind, JSON.stringify([...put, ...kept])],
      );
      // And each name: proposed again, renamed or turned down, and a
      // stand-in name listed again.
      const named = [
        ...put.filter((r) => r.renamed).map((r) => r.id),
        ...kept.filter((r) => r.name).map((r) => r.id),
      ];
      if (kind === "companies" && named.length)
        await c.query(
          "UPDATE crm_company_names SET outcome='proposed' WHERE user_id=$1 AND company_id=ANY($2::uuid[])",
          [u, named],
        );
      if (kind === "people" && named.length)
        await c.query(
          "DELETE FROM crm_kept_names WHERE user_id=$1 AND person_id=ANY($2::uuid[])",
          [u, named],
        );
    }
    await c.query(
      "UPDATE crm_action_receipts SET result=result||'{\"undone\":true}'::jsonb,updated_at=now() WHERE user_id=$1 AND action_key=$2",
      [u, id],
    );
    return { ok: true, skipped: data.records.length - back };
  });
}
