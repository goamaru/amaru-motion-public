// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { splitQuotedHistory } from "@/lib/email-quote";

describe("splitQuotedHistory", () => {
  it("splits a Gmail reply at the gmail_quote container", () => {
    const html =
      '<div dir="ltr">Would 12pm or 1pm work?</div><br>' +
      '<div class="gmail_quote"><div>On Thu, Aug 20, 2026 at 5:42 PM Arturo Natella wrote:</div>' +
      "<blockquote>How&#39;s Thursday at 10:00 AM?</blockquote></div>";

    const { main, quoted } = splitQuotedHistory(html);
    expect(main).toContain("Would 12pm or 1pm work?");
    expect(main).not.toContain("gmail_quote");
    expect(quoted).toContain("How's Thursday at 10:00 AM?");
  });

  it("takes ancestors' trailing siblings along with the quote", () => {
    const html =
      "<div><p>New content.</p><div class='gmail_quote'>old</div></div>" +
      "<div>signature-ish tail that follows the wrapper</div>";
    // The tail AFTER the quote's wrapper means the quote is not trailing —
    // nothing should be split rather than hiding visible content.
    const { quoted } = splitQuotedHistory(html);
    expect(quoted).toBeNull();
  });

  it("splits plain-text style replies at the On … wrote: paragraph", () => {
    const html =
      "<p>Noon works for me.</p>" +
      "<p>On Thu, Aug 20, 2026 at 5:44 PM Kristina Dunmore wrote:</p>" +
      "<p>&gt; Would 12pm or 1pm work?</p>";

    const { main, quoted } = splitQuotedHistory(html);
    expect(main).toBe("<p>Noon works for me.</p>");
    expect(quoted).toContain("Kristina Dunmore wrote:");
    expect(quoted).toContain("Would 12pm or 1pm work?");
  });

  it("splits an Outlook reply at the divRplyFwdMsg boundary", () => {
    const html =
      "<div>Sounds good, see you then.</div>" +
      '<div id="divRplyFwdMsg"><b>From:</b> Kristina Dunmore</div>' +
      "<div>Hi Arturo, earlier message body</div>";

    const { main, quoted } = splitQuotedHistory(html);
    expect(main).toBe("<div>Sounds good, see you then.</div>");
    expect(quoted).toContain("earlier message body");
  });

  it("refuses to split when the whole body is one quote", () => {
    const html = "<blockquote>an entirely forwarded body</blockquote>";
    const { main, quoted } = splitQuotedHistory(html);
    expect(quoted).toBeNull();
    expect(main).toBe(html);
  });

  it("leaves bodies without quote markers untouched", () => {
    const html = "<p>Just a normal email.</p>";
    expect(splitQuotedHistory(html)).toEqual({ main: html, quoted: null });
  });

  it("keeps an inline (non-trailing) blockquote in place", () => {
    const html =
      "<p>You said:</p><blockquote>the plan</blockquote><p>and I agree — ship it.</p>";
    const { quoted } = splitQuotedHistory(html);
    expect(quoted).toBeNull();
  });
});
