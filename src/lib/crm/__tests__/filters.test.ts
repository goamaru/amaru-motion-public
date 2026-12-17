import { describe, it, expect } from "vitest";
import {
  filterMessage,
  messageKind,
  addresses,
  isMachineAddress,
  isToolkitEmail,
  neverTracked,
} from "../filters";
import { parseLinkedIn } from "../parsers/notifications";
const h = {
  from: '"Smith, Jane" <jane@example.org>',
  to: "arturo@goamaru.com",
  cc: "",
  subject: "Hello",
};
describe("CRM free filters and notification normalization", () => {
  it("handles quoted address names", () =>
    expect(addresses(h.from)).toEqual([
      { email: "jane@example.org", name: "Smith, Jane" },
    ]));
  it("never-track wins even for replied-to business threads", () =>
    expect(
      filterMessage(
        h,
        ["INBOX"],
        true,
        [{ kind: "domain", value: "example.org" }],
        [],
      ),
    ).toBe("never_track"));
  it("keeps entire internal threads out", () =>
    expect(
      filterMessage({ ...h, from: "team@goamaru.com" }, [], true, [], []),
    ).toBe("internal"));
  it("a sent reply overrides newsletter heuristics but never trash", () => {
    expect(
      filterMessage({ ...h, listUnsubscribe: "yes" }, [], false, [], []),
    ).toBe("bulk");
    expect(
      filterMessage({ ...h, listUnsubscribe: "yes" }, [], true, [], []),
    ).toBeNull();
    expect(filterMessage(h, ["TRASH"], true, [], [])).toBe("label_excluded");
  });
  it.each([
    ["Automatic reply: hello", "out_of_office"],
    ["Delivery failure", "delivery_report"],
  ])("identifies %s before bulk heuristics", (subject, kind) => {
    const headers = { ...h, subject, autoSubmitted: "auto-replied" };
    expect(messageKind(headers)).toBe(kind);
    expect(filterMessage(headers, [], false, [], [])).toBeNull();
  });
  it("keeps forwarded Google Voice texts out, including replies to them", () => {
    const relay = "16175550142.abc123@txt.voice.google.com";
    expect(
      filterMessage(
        {
          ...h,
          from: `(617) 555-0142 <${relay}>`,
          subject: "New text message from (617) 555-0142",
        },
        ["INBOX"],
        false,
        [],
        [],
      ),
    ).toBe("google_voice");
    expect(
      filterMessage(
        { ...h, from: "Arturo <arturo@goamaru.com>", to: relay },
        ["SENT"],
        true,
        [],
        ["arturo@goamaru.com"],
      ),
    ).toBe("google_voice");
  });
  describe("Amaru Career Toolkit mail", () => {
    const own = ["arturo@goamaru.com"];
    const toolkit = (subject: string, from = '"Amaru" <arturo@goamaru.com>') => ({
      headers: { ...h, from, to: "sam@example.org", subject },
      text: "Hey Sam,\nThat is it.",
    });
    it.each([
      "You're in. Here is how to use the Amaru Career Toolkit.",
      "Let’s break this down into one simple step.",
      "The hardest part is where the magic happens.",
      "Your application memory is safe for 2 years",
      "Your application memory is deleted on March 3, 2027",
      "Your program access ends on March 3, 2027",
      "Your Career Hub is still saved until March 3, 2027",
      "Your invitation to BrightLab",
      "Your request to join BrightLab",
      // Retired, but still in the mailbox.
      "Your Job Search Manager is deleted on March 3, 2027",
      "You're approved! Access the Amaru Career Toolkit",
      "Verify your email to access the Amaru Career Toolkit",
    ])("recognizes %s, sent under the name Amaru", (subject) =>
      expect(isToolkitEmail(toolkit(subject), own)).toBe(true));
    it("recognizes the retired sender name, Amaru Toolkit", () =>
      expect(
        isToolkitEmail(
          toolkit(
            "You're approved! Access the Amaru Career Toolkit",
            '"Amaru Toolkit" <arturo@goamaru.com>',
          ),
          own,
        ),
      ).toBe(true));
    it("recognizes a client-branded welcome", () =>
      expect(
        isToolkitEmail(
          toolkit(
            "You're in. Here is how to use the Amaru Career Toolkit.",
            '"BrightLab | Amaru Career Toolkit" <arturo@goamaru.com>',
          ),
          own,
        ),
      ).toBe(true));
    it("falls back to the toolkit's footer when the sender name is the user's", () => {
      const drip = toolkit(
        "The hardest part is where the magic happens.",
        "Arturo Natella <arturo@goamaru.com>",
      );
      expect(isToolkitEmail(drip, own)).toBe(false);
      expect(
        isToolkitEmail(
          { ...drip, text: "--\nArturo\n© 2026 Amaru. All rights reserved." },
          own,
        ),
      ).toBe(true);
    });
    it("leaves the user's own mail alone, even about the toolkit", () =>
      expect(
        isToolkitEmail(
          {
            ...toolkit(
              "Your invitation to the Amaru Career Toolkit pilot",
              "Arturo Natella <arturo@goamaru.com>",
            ),
            text: "Hi Sam, here is the link: https://toolkit.goamaru.com",
          },
          own,
        ),
      ).toBe(false));
    it("counts only what the toolkit sent, not replies or outside senders", () => {
      expect(
        isToolkitEmail(
          toolkit(
            "Re: Let’s break this down into one simple step.",
            "Sam <sam@example.org>",
          ),
          own,
        ),
      ).toBe(false);
      expect(
        isToolkitEmail(
          toolkit("Your invitation to BrightLab", '"Amaru" <hi@example.org>'),
          own,
        ),
      ).toBe(false);
    });
    it("keeps every message of a toolkit thread out, the person's reply included", () =>
      expect(
        filterMessage(
          {
            ...h,
            from: "Sam <sam@example.org>",
            subject: "Re: Let’s break this down into one simple step.",
          },
          ["INBOX"],
          true,
          [],
          own,
          true,
        ),
      ).toBe("amaru_toolkit"));
  });
  it("extracts the LinkedIn person and rejects non-message notifications", () => {
    expect(
      parseLinkedIn(
        "Sam sent you a message",
        "Hi https://www.linkedin.com/in/sam",
        "m2",
      ),
    ).toMatchObject({ name: "Sam", channel: "linkedin" });
    expect(
      filterMessage(
        { ...h, from: "updates@linkedin.com", subject: "Trending posts" },
        [],
        false,
        [],
        [],
      ),
    ).toBe("non_message_notification");
  });
});
describe("machine addresses never become people", () => {
  it.each([
    // What the People picker showed on 2026-10-21, as each address was written.
    [
      "an Amazon SES message ID",
      "0100019cbe73f611-e8a8866c-2fa7-424b-80a8-19b3fe9cbf4e-000000@mail.tldrnewsletter.com",
    ],
    [
      "an Amazon SES message ID on SES's own domain",
      "0102019cbc78e8bd-5b1f7f0e-8d0c-4a63-9d62-3e0c8a4b2f19-000000@email.amazonses.com",
    ],
    [
      "a HubSpot bounce address",
      "1axc6e679r268tksbjewx5925tz8qlchj5ykrc-arturo=goamaru.com@bf07x.hubspotemail.net",
    ],
    [
      "a Marketo bounce address",
      "251-OLR-958.0.114586.0.0.15994.9.186248@info.kornferry.com",
    ],
    [
      "a Google bounce address",
      "3TQKuaQgTBl4JK-NALHU688KQJPO.CKKCHA.8KI6NPQNKCK6I6NQ.8KI@calendar-server.bounces.google.com",
    ],
    [
      "a Squarespace bounce address",
      "6523.82.61ada00003c494a.086f1bb784e0f8e68e7a9181da1dea21@squarespace-mail.com",
    ],
    ["HubSpot's BCC logging address", "46105685@bcc.hubspot.com"],
    // Others like them.
    ["HubSpot's forwarding address", "46105685@forward.hubspot.com"],
    ["Amazon SES's complaint address", "complaints@email-abuse.amazonses.com"],
    [
      "any address on HubSpot's sending domain",
      "sender@bf07x.hubspotemail.net",
    ],
    [
      "any address on Squarespace's sending domain",
      "campaigns@squarespace-mail.com",
    ],
    [
      "a SendGrid bounce address",
      "bounces+848413-a2b5-arturo=goamaru.com@em5512.example.org",
    ],
    ["a long hex token", "64f1c2a9b7e3d5f08a1b2c3d@reply.example.org"],
    ["a no-reply sender", "no-reply@zoom.us"],
    ["a do-not-reply sender", "donotreply@example.org"],
    ["a mail server's bounce", "MAILER-DAEMON@googlemail.com"],
    ["a mail server's postmaster", "postmaster@example.org"],
  ])("catches %s", (_, address) => {
    expect(isMachineAddress(address)).toBe(true);
  });
  it.each([
    // Real people whose names were never filled in look like this.
    "20emaria@gmail.com",
    "22bethany@gmail.com",
    // People at the companies behind those services.
    "jane@google.com",
    "sam@hubspot.com",
    "dan@tldrnewsletter.com",
    "events@kornferry.com",
    // Numbers and letters a real address can have.
    "16175550142@gmail.com",
    "12345678@qq.com",
    "deedee16175550100@gmail.com",
    "noreen.plyler@example.org",
    "jane.doe+crm@example.org",
    "o'brien@example.ie",
    "mary-jane@mail.brightlab.org",
  ])("keeps %s", (address) => {
    expect(isMachineAddress(address)).toBe(false);
  });
});
describe("what a Never track entry covers", () => {
  it("an address entry covers that address and no other", () => {
    const entry = { kind: "email", value: "jordan@leadflow.io" };
    expect(neverTracked("jordan@leadflow.io", entry)).toBe(true);
    expect(neverTracked("ana@leadflow.io", entry)).toBe(false);
  });
  it("a domain entry covers everyone there, subdomains included, and no domain that only ends alike", () => {
    const entry = { kind: "domain", value: "leadflow.io" };
    expect(neverTracked("ana@leadflow.io", entry)).toBe(true);
    expect(neverTracked("lee@eu.leadflow.io", entry)).toBe(true);
    expect(neverTracked("pat@notleadflow.io", entry)).toBe(false);
    expect(neverTracked("leadflow.io@other.org", entry)).toBe(false);
  });
});
