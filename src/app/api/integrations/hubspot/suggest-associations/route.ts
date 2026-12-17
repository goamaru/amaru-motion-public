import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/auth-guard";
import { completeAssistantText } from "@/lib/assistant-provider";
import {
  buildSuggestPrompt,
  parseSuggestionResponse,
  type SuggestCandidates,
} from "@/lib/hubspot-suggest";

interface ContactInput {
  id: string;
  name?: string;
  email?: string | null;
}
interface CompanyInput {
  id: string;
  name?: string;
  domain?: string | null;
}
interface DealInput {
  id: string;
  name?: string;
  stage?: string;
}

/**
 * POST /api/integrations/hubspot/suggest-associations
 * Body: { subject, body, contacts: ContactInput[], companies: CompanyInput[], deals: DealInput[] }
 *
 * Asks the configured assistant which of the CALLER-SUPPLIED records the email
 * relates to. The model only ever picks from that list, and the parser drops
 * anything it didn't recognise — so a hallucinated record can't be suggested.
 * Nothing is written to HubSpot here; the caller pre-ticks and the user confirms.
 */
export async function POST(req: NextRequest) {
  const authError = await requireAuth();
  if (authError) return authError;

  try {
    const { subject, body, contacts, companies, deals } = await req.json();

    const candidates: SuggestCandidates = {
      contacts: (Array.isArray(contacts) ? contacts : []).map((c: ContactInput) => ({
        id: String(c.id),
        label: [c.name, c.email].filter(Boolean).join(" — "),
      })),
      companies: (Array.isArray(companies) ? companies : []).map((c: CompanyInput) => ({
        id: String(c.id),
        label: [c.name, c.domain].filter(Boolean).join(" — "),
      })),
      deals: (Array.isArray(deals) ? deals : []).map((d: DealInput) => ({
        id: String(d.id),
        label: [d.name, d.stage].filter(Boolean).join(" — "),
      })),
    };

    // Nothing to choose from — don't spend a model call to answer "none".
    if (!candidates.contacts.length && !candidates.companies.length && !candidates.deals.length) {
      return NextResponse.json({ suggestions: [] });
    }

    const prompt = buildSuggestPrompt(
      { subject: String(subject ?? ""), body: String(body ?? "") },
      candidates
    );

    const raw = await completeAssistantText([
      {
        role: "system",
        content:
          "You classify emails against CRM records. Reply with JSON only — no prose, no code fences.",
      },
      { role: "user", content: prompt },
    ]);

    return NextResponse.json({ suggestions: parseSuggestionResponse(raw, candidates) });
  } catch (error) {
    // Surfaced, never swallowed: the assistant being down must read as an error
    // in the picker, not as "nothing to suggest".
    console.error("HubSpot suggest-associations error:", error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Failed to suggest associations" },
      { status: 500 }
    );
  }
}
