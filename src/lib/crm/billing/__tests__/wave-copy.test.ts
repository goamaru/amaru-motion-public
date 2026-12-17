import { afterEach, describe, expect, it, vi } from "vitest";
import type { WaveErrorKind } from "@/lib/wave/client";
import {
  waveAccountMessage,
  waveErrorMessage,
  waveLinkMessage,
} from "../wave-copy";

afterEach(() => vi.useRealTimers());

describe("waveErrorMessage", () => {
  it.each<[WaveErrorKind, string]>([
    ["no_token", "Connect Wave in Settings to bring in invoices."],
    [
      "rejected",
      "Wave turned down the saved key. Paste a new one in Settings.",
    ],
    ["unavailable", "Wave didn't answer at 10:42."],
    [
      "not_found",
      "One Wave customer no longer exists. Review the connected customers.",
    ],
    ["choose_business", "Choose your Wave business in CRM Settings."],
  ])("says %s in plain words", (kind, text) => {
    expect(waveErrorMessage(kind, "2026-10-17T14:42:00.000Z")).toBe(text);
  });

  it("gives the New York time Wave didn't answer, from a time or a Date", () => {
    // Summer (EDT) and winter (EST), then a Date for the same moment.
    expect(waveErrorMessage("unavailable", "2026-10-17T13:05:00Z")).toBe(
      "Wave didn't answer at 9:05.",
    );
    expect(waveErrorMessage("unavailable", "2026-12-01T14:42:00Z")).toBe(
      "Wave didn't answer at 9:42.",
    );
    expect(
      waveErrorMessage("unavailable", new Date("2026-10-17T13:05:00Z")),
    ).toBe("Wave didn't answer at 9:05.");
  });

  it("uses the time it is asked at when it isn't given one", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-10-17T13:06:00Z"));
    expect(waveErrorMessage("unavailable")).toBe("Wave didn't answer at 9:06.");
  });
});

describe("waveAccountMessage", () => {
  const at = "2026-10-17T14:42:00.000Z";

  it("says there is no business, not a missing customer, when nothing can be read", () => {
    expect(waveAccountMessage("not_found", at)).toBe(
      "Wave shows no business for this key. Check the key in Settings.",
    );
  });

  it("says the same words as waveErrorMessage for every other failure", () => {
    for (const kind of [
      "no_token",
      "rejected",
      "unavailable",
      "choose_business",
    ] as const)
      expect(waveAccountMessage(kind, at), kind).toBe(
        waveErrorMessage(kind, at),
      );
  });
});

describe("waveLinkMessage", () => {
  const failed = "2026-10-17T14:42:00.000Z";
  const good = "2026-10-17T13:42:00.000Z";

  it("says how old the list is when Wave didn't answer", () => {
    expect(waveLinkMessage("unavailable", failed, good)).toBe(
      "Wave didn't answer at 10:42. Showing invoices as of 9:42.",
    );
    expect(waveLinkMessage("unavailable", failed, new Date(good))).toBe(
      "Wave didn't answer at 10:42. Showing invoices as of 9:42.",
    );
  });

  it("leaves 'as of' out when the customer was never read", () => {
    expect(waveLinkMessage("unavailable", failed, null)).toBe(
      "Wave didn't answer at 10:42.",
    );
    expect(waveLinkMessage("unavailable", failed)).toBe(
      "Wave didn't answer at 10:42.",
    );
  });

  it("says the same words as waveErrorMessage for the other failures", () => {
    for (const kind of ["rejected", "not_found"] as const)
      expect(waveLinkMessage(kind, failed, good)).toBe(
        waveErrorMessage(kind, failed),
      );
  });

  it("uses the time it is asked at when the failure has no time", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-10-17T13:06:00Z"));
    expect(waveLinkMessage("unavailable", null, good)).toBe(
      "Wave didn't answer at 9:06. Showing invoices as of 9:42.",
    );
  });
});
