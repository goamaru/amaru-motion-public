/** @vitest-environment jsdom */
import { describe, expect, it } from "vitest";
import { sanitizeDraftWritingForEditor } from "../email-html";

/* A resumed draft's writing goes into the reply card's editor, part of the
   live page, so nothing in it may run there — yet the user's own formatting,
   links and Motion's meeting-time markers must come back as they were. */
describe("sanitizeDraftWritingForEditor", () => {
  it("removes whatever could run in the live editor", () => {
    const clean = sanitizeDraftWritingForEditor(
      '<p onclick="steal()">Hi</p><img src="x" onerror="steal()">' +
        '<script>steal()</script><a href="javascript:steal()">link</a>'
    );

    expect(clean).not.toMatch(/onclick|onerror|<script|javascript:/);
    expect(clean).toContain("Hi");
  });

  it("keeps the writing's structure, links and meeting-time markers", () => {
    const writing =
      '<div dir="ltr">Here are a few times:<div data-motion-hold="hold-1"><p>Tuesday at ' +
      '<b>10:00 AM</b></p></div><a href="https://example.test/brief">the brief</a></div>';

    expect(sanitizeDraftWritingForEditor(writing)).toBe(writing);
  });
});
