/**
 * Pure helpers for AI-suggested HubSpot associations.
 *
 * The model NEVER invents records: it is handed a candidate list fetched from
 * HubSpot and asked to pick from it. `parseSuggestionResponse` then drops any
 * id that isn't in that list, so a hallucinated record can't reach the CRM. The
 * suggestion is only ever a pre-tick — the user still confirms before anything
 * is written.
 */

export interface SuggestCandidate {
  id: string;
  /** Human label shown to the model (name, plus stage/domain for context). */
  label: string;
}

export interface SuggestCandidates {
  contacts: SuggestCandidate[];
  companies: SuggestCandidate[];
  deals: SuggestCandidate[];
}

export interface AssociationSuggestion {
  objectType: "contact" | "company" | "deal";
  objectId: string;
  /** One-line rationale, surfaced next to the pre-ticked row. */
  reason: string;
}

const MAX_BODY_CHARS = 1500;
const MAX_REASON_CHARS = 120;

export function buildSuggestPrompt(
  email: { subject: string; body: string },
  candidates: SuggestCandidates
): string {
  const contactLines = candidates.contacts.map((c) => `- contact:${c.id} — ${c.label}`);
  const companyLines = candidates.companies.map((c) => `- company:${c.id} — ${c.label}`);
  const dealLines = candidates.deals.map((d) => `- deal:${d.id} — ${d.label}`);
  const body = email.body.slice(0, MAX_BODY_CHARS);

  return [
    "You tag a logged email against existing HubSpot records.",
    "",
    "Email subject: " + email.subject,
    "Email body:",
    body,
    "",
    "Candidate records (you may ONLY choose from these exact ids):",
    ...(contactLines.length ? contactLines : ["- (no contacts)"]),
    ...(companyLines.length ? companyLines : ["- (no companies)"]),
    ...(dealLines.length ? dealLines : ["- (no deals)"]),
    "",
    'Reply with ONLY a JSON array, no prose: [{"objectType":"contact|company|deal","objectId":"<id>","reason":"<short why>"}]',
    "Rules:",
    "- DO include a record when the email clearly concerns it — names the organization, the project, or the work it covers. An obvious match should be returned.",
    "- Do NOT match on loose overlap: a shared date, city, or common word is not a match.",
    "- Newsletters, receipts, shipping notices and system alerts concern none of these records — return [].",
    "- If nothing clearly relates, return [].",
    "- The reason must point to concrete wording from the email, not a general impression.",
    "- Never invent an id. Only use ids listed above.",
  ].join("\n");
}

/** Pull the first JSON array out of a model reply that may include prose or fences. */
function extractJsonArray(raw: string): unknown {
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const source = fenced ? fenced[1] : raw;
  const start = source.indexOf("[");
  const end = source.lastIndexOf("]");
  if (start === -1 || end === -1 || end < start) return null;
  try {
    return JSON.parse(source.slice(start, end + 1));
  } catch {
    return null;
  }
}

export function parseSuggestionResponse(
  raw: string,
  candidates: SuggestCandidates
): AssociationSuggestion[] {
  const parsed = extractJsonArray(raw);
  if (!Array.isArray(parsed)) return [];

  const contactIds = new Set(candidates.contacts.map((c) => c.id));
  const companyIds = new Set(candidates.companies.map((c) => c.id));
  const dealIds = new Set(candidates.deals.map((d) => d.id));
  const seen = new Set<string>();
  const out: AssociationSuggestion[] = [];

  for (const entry of parsed) {
    if (!entry || typeof entry !== "object") continue;
    const { objectType, objectId, reason } = entry as Record<string, unknown>;
    if (objectType !== "contact" && objectType !== "company" && objectType !== "deal") continue;
    const id = typeof objectId === "string" ? objectId : String(objectId ?? "");
    if (!id) continue;

    // The anti-hallucination gate: the id must exist in what we sent.
    const known =
      objectType === "contact"
        ? contactIds.has(id)
        : objectType === "company"
          ? companyIds.has(id)
          : dealIds.has(id);
    if (!known) continue;

    const key = `${objectType}:${id}`;
    if (seen.has(key)) continue;
    seen.add(key);

    out.push({
      objectType,
      objectId: id,
      reason: (typeof reason === "string" ? reason : "").trim().slice(0, MAX_REASON_CHARS),
    });
  }

  return out;
}
