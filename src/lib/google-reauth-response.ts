import { NextResponse } from "next/server";
import { GOOGLE_REAUTH_CODE } from "./google-reauth";

/**
 * Standardized 401 telling the client to route the user to Reconnect Google.
 * Use in any route that calls Gmail/Calendar so a dead token surfaces as an
 * actionable prompt instead of a raw `invalid_grant` 500.
 */
export function googleReauthResponse(detail?: string): NextResponse {
  return NextResponse.json(
    {
      error: detail ?? "Your Google session expired. Reconnect Google to continue.",
      code: GOOGLE_REAUTH_CODE,
    },
    { status: 401 }
  );
}
