import { describe, it, expect } from "vitest";
import { sampleInput } from "../test-drive";
import type { SourceMessage } from "../sync/contracts";
const message = (from: string): SourceMessage => ({
  id: "m1",
  threadId: "m1",
  version: "1",
  labels: ["INBOX"],
  sentAt: "2026-10-13T14:00:00.000Z",
  text: "Can we move to Friday?",
  headers: {
    from,
    to: "Arturo <arturo@goamaru.com>",
    cc: "",
    subject: "New text message from (617) 555-0142",
  },
});
describe("CRM test drive sampling", () => {
  it("never samples a forwarded Google Voice text", () => {
    expect(
      sampleInput(
        [message("Dana Reyes <dana@example.org>")],
        ["arturo@goamaru.com"],
        [],
      )?.sample.channel,
    ).toBe("email");
    expect(
      sampleInput(
        [message("(617) 555-0142 <16175550142.abc123@txt.voice.google.com>")],
        ["arturo@goamaru.com"],
        [],
      ),
    ).toBeNull();
  });
  it("never samples an Amaru Toolkit thread, the person's reply included", () => {
    const drip: SourceMessage = {
      ...message('"Amaru" <arturo@goamaru.com>'),
      labels: ["SENT"],
      headers: {
        from: '"Amaru" <arturo@goamaru.com>',
        to: "Sam <sam@example.org>",
        cc: "",
        subject: "The hardest part is where the magic happens.",
      },
    };
    const reply: SourceMessage = {
      ...message("Sam <sam@example.org>"),
      id: "m2",
      headers: {
        ...message("Sam <sam@example.org>").headers,
        subject: "Re: The hardest part is where the magic happens.",
      },
    };
    expect(sampleInput([drip, reply], ["arturo@goamaru.com"], [])).toBeNull();
  });
});
