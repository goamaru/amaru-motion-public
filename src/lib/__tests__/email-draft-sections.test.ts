/** @vitest-environment jsdom */
import { describe, expect, it, vi } from "vitest";
import { insertEmailHoldOffer, isUntouchedQuote, removeEmailHoldOffer, replaceEmailWriting, splitDraftAtQuote, splitEmailDraft } from "../email-draft-sections";
const original = '<p>Please review the <a href="https://example.test/budget">budget</a>.</p><p>-- <br>Arturo</p><p>On Tuesday, Maya wrote:<br>&gt; Can we talk?</p>';
describe("email draft preservation", () => {
  it("adds the offer before the signature and quoted history without replacing prose or links", () => {
    const next = insertEmailHoldOffer(original, "Three options: Tuesday, Wednesday, Friday", "hold-1");
    expect(next).toContain('<a href="https://example.test/budget">budget</a>');
    expect(next.indexOf("Three options")).toBeLessThan(next.indexOf("--"));
    expect(next).toContain("Can we talk?");
    expect(removeEmailHoldOffer(next, "hold-1")).toBe(original);
  });
  it("keeps meeting times, signature and history intact when accepting new wording", () => {
    const next = insertEmailHoldOffer(original, "Tuesday at 10:00 AM EDT", "hold-1");
    expect(splitEmailDraft(next).body).not.toMatch(/Tuesday|Arturo|Can we talk/);
    const revised = replaceEmailWriting(next, "Thanks, Maya. Please send the revised budget.");
    expect(revised).toContain("Tuesday at 10:00 AM EDT");
    expect(revised).toContain("-- <br>Arturo");
    expect(revised).toContain("Can we talk?");
    expect(revised).not.toContain('href=');
  });
  it("puts writing that follows the offer after it, and Undo holds keeps that writing", () => {
    const next = insertEmailHoldOffer("<p>Hi Maya,</p>", "Tuesday at 10:00 AM EST", "hold-1", "Talk soon.\n\nArturo");
    const text = (html: string) => { const r = document.createElement("div"); r.innerHTML = html; return r.textContent; };
    expect(next.indexOf("Hi Maya")).toBeLessThan(next.indexOf("Tuesday"));
    expect(next.indexOf("Tuesday")).toBeLessThan(next.indexOf("Talk soon"));
    expect(next.match(/data-motion-hold/g)).toHaveLength(1);
    expect(next).toContain('<div data-motion-hold="hold-1"><p>Tuesday at 10:00 AM EST</p></div><p>Talk soon.</p>');
    const undone = removeEmailHoldOffer(next, "hold-1");
    expect(undone).toContain("Hi Maya,");
    expect(undone).toContain("Talk soon.");
    expect(text(undone)).not.toContain("Tuesday");
    expect(undone.indexOf("Hi Maya")).toBeLessThan(undone.indexOf("Talk soon"));
  });
  it("a rewrite puts the offer after the rewritten text, and Undo holds still removes only the offer", () => {
    const held = insertEmailHoldOffer("<p>Hi Maya,</p>", "Tuesday at 10:00 AM EST", "hold-1", "Talk soon.");
    expect(splitEmailDraft(held).body).toBe("<p>Hi Maya,</p><p>Talk soon.</p>");
    const rewritten = replaceEmailWriting(held, "Hello Maya.\n\nSpeak soon.");
    expect(rewritten).toBe('<p>Hello Maya.</p><p>Speak soon.</p><div data-motion-hold="hold-1"><p>Tuesday at 10:00 AM EST</p></div>');
    expect(removeEmailHoldOffer(rewritten, "hold-1")).toBe("<p>Hello Maya.</p><p>Speak soon.</p>");
  });
  it("adds nothing after the offer when there is no outro", () => {
    expect(insertEmailHoldOffer("<p>Hi</p>", "Tue", "h", "")).toBe(insertEmailHoldOffer("<p>Hi</p>", "Tue", "h"));
    expect(insertEmailHoldOffer("<p>Hi</p>", "Tue", "h", "  ")).toBe(insertEmailHoldOffer("<p>Hi</p>", "Tue", "h"));
  });
  it("escapes generated text and retains a rich forwarded message", () => {
    const html = '<p>Note</p><div class="gmail_quote"><table><tbody><tr><td>Report</td></tr></tbody></table></div>';
    const next = replaceEmailWriting(html, '<img src=x onerror=alert(1)>');
    expect(next).toContain('&lt;img');
    expect(next).toContain('<table>');
    expect(next).not.toContain('<img');
  });
});


/* A saved draft goes back into the reply card as the user's writing, while
   everything below it — signature, quoted history — rides along unseen and
   goes back on unchanged. Splitting must therefore never lose a character. */
const roundTrip = (html: string) => {
  const root = document.createElement("div");
  root.innerHTML = html;
  return root.innerHTML;
};
const textOf = (html: string) => {
  const root = document.createElement("div");
  root.innerHTML = html;
  return root.textContent;
};

const SAMIR_BODY = '<div dir="ltr">Hi Arturo, thanks for sending that over.</div>';
const CARD_FOOTER =
  "<p><br/></p><p><br/></p><p><br/></p><p>-- <br/>Arturo</p><p><br/></p>" +
  "<p>On Tue, 6 Oct 2026 08:00:00 -0400, Samir Farah &lt;samir@example.test&gt; wrote:<br/>" +
  "&gt; Hi Arturo, thanks for sending that over.</p>";
const GMAIL_QUOTE =
  '<div class="gmail_quote"><div dir="ltr" class="gmail_attr">On Tue, Oct 6, 2026 at 8:00 AM Samir Farah &lt;' +
  '<a href="mailto:samir@example.test">samir@example.test</a>&gt; wrote:<br></div>' +
  `<blockquote class="gmail_quote">${SAMIR_BODY}</blockquote></div>`;
const QUOTABLE = [{ footer: CARD_FOOTER, body: SAMIR_BODY }];

describe("splitDraftAtQuote", () => {
  it("separates the writing from the footer the reply card saved", () => {
    const saved = `<p>I'm so glad.</p><p>We now need to</p>${CARD_FOOTER}`;

    const { writing, tail } = splitDraftAtQuote(saved);

    expect(writing).toBe("<p>I'm so glad.</p><p>We now need to</p>");
    expect(writing + tail).toBe(roundTrip(saved));
  });

  it("separates the writing from a quote drafted in Gmail", () => {
    const gmail = `<div dir="ltr">I'm so glad. We now need to</div><br>${GMAIL_QUOTE}`;

    const { writing, tail } = splitDraftAtQuote(gmail);

    expect(writing).toBe('<div dir="ltr">I\'m so glad. We now need to</div>');
    expect(writing + tail).toBe(roundTrip(gmail));
  });

  it("finds the quote Gmail's mobile app nests inside the writing", () => {
    const mobile = `<div dir="auto">I'm so glad. We now need to<br><br>${GMAIL_QUOTE}</div>`;

    const { writing, tail } = splitDraftAtQuote(mobile);

    expect(textOf(writing)).toBe("I'm so glad. We now need to");
    expect(textOf(tail)).toContain("wrote:");
    expect(textOf(writing + tail)).toBe(textOf(mobile));
  });

  it("keeps meeting-time offers where the user put them", () => {
    const saved =
      '<p>Here are a few times.</p><div data-motion-hold="hold-1"><p>Tuesday at 10:00 AM EDT</p></div>' +
      `<p>See you then.</p>${CARD_FOOTER}`;

    expect(splitDraftAtQuote(saved).writing).toBe(
      '<p>Here are a few times.</p><div data-motion-hold="hold-1"><p>Tuesday at 10:00 AM EDT</p></div>' +
        "<p>See you then.</p>"
    );
  });

  /* The review's case: answers typed inside Gmail's quote must not vanish. */
  it("loses nothing from answers typed inline in the quote", () => {
    const inline =
      '<div dir="ltr">Answers inline below.</div><br><div class="gmail_quote">' +
      '<blockquote class="gmail_quote">Can you do Tuesday?</blockquote><div>Yes, Tuesday works.</div></div>';

    const { writing, tail } = splitDraftAtQuote(inline);

    expect(textOf(writing)).toBe("Answers inline below.");
    expect(tail).toContain("Yes, Tuesday works.");
    expect(writing + tail).toBe(roundTrip(inline));
  });

  it("takes a draft without any quote whole", () => {
    expect(splitDraftAtQuote("<p>Just this.</p>")).toEqual({ writing: "<p>Just this.</p>", tail: "" });
  });
});

describe("isUntouchedQuote", () => {
  it("accepts the footer the reply card itself would add", () => {
    const { tail } = splitDraftAtQuote(`<p>Thanks.</p>${CARD_FOOTER}`);

    expect(isUntouchedQuote(tail, QUOTABLE)).toBe(true);
  });

  it("accepts Gmail's untouched quote of a message in the thread", () => {
    const { tail } = splitDraftAtQuote(`<div dir="ltr">Thanks.</div><br>${GMAIL_QUOTE}`);

    expect(isUntouchedQuote(tail, QUOTABLE)).toBe(true);
  });

  /* Samir's own message quotes the user's earlier one, under its own Gmail
     attribution line — which Gmail's quote of it carries too. */
  it("accepts Gmail's quote of a message that itself quotes earlier history", () => {
    const body =
      '<div dir="ltr">Looks great.</div><br><div class="gmail_quote"><div dir="ltr" class="gmail_attr">' +
      "On Mon, Sep 29, 2026 at 9:00 AM Arturo Natella wrote:<br></div>" +
      '<blockquote class="gmail_quote">How do you feel about the headshot?</blockquote></div>';
    const draft =
      '<div dir="ltr">Thanks.</div><br><div class="gmail_quote"><div dir="ltr" class="gmail_attr">' +
      `On Tue, Oct 6, 2026 at 8:00 AM Samir Farah wrote:<br></div><blockquote class="gmail_quote">${body}</blockquote></div>`;

    expect(isUntouchedQuote(splitDraftAtQuote(draft).tail, [{ footer: CARD_FOOTER, body }])).toBe(true);
  });

  it("accepts nothing but blank lines", () => {
    expect(isUntouchedQuote("<p><br></p>", QUOTABLE)).toBe(true);
  });

  it.each([
    [
      "answers typed inline",
      `<div dir="ltr">See below.</div><br><div class="gmail_quote"><blockquote class="gmail_quote">${SAMIR_BODY}</blockquote><div>Yes, Tuesday works.</div></div>`,
    ],
    ["writing after the quote", `<div dir="ltr">Thanks.</div><br>${GMAIL_QUOTE}<div>P.S. one more thing</div>`],
    ["a line of the writing that starts with --", `<p>Plan:</p><p>-- step one</p><p>-- step two</p>`],
    ["writing that quotes someone", "<p>Hi Samir,</p><p>On Monday, Sam wrote: we should wait.</p><p>I disagree.</p>"],
    ["quote formatting inside the writing", `<div dir="ltr">See:<blockquote class="gmail_quote">their point</blockquote>my answer</div><br>${GMAIL_QUOTE}`],
    ["a quote of a message not in this thread", `<div dir="ltr">Thanks.</div><br><div class="gmail_quote"><blockquote class="gmail_quote">Someone else entirely.</blockquote></div>`],
  ])("refuses a draft with %s", (_label, draft) => {
    expect(isUntouchedQuote(splitDraftAtQuote(draft).tail, QUOTABLE)).toBe(false);
  });
});

/* Quoted history holds other people's mail. Parsed by the live page, its
   markup runs and its images load the moment it is assigned — attached or not. */
describe("parsing mail for the reply card", () => {
  const hostile = '<p>Hi Arturo.</p><img src="https://tracker.example/p.png" onerror="window.__pwned = 1">';

  it("never hands another sender's markup to the live page", () => {
    const live: string[] = [];
    const descriptor = Object.getOwnPropertyDescriptor(Element.prototype, "innerHTML")!;
    const spy = vi
      .spyOn(Element.prototype, "innerHTML", "set")
      .mockImplementation(function (this: Element, value: string) {
        if (this.ownerDocument === document) live.push(value);
        descriptor.set!.call(this, value);
      });

    const { tail } = splitDraftAtQuote(
      `<div dir="ltr">Thanks.</div><br><div class="gmail_quote"><blockquote class="gmail_quote">${hostile}</blockquote></div>`
    );
    isUntouchedQuote(tail, [{ footer: CARD_FOOTER, body: hostile }]);

    spy.mockRestore();
    expect(live.filter((value) => value.includes("onerror"))).toEqual([]);
  });

  /* An image is content even without text: hidden in the tail, it would be
     sent without the user seeing it. */
  it("tells quotes apart by their images as well as their text", () => {
    const quoted = '<div dir="ltr">Hi Arturo.</div>';
    const withImage = `<div dir="ltr">Thanks.</div><br><div class="gmail_quote"><blockquote class="gmail_quote">${quoted}</blockquote><img src="https://example.test/added.png"></div>`;

    expect(isUntouchedQuote(splitDraftAtQuote(withImage).tail, [{ footer: CARD_FOOTER, body: quoted }])).toBe(false);
  });
});
