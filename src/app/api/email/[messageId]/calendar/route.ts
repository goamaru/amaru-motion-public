import { NextResponse } from "next/server";
import type { calendar_v3 } from "googleapis";
import { requireAuth } from "@/lib/auth-guard";
import { getSchedulingTimeZone } from "@/lib/calendar-busy";
import {
  EMAIL_MESSAGE_ID_KEY,
  EMAIL_THREAD_ID_KEY,
  describeEventTime,
  emailEventRequest,
  readCalendarInvite,
  readEmailEvent,
  startsTogether,
  type EmailEventReading,
  type EmailForEvent,
} from "@/lib/email-calendar-event";
import { createEvent, findEventsByICalUID, findEventsByPrivateProperty } from "@/lib/google-calendar";
import { getCalendarInvite, getMessage, isGoogleApiNotFound } from "@/lib/google-gmail";
import { needsGoogleReconnect } from "@/lib/google-reauth";
import { googleReauthResponse } from "@/lib/google-reauth-response";
import { errorForLog } from "@/lib/log-error";

/**
 * POST /api/email/[messageId]/calendar — puts the event this email is about
 * on Arturo's calendar. Adding the same email again, or a later message in
 * its conversation about the same time, finds the event it made the first
 * time instead of adding another; an invitation Google already put on the
 * calendar is found the same way, and a cancellation adds nothing.
 */
export async function POST(
  _req: Request,
  { params }: { params: Promise<{ messageId: string }> }
) {
  const authError = await requireAuth();
  if (authError) return authError;

  const { messageId } = await params;
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(messageId)) {
    return NextResponse.json({ error: "That isn't an email Motion can open." }, { status: 400 });
  }

  try {
    const timeZone = await getSchedulingTimeZone();
    const [existing] = await findEventsByPrivateProperty(EMAIL_MESSAGE_ID_KEY, messageId);
    if (existing) return NextResponse.json(eventAnswer("exists", existing, timeZone));

    const [message, inviteText] = await Promise.all([
      getMessage(messageId),
      getCalendarInvite(messageId).catch((error) => {
        // The email itself can still be read for its event.
        console.warn("[email/calendar] Couldn't read the invitation:", errorForLog(error));
        return null;
      }),
    ]);
    const invite = inviteText ? readCalendarInvite(inviteText) : null;
    if (invite?.method === "CANCEL") {
      return NextResponse.json(
        { error: "This email cancels a meeting, so there's nothing to add.", code: "cancelled" },
        { status: 422 }
      );
    }
    if (invite?.uid) {
      // Google puts many invitations (Outlook's and Teams' included) on the
      // calendar by itself, under the invitation's own ID.
      const [onCalendar] = await findEventsByICalUID(invite.uid);
      if (onCalendar) return NextResponse.json(eventAnswer("exists", onCalendar, timeZone));
    }

    const email: EmailForEvent = {
      messageId,
      threadId: message.threadId,
      subject: message.subject,
      from: message.from,
      date: message.date,
      body: message.body,
    };

    let reading: EmailEventReading;
    try {
      reading = await readEmailEvent(email, { now: new Date(), timeZone });
    } catch (error) {
      console.error("[email/calendar] The AI couldn't read the email:", errorForLog(error));
      return NextResponse.json(
        { error: "Motion couldn't read this email just now. Try again in a minute." },
        { status: 502 }
      );
    }
    if (!reading.found) {
      // Why, for diagnosis; never the email.
      console.warn("[email/calendar] Nothing to add:", reading.problem);
      return reading.problem === "unknown_zone"
        ? NextResponse.json(
            { error: "Motion couldn't tell which time zone this email means, so it didn't add the event.", code: "unknown_zone" },
            { status: 422 }
          )
        : NextResponse.json({ error: "Motion couldn't find a date and time in this email.", code: "no_event" }, { status: 422 });
    }

    const { details } = reading;
    // A reply quotes the invite, so the event may already be here from an
    // earlier message in the conversation.
    if (email.threadId) {
      const fromThread = await findEventsByPrivateProperty(EMAIL_THREAD_ID_KEY, email.threadId);
      const same = fromThread.find((event) => startsTogether(event, details));
      if (same) return NextResponse.json(eventAnswer("exists", same, timeZone));
    }

    const created = await createEvent(emailEventRequest(details, email));
    return NextResponse.json(eventAnswer("added", created, timeZone), { status: 201 });
  } catch (error) {
    if (needsGoogleReconnect(error)) return googleReauthResponse();
    if (isGoogleApiNotFound(error)) {
      return NextResponse.json({ error: "This email is no longer in Gmail." }, { status: 404 });
    }
    console.error("[email/calendar] POST error:", errorForLog(error));
    return NextResponse.json({ error: "Motion couldn't add this to your calendar." }, { status: 500 });
  }
}

function eventAnswer(status: "added" | "exists", event: calendar_v3.Schema$Event, timeZone: string) {
  return {
    status,
    event: {
      id: event.id ?? "",
      title: event.summary ?? "(No title)",
      when: describeEventTime(event, timeZone),
      htmlLink: event.htmlLink ?? null,
    },
  };
}
