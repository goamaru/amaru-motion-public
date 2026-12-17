import { beforeEach, describe, expect, it, vi } from "vitest";

const { getSetting } = vi.hoisted(() => ({ getSetting: vi.fn() }));
vi.mock("@/lib/settings", () => ({ getSetting }));

import {
  capAboutYouText,
  countWords,
  parseSharedLinks,
  validateAboutYou,
} from "@/lib/about-you";
import { loadAboutYou, loadWriterSettings } from "@/lib/draft-writer/writer-settings";

function mockSettings(values: Record<string, string>) {
  getSetting.mockImplementation(async (key: string, fallback = "") => values[key] ?? fallback);
}

beforeEach(() => getSetting.mockReset());

describe("About you helpers", () => {
  it("counts words and keeps only the first 1,500 when read", () => {
    const long = Array.from({ length: 1600 }, (_, i) => `w${i}`).join(" ");
    expect(countWords(long)).toBe(1600);
    expect(countWords(capAboutYouText(long))).toBe(1500);
    expect(capAboutYouText("One.\n\nTwo.")).toBe("One.\n\nTwo.");
  });

  it("reads links leniently and drops broken ones", () => {
    expect(parseSharedLinks("not json")).toEqual([]);
    expect(
      parseSharedLinks(
        JSON.stringify([
          { label: "Post a Job", url: "https://goamaru.com/post-a-job" },
          { label: "", url: "https://example.org" },
          { label: "Bad", url: "javascript:alert(1)" },
        ]),
      ),
    ).toEqual([{ label: "Post a Job", url: "https://goamaru.com/post-a-job" }]);
  });

  it("says what to fix before saving", () => {
    expect(validateAboutYou({ text: "word ".repeat(1501), links: [] })).toBe(
      "Keep About you to 1,500 words or fewer.",
    );
    expect(
      validateAboutYou({ text: "", links: Array(21).fill({ label: "A", url: "https://a.org" }) }),
    ).toBe("Keep this to 20 links or fewer.");
    expect(validateAboutYou({ text: "", links: [{ label: "A", url: "goamaru.com" }] })).toBe(
      "Each link needs a label and an address that starts with https:// or http://.",
    );
    expect(validateAboutYou({ text: "Amaru prepares job seekers.", links: [] })).toBeNull();
  });
});

describe("writer settings", () => {
  it("keeps the new writer off and thinking low unless set otherwise", async () => {
    mockSettings({});
    expect(await loadWriterSettings()).toEqual({ enabled: false, effort: "low" });
    mockSettings({ draft_writer_enabled: "true", draft_writer_effort: "medium" });
    expect(await loadWriterSettings()).toEqual({ enabled: true, effort: "medium" });
    mockSettings({ draft_writer_enabled: "yes", draft_writer_effort: "high" });
    expect(await loadWriterSettings()).toEqual({ enabled: false, effort: "low" });
  });

  it("loads About you from what he saved, capped and parsed", async () => {
    const long = Array.from({ length: 1600 }, (_, i) => `w${i}`).join(" ");
    mockSettings({
      about_you_text: long,
      about_you_links: JSON.stringify([
        { label: "Post a Job", url: "https://goamaru.com/post-a-job" },
        { label: "Bad", url: "ftp://x.org" },
      ]),
    });
    const about = await loadAboutYou();
    expect(countWords(about.text)).toBe(1500);
    expect(about.links).toEqual([{ label: "Post a Job", url: "https://goamaru.com/post-a-job" }]);
  });
});
