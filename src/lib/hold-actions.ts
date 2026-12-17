import type { Hold } from "@/lib/types";

/**
 * What came of confirming or releasing a hold, ready for any screen to show.
 * `note` is the line to tell the person; confirming has none when the server's
 * answer carries no confirmation. `error` is the line to show when it failed.
 */
export type HoldOutcome = { ok: true; note: string | null } | { ok: false; error: string };

function extractErrorMessage(payload: unknown, fallback: string): string {
  if (
    payload &&
    typeof payload === "object" &&
    "error" in payload &&
    typeof (payload as { error?: unknown }).error === "string"
  ) {
    return (payload as { error: string }).error;
  }
  return fallback;
}

/**
 * What the server said went wrong in a failed answer (its `error` text), or
 * `fallback` when it said nothing usable. The Holds screen's other requests
 * read their failures the same way.
 */
export async function readErrorMessage(res: Response, fallback: string): Promise<string> {
  const body = await res.json().catch(() => null);
  return extractErrorMessage(body, fallback);
}

/**
 * Confirm one of a hold's times. Sends the prospect a calendar invitation when
 * the hold has their email, and releases the other times.
 */
export async function confirmHold(hold: Hold, confirmedTime: string): Promise<HoldOutcome> {
  try {
    const res = await fetch(`/api/holds/${hold.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        status: "confirmed",
        confirmed_time: confirmedTime,
      }),
    });
    if (!res.ok) {
      return { ok: false, error: await readErrorMessage(res, "Could not confirm this hold") };
    }
    const body = (await res.json().catch(() => null)) as
      | { confirmation?: { provider: string; meetingLink?: string; invited: boolean } }
      | null;
    const confirmation = body?.confirmation;
    if (!confirmation) return { ok: true, note: null };
    const linkNote =
      confirmation.provider === "zoom"
        ? " with a Zoom link"
        : confirmation.provider === "google-meet"
          ? " with a Google Meet link"
          : "";
    return {
      ok: true,
      note: confirmation.invited
        ? `Invite sent to ${hold.prospect_email ?? hold.prospect_name}${linkNote}. The other holds are released.`
        : `Confirmed${linkNote}. Add an email to the hold next time and the invite goes out automatically.`,
    };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Could not confirm this hold" };
  }
}

// Release a hold: the server deletes every one of its calendar events. It
// reads as one action, but preserves both of the original transitions
// underneath: a still-live hold is declined, one that's already past its own
// expiry is marked expired.
export async function releaseHold(hold: Hold): Promise<HoldOutcome> {
  const alreadyPast = hold.expires_at ? new Date(hold.expires_at).getTime() <= Date.now() : false;
  try {
    const res = await fetch(`/api/holds/${hold.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status: alreadyPast ? "expired" : "declined" }),
    });
    if (!res.ok) {
      return { ok: false, error: await readErrorMessage(res, "Could not release this hold") };
    }
    return { ok: true, note: `Released all calendar holds for ${hold.prospect_name}.` };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Could not release this hold" };
  }
}
