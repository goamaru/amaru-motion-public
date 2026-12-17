import { describe, it, expect } from "vitest";
import {
  buildSuggestPrompt,
  parseSuggestionResponse,
  type SuggestCandidates,
} from "@/lib/hubspot-suggest";

const CANDIDATES: SuggestCandidates = {
  contacts: [{ id: "p1", label: "Danielle Ellery — danielle_ellery@crestmoor.edu" }],
  companies: [{ id: "c1", label: "Crestmoor University (edportal.crestmoor.edu)" }],
  deals: [
    { id: "d1", label: "March 2025 Crestmoor Learning Hub — closedwon" },
    { id: "d2", label: "August 2025 Crestmoor Learning Hub — closedwon" },
  ],
};

describe("buildSuggestPrompt", () => {
  it("lists every candidate id the model is allowed to choose", () => {
    const prompt = buildSuggestPrompt({ subject: "Fall calendar", body: "hi" }, CANDIDATES);
    expect(prompt).toContain("contact:p1");
    expect(prompt).toContain("company:c1");
    expect(prompt).toContain("deal:d1");
    expect(prompt).toContain("deal:d2");
    expect(prompt).toContain("Never invent an id.");
  });

  it("truncates a long body so the prompt stays bounded", () => {
    const prompt = buildSuggestPrompt({ subject: "s", body: "x".repeat(5000) }, CANDIDATES);
    expect(prompt).not.toContain("x".repeat(2000));
  });

  it("still renders when a candidate group is empty", () => {
    const prompt = buildSuggestPrompt(
      { subject: "s", body: "b" },
      { contacts: [], companies: [], deals: [] }
    );
    expect(prompt).toContain("(no contacts)");
    expect(prompt).toContain("(no companies)");
    expect(prompt).toContain("(no deals)");
  });
});

describe("parseSuggestionResponse", () => {
  it("accepts a contact suggestion whose id exists in the candidate set", () => {
    const raw = '[{"objectType":"contact","objectId":"p1","reason":"Danielle is copied on the email"}]';
    expect(parseSuggestionResponse(raw, CANDIDATES)).toEqual([
      { objectType: "contact", objectId: "p1", reason: "Danielle is copied on the email" },
    ]);
  });

  it("accepts suggestions whose ids exist in the candidate set", () => {
    const raw = '[{"objectType":"deal","objectId":"d1","reason":"Thread is about the March session"}]';
    expect(parseSuggestionResponse(raw, CANDIDATES)).toEqual([
      { objectType: "deal", objectId: "d1", reason: "Thread is about the March session" },
    ]);
  });

  it("DROPS a hallucinated id that was never offered", () => {
    const raw = '[{"objectType":"deal","objectId":"does-not-exist","reason":"made up"}]';
    expect(parseSuggestionResponse(raw, CANDIDATES)).toEqual([]);
  });

  it("drops entries with an unknown objectType", () => {
    const raw = '[{"objectType":"ticket","objectId":"c1","reason":"nope"}]';
    expect(parseSuggestionResponse(raw, CANDIDATES)).toEqual([]);
  });

  it("unwraps a fenced code block and ignores surrounding prose", () => {
    const raw = 'Sure!\n```json\n[{"objectType":"company","objectId":"c1","reason":"Crestmoor thread"}]\n```\nHope that helps.';
    expect(parseSuggestionResponse(raw, CANDIDATES)).toEqual([
      { objectType: "company", objectId: "c1", reason: "Crestmoor thread" },
    ]);
  });

  it("de-duplicates repeated suggestions", () => {
    const raw =
      '[{"objectType":"deal","objectId":"d1","reason":"a"},{"objectType":"deal","objectId":"d1","reason":"b"}]';
    expect(parseSuggestionResponse(raw, CANDIDATES)).toHaveLength(1);
  });

  it("returns [] for unparseable or non-array replies", () => {
    expect(parseSuggestionResponse("I couldn't determine any.", CANDIDATES)).toEqual([]);
    expect(parseSuggestionResponse('{"objectType":"deal"}', CANDIDATES)).toEqual([]);
    expect(parseSuggestionResponse("", CANDIDATES)).toEqual([]);
  });

  it("tolerates a missing reason", () => {
    const raw = '[{"objectType":"company","objectId":"c1"}]';
    expect(parseSuggestionResponse(raw, CANDIDATES)).toEqual([
      { objectType: "company", objectId: "c1", reason: "" },
    ]);
  });
});
