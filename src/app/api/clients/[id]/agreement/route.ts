import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/auth-guard";
import { query, getDatabaseErrorMessage, isDatabaseUnavailableError } from "@/lib/db";
import type { Client } from "@/lib/types";
import {
  DOCX_MIME_TYPE,
  generateAgreementDocument,
} from "@/lib/agreement-generator";

type RouteContext = { params: Promise<{ id: string }> };

/**
 * POST /api/clients/:id/agreement — Generate a filled coaching agreement.
 * Body: { scope_of_work?: string, fees?: string, end_date?: string }
 * Returns: application/vnd.openxmlformats-officedocument.wordprocessingml.document
 */
export async function POST(req: NextRequest, ctx: RouteContext) {
  const authError = await requireAuth();
  if (authError) return authError;

  try {
    const { id } = await ctx.params;
    const [client] = await query<Client>(`SELECT * FROM clients WHERE id = $1`, [id]);
    if (!client) {
      return NextResponse.json({ error: "Client not found" }, { status: 404 });
    }

    const body = await req.json().catch(() => ({}));
    const templateId: string = body.template || "coaching";
    const scopeOfWork = body.scope_of_work || "Career coaching sessions as outlined in the proposal.";
    const fees = body.fees || "As outlined in the invoice provided separately.";
    const agreement = generateAgreementDocument({
      client,
      templateId,
      scopeOfWork,
      fees,
      endDate: body.end_date,
    });

    // Update client record
    await query(
      `UPDATE clients SET agreement_generated_at = NOW(), status = CASE WHEN status = 'prospect' THEN 'onboarding' ELSE status END WHERE id = $1`,
      [id]
    );

    return new Response(new Uint8Array(agreement.buffer), {
      headers: {
        "Content-Type": DOCX_MIME_TYPE,
        "Content-Disposition": `attachment; filename="${agreement.filename}"`,
      },
    });
  } catch (error) {
    if (isDatabaseUnavailableError(error)) {
      return NextResponse.json({ error: getDatabaseErrorMessage(error) }, { status: 503 });
    }
    console.error("[clients/agreement] Error:", error);
    return NextResponse.json({ error: getDatabaseErrorMessage(error) }, { status: 500 });
  }
}
