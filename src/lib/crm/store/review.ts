import { z } from "zod";
import { withCrmRead, withCrmTransaction } from "./transaction";
import { normalizeIdentity, normalizeName, type Identity } from "../identity";
import { CrmError } from "../types";
import { notGroup, putOnDeal, takenOff } from "./deals";
import { keepOffAsAsked } from "./people";
import { keepPitches } from "./pitches";
export async function reviews(offset = 0) {
  return withCrmRead(async (c, u) => ({
    items: (
      await c.query(
        // Candidates that were deleted, so the item can offer to bring them back.
        "SELECT r.*,(SELECT jsonb_agg(jsonb_build_object('id',p.id,'name',p.name) ORDER BY p.name,p.id) FROM crm_people p WHERE p.user_id=r.user_id AND p.id::text IN (SELECT jsonb_array_elements_text(r.payload->'candidate_ids')) AND p.archived_at IS NOT NULL AND p.merged_into IS NULL) AS deleted_people FROM crm_review_items r WHERE r.user_id=$1 AND r.status='open' ORDER BY r.created_at,r.id LIMIT 50 OFFSET $2",
        [u, Math.max(0, offset)],
      )
    ).rows,
    total: Number(
      (
        await c.query(
          "SELECT count(*) FROM crm_review_items WHERE user_id=$1 AND status='open'",
          [u],
        )
      ).rows[0].count,
    ),
  }));
}
const resolution = z.strictObject({
  action: z.enum(["attach", "create", "dismiss", "link_deal", "date", "retry"]),
  person_id: z.uuid().optional(),
  name: z.string().trim().min(1).max(300).optional(),
  deal_id: z.uuid().optional(),
  date: z.iso.date().optional(),
});
export async function resolveReview(id: string, input: unknown) {
  z.uuid().parse(id);
  const v = resolution.parse(input);
  return withCrmTransaction(async (c, u) => {
    await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [
      `crm:identity:${u}`,
    ]);
    const item = (
      await c.query<{
        kind: string;
        status: string;
        source_key: string;
        payload: {
          name?: string;
          identities?: Identity[];
          conversation_id?: string;
        };
      }>(
        "SELECT * FROM crm_review_items WHERE user_id=$1 AND id=$2 FOR UPDATE",
        [u, id],
      )
    ).rows[0];
    if (!item) throw new CrmError("Review item not found.", 404);
    if (item.status !== "open") return { ok: true, replayed: true };
    let personId = v.person_id ?? null;
    if (["attach", "create"].includes(v.action)) {
      if (!["identity_match", "unknown_texter"].includes(item.kind))
        throw new CrmError("Choose the appropriate review action.");
      const identities = (item.payload.identities ?? []).map(normalizeIdentity);
      if (identities.some((i) => !i))
        throw new CrmError(
          "Invalid source identity. Edit the person manually.",
        );
      if (v.action === "create") {
        const name = v.name ?? item.payload.name;
        if (!name) throw new CrmError("Enter the person's name.");
        personId = (
          await c.query(
            "INSERT INTO crm_people(user_id,name,normalized_name,source,hidden,locked_fields) VALUES($1,$2,$3,'manual',false,'{name}') RETURNING id",
            [u, name, normalizeName(name)],
          )
        ).rows[0].id;
      }
      if (
        !personId ||
        !(
          await c.query(
            "SELECT id FROM crm_people WHERE user_id=$1 AND id=$2 AND archived_at IS NULL",
            [u, personId],
          )
        ).rowCount
      )
        throw new CrmError("Choose an active person.");
      for (const i of identities as Identity[]) {
        const existing = (
          await c.query(
            "SELECT person_id FROM crm_person_identities WHERE user_id=$1 AND kind=$2 AND value=$3",
            [u, i.kind, i.value],
          )
        ).rows[0];
        if (existing && existing.person_id !== personId) {
          const owner = (
            await c.query<{ name: string; deleted: boolean }>(
              "SELECT name,archived_at IS NOT NULL AS deleted FROM crm_people WHERE user_id=$1 AND id=$2",
              [u, existing.person_id],
            )
          ).rows[0];
          throw new CrmError(
            owner?.deleted
              ? `${owner.name} has this address and was deleted. Bring them back instead.`
              : "This identity belongs to another person. Use Merge duplicates first.",
            409,
          );
        }
        await c.query(
          "INSERT INTO crm_person_identities(user_id,person_id,kind,value,source) VALUES($1,$2,$3,$4,'manual') ON CONFLICT DO NOTHING",
          [u, personId, i.kind, i.value],
        );
      }
      // Shown as Show in CRM shows someone: Hidden becomes the user's box
      // when this changes it, so they are someone he has touched and the AI
      // can't hide them again.
      await c.query(
        "UPDATE crm_people SET hidden=false,hidden_reason=NULL,locked_fields=CASE WHEN hidden OR hidden_reason IS NOT NULL THEN ARRAY(SELECT DISTINCT unnest(locked_fields||'{hidden}'::text[])) ELSE locked_fields END WHERE user_id=$1 AND id=$2 AND hidden_reason IS DISTINCT FROM 'never_track'",
        [u, personId],
      );
      // Shown by hand, so a pitch of theirs is kept.
      await keepPitches(c, u, { personIds: [personId] });
      // Left unticked on an email's card: kept off that deal, as the card
      // keeps off anyone unticked it knows, unless they're on it already.
      // That's this question's deals, and those of any other question about
      // these addresses, such as one set to Ignore under another name.
      await keepOffAsAsked(c, u, personId, identities as Identity[]);
    } else if (v.action === "link_deal") {
      if (
        item.kind !== "deal_choice" ||
        !item.payload.conversation_id ||
        !v.deal_id
      )
        throw new CrmError("Choose a deal.");
      await c.query(
        "UPDATE crm_conversations SET deal_id=$3,deal_link_source='user',revision=revision+1 WHERE user_id=$1 AND id=$2",
        [u, item.payload.conversation_id, v.deal_id],
      );
      // Its people are put on the deal by hand, all but anyone taken off it
      // by hand: the answer picks the deal for the email, not them. A group
      // email brings none of them (D39).
      const people = (
        await c.query<{ person_id: string }>(
          `SELECT cp.person_id FROM crm_conversation_people cp WHERE cp.user_id=$1 AND cp.conversation_id=$2 AND NOT ${takenOff("cp.user_id", "$3::uuid", "cp.person_id")} AND ${notGroup("conversation", "cp.user_id", "cp.conversation_id")}`,
          [u, item.payload.conversation_id, v.deal_id],
        )
      ).rows.map((r) => r.person_id);
      await putOnDeal(c, u, v.deal_id, people);
    } else if (v.action === "date") {
      if (
        item.kind !== "date_choice" ||
        !item.payload.conversation_id ||
        !v.date
      )
        throw new CrmError("Choose a date from the conversation.");
      await c.query(
        "INSERT INTO crm_followup_actions(user_id,kind,conversation_id,source_key,due_on) VALUES($1,'resume_contact',$2,$3,$4) ON CONFLICT DO NOTHING",
        [u, item.payload.conversation_id, `review:${id}`, v.date],
      );
      await c.query(
        "UPDATE crm_conversations SET wait_until=$3,wait_reason='asked_to_wait',wait_based_on=last_message_at,revision=revision+1 WHERE user_id=$1 AND id=$2",
        [u, item.payload.conversation_id, v.date],
      );
    }
    await c.query(
      "UPDATE crm_review_items SET status=$3,resolved_at=now(),payload=payload||$4::jsonb WHERE user_id=$1 AND id=$2",
      [
        u,
        id,
        v.action === "dismiss" ? "dismissed" : "resolved",
        JSON.stringify({ resolved_person_id: personId }),
      ],
    );
    // Back through sync goes only the email this answer can free: email
    // waiting on this question, the email a Retry is for and, after an answer
    // about who someone is, email parked before the CRM noted its questions.
    // Each one is read from Gmail again.
    if (v.action !== "dismiss")
      await c.query(
        "UPDATE crm_sync_work SET status='pending',attempts=0,next_attempt_at=now() WHERE user_id=$1 AND status='review' AND ($2::uuid=ANY(review_ids) OR id::text=$3 OR ($4 AND review_ids IS NULL AND last_error_code IS NULL))",
        [
          u,
          id,
          item.kind === "source_parse" ? item.source_key : null,
          ["attach", "create"].includes(v.action),
        ],
      );
    return { ok: true, person_id: personId };
  });
}
