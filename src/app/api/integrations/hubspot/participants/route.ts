import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/auth-guard";
import { findContactsByEmails } from "@/lib/hubspot";

/** Match the people explicitly present on an email to existing HubSpot contacts. */
export async function POST(req: NextRequest) {
  const authError = await requireAuth();
  if (authError) return authError;

  try {
    const body = await req.json();
    if (!Array.isArray(body?.emails)) {
      return NextResponse.json({ error: "emails must be an array" }, { status: 400 });
    }
    const submittedEmails = body.emails as unknown[];
    const emails: string[] = Array.from(
      new Set(
        submittedEmails
          .filter((email: unknown): email is string => typeof email === "string")
          .map((email) => email.trim().toLowerCase())
          .filter(Boolean)
      )
    ).slice(0, 50);

    return NextResponse.json({ contacts: await findContactsByEmails(emails) });
  } catch (error) {
    console.error("HubSpot participant lookup route error:", error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Participant lookup failed" },
      { status: 500 }
    );
  }
}
