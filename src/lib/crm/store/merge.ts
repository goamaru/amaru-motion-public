import { z } from "zod";
import { withCrmRead, withCrmTransaction } from "./transaction";
import { mergePersonLinks } from "./links";
import { CrmError } from "../types";
const mergeSchema = z.strictObject({
  kind: z.enum(["people", "companies"]),
  keep_id: z.uuid(),
  remove_id: z.uuid(),
  take_from_removed: z
    .array(
      z.enum([
        "name",
        "title",
        "company_id",
        "category",
        "priority",
        "relationship",
        "website",
        "description",
      ]),
    )
    .max(9)
    .default([]),
});
/** User-selected survivor; links and identities move atomically. The old row remains archived. */
export async function mergeRecords(input: unknown) {
  const v = mergeSchema.parse(input);
  if (v.keep_id === v.remove_id)
    throw new CrmError("Choose two different records.");
  return withCrmTransaction(async (c, u) => {
    await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [
      `crm:identity:${u}`,
    ]);
    const table = v.kind === "people" ? "crm_people" : "crm_companies";
    const rows = (
      await c.query(
        `SELECT * FROM ${table} WHERE user_id=$1 AND id=ANY($2::uuid[]) AND archived_at IS NULL ORDER BY id FOR UPDATE`,
        [u, [v.keep_id, v.remove_id]],
      )
    ).rows;
    if (rows.length !== 2)
      throw new CrmError("Both records must be active and yours.", 404);
    const keep = rows.find((p) => p.id === v.keep_id),
      removed = rows.find((p) => p.id === v.remove_id);
    const allowed =
      v.kind === "people"
        ? [
            "name",
            "title",
            "company_id",
            "category",
            "priority",
            "relationship",
          ]
        : ["name", "category", "priority", "website", "description"];
    if (v.take_from_removed.some((f) => !allowed.includes(f)))
      throw new CrmError("That field is unavailable for this record type.");
    const fields = v.take_from_removed,
      args: unknown[] = [u, v.keep_id, ...fields.map((f) => removed[f])],
      sets = fields.map((f, n) => `${f}=$${n + 3}`);
    args.push(
      [
        keep.notes,
        removed.notes ? `Merged from ${removed.name}:\n${removed.notes}` : "",
      ]
        .filter(Boolean)
        .join("\n\n")
        .slice(0, 30000),
    );
    sets.push(`notes=$${args.length}`);
    args.push([...new Set([...fields, ...removed.locked_fields, "notes"])]);
    sets.push(
      `locked_fields=ARRAY(SELECT DISTINCT unnest(locked_fields||$${args.length}::text[]))`,
    );
    if (v.kind === "people" && fields.includes("name")) {
      args.push(removed.normalized_name);
      sets.push(`normalized_name=$${args.length}`);
    }
    await c.query(
      `UPDATE ${table} SET ${sets.join(",")},updated_at=now() WHERE user_id=$1 AND id=$2`,
      args,
    );
    if (v.kind === "people") {
      await c.query(
        "UPDATE crm_person_identities SET person_id=$2 WHERE user_id=$1 AND person_id=$3",
        [u, v.keep_id, v.remove_id],
      );
      for (const [link, column] of [
        ["crm_conversation_people", "conversation_id"],
        ["crm_meeting_people", "meeting_id"],
        ["crm_activity_people", "activity_id"],
        ["crm_deal_people", "deal_id"],
      ]) {
        await c.query(
          `INSERT INTO ${link}(user_id,${column},person_id,role) SELECT user_id,${column},$2,role FROM ${link} WHERE user_id=$1 AND person_id=$3 ON CONFLICT DO NOTHING`,
          [u, v.keep_id, v.remove_id],
        );
        await c.query(`DELETE FROM ${link} WHERE user_id=$1 AND person_id=$2`, [
          u,
          v.remove_id,
        ]);
      }
      // Deals either was taken off by hand, unless the one kept is on them.
      await c.query(
        "INSERT INTO crm_deal_removed_people(user_id,deal_id,person_id,removed_at) SELECT r.user_id,r.deal_id,$2,r.removed_at FROM crm_deal_removed_people r WHERE r.user_id=$1 AND r.person_id=$3 AND NOT EXISTS(SELECT 1 FROM crm_deal_people dp WHERE dp.user_id=r.user_id AND dp.deal_id=r.deal_id AND dp.person_id=$2) ON CONFLICT DO NOTHING",
        [u, v.keep_id, v.remove_id],
      );
      await c.query(
        "DELETE FROM crm_deal_removed_people r WHERE r.user_id=$1 AND (r.person_id=$3 OR (r.person_id=$2 AND EXISTS(SELECT 1 FROM crm_deal_people dp WHERE dp.user_id=r.user_id AND dp.deal_id=r.deal_id AND dp.person_id=$2)))",
        [u, v.keep_id, v.remove_id],
      );
      await mergePersonLinks(c, u, v.keep_id, v.remove_id);
      await c.query(
        "UPDATE crm_people SET last_contact_at=greatest(last_contact_at,$3::timestamptz),draft_ids=ARRAY(SELECT DISTINCT unnest(draft_ids||$4::text[])),hidden=hidden OR $5,hidden_reason=CASE WHEN $5 THEN 'never_track' ELSE hidden_reason END WHERE user_id=$1 AND id=$2",
        [
          u,
          v.keep_id,
          removed.last_contact_at,
          removed.draft_ids,
          removed.hidden_reason === "never_track",
        ],
      );
      await c.query(
        "UPDATE crm_people SET archived_at=now(),merged_into=$3 WHERE user_id=$1 AND id=$2",
        [u, v.remove_id, v.keep_id],
      );
    } else {
      await c.query(
        "UPDATE crm_people SET company_id=$2,updated_at=now() WHERE user_id=$1 AND company_id=$3",
        [u, v.keep_id, v.remove_id],
      );
      await c.query(
        "UPDATE crm_deals SET company_id=$2,revision=revision+1,updated_at=now() WHERE user_id=$1 AND company_id=$3",
        [u, v.keep_id, v.remove_id],
      );
      await c.query(
        "UPDATE crm_activities SET company_id=$2 WHERE user_id=$1 AND company_id=$3",
        [u, v.keep_id, v.remove_id],
      );
      await c.query(
        "UPDATE crm_company_domains SET company_id=$2 WHERE user_id=$1 AND company_id=$3",
        [u, v.keep_id, v.remove_id],
      );
      await c.query(
        "UPDATE crm_companies SET archived_at=now() WHERE user_id=$1 AND id=$2",
        [u, v.remove_id],
      );
    }
    await c.query(
      "UPDATE crm_external_refs SET record_id=$2 WHERE user_id=$1 AND record_id=$3 AND record_type=$4",
      [u, v.keep_id, v.remove_id, v.kind === "people" ? "person" : "company"],
    );
    await c.query(
      "UPDATE crm_conversations SET revision=revision+1 WHERE user_id=$1",
      [u],
    );
    return { ok: true, id: v.keep_id };
  });
}
export async function duplicateCandidates() {
  return withCrmRead(async (c, u) => ({
    people: (
      await c.query(
        "SELECT normalized_name AS name,jsonb_agg(jsonb_build_object('id',id,'name',name,'title',title)) AS records FROM crm_people WHERE user_id=$1 AND archived_at IS NULL GROUP BY normalized_name HAVING count(*)>1 ORDER BY normalized_name LIMIT 50",
        [u],
      )
    ).rows,
    companies: (
      await c.query(
        "SELECT lower(btrim(name)) AS name,jsonb_agg(jsonb_build_object('id',id,'name',name)) AS records FROM crm_companies WHERE user_id=$1 AND archived_at IS NULL GROUP BY lower(btrim(name)) HAVING count(*)>1 ORDER BY lower(btrim(name)) LIMIT 50",
        [u],
      )
    ).rows,
  }));
}
