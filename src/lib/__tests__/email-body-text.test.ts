import { describe, expect, it } from "vitest";
import {
  emailBodyToPlainText,
  splitQuotedEmailText,
} from "@/lib/email-body-text";

/* Fixtures mirror what each client actually sends. Gmail returns the text/html
   part first, so the drafter receives markup like this, not plain text. */

const GMAIL_REPLY = `<div dir="ltr">Sounds good. Let&#39;s lock the Worcester venue for October 21 &amp; I&#39;ll send the deposit.</div><br><div class="gmail_quote gmail_quote_container"><div dir="ltr" class="gmail_attr">On Mon, Sep 14, 2026 at 9:02 AM Arturo Natella &lt;<a href="mailto:arturo@goamaru.com">arturo@goamaru.com</a>&gt; wrote:<br></div><blockquote class="gmail_quote" style="margin:0px 0px 0px 0.8ex;border-left:1px solid rgb(204,204,204);padding-left:1ex"><div dir="ltr">Would a quick call this week help us finalize? I&#39;m free Thursday.</div></blockquote></div>`;

const OUTLOOK_DESKTOP_REPLY = `<html><head><meta charset="utf-8"><style><!-- @font-face {font-family:"Cambria Math";} p.MsoNormal {margin:0in; font-size:11.0pt;} --></style><!--[if gte mso 9]><xml><o:shapedefaults v:ext="edit" spidmax="1026" /></xml><![endif]--></head><body lang="EN-US"><div class="WordSection1"><p class="MsoNormal">Hi Arturo,<o:p></o:p></p><p class="MsoNormal"><o:p>&nbsp;</o:p></p><p class="MsoNormal">The board approved Phase&nbsp;1. We need the budget under $40k &#8212; can you revise by Friday?<o:p></o:p></p><p class="MsoNormal">Best,<br>Dana<o:p></o:p></p><div style="border:none;border-top:solid #E1E1E1 1.0pt;padding:3.0pt 0in 0in 0in"><p class="MsoNormal"><b>From:</b> Arturo Natella &lt;arturo@goamaru.com&gt;<br><b>Sent:</b> Monday, September 14, 2026 9:02 AM<br><b>To:</b> Dana Whitfield &lt;dana@example.org&gt;<br><b>Subject:</b> Proposal<o:p></o:p></p></div><p class="MsoNormal">Hi Dana, the proposal is attached.<o:p></o:p></p></div></body></html>`;

const OUTLOOK_WEB_REPLY = `<div dir="ltr"><div style="font-family:Aptos,sans-serif">Works for me — Tuesday at 10 it is.</div><div id="appendonsend"></div><hr style="display:inline-block;width:98%" tabindex="-1"><div id="divRplyFwdMsg" dir="ltr"><font face="Calibri, sans-serif" style="font-size:11pt"><b>From:</b> Arturo Natella &lt;arturo@goamaru.com&gt;<br><b>Sent:</b> Monday, September 14, 2026 9:02 AM<br><b>Subject:</b> Next steps</font><div>&nbsp;</div></div><div>Could we meet Tuesday at 10?</div></div>`;

const APPLE_MAIL_REPLY = `<div>Perfect, see you there.</div><div><br><blockquote type="cite"><div>On Sep 14, 2026, at 9:02 AM, Arturo Natella &lt;arturo@goamaru.com&gt; wrote:</div><br><div>Lunch at noon on Friday?</div></blockquote></div>`;

const GMAIL_PURE_FORWARD = `<div dir="ltr"><br><br><div class="gmail_quote gmail_quote_container"><div dir="ltr" class="gmail_attr">---------- Forwarded message ---------<br>From: <strong class="gmail_sendername" dir="auto">Vendor Co</strong> <span dir="auto">&lt;sales@vendor.example&gt;</span><br>Date: Mon, Sep 14, 2026<br>Subject: Pricing<br></div><br><div dir="ltr">Our pricing for 2027 is attached.</div></div></div>`;

describe("emailBodyToPlainText", () => {
  it("removes head, style, and conditional-comment markup so only readable text remains", () => {
    expect(emailBodyToPlainText(OUTLOOK_DESKTOP_REPLY)).toBe(
      "Hi Arturo,\n\nThe board approved Phase 1. We need the budget under $40k — can you revise by Friday?\nBest,\nDana\nFrom: Arturo Natella <arturo@goamaru.com>\nSent: Monday, September 14, 2026 9:02 AM\nTo: Dana Whitfield <dana@example.org>\nSubject: Proposal\n\nHi Dana, the proposal is attached."
    );
  });

  it("decodes named and numeric entities without turning escaped angle brackets into tags", () => {
    const html = `<!--[if !mso]><!--><div>Budget&nbsp;summary &mdash; Q4</div><!--<![endif]--><p>Let&rsquo;s talk &#x2014; &ldquo;soon&rdquo;&hellip; &lt;b&gt;not bold&lt;/b&gt;</p>`;

    expect(emailBodyToPlainText(html)).toBe(
      "Budget summary — Q4\nLet’s talk — “soon”… <b>not bold</b>"
    );
  });

  it("drops HTML comments whole, including ones that contain '>'", () => {
    expect(
      emailBodyToPlainText("<div>Hello</div><!-- layout > spacer text -->")
    ).toBe("Hello");
  });

  it("keeps table cells from running together", () => {
    const html =
      "<table><tr><td>Design</td><td>$12,000</td></tr><tr><td>Build</td><td>$26,500</td></tr></table>";

    expect(emailBodyToPlainText(html)).toBe("Design $12,000\nBuild $26,500");
  });

  it("decodes numeric entities for &, < and > once tags are gone", () => {
    expect(
      emailBodyToPlainText("<p>R&#38;D budget: &#60;b&#62;final&#x3C;/b&#x3E;</p>")
    ).toBe("R&D budget: <b>final</b>");
  });

  it("does not mistake addresses that start like a tag name for HTML", () => {
    const text = "Please copy <a.smith@example.org> and <p.jones@example.org>.";

    expect(emailBodyToPlainText(text)).toBe(text);
  });

  it("stays fast on a plain-text run of spaces that never reaches a line break", () => {
    const body = `a${" ".repeat(200_000)}b\nc   \nd`;

    const started = performance.now();
    const text = emailBodyToPlainText(body);

    expect(performance.now() - started).toBeLessThan(2_000);
    expect(text).toBe(`a${" ".repeat(200_000)}b\nc\nd`);
  });

  it("leaves plain-text mail intact, including angle-bracket addresses", () => {
    const text =
      "Thanks, Dana.\r\nPlease loop in Sam <sam@example.org> on the invoice.";

    expect(emailBodyToPlainText(text)).toBe(
      "Thanks, Dana.\nPlease loop in Sam <sam@example.org> on the invoice."
    );
  });
});

describe("splitQuotedEmailText", () => {
  it("separates a Gmail reply from its quoted history", () => {
    expect(splitQuotedEmailText(GMAIL_REPLY)).toEqual({
      text: "Sounds good. Let's lock the Worcester venue for October 21 & I'll send the deposit.",
      quoted:
        "On Mon, Sep 14, 2026 at 9:02 AM Arturo Natella <arturo@goamaru.com> wrote:\n\nWould a quick call this week help us finalize? I'm free Thursday.",
    });
  });

  it("separates an Outlook desktop reply at its From/Sent/Subject header", () => {
    expect(splitQuotedEmailText(OUTLOOK_DESKTOP_REPLY)).toEqual({
      text: "Hi Arturo,\n\nThe board approved Phase 1. We need the budget under $40k — can you revise by Friday?\nBest,\nDana",
      quoted:
        "From: Arturo Natella <arturo@goamaru.com>\nSent: Monday, September 14, 2026 9:02 AM\nTo: Dana Whitfield <dana@example.org>\nSubject: Proposal\n\nHi Dana, the proposal is attached.",
    });
  });

  it("separates an Outlook on the web reply at its reply markers", () => {
    expect(splitQuotedEmailText(OUTLOOK_WEB_REPLY)).toEqual({
      text: "Works for me — Tuesday at 10 it is.",
      quoted:
        "From: Arturo Natella <arturo@goamaru.com>\nSent: Monday, September 14, 2026 9:02 AM\nSubject: Next steps\n\nCould we meet Tuesday at 10?",
    });
  });

  it("separates an Apple Mail reply at its cite blockquote", () => {
    expect(splitQuotedEmailText(APPLE_MAIL_REPLY)).toEqual({
      text: "Perfect, see you there.",
      quoted:
        "On Sep 14, 2026, at 9:02 AM, Arturo Natella <arturo@goamaru.com> wrote:\n\nLunch at noon on Friday?",
    });
  });

  it("separates a plain-text reply at its attribution line and > quotes", () => {
    const body =
      "Thanks Arturo, Thursday at 2 works.\n\nOn Mon, Sep 14, 2026 at 9:02 AM Arturo Natella <arturo@goamaru.com> wrote:\n> Could we meet Thursday at 2?\n> Best, Arturo";

    expect(splitQuotedEmailText(body)).toEqual({
      text: "Thanks Arturo, Thursday at 2 works.",
      quoted:
        "On Mon, Sep 14, 2026 at 9:02 AM Arturo Natella <arturo@goamaru.com> wrote:\n> Could we meet Thursday at 2?\n> Best, Arturo",
    });
  });

  it("recognizes an attribution line that the sender's client wrapped", () => {
    const body =
      "Sounds great.\n\nOn Mon, Sep 14, 2026 at 9:02 AM Arturo Natella <\narturo@goamaru.com> wrote:\n\n> Can you send the deck?";

    expect(splitQuotedEmailText(body)).toEqual({
      text: "Sounds great.",
      quoted:
        "On Mon, Sep 14, 2026 at 9:02 AM Arturo Natella <\narturo@goamaru.com> wrote:\n\n> Can you send the deck?",
    });
  });

  it("moves an Original Message separator into the quote", () => {
    const body =
      "Approved.\n\n-----Original Message-----\nFrom: Arturo Natella <arturo@goamaru.com>\nSent: Monday, September 14, 2026 9:02 AM\nSubject: Invoice\n\nPlease approve the invoice.";

    expect(splitQuotedEmailText(body)).toEqual({
      text: "Approved.",
      quoted:
        "-----Original Message-----\nFrom: Arturo Natella <arturo@goamaru.com>\nSent: Monday, September 14, 2026 9:02 AM\nSubject: Invoice\n\nPlease approve the invoice.",
    });
  });

  /* False positives. Anything misfiled as history is presented to the model as
     "context only — do not answer it", so a wrong split hides the real ask. */

  it("does not treat a sentence that ends in 'wrote:' as an attribution line", () => {
    const body =
      "Thanks for sending this.\n\nOn the budget question, here is what our CFO wrote:\n\nCash is tight until March.\n\nCan you confirm the revised number by Friday?";

    expect(splitQuotedEmailText(body)).toEqual({ text: body, quoted: null });
  });

  it("does not join a finished sentence to the next line to find an attribution", () => {
    const body =
      "Thanks Dana.\nOn second thought, let's keep the Tuesday slot.\nThat is what Sam wrote:\nSee you then.";

    expect(splitQuotedEmailText(body)).toEqual({ text: body, quoted: null });
  });

  it("keeps inline answers written after a quote in the message", () => {
    const html = `<div>See my answers below.</div><blockquote type="cite"><div>Can you do Friday?</div></blockquote><div>Yes, Friday works.</div>`;

    expect(splitQuotedEmailText(html)).toEqual({
      text: "See my answers below.\nCan you do Friday?\n\nYes, Friday works.",
      quoted: null,
    });
  });

  it("keeps a forward whole when the sender added a note above it", () => {
    const html = `<div dir="ltr">FYI, can you take this?<br><br><div class="gmail_quote gmail_quote_container"><div dir="ltr" class="gmail_attr">---------- Forwarded message ---------<br>From: Vendor Co &lt;sales@vendor.example&gt;<br>Date: Mon, Sep 14, 2026<br>Subject: Pricing<br></div><br><div dir="ltr">Our pricing for 2027 is attached.</div></div></div>`;

    expect(splitQuotedEmailText(html)).toEqual({
      text: "FYI, can you take this?\n\n---------- Forwarded message ---------\nFrom: Vendor Co <sales@vendor.example>\nDate: Mon, Sep 14, 2026\nSubject: Pricing\n\nOur pricing for 2027 is attached.",
      quoted: null,
    });
  });

  it("keeps a plain-text forward whole when a blank line follows its separator", () => {
    const body =
      "Can you handle this one?\n\nBegin forwarded message:\n\nFrom: Vendor Co <sales@vendor.example>\nDate: September 14, 2026\nSubject: Pricing\n\nOur pricing for 2027 is attached.";

    expect(splitQuotedEmailText(body)).toEqual({ text: body, quoted: null });
  });

  it("keeps a forward whole when there is no new content above it", () => {
    expect(splitQuotedEmailText(GMAIL_PURE_FORWARD)).toEqual({
      text: "---------- Forwarded message ---------\nFrom: Vendor Co <sales@vendor.example>\nDate: Mon, Sep 14, 2026\nSubject: Pricing\n\nOur pricing for 2027 is attached.",
      quoted: null,
    });
  });

  it("separates a trailing > quote that has no attribution line", () => {
    expect(
      splitQuotedEmailText("Great, thanks.\n\n> Can you send the deck?\n> Thanks")
    ).toEqual({
      text: "Great, thanks.",
      quoted: "> Can you send the deck?\n> Thanks",
    });
  });

  it("does not treat inline > quoting followed by answers as trailing history", () => {
    const body = "> Can you do Friday?\nYes, Friday works.\n> And the deck?\nAttached.";

    expect(splitQuotedEmailText(body)).toEqual({ text: body, quoted: null });
  });

  it("returns mail without quoted history unchanged", () => {
    expect(
      splitQuotedEmailText("Here is the invoice you asked for.")
    ).toEqual({ text: "Here is the invoice you asked for.", quoted: null });
  });
});
