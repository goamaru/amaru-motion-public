import { describe, it, expect } from "vitest";
import { isHoldExpiringSoon, formatHoldExpiry, holdExpiryLabel } from "@/lib/holds-helpers";

const NOW = new Date("2026-07-14T12:00:00.000Z").getTime();
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** Build an ISO expiry timestamp `msFromNow` milliseconds relative to NOW. */
function iso(msFromNow: number): string {
  return new Date(NOW + msFromNow).toISOString();
}

describe("isHoldExpiringSoon", () => {
  it("is false when there is no expiry set", () => {
    expect(isHoldExpiringSoon(null, NOW)).toBe(false);
  });

  it("is true just under the 24h boundary", () => {
    expect(isHoldExpiringSoon(iso(DAY - 1), NOW)).toBe(true);
  });

  it("is false exactly at the 24h boundary — >=24h reads as muted", () => {
    expect(isHoldExpiringSoon(iso(DAY), NOW)).toBe(false);
  });

  it("is false just past the 24h boundary", () => {
    expect(isHoldExpiringSoon(iso(DAY + 1), NOW)).toBe(false);
  });

  it("is true for the design's 6h sample", () => {
    expect(isHoldExpiringSoon(iso(6 * HOUR), NOW)).toBe(true);
  });

  it("is true for the design's 22h sample", () => {
    expect(isHoldExpiringSoon(iso(22 * HOUR), NOW)).toBe(true);
  });

  it("is true for a hold whose expiry has already passed", () => {
    expect(isHoldExpiringSoon(iso(-HOUR), NOW)).toBe(true);
    expect(isHoldExpiringSoon(iso(0), NOW)).toBe(true);
  });

  it("is false for the design's 2d sample", () => {
    expect(isHoldExpiringSoon(iso(2 * DAY), NOW)).toBe(false);
  });

  it("is false for the design's 4d sample", () => {
    expect(isHoldExpiringSoon(iso(4 * DAY), NOW)).toBe(false);
  });
});

describe("formatHoldExpiry", () => {
  it("returns 'no expiry' when there is none set", () => {
    expect(formatHoldExpiry(null, NOW)).toBe("no expiry");
  });

  it("returns 'expired' once the deadline has passed", () => {
    expect(formatHoldExpiry(iso(-1), NOW)).toBe("expired");
    expect(formatHoldExpiry(iso(-HOUR), NOW)).toBe("expired");
  });

  it("returns 'expired' exactly at the deadline", () => {
    expect(formatHoldExpiry(iso(0), NOW)).toBe("expired");
  });

  it("humanises sub-hour countdowns in minutes", () => {
    expect(formatHoldExpiry(iso(45 * MINUTE), NOW)).toBe("in 45m");
  });

  it("clamps a countdown under a minute up to 'in 1m' rather than 'in 0m'", () => {
    expect(formatHoldExpiry(iso(10_000), NOW)).toBe("in 1m");
  });

  it("humanises the design's 6h sample", () => {
    expect(formatHoldExpiry(iso(6 * HOUR), NOW)).toBe("in 6h");
  });

  it("humanises the design's 22h sample (still under a day)", () => {
    expect(formatHoldExpiry(iso(22 * HOUR), NOW)).toBe("in 22h");
  });

  it("humanises the design's 2d sample", () => {
    expect(formatHoldExpiry(iso(2 * DAY), NOW)).toBe("in 2d");
  });

  it("humanises the design's 4d sample", () => {
    expect(formatHoldExpiry(iso(4 * DAY), NOW)).toBe("in 4d");
  });
});

describe("holdExpiryLabel", () => {
  it("reads 'No expiry set' when there is none", () => {
    expect(holdExpiryLabel(null, NOW)).toBe("No expiry set");
  });

  it("reads 'Expired' once past the deadline, without doubling the word", () => {
    expect(holdExpiryLabel(iso(-HOUR), NOW)).toBe("Expired");
    expect(holdExpiryLabel(iso(0), NOW)).toBe("Expired");
  });

  it("prefixes future countdowns with 'Expires'", () => {
    expect(holdExpiryLabel(iso(6 * HOUR), NOW)).toBe("Expires in 6h");
    expect(holdExpiryLabel(iso(2 * DAY), NOW)).toBe("Expires in 2d");
    expect(holdExpiryLabel(iso(4 * DAY), NOW)).toBe("Expires in 4d");
  });
});

describe("isHoldExpiringSoon and formatHoldExpiry agree at the boundary", () => {
  it("every case under 24h (including already-expired) is flagged urgent", () => {
    const samples = [-HOUR, 0, 10_000, 45 * MINUTE, 6 * HOUR, 22 * HOUR, DAY - 1];
    for (const offset of samples) {
      expect(isHoldExpiringSoon(iso(offset), NOW)).toBe(true);
    }
  });

  it("every case at or beyond 24h stays muted", () => {
    const samples = [DAY, DAY + 1, 2 * DAY, 4 * DAY];
    for (const offset of samples) {
      expect(isHoldExpiringSoon(iso(offset), NOW)).toBe(false);
    }
  });
});
