import { describe, expect, it } from "vitest";
import { blockedEmail, type BlockedSender } from "../blocked-sender";

/* Spam's block (D36): which new email Motion moves to Gmail's Spam when it
   checks mail. Only email from a blocked address or domain, only what arrived
   after the block, and only what still sits in the Inbox. */

/** A block on an address or a domain, made at midnight on October 2. */
const block = (
  value: string,
  at = "2026-10-02T00:00:00.000Z",
): BlockedSender => ({
  kind: value.includes("@") ? "email" : "domain",
  value,
  blocked_at: new Date(at),
});
const jordan = [block("jordan@leadflow.io")];
const own = ["me@example.net"];
/** Jordan's email of October 3, in the Inbox: the one that is moved. */
const mail = (
  patch: Partial<{ labels: string[]; sentAt: string }> = {},
  headers: Partial<{
    from: string;
    to: string;
    cc: string;
    subject: string;
    autoSubmitted: string;
  }> = {},
) => ({
  labels: ["INBOX", "UNREAD"],
  sentAt: "2026-10-03T09:00:00.000Z",
  ...patch,
  headers: {
    from: "Jordan Pike <jordan@leadflow.io>",
    to: "me@example.net",
    cc: "",
    subject: "Following up",
    ...headers,
  },
});
const from = (value: string) => mail({}, { from: value });

describe("blockedEmail", () => {
  it("is true for a new email from a blocked address", () =>
    expect(blockedEmail(mail(), jordan, own)).toBe(true));

  it("reads the address however the From line writes it", () => {
    for (const line of [
      "jordan@leadflow.io",
      "<jordan@leadflow.io>",
      "Jordan <JORDAN@LeadFlow.io>",
      '"Pike, Jordan" <jordan@leadflow.io>',
    ])
      expect(blockedEmail(from(line), jordan, own), line).toBe(true);
  });

  it("covers everyone at a blocked domain, subdomains included, and no domain that only ends alike", () => {
    const firm = [block("leadflow.io")];
    expect(blockedEmail(from("Ana <ana@leadflow.io>"), firm, own)).toBe(true);
    expect(blockedEmail(from("Lee <lee@eu.leadflow.io>"), firm, own)).toBe(true);
    expect(blockedEmail(from("Pat <pat@notleadflow.io>"), firm, own)).toBe(false);
  });

  it("knows a Gmail address written with dots and a tag", () =>
    expect(
      blockedEmail(from("J Pike <J.Pike+sales@gmail.com>"), [block("jpike@gmail.com")], own),
    ).toBe(true));

  it("leaves an email that arrived before the block", () =>
    expect(
      blockedEmail(mail({ sentAt: "2026-10-01T14:00:00.000Z" }), jordan, own),
    ).toBe(false));

  it("leaves an email that arrived at the very moment of the block", () =>
    expect(
      blockedEmail(mail({ sentAt: "2026-10-02T00:00:00.000Z" }), jordan, own),
    ).toBe(false));

  it("leaves an email that only copies them", () => {
    const copied = { from: "Ana Ruiz <ana@other.org>" };
    expect(blockedEmail(mail({}, { ...copied, cc: "jordan@leadflow.io" }), jordan, own)).toBe(false);
    expect(blockedEmail(mail({}, { ...copied, to: "me@example.net, jordan@leadflow.io" }), jordan, own)).toBe(false);
  });

  it("never moves his own email", () => {
    // Even if his own address or Amaru's domain were ever on the list.
    expect(blockedEmail(from("Me <me@example.net>"), [block("example.net")], own)).toBe(false);
    expect(blockedEmail(from("Sam <sam@goamaru.com>"), [block("goamaru.com")], own)).toBe(false);
    // One Gmail holds as sent.
    expect(blockedEmail(mail({ labels: ["INBOX", "SENT"] }), jordan, own)).toBe(false);
  });

  it("leaves an email already in Spam or Trash", () => {
    for (const labels of [["SPAM"], ["TRASH"], ["INBOX", "SPAM"], ["INBOX", "TRASH"]])
      expect(blockedEmail(mail({ labels }), jordan, own), labels.join()).toBe(false);
  });

  it("leaves an email that isn't in the Inbox", () => {
    for (const labels of [[], ["UNREAD"], ["Label_7", "CATEGORY_PERSONAL"]])
      expect(blockedEmail(mail({ labels }), jordan, own), labels.join()).toBe(false);
  });

  it("goes by the address the email is from, never one written into the sender's name", () => {
    expect(
      blockedEmail(from('"jordan@leadflow.io" <news@lists.example.org>'), jordan, own),
    ).toBe(false);
    expect(
      blockedEmail(from("jordan@leadflow.io via Leads <leads@groups.example.org>"), jordan, own),
    ).toBe(false);
    expect(
      blockedEmail(from('"Jordan <jordan@leadflow.io>" <relay@other.org>'), jordan, own),
    ).toBe(false);
  });

  it("leaves an email whose From line holds more than one address: who it is from isn't certain", () => {
    for (const line of [
      "Jordan <jordan@leadflow.io>, Ana <ana@other.org>",
      "Ana <ana@other.org>, Jordan <jordan@leadflow.io>",
      // A list or a tool that writes the sender's address into its own name
      // without quoting it.
      "jordan@leadflow.io, via Leads <leads@groups.example.org>",
      "jordan@leadflow.io, jordan@leadflow.io <notify@service.example.org>",
    ])
      expect(blockedEmail(from(line), jordan, own), line).toBe(false);
  });

  it("still reads a name that holds a comma or an at sign", () => {
    for (const line of [
      "Pike, Jordan <jordan@leadflow.io>",
      "Jordan Pike, CEO @ LeadFlow <jordan@leadflow.io>",
      "Jordan Pike <jordan@leadflow.io>,",
    ])
      expect(blockedEmail(from(line), jordan, own), line).toBe(true);
  });

  it("is false when the From line has no address", () => {
    for (const line of ["", "Jordan Pike", "<>", "undisclosed-recipients:;"])
      expect(blockedEmail(from(line), jordan, own), line).toBe(false);
  });

  it("is false when no one is blocked", () =>
    expect(blockedEmail(mail(), [], own)).toBe(false));

  it("counts from the earliest block that covers the sender", () => {
    // The address was blocked on October 2, the whole firm on October 9.
    const both = [block("jordan@leadflow.io"), block("leadflow.io", "2026-10-09T00:00:00.000Z")];
    expect(blockedEmail(mail({ sentAt: "2026-10-05T09:00:00.000Z" }), both, own)).toBe(true);
    expect(blockedEmail(mail({ sentAt: "2026-10-05T09:00:00.000Z" }, { from: "Ana <ana@leadflow.io>" }), both, own)).toBe(false);
  });

  // Their answer to something he sent them after blocking is mail he asked
  // for: it stays. The conversation is the thread Gmail hands over.
  describe("when he has written in the conversation", () => {
    const his = (sentAt: string, labels = ["SENT"]) =>
      mail({ labels, sentAt }, { from: "Me <me@example.net>", to: "jordan@leadflow.io" });
    const theirs = mail({ sentAt: "2026-10-06T09:00:00.000Z" });

    it("leaves their email when he wrote to them after the block", () =>
      expect(
        blockedEmail(theirs, jordan, own, [his("2026-10-05T09:00:00.000Z"), theirs]),
      ).toBe(false));

    it("counts only an email Gmail holds as sent: not a draft, nor one that merely carries his address", () => {
      for (const labels of [["DRAFT"], ["INBOX"], ["SPAM"], ["SENT", "DRAFT"]])
        expect(
          blockedEmail(theirs, jordan, own, [his("2026-10-05T09:00:00.000Z", labels), theirs]),
          labels.join(),
        ).toBe(true);
    });

    it("reads who his email was to as it reads who an email is from", () => {
      const sent = { labels: ["SENT"], sentAt: "2026-10-05T09:00:00.000Z" };
      const me = "Me <me@example.net>";
      // Their name holds another address: it is still to them.
      expect(
        blockedEmail(theirs, jordan, own, [
          mail(sent, { from: me, to: '"ceo@bigco.example" <jordan@leadflow.io>' }),
          theirs,
        ]),
      ).toBe(false);
      // Someone else's name holds their address: it isn't to them.
      expect(
        blockedEmail(theirs, jordan, own, [
          mail(sent, { from: me, to: '"jordan@leadflow.io" <ceo@bigco.example>' }),
          theirs,
        ]),
      ).toBe(true);
    });

    it("still moves it when all he wrote came before the block", () =>
      expect(
        blockedEmail(theirs, jordan, own, [his("2026-10-01T09:00:00.000Z"), theirs]),
      ).toBe(true));

    it("still moves it when only they have written", () =>
      expect(
        blockedEmail(theirs, jordan, own, [mail({ sentAt: "2026-10-04T09:00:00.000Z" }), theirs]),
      ).toBe(true));

    it("doesn't count an automatic reply of his: an out-of-office is nobody's word", () => {
      const sent = { labels: ["SENT"], sentAt: "2026-10-05T09:00:00.000Z" };
      const to = { from: "Me <me@example.net>", to: "jordan@leadflow.io" };
      for (const automatic of [
        mail(sent, { ...to, autoSubmitted: "auto-replied" }),
        mail(sent, { ...to, subject: "Automatic reply: Following up" }),
      ])
        expect(blockedEmail(theirs, jordan, own, [automatic, theirs])).toBe(true);
    });

    it("doesn't count what he wrote to someone else there, unless it copied them", () => {
      const sent = { labels: ["SENT"], sentAt: "2026-10-05T09:00:00.000Z" };
      const toDana = { from: "Me <me@example.net>", to: "Dana Reyes <dana@brightlab.org>" };
      // They wrote into his conversation with Dana: only their email goes.
      expect(blockedEmail(theirs, jordan, own, [mail(sent, toDana), theirs])).toBe(true);
      expect(
        blockedEmail(theirs, jordan, own, [
          mail(sent, { ...toDana, cc: "Jordan Pike <jordan@leadflow.io>" }),
          theirs,
        ]),
      ).toBe(false);
    });

    it("counts a colleague's answer when the whole firm is blocked and he wrote to someone there", () => {
      const toPriya = mail(
        { labels: ["SENT"], sentAt: "2026-10-05T09:00:00.000Z" },
        { from: "Me <me@example.net>", to: "Priya Nair <priya@leadflow.io>" },
      );
      const fromSam = mail(
        { sentAt: "2026-10-06T09:00:00.000Z" },
        { from: "Sam Lee <sam@leadflow.io>" },
      );
      expect(blockedEmail(fromSam, [block("leadflow.io")], own, [toPriya, fromSam])).toBe(false);
      // With only Jordan's address blocked, writing to Priya says nothing
      // about Jordan.
      expect(blockedEmail(theirs, jordan, own, [toPriya, theirs])).toBe(true);
    });

    it("moves it again once he blocks them anew after his own email", () => {
      // Blocked October 2, he wrote October 5, and he pressed Spam on the
      // whole firm October 9: what they send after that goes to Spam.
      const anew = [...jordan, block("leadflow.io", "2026-10-09T00:00:00.000Z")];
      const wrote = his("2026-10-05T09:00:00.000Z");
      expect(blockedEmail(theirs, anew, own, [wrote, theirs])).toBe(false);
      const afterwards = mail({ sentAt: "2026-10-10T09:00:00.000Z" });
      expect(blockedEmail(afterwards, anew, own, [wrote, theirs, afterwards])).toBe(true);
    });
  });
});
