import { NextResponse } from "next/server";
import { requireAuth } from "@/lib/auth-guard";
import { isHubSpotConfigured } from "@/lib/hubspot";

/**
 * GET /api/integrations/hubspot — Check if HubSpot is configured.
 * Logging lives at POST /api/integrations/hubspot/thread.
 */
export async function GET() {
  const authError = await requireAuth();
  if (authError) return authError;

  return NextResponse.json({ configured: await isHubSpotConfigured() });
}
