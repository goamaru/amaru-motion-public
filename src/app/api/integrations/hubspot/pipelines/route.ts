import { NextResponse } from "next/server";
import { requireAuth } from "@/lib/auth-guard";
import { getDealPipelines } from "@/lib/hubspot";

/**
 * GET /api/integrations/hubspot/pipelines
 * Returns deal pipelines with their ordered stages.
 */
export async function GET() {
  const authError = await requireAuth();
  if (authError) return authError;

  const result = await getDealPipelines();
  if (!result.success) {
    return NextResponse.json(
      { error: result.error ?? "Failed to fetch pipelines" },
      { status: 500 }
    );
  }
  return NextResponse.json({ pipelines: result.pipelines ?? [] });
}
