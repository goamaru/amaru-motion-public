import { z } from "zod";
import { withCrmRead, withCrmTransaction } from "./transaction";
import { CrmError } from "../types";
export const TEMPLATE_FIELDS = [
  "first_name",
  "name",
  "title",
  "company",
  "deal",
  "next_step",
  "your_name",
] as const;
const templateSchema = z.strictObject({
  name: z.string().trim().min(1).max(200),
  subject: z.string().max(1000),
  body: z.string().max(30000),
});
export async function templates() {
  return withCrmRead(
    async (c, u) =>
      (
        await c.query(
          "SELECT * FROM crm_templates WHERE user_id=$1 ORDER BY name,id",
          [u],
        )
      ).rows,
  );
}
export async function saveTemplate(input: unknown, id?: string) {
  const value = templateSchema.parse(input);
  if (id) z.uuid().parse(id);
  const unknown = [
    ...`${value.subject} ${value.body}`.matchAll(/\{\{\s*([a-z_]+)\s*\}\}/g),
  ].filter((m) => !(TEMPLATE_FIELDS as readonly string[]).includes(m[1]));
  if (unknown.length)
    throw new CrmError(`Unknown template field: ${unknown[0][1]}`);
  return withCrmTransaction(async (c, u) => {
    const row = await c.query(
      id
        ? "UPDATE crm_templates SET name=$3,subject=$4,body=$5,updated_at=now() WHERE user_id=$1 AND id=$2 RETURNING *"
        : "INSERT INTO crm_templates(user_id,id,name,subject,body) VALUES($1,COALESCE($2::uuid,gen_random_uuid()),$3,$4,$5) RETURNING *",
      [u, id ?? null, value.name, value.subject, value.body],
    );
    if (!row.rowCount) throw new CrmError("Template not found.", 404);
    return row.rows[0];
  });
}
export async function removeTemplate(id: string) {
  z.uuid().parse(id);
  return withCrmTransaction(async (c, u) => {
    await c.query("DELETE FROM crm_templates WHERE user_id=$1 AND id=$2", [
      u,
      id,
    ]);
    return { ok: true };
  });
}
export function fillTemplate(text: string, fields: Record<string, string>) {
  const missing = new Set<string>();
  const result = text.replace(
    /\{\{\s*([a-z_]+)\s*\}\}/g,
    (_, field: string) => {
      if (!fields[field]) missing.add(field);
      return fields[field] ?? "";
    },
  );
  return { text: result, missing: [...missing] };
}
export async function renderTemplate(
  id: string,
  personId: string,
  dealId?: string,
) {
  z.uuid().parse(id);
  z.uuid().parse(personId);
  if (dealId) z.uuid().parse(dealId);
  return withCrmTransaction(async (c, u) => {
    const template = (
      await c.query<{ subject: string; body: string }>(
        "SELECT * FROM crm_templates WHERE user_id=$1 AND id=$2",
        [u, id],
      )
    ).rows[0];
    const person = (
      await c.query(
        "SELECT p.*,(SELECT name FROM crm_companies c WHERE c.user_id=p.user_id AND c.id=p.company_id) AS company,(SELECT value FROM crm_person_identities i WHERE i.user_id=p.user_id AND i.person_id=p.id AND i.kind='email' ORDER BY is_primary DESC,value LIMIT 1) AS email FROM crm_people p WHERE p.user_id=$1 AND p.id=$2 AND p.archived_at IS NULL",
        [u, personId],
      )
    ).rows[0];
    if (!template || !person)
      throw new CrmError("Template or person not found.", 404);
    // A deal at their company, or one they are on: a deal with no company is
    // with its people.
    const deal = dealId
      ? (
          await c.query(
            "SELECT name,next_step FROM crm_deals d WHERE d.user_id=$1 AND d.id=$2 AND d.archived_at IS NULL AND (d.company_id=$3 OR EXISTS(SELECT 1 FROM crm_deal_people dp WHERE dp.user_id=d.user_id AND dp.deal_id=d.id AND dp.person_id=$4))",
            [u, dealId, person.company_id, personId],
          )
        ).rows[0]
      : null;
    if (dealId && !deal)
      throw new CrmError(
        "Choose a deal this person is on, or one at their company.",
      );
    const user = (
      await c.query("SELECT name FROM public.users WHERE id=$1", [u])
    ).rows[0];
    const fields = {
      first_name: person.name.split(" ")[0],
      name: person.name,
      title: person.title ?? "",
      company: person.company ?? "",
      deal: deal?.name ?? "",
      next_step: deal?.next_step ?? "",
      your_name: user?.name ?? "",
    };
    const subject = fillTemplate(template.subject, fields),
      body = fillTemplate(template.body, fields);
    return {
      to: person.email ?? "",
      subject: subject.text,
      body: body.text,
      missing: [...new Set([...subject.missing, ...body.missing])],
    };
  });
}
