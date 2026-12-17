import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/auth-guard";
import { getTemplate, substituteVariables } from "@/lib/email-templates";
import { getContactDetails, isHubSpotConfigured } from "@/lib/hubspot";

/**
 * POST /api/templates/[id]/preview
 * Body: { recipientEmail?: string }
 * Returns: { subject, body, resolvedVars, missingVars }
 *
 * Resolves template placeholders against the HubSpot contact matching
 * recipientEmail. If the contact is not found or HubSpot is unconfigured,
 * placeholders are left literal and listed in missingVars — never errors.
 */
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const authError = await requireAuth();
  if (authError) return authError;

  try {
    const { id } = await params;
    const template = await getTemplate(id);
    if (!template) {
      return NextResponse.json({ error: "Template not found" }, { status: 404 });
    }

    const body = await req.json().catch(() => ({}));
    const recipientEmail =
      typeof body.recipientEmail === "string" ? body.recipientEmail.trim() : "";

    let contact = null;
    if (recipientEmail && (await isHubSpotConfigured())) {
      try {
        contact = await getContactDetails(recipientEmail);
      } catch (hubspotError) {
        // Spec §6.1: HubSpot failure must never block preview. Log so the
        // failure is visible server-side; fall through to null contact so
        // placeholders land in missingVars and the amber banner renders.
        console.error(
          "[templates/preview] HubSpot getContactDetails failed, returning unresolved template:",
          hubspotError
        );
      }
    }

    const subjectResult = substituteVariables(template.subject, contact);
    const bodyResult = substituteVariables(template.body, contact);

    // Merge resolved vars from both (they'll agree for overlapping keys)
    const resolvedVars = { ...subjectResult.resolvedVars, ...bodyResult.resolvedVars };
    // Union missing vars (deduped)
    const missingVars = [
      ...new Set([...subjectResult.missingVars, ...bodyResult.missingVars]),
    ];

    return NextResponse.json({
      subject: subjectResult.rendered,
      body: bodyResult.rendered,
      resolvedVars,
      missingVars,
    });
  } catch (error) {
    console.error("Failed to preview template:", error);
    return NextResponse.json(
      {
        error:
          error instanceof Error ? error.message : "Failed to preview template",
      },
      { status: 500 }
    );
  }
}
