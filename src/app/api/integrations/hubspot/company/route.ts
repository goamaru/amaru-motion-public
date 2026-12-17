import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/auth-guard";
import { createHubSpotCompany } from "@/lib/hubspot";

export async function POST(req: NextRequest) {
  const authError = await requireAuth();
  if (authError) return authError;
  try {
    const { name, domain } = await req.json();
    if (!name || !String(name).trim()) {
      return NextResponse.json({ error: "name is required" }, { status: 400 });
    }
    const result = await createHubSpotCompany({ name: String(name), domain: domain ? String(domain) : undefined });
    if (!result.success) return NextResponse.json({ error: result.error }, { status: 500 });
    return NextResponse.json(result, { status: 201 });
  } catch (error) {
    console.error("HubSpot create company error:", error);
    return NextResponse.json({ error: error instanceof Error ? error.message : "Failed to create company" }, { status: 500 });
  }
}
