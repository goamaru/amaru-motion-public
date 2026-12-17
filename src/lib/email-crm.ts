import type { SentEmail } from "@/lib/crm/sent-email";
import { errorForLog } from "@/lib/log-error";

/** Long enough for one Gmail thread read, short enough for a queue of sends. */
const CRM_RECORD_TIMEOUT_MS = 10_000;

/**
 * Tells the CRM about an email that just left Motion, so its conversation
 * updates now rather than at the next five-minute sync. Best effort: the
 * email is sent either way, and the sync records whatever this misses. The
 * CRM loads only when mail is actually sent.
 */
export async function recordSentInCrm(sent: SentEmail): Promise<void> {
  try {
    const { recordSentEmail } = await import("@/lib/crm/sent-email");
    await recordSentEmail(sent, {
      signal: AbortSignal.timeout(CRM_RECORD_TIMEOUT_MS),
    });
  } catch (error) {
    console.error(
      "[email] The CRM could not record a sent email; its next sync will:",
      errorForLog(error)
    );
  }
}
