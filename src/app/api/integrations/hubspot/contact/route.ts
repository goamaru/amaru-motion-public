import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/auth-guard";
import { getContactProfile, createHubSpotContact } from "@/lib/hubspot";

/**
 * GET /api/integrations/hubspot/contact?email=... — Get the Sales Extension profile.
 */
export async function GET(req: NextRequest) {
  const authError = await requireAuth();
  if (authError) return authError;

  const email = req.nextUrl.searchParams.get("email");
  if (!email) {
    return NextResponse.json({ error: "email param is required" }, { status: 400 });
  }

  try {
    const profile = await getContactProfile(email);
    return NextResponse.json(profile);
  } catch (error) {
    console.error("HubSpot contact profile error:", error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Failed to fetch profile" },
      { status: 500 }
    );
  }
}

/**
 * POST /api/integrations/hubspot/contact — Create a new contact.
 * Body: { email, firstName?, lastName?, company? }
 */
export async function POST(req: NextRequest) {
  const authError = await requireAuth();
  if (authError) return authError;

  try {
    const { email, firstName, lastName, company } = await req.json();
    if (!email) {
      return NextResponse.json({ error: "email is required" }, { status: 400 });
    }

    const result = await createHubSpotContact({ email, firstName, lastName, company });
    if (!result.success) {
      return NextResponse.json({ error: result.error }, { status: 500 });
    }

    return NextResponse.json(result, { status: 201 });
  } catch (error) {
    console.error("HubSpot create contact error:", error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Failed to create contact" },
      { status: 500 }
    );
  }
}
