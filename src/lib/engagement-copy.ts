/**
 * Pure copy helpers for the Onboarding screen (docs/design-handoff/
 * v5-platform/README.md, screen 7: Onboarding). No React, no I/O — given
 * the four engagement types and the live form fields, decide what the
 * contract card and the onboarding email preview should read. "Onboarding
 * is fully reactive" (README, Interactions & Behavior): every
 * keystroke/selection re-renders this copy, so it needs to be cheap,
 * deterministic, and easy to test in isolation from the component.
 */

export type EngagementType = "coaching" | "advisory" | "workshop" | "project";

/** Pill order, left to right, per the design. */
export const ENGAGEMENT_TYPES: readonly EngagementType[] = ["coaching", "advisory", "workshop", "project"];

export interface EngagementCopy {
  type: EngagementType;
  /** Pill button text ("Coaching"). */
  pillLabel: string;
  /** Lowercase noun phrase used mid-sentence in the email's lead-in. Note
   *  coaching/advisory read as "X engagement" but workshop/project are bare
   *  ("workshop", "project") — that's the design's literal copy, not an
   *  omission (README §7: "workshop → 'workshop' / … ", "project → 'project' / …"). */
  engagementLabel: string;
  /** Lowercase name of the agreement, used in step 1 ("The coaching agreement is attached."). */
  agreementName: string;
  /** What the first booked meeting is called ("first session" / "kickoff"). */
  sessionWord: string;
  /** Step 3's title-cased call to action ("Schedule Our First Session"). */
  scheduleLabel: string;
  /** Title-cased document name shown on the contract card ("Coaching Agreement"). */
  docName: string;
}

const ENGAGEMENT_COPY: Record<EngagementType, EngagementCopy> = {
  coaching: {
    type: "coaching",
    pillLabel: "Coaching",
    engagementLabel: "coaching engagement",
    agreementName: "coaching agreement",
    sessionWord: "first session",
    scheduleLabel: "Schedule Our First Session",
    docName: "Coaching Agreement",
  },
  advisory: {
    type: "advisory",
    pillLabel: "Advisory",
    engagementLabel: "advisory engagement",
    agreementName: "advisory agreement",
    sessionWord: "kickoff",
    scheduleLabel: "Schedule Our Kickoff",
    docName: "Advisory Services Agreement",
  },
  workshop: {
    type: "workshop",
    pillLabel: "Workshop",
    engagementLabel: "workshop",
    agreementName: "workshop agreement",
    sessionWord: "first session",
    scheduleLabel: "Schedule the First Session",
    docName: "Workshop Agreement",
  },
  project: {
    type: "project",
    pillLabel: "Project",
    engagementLabel: "project",
    agreementName: "statement of work",
    sessionWord: "kickoff",
    scheduleLabel: "Schedule Our Kickoff",
    docName: "Statement of Work",
  },
};

export function getEngagementCopy(type: EngagementType): EngagementCopy {
  return ENGAGEMENT_COPY[type];
}

/**
 * First whitespace-separated token of a name; "there" for blank/whitespace
 * -only input so the email greeting stays friendly before a name is typed.
 */
export function firstNameOf(fullName: string): string {
  const trimmed = fullName.trim();
  if (!trimmed) return "there";
  return trimmed.split(/\s+/)[0];
}

/**
 * "{Agreement Title} — {Client}.doc" — the contract card's title and the
 * downloaded file's display name. Falls back to "Client" so the live
 * preview never renders a dangling "— .doc" before a name is typed.
 */
export function buildContractFilename(type: EngagementType, clientName: string): string {
  const name = clientName.trim() || "Client";
  return `${getEngagementCopy(type).docName} — ${name}.doc`;
}

/** Fixed regardless of engagement type — the design's literal subject line (README §7). */
export const ONBOARDING_EMAIL_SUBJECT = "Welcome aboard — a few quick steps to get started";

export interface OnboardingEmailFields {
  clientName: string;
  engagementType: EngagementType;
  invoiceLink: string;
  calendarLink: string;
}

export interface OnboardingEmailStep {
  n: 1 | 2 | 3;
  title: string;
  body: string;
  /** Present only for steps with a link (2 and 3). Passed through verbatim,
   *  including blank — real data only, never a fabricated placeholder URL. */
  linkLabel?: string;
  linkHref?: string;
}

export interface OnboardingEmailCopy {
  subject: string;
  greeting: string;
  intro: string;
  leadIn: string;
  steps: OnboardingEmailStep[];
  closing: string;
  signoff: string;
}

/**
 * The onboarding email's live copy, structured for rendering (numbered
 * ember-circle steps, ember links) rather than a flat string — see
 * `buildOnboardingEmailPlainText` for the flattened version used by the
 * Copy button and the real send. Verbatim template from README §7.
 */
export function buildOnboardingEmailCopy(fields: OnboardingEmailFields): OnboardingEmailCopy {
  const copy = getEngagementCopy(fields.engagementType);
  const firstName = firstNameOf(fields.clientName);
  const invoiceLink = fields.invoiceLink.trim();
  const calendarLink = fields.calendarLink.trim();

  return {
    subject: ONBOARDING_EMAIL_SUBJECT,
    greeting: `Hey ${firstName},`,
    intro: "I'm excited to partner with you and get this work underway.",
    leadIn: `To make our ${copy.engagementLabel} official and get our ${copy.sessionWord} on the calendar, here are the three simple steps:`,
    steps: [
      { n: 1, title: "Review & Sign.", body: `The ${copy.agreementName} is attached.` },
      {
        n: 2,
        title: "Submit Payment.",
        body: "You can pay via the invoice here:",
        linkLabel: invoiceLink,
        linkHref: invoiceLink,
      },
      {
        n: 3,
        title: `${copy.scheduleLabel}.`,
        body: "Use my calendar link to find a time that works:",
        linkLabel: calendarLink,
        linkHref: calendarLink,
      },
    ],
    closing: "Once those are taken care of, we can hit the ground running. Looking forward to it!",
    signoff: "Best, Arturo",
  };
}

function stepLine(step: OnboardingEmailStep): string {
  const link = step.linkHref?.trim();
  return `${step.n}. ${step.title} ${step.body}${link ? ` ${link}` : ""}`;
}

/**
 * Flattened plain-text body — used for the Copy button's clipboard write
 * and as the real send's `custom_body` (POST /api/clients/:id/onboarding
 * -email), so what actually gets sent matches what's previewed.
 */
export function buildOnboardingEmailPlainText(fields: OnboardingEmailFields): string {
  const copy = buildOnboardingEmailCopy(fields);
  return [
    copy.greeting,
    "",
    copy.intro,
    "",
    copy.leadIn,
    "",
    stepLine(copy.steps[0]),
    "",
    stepLine(copy.steps[1]),
    "",
    stepLine(copy.steps[2]),
    "",
    copy.closing,
    "",
    copy.signoff,
  ].join("\n");
}
