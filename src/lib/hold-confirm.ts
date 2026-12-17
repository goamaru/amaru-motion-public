import { randomUUID } from "node:crypto";
import type { calendar_v3 } from "googleapis";
import { confirmEvent, patchEvent } from "@/lib/google-calendar";
import { createZoomMeeting, isZoomConfigured } from "@/lib/zoom";
import { getSetting } from "@/lib/settings";
import { EMAIL_FROM_NAME_KEY } from "@/lib/settings-helpers";
import { getSchedulingTimeZone } from "@/lib/calendar-busy";
import { buildMotionPrivateProps } from "@/lib/calendar-events";
import { calendarEventIdsForProposedTime } from "@/lib/hold-manager";
import type { Hold, ProposedTime } from "@/lib/types";

/**
 * Confirming a hold used to rename "⏳ HOLD" to "✅ MEETING" and stop — no
 * attendee, no invite, no video link — so the real meeting got created by
 * hand next to it and the hold lingered. This turns the chosen hold INTO the
 * meeting: prospect invited, link attached, description scrubbed of the
 * internal outreach notes the hold carried.
 */

export class HoldConfirmError extends Error {}

export type ConfirmedMeetingProvider = "google-meet" | "zoom" | "none";

export interface ZoomMeetingRef {
  meetingId: string;
  joinUrl: string;
  startUrl: string;
}

export interface ConfirmedMeetingPatchInput {
  prospectName: string;
  prospectEmail: string | null;
  senderName: string;
  slot: ProposedTime;
  provider: ConfirmedMeetingProvider;
  zoom?: ZoomMeetingRef;
  /** Deterministic in tests; random in production. */
  conferenceRequestId?: string;
}

/** "Kristina Dunmore / Arturo Natella" — the title both calendars will show. */
export function meetingTitle(prospectName: string, senderName: string): string {
  return `${prospectName.trim()} / ${senderName.trim()}`;
}

/**
 * The event patch that makes a hold a meeting. Pure, so the exact shape that
 * reaches Google — and reaches the prospect's inbox — is testable.
 */
export function buildConfirmedMeetingPatch(
  input: ConfirmedMeetingPatchInput
): calendar_v3.Schema$Event {
  const title = meetingTitle(input.prospectName, input.senderName);
  const descriptionLines = [`Meeting with ${input.senderName.trim()}.`];
  if (input.provider === "zoom" && input.zoom?.joinUrl) {
    descriptionLines.push("", `Join Zoom: ${input.zoom.joinUrl}`);
  }

  const patch: calendar_v3.Schema$Event = {
    status: "confirmed",
    summary: title,
    // Never the hold's own description: that carried the prospect's email and
    // an excerpt of the outreach draft, which is not what an invite says.
    description: descriptionLines.join("\n"),
    ...(input.prospectEmail
      ? { attendees: [{ email: input.prospectEmail.trim() }] }
      : {}),
  };

  if (input.provider === "zoom" && input.zoom) {
    patch.location = input.zoom.joinUrl;
    patch.extendedProperties = {
      private:
        buildMotionPrivateProps(undefined, {
          meetingProvider: "zoom",
          zoomMeetingId: input.zoom.meetingId,
          zoomJoinUrl: input.zoom.joinUrl,
          zoomStartUrl: input.zoom.startUrl,
        }) ?? {},
    };
  } else if (input.provider === "google-meet") {
    patch.conferenceData = {
      createRequest: {
        requestId: input.conferenceRequestId ?? randomUUID(),
        conferenceSolutionKey: { type: "hangoutsMeet" },
      },
    };
    patch.extendedProperties = {
      private:
        buildMotionPrivateProps(undefined, { meetingProvider: "google-meet" }) ??
        {},
    };
  }

  return patch;
}

/** In person has no link; Zoom when it is configured, otherwise Google Meet. */
export async function chooseMeetingProvider(
  slot: ProposedTime
): Promise<ConfirmedMeetingProvider> {
  if (slot.meeting_mode === "in_person") return "none";
  return (await isZoomConfigured()) ? "zoom" : "google-meet";
}

export interface ConfirmHoldResult {
  provider: ConfirmedMeetingProvider;
  meetingEventId: string;
  meetingLink?: string;
  /** True when Google was asked to email the prospect. */
  invited: boolean;
}

/**
 * Promote one hold slot to a real meeting. Nothing else in the hold is
 * touched — the caller releases the sibling slots afterwards, so a failure
 * here leaves every alternative still reserved.
 */
export async function confirmHoldSlotAsMeeting(
  hold: Pick<Hold, "prospect_name" | "prospect_email">,
  slot: ProposedTime
): Promise<ConfirmHoldResult> {
  const eventIds = [...new Set(calendarEventIdsForProposedTime(slot).filter(Boolean))];
  if (eventIds.length === 0) {
    throw new HoldConfirmError(
      "The selected time has no tracked calendar event. Nothing was marked complete."
    );
  }
  const meetingEventId =
    slot.google_event_id ?? eventIds[slot.meeting_mode === "in_person" ? 1 : 0] ?? eventIds[0];

  const [senderName, timeZone] = await Promise.all([
    getSetting(EMAIL_FROM_NAME_KEY, "Arturo"),
    getSchedulingTimeZone(),
  ]);
  const prospectEmail = hold.prospect_email?.trim() || null;
  const title = meetingTitle(hold.prospect_name, senderName);

  let provider = await chooseMeetingProvider(slot);
  let zoom: ZoomMeetingRef | undefined;
  if (provider === "zoom") {
    try {
      zoom = await createZoomMeeting({
        topic: title,
        start: slot.start,
        end: slot.end,
        timeZone,
      });
    } catch (error) {
      // A Zoom outage should not block the meeting: the invite still goes
      // out, with a Meet link instead.
      console.warn(
        "[hold-confirm] Zoom meeting creation failed, using Google Meet:",
        error instanceof Error ? error.message : error
      );
      provider = "google-meet";
    }
  }

  const patch = buildConfirmedMeetingPatch({
    prospectName: hold.prospect_name,
    prospectEmail,
    senderName,
    slot,
    provider,
    zoom,
  });

  let updated: calendar_v3.Schema$Event;
  try {
    updated = await patchEvent(meetingEventId, patch, {
      sendUpdates: prospectEmail ? "all" : "none",
      ...(provider === "google-meet" ? { conferenceDataVersion: 1 } : {}),
    });
  } catch (error) {
    throw new HoldConfirmError(
      `Could not confirm 1 calendar event${
        error instanceof Error && error.message ? ` (${error.message})` : ""
      }. Nothing was marked complete; retry the action.`
    );
  }

  // In-person travel blocks come along, promoted out of tentative but never
  // shared with the prospect.
  const travelIds = eventIds.filter((eventId) => eventId !== meetingEventId);
  const failures: string[] = [];
  await Promise.all(
    travelIds.map(async (eventId) => {
      try {
        await confirmEvent(eventId);
      } catch {
        failures.push(eventId);
      }
    })
  );
  if (failures.length > 0) {
    throw new HoldConfirmError(
      `Could not confirm ${failures.length} calendar event${failures.length === 1 ? "" : "s"}. The meeting itself is confirmed; retry to finish the travel blocks.`
    );
  }

  return {
    provider,
    meetingEventId,
    meetingLink: zoom?.joinUrl ?? updated.hangoutLink ?? undefined,
    invited: Boolean(prospectEmail),
  };
}
