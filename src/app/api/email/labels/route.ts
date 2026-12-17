import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/auth-guard";
import {
  createLabel,
  GmailLabelExistsError,
  GmailLabelNameRefusedError,
  listLabels,
} from "@/lib/google-gmail";
import { gmailQuotaResponse } from "@/lib/gmail-quota";
import {
  isGoogleScopeError,
  isGoogleReauthError,
  GOOGLE_REAUTH_CODE,
} from "@/lib/google-reauth";
import { googleReauthResponse } from "@/lib/google-reauth-response";
import { errorForLog } from "@/lib/log-error";

/** The longest label name Gmail takes. */
const MAX_LABEL_NAME_LENGTH = 225;

/**
 * GET /api/email/labels — List all Gmail labels for the label picker.
 */
export async function GET() {
  const authError = await requireAuth();
  if (authError) return authError;

  try {
    const labels = await listLabels();
    return NextResponse.json(labels);
  } catch (error) {
    console.error("Failed to list labels:", errorForLog(error));
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Failed to list labels" },
      { status: 500 }
    );
  }
}

/**
 * POST /api/email/labels — Make a Gmail label (a folder, on Motion's screens).
 * Body: { name: string }. Answers 201 with { id, name, type: "user" }.
 */
export async function POST(req: NextRequest) {
  const authError = await requireAuth();
  if (authError) return authError;

  const body: unknown = await req.json().catch(() => null);
  const given = (body as { name?: unknown } | null)?.name;
  const name = typeof given === "string" ? given.trim() : "";
  if (!name) {
    return NextResponse.json({ error: "Name the folder." }, { status: 400 });
  }
  if (name.length > MAX_LABEL_NAME_LENGTH) {
    return NextResponse.json(
      { error: "That folder name is too long." },
      { status: 400 }
    );
  }

  try {
    const label = await createLabel(name);
    return NextResponse.json(label, { status: 201 });
  } catch (error) {
    if (error instanceof GmailLabelExistsError) {
      return NextResponse.json(
        { error: "A folder with that name already exists." },
        { status: 409 }
      );
    }
    if (error instanceof GmailLabelNameRefusedError) {
      return NextResponse.json(
        { error: "Gmail doesn't allow that folder name. Try another." },
        { status: 400 }
      );
    }
    const quotaResponse = gmailQuotaResponse(error);
    if (quotaResponse) return quotaResponse;
    console.error("Failed to create label:", errorForLog(error));

    if (isGoogleScopeError(error)) {
      return NextResponse.json(
        {
          error: "Google permissions are out of date. Reconnect Google to grant Gmail write access.",
          code: GOOGLE_REAUTH_CODE,
        },
        { status: 403 }
      );
    }

    if (isGoogleReauthError(error)) {
      return googleReauthResponse();
    }

    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Failed to create folder" },
      { status: 500 }
    );
  }
}
