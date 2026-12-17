import { describe, expect, it } from "vitest";
import { buildEmailTaskDescription } from "@/lib/email-task";

describe("email-derived task descriptions", () => {
  it("uses the complete readable email body without the Gmail snippet cutoff", () => {
    const longBody = `${"A complete sentence from the email. ".repeat(30)}TAIL_MARKER`;
    const description = buildEmailTaskDescription({
      from: "susanna@innerpath.world",
      subject: "Networking follow-up",
      date: "Tue, Jul 21, 2026",
      threadId: "19f861516c02c0cb",
      body: `<p>Hello, we&#39;ve included the full note.</p><p>${longBody}</p>`,
      snippet: "Hello, this preview ends halfway through and",
    });

    expect(description).toContain("Source: Email");
    expect(description).toContain("From: susanna@innerpath.world");
    expect(description).toContain("Subject: Networking follow-up");
    expect(description).toContain("Thread: 19f861516c02c0cb");
    expect(description).toContain("Hello, we've included the full note.");
    expect(description).toContain("TAIL_MARKER");
    expect(description).not.toContain("this preview ends halfway");
  });

  it("decodes the snippet only when a full body is unavailable", () => {
    const description = buildEmailTaskDescription({
      from: "sender@example.com",
      subject: "Fallback",
      threadId: "thread-1",
      body: "",
      snippet: "It&#39;s still readable &amp; attributed.",
    });

    expect(description).toContain("It's still readable & attributed.");
  });

  it("keeps complete participants, original conversation, and file names", () => {
    const description = buildEmailTaskDescription({
      from: "Dana Whitfield <dana@example.test>",
      to: "Arturo <arturo@example.test>",
      cc: "Sam <sam@example.test>",
      subject: "Original invitation",
      threadId: "thread/invitation",
      body: "<p>Please review the attached agenda.</p>",
      attachments: [
        { filename: "Event agenda.pdf", disposition: "attachment" },
        { filename: "Invitation.ics" },
        { filename: "signature.png", disposition: "inline" },
      ],
    });
    expect(description).toContain("From: Dana Whitfield <dana@example.test>");
    expect(description).toContain("To: Arturo <arturo@example.test>");
    expect(description).toContain("Cc: Sam <sam@example.test>");
    expect(description).toContain("https://mail.google.com/mail/#all/thread%2Finvitation");
    expect(description).toContain("Attachments:\n- Event agenda.pdf\n- Invitation.ics");
    expect(description).not.toContain("signature.png");
  });
});
