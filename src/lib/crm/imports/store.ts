import { createHash } from "node:crypto";
import { z } from "zod";
import type { PoolClient } from "pg";
import { withCrmTransaction } from "../store/transaction";
import { resolvePersonInTransaction } from "../store/people";
import { currencyCode } from "../store/records";
import { refreshConversation } from "../store/ingest";
import {
  normalizeEmail,
  normalizeLinkedIn,
  normalizePhone,
  normalizeName,
  type Identity,
} from "../identity";
import { CrmError } from "../types";
const rowSchema = z.strictObject({
  key: z.string().min(1).max(50000),
  name: z.string().max(300),
  company: z.string().max(300).optional(),
  title: z.string().max(300).optional(),
  email: z.string().max(320).optional(),
  linkedin: z.string().max(2048).optional(),
  phone: z.string().max(80).optional(),
  category: z.string().max(150).optional(),
  priority: z.string().max(50).optional(),
  notes: z.string().max(30000).optional(),
  website: z.string().max(2048).optional(),
  stage: z.string().max(100).optional(),
  value_cents: z.int().min(0).max(1_000_000_000_000).optional(),
  currency: currencyCode.optional(),
  content: z.string().max(12000).optional(),
  sent_at: z.iso.datetime().optional(),
  direction: z.enum(["in", "out"]).optional(),
  conversation: z.string().max(1000).optional(),
});
const importSchema = z.strictObject({
  source: z.enum([
    "tracker",
    "linkedin_connections",
    "linkedin_messages",
    "linkedin_invitations",
    "attio_people",
    "attio_companies",
    "attio_deals",
  ]),
  rows: z.array(rowSchema).max(100),
});
const hash = (s: string) => createHash("sha256").update(s).digest("hex");
async function company(c: PoolClient, u: string, name: string) {
  const found = (
    await c.query(
      "SELECT id FROM crm_companies WHERE user_id=$1 AND lower(regexp_replace(btrim(name),'\\s+',' ','g'))=$2 AND archived_at IS NULL ORDER BY id LIMIT 2",
      [u, normalizeName(name)],
    )
  ).rows;
  if (found.length > 1)
    throw new CrmError(
      "Several companies have that name. Merge or rename them first.",
      409,
    );
  return (
    found[0]?.id ??
    (
      await c.query(
        "INSERT INTO crm_companies(user_id,name,source) VALUES($1,$2,'import') RETURNING id",
        [u, name],
      )
    ).rows[0].id
  );
}
export async function importRows(input: unknown) {
  const batch = importSchema.parse(input),
    results: Array<{
      key: string;
      status: string;
      id?: string;
      error?: string;
    }> = [];
  for (const row of batch.rows) {
    const key = hash(row.key);
    try {
      const result = await withCrmTransaction(async (c, u) => {
        await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [
          `crm:identity:${u}`,
        ]);
        const ref = (
          await c.query(
            "SELECT record_id,record_type FROM crm_external_refs WHERE user_id=$1 AND source=$2 AND external_key=$3",
            [u, batch.source, key],
          )
        ).rows[0];
        const identities: Identity[] = [];
        for (const [kind, value, normalize] of [
          ["email", row.email, normalizeEmail],
          ["linkedin", row.linkedin, normalizeLinkedIn],
          ["phone", row.phone, normalizePhone],
        ] as const) {
          if (value) {
            const normalized = normalize(value);
            if (!normalized) throw new CrmError(`Invalid ${kind} identity.`);
            identities.push({ kind, value: normalized });
          }
        }
        let personId: string | null = null,
          companyId: string | null = null,
          recordId: string | null = ref?.record_id ?? null,
          recordType: string = ref?.record_type ?? "person";
        if (batch.source === "attio_companies" || (!row.name && row.company)) {
          recordType = "company";
          recordId = recordId ?? (await company(c, u, row.company || row.name));
          companyId = recordId;
        } else if (batch.source === "attio_deals") {
          if (!row.company || !row.name)
            throw new CrmError("A deal needs a name and company.");
          companyId = await company(c, u, row.company);
          recordType = "deal";
          await c.query(
            "INSERT INTO crm_settings(user_id) VALUES($1) ON CONFLICT DO NOTHING",
            [u],
          );
          const stages = (
            await c.query("SELECT stages FROM crm_settings WHERE user_id=$1", [
              u,
            ])
          ).rows[0].stages as Array<{
            key: string;
            label: string;
            kind: string;
          }>;
          const matched = stages.find(
              (s) =>
                s.key === row.stage ||
                s.label.toLowerCase() === row.stage?.toLowerCase(),
            ),
            stage = matched?.key ?? stages.find((s) => s.kind === "open")?.key;
          if (!stage) throw new CrmError("Configure an open deal stage.");
          const notes = [
            row.notes,
            !matched && row.stage ? `Original Attio stage: ${row.stage}` : "",
          ]
            .filter(Boolean)
            .join("\n");
          if (!recordId) {
            recordId = (
              await c.query(
                "INSERT INTO crm_deals(user_id,name,company_id,stage,value_cents,currency,notes,source) VALUES($1,$2,$3,$4,$5,$6,$7,'import') RETURNING id",
                [
                  u,
                  row.name,
                  companyId,
                  stage,
                  row.value_cents ?? null,
                  row.currency ?? "USD",
                  notes,
                ],
              )
            ).rows[0].id;
            // It has only a company, so it takes no older email (D39).
          } else
            await c.query(
              "UPDATE crm_deals SET notes=CASE WHEN 'notes'=ANY(locked_fields) THEN notes ELSE $3 END,value_cents=CASE WHEN 'value_cents'=ANY(locked_fields) THEN value_cents ELSE COALESCE($4,value_cents) END,updated_at=now(),revision=revision+1 WHERE user_id=$1 AND id=$2 AND archived_at IS NULL",
              [u, recordId, notes, row.value_cents ?? null],
            );
        } else {
          if (!row.name) throw new CrmError("A person row needs a name.");
          if (ref?.record_type === "person") personId = ref.record_id;
          if (batch.source === "linkedin_connections") {
            const matched = (
              await c.query(
                "SELECT DISTINCT person_id AS id FROM crm_person_identities i JOIN jsonb_to_recordset($2::jsonb) r(kind text,value text) ON r.kind=i.kind AND r.value=i.value WHERE i.user_id=$1",
                [u, JSON.stringify(identities)],
              )
            ).rows;
            if (matched.length !== 1)
              return { status: "skipped_no_exact_match" };
            personId = matched[0].id;
          }
          if (!personId) {
            // Someone new goes in the row's company, with their work domain.
            const named = row.company;
            const resolved = await resolvePersonInTransaction(
              c,
              u,
              {
                name: row.name,
                title: row.title,
                identities,
                source: batch.source.startsWith("linkedin_")
                  ? "linkedin"
                  : "import",
              },
              { company: named ? () => company(c, u, named) : undefined },
            );
            if (resolved.status !== "created" && resolved.status !== "matched")
              return { status: resolved.status };
            personId = resolved.person.id;
            companyId = resolved.person.company_id;
          }
          const person = (
            await c.query(
              "SELECT * FROM crm_people WHERE user_id=$1 AND id=$2 AND archived_at IS NULL",
              [u, personId],
            )
          ).rows[0];
          if (!person) return { status: "skipped_archived" };
          companyId = person.company_id;
          for (const identity of identities) {
            const conflict = await c.query(
              "SELECT person_id FROM crm_person_identities WHERE user_id=$1 AND kind=$2 AND value=$3 AND person_id<>$4",
              [u, identity.kind, identity.value, personId],
            );
            if (conflict.rowCount)
              throw new CrmError(
                "An identity belongs to another CRM person. Review or merge those records first.",
                409,
              );
            await c.query(
              "INSERT INTO crm_person_identities(user_id,person_id,kind,value,source) VALUES($1,$2,$3,$4,'import') ON CONFLICT DO NOTHING",
              [u, personId, identity.kind, identity.value],
            );
          }
          if (row.company && !companyId)
            companyId = await company(c, u, row.company);
          const priority =
            (
              {
                top10: "top10",
                high: "high",
                medium: "medium",
                explore: "explore",
              } as Record<string, string>
            )[(row.priority ?? "").toLowerCase().replace(/[^a-z0-9]/g, "")] ??
            null;
          await c.query(
            "UPDATE crm_people SET title=CASE WHEN 'title'=ANY(locked_fields) THEN title ELSE COALESCE(NULLIF($3,''),title) END,company_id=CASE WHEN 'company_id'=ANY(locked_fields) THEN company_id ELSE COALESCE(company_id,$4) END,category=CASE WHEN 'category'=ANY(locked_fields) THEN category ELSE COALESCE(NULLIF($5,''),category) END,priority=CASE WHEN 'priority'=ANY(locked_fields) THEN priority ELSE COALESCE($6,priority) END,notes=CASE WHEN 'notes'=ANY(locked_fields) THEN notes ELSE COALESCE(NULLIF($7,''),notes) END,updated_at=now() WHERE user_id=$1 AND id=$2",
            [
              u,
              personId,
              row.title ?? null,
              companyId,
              row.category ?? null,
              priority,
              row.notes ?? null,
            ],
          );
          recordId = personId;
          recordType = "person";
          if (
            ["linkedin_messages", "linkedin_invitations"].includes(batch.source)
          ) {
            if (!row.sent_at)
              throw new CrmError(
                "LinkedIn activity needs a valid source date.",
              );
            const external = hash(
              row.conversation ||
                identities.find((i) => i.kind === "linkedin")?.value ||
                personId!,
            );
            const conversation = (
              await c.query(
                "INSERT INTO crm_conversations(user_id,channel,external_id,subject) VALUES($1,'linkedin',$2,$3) ON CONFLICT(user_id,channel,external_id) DO UPDATE SET subject=EXCLUDED.subject RETURNING id",
                [u, external, `LinkedIn · ${row.name}`],
              )
            ).rows[0];
            await c.query(
              "INSERT INTO crm_messages(user_id,conversation_id,channel,external_id,direction,sent_at,from_value,body_text,message_kind,source_version,provenance) VALUES($1,$2,'linkedin',$3,$4,$5,$6,$7,'human',$8,'linkedin_export') ON CONFLICT(user_id,channel,external_id) DO UPDATE SET body_text=EXCLUDED.body_text,source_version=EXCLUDED.source_version,direction=EXCLUDED.direction,sent_at=EXCLUDED.sent_at",
              [
                u,
                conversation.id,
                key,
                row.direction ?? "in",
                row.sent_at,
                row.name,
                row.content ?? "Invitation",
                hash(JSON.stringify(row)),
              ],
            );
            await c.query(
              "INSERT INTO crm_conversation_people(user_id,conversation_id,person_id) VALUES($1,$2,$3) ON CONFLICT DO NOTHING",
              [u, conversation.id, personId],
            );
            await c.query(
              "UPDATE crm_conversations x SET source_version=v.fingerprint,revision=revision+1,ai_status='pending',ai_attempts=0 FROM (SELECT md5(string_agg(external_id||source_version,'|' ORDER BY external_id)) AS fingerprint FROM crm_messages WHERE user_id=$1 AND conversation_id=$2) v WHERE x.user_id=$1 AND x.id=$2 AND x.source_version<>v.fingerprint",
              [u, conversation.id],
            );
            await refreshConversation(c, u, conversation.id);
          }
        }
        if (companyId) {
          const priority =
            (
              {
                top10: "top10",
                high: "high",
                medium: "medium",
                explore: "explore",
              } as Record<string, string>
            )[(row.priority ?? "").toLowerCase().replace(/[^a-z0-9]/g, "")] ??
            null;
          if (priority)
            await c.query(
              "UPDATE crm_companies SET priority=$3 WHERE user_id=$1 AND id=$2 AND NOT('priority'=ANY(locked_fields))",
              [u, companyId, priority],
            );
          await c.query(
            "UPDATE crm_companies SET category=CASE WHEN 'category'=ANY(locked_fields) THEN category ELSE COALESCE(NULLIF($3,''),category) END,notes=CASE WHEN 'notes'=ANY(locked_fields) THEN notes ELSE CASE WHEN $4::boolean THEN COALESCE(NULLIF($5,''),notes) ELSE notes END END,website=CASE WHEN 'website'=ANY(locked_fields) THEN website ELSE COALESCE(NULLIF($6,''),website) END WHERE user_id=$1 AND id=$2",
            [
              u,
              companyId,
              row.category ?? null,
              recordType === "company",
              row.notes ?? null,
              row.website ?? null,
            ],
          );
        }
        if (recordId)
          await c.query(
            "INSERT INTO crm_external_refs(user_id,source,external_key,record_type,record_id) VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING",
            [u, batch.source, key, recordType, recordId],
          );
        return {
          status: ref ? "updated" : "imported",
          id: recordId ?? undefined,
        };
      });
      results.push({ key: row.key, ...result });
    } catch (error) {
      results.push({
        key: row.key,
        status: "error",
        error:
          error instanceof CrmError
            ? error.message
            : "Row could not be imported. Check its values and record links.",
      });
    }
  }
  return { results };
}
