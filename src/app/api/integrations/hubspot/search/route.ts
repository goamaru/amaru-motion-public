import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/auth-guard";
import { searchCompanies, searchContacts, searchDeals } from "@/lib/hubspot";

export async function GET(req: NextRequest) {
  const authError = await requireAuth();
  if (authError) return authError;

  const type = req.nextUrl.searchParams.get("type");
  const q = req.nextUrl.searchParams.get("q") ?? "";
  if (type !== "contact" && type !== "company" && type !== "deal") {
    return NextResponse.json({ error: "type must be 'contact', 'company', or 'deal'" }, { status: 400 });
  }
  try {
    const results =
      type === "contact"
        ? await searchContacts(q)
        : type === "company"
          ? await searchCompanies(q)
          : await searchDeals(q);
    return NextResponse.json({ results });
  } catch (error) {
    console.error("HubSpot search route error:", error);
    return NextResponse.json({ error: error instanceof Error ? error.message : "Search failed" }, { status: 500 });
  }
}
