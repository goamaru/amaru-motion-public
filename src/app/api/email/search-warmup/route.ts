import { withAuthenticatedUser } from "@/lib/auth-guard";
import { warmGoogleContactSearch } from "@/lib/google-contacts";
import { errorForLog } from "@/lib/log-error";

/**
 * POST /api/email/search-warmup — sent when the search box is focused, so
 * Google's contact search is ready seconds later when the search is sent
 * (see google-contacts.ts). Nothing on the page waits for it, so a failure
 * is only logged.
 */
export async function POST() {
  return withAuthenticatedUser(async () => {
    try {
      await warmGoogleContactSearch();
    } catch (error) {
      console.warn("[email-search] Google contacts warm-up failed:", errorForLog(error));
    }
    return new Response(null, { status: 204 });
  });
}
