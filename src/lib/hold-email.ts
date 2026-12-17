import type { MeetingMode, ProposedTime } from "@/lib/types";

const ALLOWED_DURATIONS = new Set([30, 45, 60]);

export class HoldEmailValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "HoldEmailValidationError";
  }
}

export function normalizeBookingLink(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) {
    throw new HoldEmailValidationError(
      "Add your calendar link so the email can offer it when none of the three times work"
    );
  }

  const candidate = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  let url: URL;
  try {
    url = new URL(candidate);
  } catch {
    throw new HoldEmailValidationError("Enter a valid calendar link");
  }

  if (!url.hostname || (url.protocol !== "http:" && url.protocol !== "https:")) {
    throw new HoldEmailValidationError("Enter a valid http or https calendar link");
  }

  return url.toString();
}

function durationLabel(durationMinutes: number): string {
  if (durationMinutes === 60) return "one-hour";
  return `${durationMinutes}-minute`;
}

/** One option of the offer, as its bullet line. The comparison page finds held times written this way. */
export function formatOption(slot: ProposedTime, timeZone: string): string {
  const start = new Date(slot.start);
  const end = new Date(slot.end);
  if (
    !Number.isFinite(start.getTime()) ||
    !Number.isFinite(end.getTime()) ||
    end.getTime() <= start.getTime()
  ) {
    throw new HoldEmailValidationError("Every proposed time needs a valid start and end");
  }

  const date = new Intl.DateTimeFormat("en-US", {
    timeZone,
    weekday: "long",
    month: "long",
    day: "numeric",
  }).format(start);
  const clock = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hour: "numeric",
    minute: "2-digit",
  });

  const zone = new Intl.DateTimeFormat("en-US", { timeZone, timeZoneName: "short" })
    .formatToParts(start).find((part) => part.type === "timeZoneName")?.value ?? timeZone;
  return `• ${date} from ${clock.format(start)} to ${clock.format(end)} ${zone}`;
}

export interface HoldEmailOptions {
  prospectName: string;
  slots: ProposedTime[];
  durationMinutes: number;
  bookingLink: string;
  senderName: string;
  timeZone?: string;
  meetingMode?: MeetingMode;
  /** A contextual opening already introduces the meeting. */
  contextualOpening?: boolean;
  /** A directly requested offer can work without a self-service booking URL. */
  optionalBookingLink?: boolean;
}

export function buildHoldEmailOffer(options: HoldEmailOptions): string {
  const prospectName = options.prospectName.trim();
  if (!prospectName) {
    throw new HoldEmailValidationError("Enter the person's name");
  }
  if (!ALLOWED_DURATIONS.has(options.durationMinutes)) {
    throw new HoldEmailValidationError("Choose a 30, 45, or 60 minute meeting");
  }
  if (options.slots.length !== 3) {
    throw new HoldEmailValidationError("Exactly three dates and times are required");
  }

  const timeZone = options.timeZone ?? "America/New_York";
  const bookingLink = options.optionalBookingLink && !options.bookingLink.trim()
    ? "" : normalizeBookingLink(options.bookingLink);
  const meetingMode = options.meetingMode ?? "zoom";
  const proposedOptions = options.slots
    .map((slot) => formatOption(slot, timeZone))
    .join("\n");

  const dur = durationLabel(options.durationMinutes);
  const inPerson = meetingMode === "in_person";
  return [
    options.contextualOpening
      ? `These three ${dur} times work on my end${inPerson ? " to meet in person" : ""}.`
      : `I'd like to find a time for us to meet${inPerson ? " in person" : ""}. These three ${dur} times work on my end.`,
    "",
    proposedOptions,
    "",
    "Which one works for you?",
    ...(bookingLink ? [
      "",
      `If none of them fit, pick any open time on my calendar at ${bookingLink}`,
    ] : []),
  ].join("\n");
}

export function buildHoldEmailDraft(options: HoldEmailOptions): string {
  const offer = buildHoldEmailOffer(options);
  const name = options.prospectName.trim().split(/\s+/)[0];
  return `Hi ${name},\n\n${offer}\n\nBest,\n${options.senderName.trim() || "Arturo"}`;
}
