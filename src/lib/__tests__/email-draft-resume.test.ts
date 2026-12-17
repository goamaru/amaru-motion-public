/** @vitest-environment jsdom */
import { describe, expect, it } from "vitest";
import type { FullMessage } from "@/lib/google-gmail";
import { buildReplyComposerBody } from "@/lib/email-reply";
import { replyCardDraftSplit, type EditableGmailDraft } from "@/lib/email-draft-resume";

/* The Email screen's rules for putting a draft saved in a conversation back
   into a reply box, shared with the CRM's Today cards. */

const dana = '"Dana Reyes" <dana@brightlab.org>';
const me = "Arturo Natella <arturo@goamaru.com>";
const asked = "<p>Could you send pricing for 40 seats? Our board meets on the 22nd.</p>";
/** Gmail's own quote of Dana's message, as it saves it under a reply. */
const danaQuote =
  '<div class="gmail_quote"><div class="gmail_attr">On Sun, Dana wrote:</div>' +
  `<blockquote class="gmail_quote">${asked}</blockquote></div>`;
const options = { myEmail: "arturo@goamaru.com", signature: "Arturo Natella\nAmaru" };

function message(patch: Partial<FullMessage> & Pick<FullMessage, "id">): FullMessage {
  return {
    threadId: "thread-1",
    from: dana,
    to: me,
    subject: "Pricing for the toolkit pilot",
    snippet: "",
    date: "Sun, 12 Oct 2026 16:12:00 -0400",
    isRead: true,
    labels: ["INBOX"],
    body: "",
    attachments: [],
    messageId: `<${patch.id}@mail.test>`,
    ...patch,
  };
}

const thread = [
  message({
    id: "m1",
    body: "<p>Thanks, reviewing with Sam.</p>",
    date: "Wed, 01 Oct 2026 10:00:00 -0400",
  }),
  message({ id: "m2", body: asked }),
  message({
    id: "m3",
    draftId: "d-1",
    from: me,
    to: dana,
    labels: ["DRAFT"],
    body: `<p>Draft words</p>${danaQuote}`,
  }),
];
const target = thread[1];

function draft(patch: Partial<EditableGmailDraft> = {}): EditableGmailDraft {
  return {
    draftId: "d-1",
    messageId: "msg-d-1",
    mode: "reply",
    to: dana,
    cc: "",
    bcc: "",
    subject: "Re: Pricing for the toolkit pilot",
    body: `<p>Draft words</p>${danaQuote}`,
    threadId: "thread-1",
    inReplyTo: "<m2@mail.test>",
    references: "<m2@mail.test>",
    attachments: [],
    ...patch,
  };
}

describe("a draft saved in a conversation, back in the reply box", () => {
  it("splits a plain reply draft at its quote", () => {
    expect(replyCardDraftSplit(draft(), target, thread, options)).toEqual({
      writing: "<p>Draft words</p>",
      tail: danaQuote,
    });
  });

  it("refuses a draft with copies or files", () => {
    expect(replyCardDraftSplit(draft({ cc: "sam@brightlab.org" }), target, thread, options)).toBeNull();
    expect(replyCardDraftSplit(draft({ bcc: "sam@brightlab.org" }), target, thread, options)).toBeNull();
    const file = { attachmentId: "a-1", filename: "pricing.pdf", mimeType: "application/pdf", size: 1200 };
    expect(replyCardDraftSplit(draft({ attachments: [file] }), target, thread, options)).toBeNull();
  });

  it("knows the box's own signature and quote by the signature it is given", () => {
    const own = draft({ body: `<p>Draft words</p>${buildReplyComposerBody(target, options.signature)}` });
    expect(replyCardDraftSplit(own, target, thread, options)?.writing).toBe("<p>Draft words</p>");
    // Under another signature that footer is writing the box would hide.
    expect(replyCardDraftSplit(own, target, thread, { ...options, signature: "Someone else" })).toBeNull();
  });

  it("answers the people the user wrote to, by the address it is given", () => {
    const followUp = message({ id: "m4", from: me, to: dana, labels: ["SENT"], body: "<p>Any news?</p>" });
    const withFollowUp = [...thread.slice(0, 2), followUp];
    const quoted = draft({
      body:
        '<p>Draft words</p><div class="gmail_quote"><div class="gmail_attr">On Mon, Arturo wrote:</div>' +
        '<blockquote class="gmail_quote"><p>Any news?</p></blockquote></div>',
    });
    expect(replyCardDraftSplit(quoted, followUp, withFollowUp, options)).not.toBeNull();
    // Without the user's address the follow-up answers the user, not Dana.
    expect(replyCardDraftSplit(quoted, followUp, withFollowUp, { ...options, myEmail: "" })).toBeNull();
  });
});
