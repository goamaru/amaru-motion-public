import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/auth-guard";
import { getThread } from "@/lib/google-gmail";
import type { HubSpotAssociationInput } from "@/lib/hubspot-associations";
import { logThreadToHubSpot } from "@/lib/hubspot-thread-log";
import { errorForLog } from "@/lib/log-error";

// A long thread is a few HubSpot calls per email, one email at a time.
export const maxDuration = 300;

const VALID_ASSOCIATION_OBJECT_TYPES = new Set(["contact", "company", "deal"]);
const NUMERIC_ID = /^\d+$/;

/** HubSpot record ids are numeric; `objectId` flows straight into the
 * associations URL, so anything else (an unknown object type too) is rejected
 * outright rather than forwarded. */
function isValidAssociation(input: unknown): input is HubSpotAssociationInput {
  if (!input || typeof input !== "object") return false;
  const { objectType, objectId } = input as { objectType?: unknown; objectId?: unknown };
  return (
    typeof objectType === "string" &&
    VALID_ASSOCIATION_OBJECT_TYPES.has(objectType) &&
    typeof objectId === "string" &&
    NUMERIC_ID.test(objectId)
  );
}

/**
 * POST /api/integrations/hubspot/thread — Log every email in a Gmail thread to
 * HubSpot, skipping ones already there.
 * Body: { threadId, myEmail, counterpartyEmail?, associations?, newContacts?, skipMessageIds? }
 */
export async function POST(req: NextRequest) {
  const authError = await requireAuth();
  if (authError) return authError;

  try {
    const body = await req.json();
    const threadId = typeof body?.threadId === "string" ? body.threadId.trim() : "";
    if (!threadId) {
      return NextResponse.json({ error: "threadId is required" }, { status: 400 });
    }
    const myEmail = typeof body.myEmail === "string" ? body.myEmail.trim() : "";
    if (!myEmail) {
      return NextResponse.json({ error: "myEmail is required" }, { status: 400 });
    }
    const associationsInput = body.associations;
    if (Array.isArray(associationsInput) && !associationsInput.every(isValidAssociation)) {
      return NextResponse.json({ error: "Invalid associations" }, { status: 400 });
    }

    const result = await logThreadToHubSpot({
      messages: await getThread(threadId),
      myEmail,
      fallbackCounterpartyEmail:
        typeof body.counterpartyEmail === "string" ? body.counterpartyEmail : "",
      associations: Array.isArray(associationsInput)
        ? (associationsInput as HubSpotAssociationInput[])
        : [],
      newContacts: Array.isArray(body.newContacts)
        ? (body.newContacts as unknown[]).filter(
            (person): person is { email: string; name?: string | null } =>
              typeof (person as { email?: unknown } | null)?.email === "string"
          )
        : [],
      skipMessageIds: Array.isArray(body.skipMessageIds)
        ? (body.skipMessageIds as unknown[]).filter((id): id is string => typeof id === "string")
        : [],
    });

    if ("error" in result) {
      return NextResponse.json({ error: result.error }, { status: 500 });
    }
    return NextResponse.json(result);
  } catch (error) {
    console.error("HubSpot thread log route error:", errorForLog(error));
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Failed to log thread" },
      { status: 500 }
    );
  }
}
