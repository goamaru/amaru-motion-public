import { describe, expect, it } from "vitest";
import { fillReply, findStrayTimesAndLinks, linksIn } from "@/lib/draft-writer/fill-and-check";
import type { OfferedOption, TimesPlan } from "@/lib/draft-writer/find-times";
import type { TheirTimeCheck } from "@/lib/draft-writer/their-times";
import type { TimesState, WrittenReply } from "@/lib/draft-writer/write-pass";
import type { MeetingTypeProfile } from "@/lib/meeting-types";

const TZ = "America/New_York";
const LINK = "https://calendly.com/example/intro";
const EMAIL = "Intro call?\n\nGreat to meet you at the summit. Could we find time for a call?";
const NO_NOTES = { texts: [EMAIL, ""], urls: [] };
const GREETING = "Hi Dana,\n\nGreat to meet you too.";

const profile: MeetingTypeProfile = {
  id: "intro", name: "Intro call", durationMinutes: 30, meetingMode: "zoom",
  bookingLink: LINK, keywords: ["intro"], isDefault: true, enabled: true,
};
// Wednesday, Dec 16 at 10:00 AM EST; Thursday, Dec 17 at 3:00 PM EST; Friday, Dec 18 at 11:00 AM EST.
const T1: OfferedOption = { ref: "T1", start: "2026-12-16T15:00:00.000Z", end: "2026-12-16T15:30:00.000Z" };
const T2: OfferedOption = { ref: "T2", start: "2026-12-17T20:00:00.000Z", end: "2026-12-17T20:30:00.000Z" };
const T3: OfferedOption = { ref: "T3", start: "2026-12-18T16:00:00.000Z", end: "2026-12-18T16:30:00.000Z" };
// Starts Tuesday, Dec 15 at 2:00 PM EST unless given another start.
const check = (ref: TheirTimeCheck["ref"], status: TheirTimeCheck["status"], start = "2026-12-15T19:00:00.000Z"): TheirTimeCheck => ({
  ref, start, end: new Date(Date.parse(start) + 30 * 60_000).toISOString(), status,
});

function plan(overrides: Partial<TimesPlan> = {}): TimesState {
  return {
    kind: "plan",
    plan: { profile, meetingMode: "zoom", bookingLink: LINK, theirTimes: [], options: [T1, T2], linkOnly: false, ...overrides },
  };
}
const reply = (offer: string, before = GREETING, after = ""): WrittenReply => ({ before, offer, after });

const timeProblem = (typed: string) => `"${typed}" isn't one of the times given. Offer times only by marker.`;
const dayProblem = (typed: string) => `"${typed}" isn't a day the conversation mentions. Offer days only by marker.`;
const timeProblemNoMarker = (typed: string) => `"${typed}" isn't a time the conversation or his notes mention. Leave it out.`;
const dayProblemNoMarker = (typed: string) => `"${typed}" isn't a day the conversation or his notes mention. Leave it out.`;
const linkProblem = (typed: string) => `The link "${typed}" isn't one Arturo shares. Use {{LINK}} or a link from About you.`;
const linkProblemNoMarker = (typed: string) => `The link "${typed}" isn't one Arturo shares. Use only a link from About you or his notes.`;
const LEAVE_EMPTY = "Leave the offer paragraph empty; no times can be offered here.";

describe("fillReply", () => {
  it("fills times and the calendar link", () => {
    const offer = "Could we do {{T1}} or {{T2}} instead? If neither works, pick any open time on my calendar at {{LINK}}";
    const filled = "Could we do Wednesday, Dec 16 at 10:00 AM EST or Thursday, Dec 17 at 3:00 PM EST instead? If neither works, pick any open time on my calendar at https://calendly.com/example/intro";
    expect(fillReply(reply(offer), plan(), TZ, NO_NOTES)).toEqual({
      ok: true,
      filled: { before: GREETING, offer: filled, after: "", draft: `${GREETING}\n\n${filled}`, usedOptions: [T1, T2] },
    });
  });

  it("fills a link typed after a scheme once (M5)", () => {
    const at = (offer: string, bookingLink = LINK) => {
      const result = fillReply(reply(offer), plan({ bookingLink }), TZ, NO_NOTES);
      if (!result.ok) throw new Error(result.problems.join(" "));
      return result.filled.offer;
    };
    const times = "Could we do {{T1}} or {{T2}}? If neither works, pick any open time at";
    const filled = "Could we do Wednesday, Dec 16 at 10:00 AM EST or Thursday, Dec 17 at 3:00 PM EST? If neither works, pick any open time at";
    expect(at(`${times} https://{{LINK}}.`)).toBe(`${filled} https://calendly.com/example/intro.`);
    expect(at(`${times} HTTP://{{link}}`)).toBe(`${filled} https://calendly.com/example/intro`);
    // A link saved without its scheme keeps the one the AI typed.
    expect(at(`${times} https://{{LINK}}.`, "cal.example.org/arturo")).toBe(`${filled} https://cal.example.org/arturo.`);
  });

  it("puts times with only spaces between their markers on separate lines (M5)", () => {
    const result = fillReply(
      reply("Could any of these work?\n{{T1}}{{T2}}  {{T3}}\nOr pick any open time at {{LINK}}."),
      plan({ options: [T1, T2, T3] }), TZ, NO_NOTES,
    );
    expect(result.ok && result.filled.offer).toBe(
      "Could any of these work?\nWednesday, Dec 16 at 10:00 AM EST\nThursday, Dec 17 at 3:00 PM EST\nFriday, Dec 18 at 11:00 AM EST\nOr pick any open time at https://calendly.com/example/intro.",
    );
    // Anything else between them stays.
    const listed = fillReply(reply("Could we do {{T1}}, {{T2}} or {{T3}}? Or pick a time at {{LINK}}."), plan({ options: [T1, T2, T3] }), TZ, NO_NOTES);
    expect(listed.ok && listed.filled.offer).toBe(
      "Could we do Wednesday, Dec 16 at 10:00 AM EST, Thursday, Dec 17 at 3:00 PM EST or Friday, Dec 18 at 11:00 AM EST? Or pick a time at https://calendly.com/example/intro.",
    );
  });

  it("lists the times used in plan order, each once, and joins only the parts with text", () => {
    const written = reply("Could we do {{T3}} or {{T1}}? If {{T1}} is too early, pick any open time at {{LINK}}.", "", "Talk soon,\nArturo\n");
    expect(fillReply(written, plan({ options: [T1, T2, T3] }), TZ, NO_NOTES)).toEqual({
      ok: true,
      filled: expect.objectContaining({
        usedOptions: [T1, T3],
        draft: "Could we do Friday, Dec 18 at 11:00 AM EST or Wednesday, Dec 16 at 10:00 AM EST? If Wednesday, Dec 16 at 10:00 AM EST is too early, pick any open time at https://calendly.com/example/intro.\n\nTalk soon,\nArturo",
      }),
    });
  });

  it("names each marker problem", () => {
    const twoFree = [check("P1", "free"), check("P2", "free", "2026-12-16T19:00:00.000Z")];
    const cases: Array<[string, WrittenReply, TimesState, string]> = [
      ["an unknown marker",
        reply("Could we do {{T1}} or {{T2}}? If neither works, pick any open time at {{LINK}}, {{FIRST_NAME}}."), plan(),
        "Unknown marker {{FIRST_NAME}}. Use only the markers given."],
      ["a marker above the offer",
        reply("If neither works, pick any open time at {{LINK}}.", "Hi Dana,\n\nCould we do {{T1}} or {{T2}}?"), plan(),
        "Put every marker in the offer paragraph."],
      ["a marker below the offer",
        reply("Could we do {{T1}} or {{T2}}?", GREETING, "Or pick any open time at {{LINK}}."), plan(),
        "Put every marker in the offer paragraph."],
      ["a time that isn't in the plan",
        reply("Could we do {{T1}}, {{T2}} or {{T3}}? If none of them works, pick any open time at {{LINK}}."), plan(),
        "{{T3}} isn't one of the times given."],
      ["one of our times when only theirs can be accepted",
        reply("{{P1}} works, or {{T1}} if that's easier."), plan({ theirTimes: [check("P1", "free")], options: [] }),
        "{{T1}} isn't one of the times given."],
      ["one of our times when only the link can be offered",
        reply("Could we do {{T1}}? Or pick any open time at {{LINK}}."), plan({ options: [], linkOnly: true }),
        "{{T1}} isn't one of the times given."],
      ["their time that doesn't work",
        reply("{{P1}} works for me."), plan({ theirTimes: [check("P1", "busy"), twoFree[1]], options: [] }),
        "{{P1}} doesn't work for Arturo; don't accept it."],
      ["their time that isn't one of theirs",
        reply("{{P2}} works for me."), plan({ theirTimes: [check("P1", "free")], options: [] }),
        "{{P2}} doesn't work for Arturo; don't accept it."],
      ["two of their times",
        reply("{{P1}} or {{P2}} both work for me."), plan({ theirTimes: twoFree, options: [] }),
        "Accept only one of their times."],
      ["times without the link",
        reply("Could we do {{T1}} or {{T2}}?"), plan(),
        "Add {{LINK}} after the times."],
      ["one time of two",
        reply("Could we do {{T1}}? If not, pick any open time at {{LINK}}."), plan(),
        "Offer at least two of the times."],
      ["the link alone, left out",
        reply("Pick any time that suits you."), plan({ options: [], linkOnly: true }),
        "Offer {{LINK}} in the offer paragraph."],
      ["an empty offer",
        reply(""), plan(),
        "Answer the meeting request in the offer paragraph."],
      ["an offer where no times can be offered",
        reply("Could we do {{T1}} or {{T2}}?"), { kind: "kept" },
        LEAVE_EMPTY],
      ["the link with no link to offer",
        reply("Could we do {{T1}} or {{T2}}? If neither works, pick any open time at {{LINK}}."), plan({ bookingLink: "" }),
        "There's no calendar link to offer; leave {{LINK}} out."],
    ];
    for (const [what, written, times, problem] of cases) {
      expect(fillReply(written, times, TZ, NO_NOTES), what).toEqual({ ok: false, problems: [problem] });
    }
  });

  it("reads markers in any case", () => {
    expect(fillReply(reply("Could we do {{t1}} or {{t2}}? Or pick a time at {{link}}."), plan(), TZ, NO_NOTES)).toEqual({
      ok: true,
      filled: expect.objectContaining({
        offer: "Could we do Wednesday, Dec 16 at 10:00 AM EST or Thursday, Dec 17 at 3:00 PM EST? Or pick a time at https://calendly.com/example/intro.",
        usedOptions: [T1, T2],
      }),
    });
  });

  it("reads a marker with spaces inside as unknown", () => {
    expect(fillReply(reply("Could we do {{ T1 }} or {{T2}}? Or pick a time at {{LINK}}."), plan(), TZ, NO_NOTES)).toEqual({
      ok: false,
      problems: ["Unknown marker {{ T1 }}. Use only the markers given.", "Offer at least two of the times."],
    });
  });

  it("treats a word with a stray brace as an unknown marker", () => {
    const cases: Array<[string, TimesState, string[]]> = [
      ["Could we do {T1} or {T2}? If neither works, pick any open time at {{LINK}}.", plan(),
        ["Unknown marker {T1}. Use only the markers given.", "Unknown marker {T2}. Use only the markers given."]],
      ["Could we do {{T1}, {{T2}} or {{T3}}? If none of them works, pick any open time at {{LINK}}.", plan({ options: [T1, T2, T3] }),
        ["Unknown marker {{T1}. Use only the markers given."]],
      ["Could we do {{{T1}}} or {{T2}}? If neither works, pick any open time at {{LINK}}.", plan(),
        ["Unknown marker {{{T1}}}. Use only the markers given."]],
    ];
    for (const [offer, times, problems] of cases) {
      expect(fillReply(reply(offer), times, TZ, NO_NOTES), offer).toEqual({ ok: false, problems });
    }
  });

  it("counts only the plan's times toward the two to offer", () => {
    expect(fillReply(reply("Could we do {{T1}} or {{T3}}? If neither works, pick any open time at {{LINK}}."), plan(), TZ, NO_NOTES)).toEqual({
      ok: false,
      problems: ["{{T3}} isn't one of the times given.", "Offer at least two of the times."],
    });
  });

  it("offers the calendar link alone when the plan has no times", () => {
    const offer = `Pick any open time on my calendar at ${LINK}.`;
    expect(fillReply(reply("Pick any open time on my calendar at {{LINK}}."), plan({ options: [], linkOnly: true }), TZ, NO_NOTES)).toEqual({
      ok: true,
      filled: { before: GREETING, offer, after: "", draft: `${GREETING}\n\n${offer}`, usedOptions: [] },
    });
  });

  it("declines their time in their words and offers others", () => {
    const theirs = { texts: ["Quick call?\n\nWould Tuesday at 2 ET work for a quick call?", ""], urls: [] };
    const offer = "Tuesday at 2pm doesn't work on my end. Could we do Wednesday, Dec 16 at 10:00 AM EST or Thursday, Dec 17 at 3:00 PM EST? If neither works, pick any open time at https://calendly.com/example/intro.";
    const written = reply("Tuesday at 2pm doesn't work on my end. Could we do {{T1}} or {{T2}}? If neither works, pick any open time at {{LINK}}.");
    expect(fillReply(written, plan({ theirTimes: [check("P1", "busy")] }), TZ, theirs)).toEqual({
      ok: true,
      filled: { before: GREETING, offer, after: "", draft: `${GREETING}\n\n${offer}`, usedOptions: [T1, T2] },
    });
  });

  it("words time problems by whether the reply can offer times", () => {
    const linkOnly = plan({ options: [], linkOnly: true });
    expect(fillReply(reply("Pick any open time at {{LINK}}. Monday at 3pm is open too."), linkOnly, TZ, NO_NOTES))
      .toEqual({ ok: false, problems: [dayProblemNoMarker("Monday"), timeProblemNoMarker("3pm")] });
    const accept = plan({ theirTimes: [check("P1", "free")], options: [] });
    expect(fillReply(reply("{{P1}} works. Monday at 3pm is open too."), accept, TZ, NO_NOTES))
      .toEqual({ ok: false, problems: [dayProblem("Monday"), timeProblem("3pm")] });
  });

  it("accepting their time needs no link", () => {
    for (const status of ["free", "held_for_them"] as const) {
      const p1 = check("P1", status);
      expect(fillReply(reply("{{P1}} works on my end."), plan({ theirTimes: [p1], options: [] }), TZ, NO_NOTES), status).toEqual({
        ok: true,
        filled: expect.objectContaining({ offer: "Tuesday, Dec 15 at 2:00 PM EST works on my end.", usedOptions: [], accepted: p1 }),
      });
    }
  });

  it("with no times allowed, any offer paragraph fails", () => {
    const states: TimesState[] = [{ kind: "none" }, { kind: "kept" }, { kind: "unavailable", reason: "your calendar couldn't be read" }];
    for (const times of states) {
      expect(fillReply(reply("Happy to meet."), times, TZ, NO_NOTES), times.kind).toEqual({ ok: false, problems: [LEAVE_EMPTY] });
    }
  });

  it("with no times allowed, a marker anywhere gets that one problem, and an unknown marker its own", () => {
    const written = reply("", "Hi {{NAME}},\n\nPick any open time at {{LINK}}, or {{T1}}.");
    expect(fillReply(written, { kind: "none" }, TZ, NO_NOTES)).toEqual({
      ok: false,
      problems: ["Unknown marker {{NAME}}. Use only the markers given.", LEAVE_EMPTY],
    });
  });

  it("keeps a held-times paragraph from his notes as he wrote it", () => {
    const held = "Would either of these work? Wednesday, Dec 16 at 10:00 AM EST or Thursday, Dec 17 at 3:00 PM EST. If neither works, pick any open time at https://calendly.com/example/intro";
    const notes = `Glad to talk.\n\n${held}`;
    const before = `Hi Dana,\n\nGlad to talk.\n\n${held}`;
    expect(fillReply(reply("", before), { kind: "kept" }, TZ, { texts: [EMAIL, notes], urls: linksIn(notes) })).toEqual({
      ok: true,
      filled: { before, offer: "", after: "", draft: before, usedOptions: [] },
    });
    // Without his notes, the same paragraph is typed days, times and a link.
    expect(fillReply(reply("", before), { kind: "kept" }, TZ, NO_NOTES)).toEqual({
      ok: false,
      problems: [
        dayProblemNoMarker("Wednesday"), dayProblemNoMarker("Dec 16"), timeProblemNoMarker("10:00 AM"),
        dayProblemNoMarker("Thursday"), dayProblemNoMarker("Dec 17"), timeProblemNoMarker("3:00 PM"),
        linkProblemNoMarker("https://calendly.com/example/intro"),
      ],
    });
  });

  it("with no times allowed, no problem names a marker", () => {
    const written = reply("How about Monday at 3pm?", "Hi Dana,\n\nI'll hold {{T1}} for you. My jobs page is goamaru.com/jobs.");
    const states: TimesState[] = [{ kind: "none" }, { kind: "kept" }, { kind: "unavailable", reason: "your calendar couldn't be read" }];
    for (const times of states) {
      const result = fillReply(written, times, TZ, NO_NOTES);
      expect(result, times.kind).toEqual({
        ok: false,
        problems: [LEAVE_EMPTY, linkProblemNoMarker("goamaru.com/jobs"), dayProblemNoMarker("Monday"), timeProblemNoMarker("3pm")],
      });
      expect(result.ok ? [] : result.problems.filter((problem) => /\{\{|marker/.test(problem)), times.kind).toEqual([]);
    }
  });

  it("names the calendar link in a link problem only when the plan has one", () => {
    const offer = "Could we do {{T1}} or {{T2}}? My jobs page is goamaru.com/jobs.";
    expect(fillReply(reply(offer), plan({ bookingLink: "" }), TZ, NO_NOTES))
      .toEqual({ ok: false, problems: [linkProblemNoMarker("goamaru.com/jobs")] });
    expect(fillReply(reply(`${offer} Or pick any open time at {{LINK}}.`), plan(), TZ, NO_NOTES))
      .toEqual({ ok: false, problems: [linkProblem("goamaru.com/jobs")] });
  });

  it("lists marker problems first, then stray ones, each once", () => {
    const written = reply("Could we do {{T1}} or {{T2}} instead, or Monday?", "Hi Dana,\n\nMonday is packed for me.");
    expect(fillReply(written, plan(), TZ, NO_NOTES)).toEqual({
      ok: false,
      problems: ["Add {{LINK}} after the times.", dayProblem("Monday")],
    });
  });
});

describe("findStrayTimesAndLinks", () => {
  const none = { texts: [], urls: [] };

  it("flags a typed time, day or date the conversation never mentions, and lets one it mentions be repeated", () => {
    const allowed = { texts: ["Could we do Tuesday at 2pm?"], urls: [] };
    expect(findStrayTimesAndLinks("Tuesday at 2 PM doesn't work on my end.", allowed)).toEqual([]);
    expect(findStrayTimesAndLinks("Monday at 3pm works for me.", allowed)).toEqual([dayProblem("Monday"), timeProblem("3pm")]);
    expect(findStrayTimesAndLinks("Does Thursday at 3 work?", allowed)).toEqual([dayProblem("Thursday"), timeProblem("at 3")]);
    expect(findStrayTimesAndLinks("We met with leaders at 3 schools.", allowed)).toEqual([]);
  });

  it("checks a month date by month and day, and 'the 16th' by the day alone", () => {
    const allowed = { texts: ["Thanks for hosting on the 3rd. Could we meet Dec 16 at noon?"], urls: [] };
    expect(findStrayTimesAndLinks("Since the event on the 3rd, I've kept Dec. 16th at 12pm open. See you on the 16th.", allowed)).toEqual([]);
    expect(findStrayTimesAndLinks("Could we do December 17, or before the 18th?", allowed))
      .toEqual([dayProblem("December 17"), dayProblem("the 18th")]);
  });

  it("reads a clock time in any form, and an hour without am or pm as either", () => {
    const allowed = { texts: ["Could we talk at 2 or at 15:30? The webinar starts at 9:00."], urls: [] };
    expect(findStrayTimesAndLinks("2pm, 2:00, at 2 or 3:30 PM all work, and 9am or 9pm for the webinar.", allowed)).toEqual([]);
    // "3:00 PM" is one time, not also 3:00 in the morning.
    expect(findStrayTimesAndLinks("How about 3:00 PM or noon?", allowed)).toEqual([timeProblem("3:00 PM"), timeProblem("noon")]);
    // A sentence's period isn't part of the time; "p.m." keeps its own.
    expect(findStrayTimesAndLinks("See you at 4pm. Or 4 p.m.", allowed)).toEqual([timeProblem("4pm"), timeProblem("4 p.m.")]);
  });

  it("reads their times widely: any 'at N', and both ends of a range or pair", () => {
    const theirs = (text: string) => ({ texts: [text], urls: [] });
    expect(findStrayTimesAndLinks("Tuesday at 2pm doesn't work on my end.", theirs("Would Tuesday at 2 ET work?"))).toEqual([]);
    expect(findStrayTimesAndLinks("Tuesday at 2 doesn't work on my end.", theirs("Would Tuesday at 2 ET work?"))).toEqual([]);
    expect(findStrayTimesAndLinks("Tuesday at 2pm is tough for me.", theirs("Could we meet Tuesday at 2 your time?"))).toEqual([]);
    expect(findStrayTimesAndLinks("2pm doesn't work for me.", theirs("I'm free Tuesday 2-4pm."))).toEqual([]);
    expect(findStrayTimesAndLinks("2pm doesn't work for me.", theirs("Could we do 2 to 4 pm?"))).toEqual([]);
    expect(findStrayTimesAndLinks("2pm is tough for me.", theirs("I'm free between 2 and 4pm Tuesday."))).toEqual([]);
    expect(findStrayTimesAndLinks("10am doesn't work for me.", theirs("How about Wednesday 10-11am?"))).toEqual([]);
    expect(findStrayTimesAndLinks("Neither 2pm nor 3pm works for me.", theirs("Could we talk Tuesday at 2 or 3?"))).toEqual([]);
    expect(findStrayTimesAndLinks("4pm is tough for me.", theirs("I'm free from 2 to 4 on Tuesday."))).toEqual([]);
    // The wider reading never takes a number the draft's own reading would see as something else.
    expect(findStrayTimesAndLinks("Dec 9 works, but 10am doesn't.", theirs("Is Dec 9 - 10am good?"))).toEqual([]);
    // A time inside their range isn't one they mentioned, and the draft's own "at 12" still needs a word after it.
    expect(findStrayTimesAndLinks("3pm works for me.", theirs("I'm free Tuesday 2-4pm."))).toEqual([timeProblem("3pm")]);
    expect(findStrayTimesAndLinks("Cohorts are capped at 12 people.", none)).toEqual([]);
  });

  it("reads a time zone after an hour, a relative day, a short weekday, a second date and a day before its month", () => {
    const theirs = (text: string) => ({ texts: [text], urls: [] });
    // A time zone after a bare hour makes it a time.
    expect(findStrayTimesAndLinks("Could we do the same day at 4 ET, or at 5 Pacific?", none)).toEqual([timeProblem("at 4"), timeProblem("at 5")]);
    expect(findStrayTimesAndLinks("Could we do the same day at 4 ET?", theirs("Is 4pm open?"))).toEqual([]);
    // Relative days, compared by the phrase; "today" is left alone.
    expect(findStrayTimesAndLinks("Could we talk tomorrow, or early next week? Today is packed.", none))
      .toEqual([dayProblem("tomorrow"), dayProblem("early next week")]);
    expect(findStrayTimesAndLinks("Tomorrow is packed, and so is next week.", theirs("Free tomorrow, or early next week?"))).toEqual([]);
    expect(findStrayTimesAndLinks("How about this afternoon?", theirs("Free this morning?"))).toEqual([dayProblem("this afternoon")]);
    // Short weekdays, but not "sat" or "sun", and "c'mon" isn't Monday.
    expect(findStrayTimesAndLinks("Could we do Wed or Thurs?", none)).toEqual([dayProblem("Wed"), dayProblem("Thurs")]);
    expect(findStrayTimesAndLinks("Could we do Wed or Thurs?", theirs("Wednesday or Thursday?"))).toEqual([]);
    expect(findStrayTimesAndLinks("We sat in the sun. C'mon!", none)).toEqual([]);
    // A month date's second day.
    expect(findStrayTimesAndLinks("Could we do Dec 16 or 17?", theirs("Is Dec 16 good?"))).toEqual([dayProblem("17")]);
    expect(findStrayTimesAndLinks("Could we do Dec 17?", theirs("Is Dec 16–17 good?"))).toEqual([]);
    // A day before its month, but "3 may join" is no date.
    expect(findStrayTimesAndLinks("Could we do 16 Dec?", none)).toEqual([dayProblem("16 Dec")]);
    expect(findStrayTimesAndLinks("Could we do 16 Dec?", theirs("Is Dec 16 good?"))).toEqual([]);
    expect(findStrayTimesAndLinks("Dec 16 works.", theirs("Is 16 December good?"))).toEqual([]);
    expect(findStrayTimesAndLinks("Only 3 may join us.", none)).toEqual([]);
  });

  it("words a time or day problem for a reply with no time markers", () => {
    const text = "Monday at 3pm, Dec 16 or tomorrow could work. See goamaru.com/jobs.";
    const strays = [dayProblemNoMarker("Monday"), timeProblemNoMarker("3pm"), dayProblemNoMarker("Dec 16"), dayProblemNoMarker("tomorrow")];
    expect(findStrayTimesAndLinks(text, none, { timeMarkers: false })).toEqual([...strays, linkProblem("goamaru.com/jobs")]);
    expect(findStrayTimesAndLinks(text, none, { linkMarker: false, timeMarkers: false })).toEqual([...strays, linkProblemNoMarker("goamaru.com/jobs")]);
  });

  it("ends a link at a quote, an angle bracket, a dash or an ellipsis", () => {
    const allowed = { texts: [], urls: ["https://goamaru.com/post-a-job"] };
    for (const text of [
      "Post it at https://goamaru.com/post-a-job—it takes five minutes.",
      "Post it at \"goamaru.com/post-a-job\".",
      "Post it here: <https://goamaru.com/post-a-job>.",
      "Post it at “www.goamaru.com/post-a-job”…",
      "Post it at 'goamaru.com/post-a-job'–it's quick.",
    ]) {
      expect(findStrayTimesAndLinks(text, allowed), text).toEqual([]);
    }
  });

  it("flags a link that isn't in About you or his notes, but not an email address", () => {
    const text = "See goamaru.com/jobs or write to dana@example.org";
    expect(findStrayTimesAndLinks(text, none)).toEqual([linkProblem("goamaru.com/jobs")]);
    expect(findStrayTimesAndLinks(text, { texts: [], urls: ["https://goamaru.com/jobs"] })).toEqual([]);
  });

  it("compares links without the scheme, www, the host's case or a trailing slash, but keeps the path's case", () => {
    const allowed = { texts: [], urls: ["https://goamaru.com/jobs"] };
    expect(findStrayTimesAndLinks("Apply at HTTP://WWW.GoAmaru.com/jobs/.", allowed)).toEqual([]);
    expect(findStrayTimesAndLinks("Apply at goamaru.com/Jobs.", allowed)).toEqual([linkProblem("goamaru.com/Jobs")]);
  });

  it("words a link problem with or without the calendar-link marker", () => {
    const text = "See goamaru.com/jobs.";
    expect(findStrayTimesAndLinks(text, none)).toEqual([linkProblem("goamaru.com/jobs")]);
    expect(findStrayTimesAndLinks(text, none, { linkMarker: true })).toEqual([linkProblem("goamaru.com/jobs")]);
    expect(findStrayTimesAndLinks(text, none, { linkMarker: false })).toEqual([linkProblemNoMarker("goamaru.com/jobs")]);
  });

  it("reads a bare domain-like word the conversation uses as a word, not a link", () => {
    const allowed = { texts: ["Do you place asp.net developers? Our site is acme.org."], urls: [] };
    expect(findStrayTimesAndLinks("We place ASP.NET developers, and I loved Acme.org.", allowed)).toEqual([]);
    expect(findStrayTimesAndLinks("We place ASP.NET developers.", none)).toEqual([linkProblem("ASP.NET")]);
    expect(findStrayTimesAndLinks("Join the example.community forum.", none)).toEqual([]);
  });

  it("never passes a full link from their email, and skips every part of an email address", () => {
    const allowed = { texts: ["Our openings are at acme.org/careers, www.acme.org and https://acme.org."], urls: [] };
    expect(findStrayTimesAndLinks("I saw acme.org/careers, www.acme.org and https://acme.org, and I've copied maria.me@acme.org.", allowed))
      .toEqual([linkProblem("acme.org/careers"), linkProblem("www.acme.org"), linkProblem("https://acme.org")]);
  });

  it("leaves the days and times inside a link to the link check", () => {
    const text = "Register at goamaru.com/events/tuesday-3pm.";
    expect(findStrayTimesAndLinks(text, { texts: [], urls: ["https://goamaru.com/events/tuesday-3pm"] })).toEqual([]);
  });

  it("leaves everyday numbers alone", () => {
    expect(findStrayTimesAndLinks("About 3/4 of the cohort. A 1:1 works. We run 24/7 in Q4, the 2nd year of our 2023 report, on a 30-minute call.", { texts: [], urls: [] })).toEqual([]);
  });

  it("checks a link that holds an @, as a sign-in part or in its query", () => {
    for (const link of ["https://cal.example.org@evil.example.com/x", "https://evil.example.com/reset?u=someone@example.org"]) {
      const text = `Book here ${link} today.`;
      expect(findStrayTimesAndLinks(text, none), link).toEqual([linkProblem(link)]);
      expect(linksIn(text), link).toEqual([link]);
    }
  });

  it("reads 'the 16th', 'around 2', '2 o'clock' and dates in numbers", () => {
    const theyWrote = { texts: ["Could we meet Wednesday or Thursday?"], urls: [] };
    expect(findStrayTimesAndLinks("Does the 16th work?", theyWrote)).toEqual([dayProblem("the 16th")]);
    expect(findStrayTimesAndLinks("How about the week of the 14th", theyWrote)).toEqual([dayProblem("the 14th")]);
    expect(findStrayTimesAndLinks("Wednesday the 16th works for me.", theyWrote)).toEqual([dayProblem("the 16th")]);
    expect(findStrayTimesAndLinks("Thursday around 2 works for me.", theyWrote)).toEqual([timeProblem("around 2")]);
    expect(findStrayTimesAndLinks("Could we talk Thursday at 2 o’clock?", theyWrote)).toEqual([timeProblem("2 o’clock")]);
    expect(findStrayTimesAndLinks("Could we talk Thursday at 2 o'clock?", theyWrote, { timeMarkers: false })).toEqual([timeProblemNoMarker("2 o'clock")]);
    expect(findStrayTimesAndLinks("Is 12/16 good? Or 12/17/26, or 12/18/2026.", theyWrote))
      .toEqual([dayProblem("12/16"), dayProblem("12/17/26"), dayProblem("12/18/2026")]);
    expect(findStrayTimesAndLinks("I've held 2026-12-16 for us.", theyWrote, { timeMarkers: false })).toEqual([dayProblemNoMarker("2026-12-16")]);
  });

  it("reads 'the <ordinal>' only before a word that makes it a day", () => {
    for (const next of ["", ".", ",", "?", " work", " works", " at", " or", " and", " from", " through", " to", " between", " in", " is",
      " would", " could", " instead", " morning", " afternoon", " evening"]) {
      expect(findStrayTimesAndLinks(`See you the 3rd${next}`, none), next).toEqual([dayProblem("the 3rd")]);
    }
    expect(findStrayTimesAndLinks("In the 2nd year of the 21st century, the 3rd party called for the 1st time.", none)).toEqual([]);
  });

  it("reads a bare hour after around, about, after, before, by, until, till or near only when a time follows", () => {
    for (const word of ["around", "about", "after", "before", "by", "until", "till", "near"]) {
      for (const next of ["", ".", ",", " pm", "pm", " o'clock", " ET", " eastern", " or 3", " on Monday", " tomorrow", " today", " tonight",
        " next week", " this week", " work", " works"]) {
        const text = `Free ${word} 2${next}`;
        expect(findStrayTimesAndLinks(text, none).filter((problem) => problem.includes("isn't one of the times")), text).toHaveLength(1);
      }
    }
    expect(findStrayTimesAndLinks("After 2 years and around 5 people, by 3.5% a year, near 4,000 alumni.", none)).toEqual([]);
  });

  it("leaves fractions, rates and numbers in links alone", () => {
    expect(findStrayTimesAndLinks("We run 24/7, and 3/4 of the team grew 1/2% a year. See https://example.org/2026-12-16/12/16.", {
      texts: [], urls: ["https://example.org/2026-12-16/12/16"],
    })).toEqual([]);
  });

  it("lets the draft repeat a day or time they wrote in any of these forms", () => {
    const theirs = (text: string) => ({ texts: [text], urls: [] });
    expect(findStrayTimesAndLinks("The 16th works for me.", theirs("Does the 16th work for you?"))).toEqual([]);
    expect(findStrayTimesAndLinks("Dec 16 works for me.", theirs("Is 12/16 good?"))).toEqual([]);
    expect(findStrayTimesAndLinks("12/16 works for me.", theirs("Free on Dec 16."))).toEqual([]);
    expect(findStrayTimesAndLinks("The 16th works for me.", theirs("Free on 2026-12-16."))).toEqual([]);
    expect(findStrayTimesAndLinks("2pm works for me.", theirs("Could we talk around 2 tomorrow?"))).toEqual([]);
    expect(findStrayTimesAndLinks("2pm works for me.", theirs("Could we talk at 2 o'clock?"))).toEqual([]);
    expect(findStrayTimesAndLinks("Around 2 works for me.", theirs("Free 2-4pm."))).toEqual([]);
  });

  it("reads a dotted word with a path as a link on any ending, allowed only from About you or his notes", () => {
    for (const link of ["bit.ly/3xYz", "amaru.dev/jobs"]) {
      const text = `More at ${link}.`;
      expect(findStrayTimesAndLinks(text, none), link).toEqual([linkProblem(link)]);
      // Named in their email is not enough: only About you and his notes share links.
      expect(findStrayTimesAndLinks(text, { texts: [`Here's ${link}`], urls: [] }), link).toEqual([linkProblem(link)]);
      expect(findStrayTimesAndLinks(text, { texts: [], urls: [`https://${link}`] }), link).toEqual([]);
      // His notes' links reach the allowed list through linksIn.
      expect(linksIn(`Send them ${link} please`), link).toEqual([link]);
    }
  });

  it("checks a link with no scheme that holds an address in its path", () => {
    const link = "acme.org/reset?u=someone@example.org";
    expect(findStrayTimesAndLinks(`Reset it at ${link} today.`, none)).toEqual([linkProblem(link)]);
    expect(linksIn(`Reset it at ${link} today.`)).toEqual([link]);
  });

  it("leaves a bare domain, an address and everyday slashes as words", () => {
    // A bare domain with no path keeps the earlier rule: an ending outside the list is no link, one in it is a word their email names.
    expect(findStrayTimesAndLinks("Our new site is amaru.dev, launched this fall.", none)).toEqual([]);
    expect(findStrayTimesAndLinks("Happy to look at acme.org.", { texts: ["We're acme.org."], urls: [] })).toEqual([]);
    expect(findStrayTimesAndLinks("Write to someone@example.org.", none)).toEqual([]);
    // A code ending is no domain, a number is no word, a one-letter word is no name.
    expect(findStrayTimesAndLinks("We hire for Node.js/React, rated 4.5/5 by an M.Sc/MBA panel.", none)).toEqual([]);
  });

  it("never reads a count, a percent or a span of years in their email as a time", () => {
    const cases: Array<[string, string, string[]]> = [
      ["1pm works on my end.", "1pm", ["We placed grads at 1,200 schools last year."]],
      ["Could we do 2pm?", "2pm", ["Our placement rate rose at 2.5% a year."]],
      ["3pm works for me.", "3pm", ["We plan between 2 and 3 hires this spring."]],
      ["Could we talk at 5pm?", "5pm", ["Candidates with from 5 to 7 years of experience."]],
      // About you is read like the conversation.
      ["3pm works.", "3pm", ["", "", "I've placed candidates at 3 of the top 5 banks."]],
    ];
    for (const [draft, typed, texts] of cases) {
      expect(findStrayTimesAndLinks(draft, { texts, urls: [] }, { timeMarkers: false }), texts.join(" ")).toEqual([timeProblemNoMarker(typed)]);
    }
  });

  it("never reads a count or a percent in the draft as a time", () => {
    expect(findStrayTimesAndLinks("We work with partners at 1,200 schools, at 2.5% a year.", none)).toEqual([]);
  });

  it("still lets the draft repeat the times they wrote", () => {
    const repeats: Array<[string, string]> = [
      ["Could we do Tuesday at 2?", "Tuesday at 2:00 PM works on my end."],
      ["Could we do Tuesday at 2 or 3?", "3pm Tuesday works."],
      ["Free Tuesday between 2 and 4pm.", "Could we do 2pm Tuesday?"],
      ["Free Tuesday from 2 to 4 pm", "Could we do 4 PM Tuesday?"],
      ["How about Tuesday at 2 ET", "Tuesday at 2pm works."],
      ["Thursday at 10 works for me", "Thursday at 10am it is."],
      ["Could we talk at 11, or later?", "11am works."],
      ["Lunch at 12:30 on Friday?", "12:30 on Friday works."],
      ["I'm free at 3 if that helps", "3pm works."],
      ["I'm free from 2 to 3 on Monday", "Monday at 2pm works."],
    ];
    for (const [theirs, draft] of repeats) {
      expect(findStrayTimesAndLinks(draft, { texts: [theirs], urls: [] }, { timeMarkers: false, linkMarker: false }), theirs).toEqual([]);
    }
  });
});

describe("linksIn", () => {
  it("returns links as found, trimmed, in order, without duplicates or email addresses", () => {
    expect(linksIn("Apply at https://goamaru.com/jobs. Or post one (www.goamaru.com/post-a-job), see goamaru.com/jobs; write dana.cooper@example.org. Again: https://goamaru.com/jobs!"))
      .toEqual(["https://goamaru.com/jobs", "www.goamaru.com/post-a-job", "goamaru.com/jobs"]);
  });

  it("ends a link at a quote, an angle bracket, a dash or an ellipsis", () => {
    expect(linksIn("My page is goamaru.com/post-a-job—share it. Also \"https://goamaru.com/jobs\", <https://goamaru.com/x> and www.goamaru.com/y…"))
      .toEqual(["goamaru.com/post-a-job", "https://goamaru.com/jobs", "https://goamaru.com/x", "www.goamaru.com/y"]);
  });
});
