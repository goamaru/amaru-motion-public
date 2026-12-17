import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/auth-guard";
import { createHubSpotDeal } from "@/lib/hubspot";

/**
 * POST /api/integrations/hubspot/deal
 * Body: { name, pipelineId, stageId, amount?, contactId? }
 *
 * Creates a new deal, optionally associated with a contact. Email → deal
 * associations are handled elsewhere (logEmailToHubSpot's `associations`
 * array), so this route intentionally doesn't accept an emailId.
 */
export async function POST(req: NextRequest) {
  const authError = await requireAuth();
  if (authError) return authError;

  try {
    const { name, pipelineId, stageId, amount, contactId } = await req.json();

    if (!name || !pipelineId || !stageId) {
      return NextResponse.json(
        { error: "name, pipelineId, and stageId are required" },
        { status: 400 }
      );
    }

    const parsedAmount =
      amount === undefined || amount === null || amount === ""
        ? undefined
        : Number(amount);
    if (parsedAmount !== undefined && !Number.isFinite(parsedAmount)) {
      return NextResponse.json(
        { error: "amount must be a number" },
        { status: 400 }
      );
    }

    const result = await createHubSpotDeal({
      name: String(name),
      pipelineId: String(pipelineId),
      stageId: String(stageId),
      amount: parsedAmount,
      contactId: contactId ? String(contactId) : undefined,
    });

    if (!result.success || !result.dealId) {
      return NextResponse.json(
        { error: result.error ?? "Failed to create deal" },
        { status: 500 }
      );
    }

    return NextResponse.json({ success: true, dealId: result.dealId }, { status: 201 });
  } catch (error) {
    console.error("HubSpot create-deal route error:", error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Failed" },
      { status: 500 }
    );
  }
}
