import { dayInNewYork } from "./dates";

export const INTRO_STAGES = ["offered", "asked", "asking", "introduced", "met"] as const;
export type IntroStage = (typeof INTRO_STAGES)[number];

const RANKS: Record<IntroStage, number> = { asked: 0, offered: 1, asking: 2, introduced: 3, met: 4 };

/** asked 0, offered 1, asking 2, introduced 3, met 4. */
export function stageRank(stage: IntroStage): number {
  return RANKS[stage];
}

export interface IntroFacts {
  stage: IntroStage;
  offeredOn: string | null; // YYYY-MM-DD
  introducedOn: string | null;
  metOn: string | null;
  thanked: "yes" | "no" | null;
  thankedOn: string | null;
  metAt: string | null; // ISO time they met, worked out in SQL
  contactAt: string | null; // ISO time of the first contact that counts
  thanksAt: string | null; // ISO time of his first own email to the introducer after metAt
  introducerInMeeting: boolean;
}

export type IntroStatus = {
  key: "thanked" | "thank_owed" | "introduced" | "asking" | "asked" | "offered";
  date: string | null; // YYYY-MM-DD
};

export function introStatus(facts: IntroFacts): IntroStatus {
  const met = facts.metAt !== null;
  const metDay = facts.metOn ?? (facts.metAt ? dayInNewYork(facts.metAt) : null);
  if (facts.thanked === "yes") return { key: "thanked", date: facts.thankedOn };
  if (met && facts.thanked !== "no" && (facts.thanksAt || facts.introducerInMeeting)) {
    return { key: "thanked", date: facts.thanksAt ? dayInNewYork(facts.thanksAt) : metDay };
  }
  // "Not yet" has an effect only once they have met: before, nothing is owed.
  if (met) return { key: "thank_owed", date: metDay };
  // Marked Met for a day that hasn't come: made, not met yet.
  if (facts.stage === "introduced" || facts.stage === "met" || facts.contactAt) {
    return {
      key: "introduced",
      date: facts.introducedOn ?? (facts.contactAt ? dayInNewYork(facts.contactAt) : null),
    };
  }
  return { key: facts.stage, date: facts.offeredOn };
}

/** The stage a line's shown status implies: Thanked or a thank-you owed is
 *  Met, Introduced is Introduced, otherwise the stage saved. */
export function effectiveStage(stage: IntroStage, status: IntroStatus): IntroStage {
  if (status.key === "thanked" || status.key === "thank_owed") return "met";
  if (status.key === "introduced") return "introduced";
  return stage;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "2026-11-02" → "Nov 2", no year. */
export function shortDay(day: string): string {
  const [, month, date] = day.split("-").map(Number);
  return `${MONTHS[month - 1]} ${date}`;
}

/** "Thanked Nov 12", "Met · thank Toni", "Introduced Nov 3", "Toni is asking", "You asked", "Offered Oct 20". No date → the words alone. */
export function statusLabel(status: IntroStatus, introducerFirstName: string): string {
  const withDay = (words: string) => (status.date ? `${words} ${shortDay(status.date)}` : words);
  switch (status.key) {
    case "thanked":
      return withDay("Thanked");
    case "thank_owed":
      return `Met · thank ${introducerFirstName}`;
    case "introduced":
      return withDay("Introduced");
    case "asking":
      return `${introducerFirstName} is asking`;
    case "asked":
      return "You asked";
    case "offered":
      return withDay("Offered");
  }
}
