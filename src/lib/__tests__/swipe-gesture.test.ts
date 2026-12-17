import { describe, expect, it } from "vitest";
import {
  PULL_MAX_PX, PULL_REFRESH_PX, TURN_GIVE_PX, pullDistance, releaseSpeed, swipeCommitDistance, swipeIntent, swipeOffset,
  swipeOutcome, turnOffset, turnOutcome,
} from "../swipe-gesture";

describe("phone inbox swipe rules", () => {
  it("hands up-and-down drags to the list's scroll", () => {
    expect(swipeIntent(4, 14)).toBe("vertical");
    expect(swipeIntent(-9, 30)).toBe("vertical");
  });

  it("waits until a drag is clearly sideways", () => {
    expect(swipeIntent(8, 0)).toBe("undecided");
    // Sideways, but not by enough over the downward travel.
    expect(swipeIntent(20, 16)).toBe("undecided");
    expect(swipeIntent(20, 4)).toBe("horizontal");
    expect(swipeIntent(-30, 6)).toBe("horizontal");
  });

  it("acts only past a quarter of the row, and never under 76px", () => {
    expect(swipeCommitDistance(390)).toBeCloseTo(93.6);
    expect(swipeCommitDistance(200)).toBe(76);
    expect(swipeOutcome(-60, 390)).toBeNull();
    expect(swipeOutcome(80, 390)).toBeNull();
    expect(swipeOutcome(-100, 390)).toBe("trash");
    expect(swipeOutcome(100, 390)).toBe("move");
  });

  it("lets the row follow the finger up to three quarters of its width", () => {
    expect(swipeOffset(-500, 400)).toBe(-300);
    expect(swipeOffset(120, 400)).toBe(120);
  });
});

describe("phone inbox pull rules", () => {
  it("brings the spinner down at half the finger's pace, to the mark at 128px", () => {
    expect(pullDistance(-40)).toBe(0);
    expect(pullDistance(60)).toBe(30);
    expect(pullDistance(126)).toBeLessThan(PULL_REFRESH_PX);
    expect(pullDistance(128)).toBe(PULL_REFRESH_PX);
  });

  it("slows past the mark and stops, however far the finger goes", () => {
    expect(pullDistance(192)).toBe(80);
    expect(pullDistance(256)).toBe(PULL_MAX_PX);
    expect(pullDistance(900)).toBe(PULL_MAX_PX);
  });
});

describe("an open email's page turn", () => {
  it("turns left to the older email and right to the newer, from a quarter of the page", () => {
    expect(turnOutcome(-100, 390, 0)).toBe("older");
    expect(turnOutcome(100, 390, 0)).toBe("newer");
    expect(turnOutcome(-90, 390, 0)).toBeNull();
    expect(turnOutcome(0, 390, 0)).toBeNull();
  });

  it("turns on a short flick, but not on a twitch", () => {
    expect(turnOutcome(-40, 390, -0.8)).toBe("older");
    expect(turnOutcome(40, 390, 0.6)).toBe("newer");
    expect(turnOutcome(-20, 390, -2)).toBeNull();
    expect(turnOutcome(-40, 390, -0.3)).toBeNull();
  });

  it("stays on the email when the finger flicks back before letting go", () => {
    expect(turnOutcome(-160, 390, 0.7)).toBeNull();
    expect(turnOutcome(160, 390, -0.7)).toBeNull();
  });

  it("follows the finger when there is an email that way, and gives a little when there isn't", () => {
    expect(turnOffset(-140, true)).toBe(-140);
    expect(turnOffset(-30, false)).toBe(-10);
    expect(turnOffset(-600, false)).toBe(-TURN_GIVE_PX);
    expect(turnOffset(600, false)).toBe(TURN_GIVE_PX);
  });

  it("reads the finger's speed from its last tenth of a second", () => {
    expect(releaseSpeed([])).toBe(0);
    expect(releaseSpeed([{ x: 200, t: 0 }, { x: 180, t: 2 }])).toBe(0);
    expect(releaseSpeed([{ x: 300, t: 0 }, { x: 200, t: 150 }, { x: 160, t: 200 }, { x: 120, t: 250 }])).toBeCloseTo(-0.8);
    // Held still before letting go: no flick, however fast it moved before.
    expect(releaseSpeed([{ x: 300, t: 0 }, { x: 100, t: 50 }, { x: 100, t: 200 }, { x: 100, t: 260 }])).toBe(0);
  });
});
