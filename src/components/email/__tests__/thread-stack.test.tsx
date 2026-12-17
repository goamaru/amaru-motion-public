/** @vitest-environment jsdom */

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ThreadStack, type ThreadStackMessage } from "../thread-stack";

afterEach(cleanup);

/** The thread from the Gmail screenshot, oldest first. */
const THREAD: ThreadStackMessage[] = [
  {
    id: "m1",
    senderName: "Arturo Natella",
    senderEmail: "arturo@goamaru.com",
    fromHeader: "Arturo Natella <arturo@goamaru.com>",
    toHeader: "Ashley Lindell <ashley@boston.gov>",
    toLine: "to Ashley",
    time: "Thu, Jul 23, 8:35 AM",
    snippet: "Good morning all, are you able to login?",
    body: "<p>Good morning all, are you able to login?</p>",
    attachments: [],
  },
  {
    id: "m2",
    senderName: "Ashley Lindell",
    senderEmail: "ashley@boston.gov",
    fromHeader: "Ashley Lindell <ashley@boston.gov>",
    toHeader: "Arturo Natella <arturo@goamaru.com>",
    toLine: "to me",
    time: "Thu, Jul 23, 10:04 AM",
    snippet: "Were you able to speak with the Councilor?",
    body: "<p>Were you able to speak with the Councilor?</p>",
    attachments: [],
  },
  {
    id: "m3",
    senderName: "Ashley Lindell",
    senderEmail: "ashley@boston.gov",
    fromHeader: "Ashley Lindell <ashley@boston.gov>",
    toHeader:
      'Arturo Natella <arturo@goamaru.com>, "Chen, Jules" <jules_chen@hms.crestmoor.edu>',
    ccHeader: '"Tarrant, Meaghan" <meaghan_tarrant@hms.crestmoor.edu>',
    toLine: "to me",
    time: "Thu, Jul 23, 1:03 PM",
    snippet: "Great! Thank you for the update.",
    body: "<p>Great! Thank you for the update.</p>",
    attachments: [],
  },
];

/** The per-message toggle buttons, in rendered order. */
function rowButtons(): HTMLElement[] {
  return Array.from(
    document.querySelectorAll<HTMLElement>("button.thread-stack-trigger")
  );
}

function renderedTimes(): string[] {
  return rowButtons().map((button) => button.textContent ?? "");
}

/** Rendered order, identified by timestamp — a row's other text changes when
 *  it opens (the snippet gives way to the "to" line), its position must not. */
function renderedOrder(): string[] {
  const times = THREAD.map((message) => message.time);
  return rowButtons().map(
    (button) => times.find((time) => button.textContent?.includes(time)) ?? "?"
  );
}

function expandedOf(time: string): string | null {
  const row = rowButtons().find((button) => button.textContent?.includes(time));
  if (!row) throw new Error(`No row for ${time}`);
  return row.getAttribute("aria-expanded");
}

function rowFor(time: string): HTMLElement {
  const row = rowButtons().find((button) => button.textContent?.includes(time));
  if (!row) throw new Error(`No row for ${time}`);
  return row;
}

describe("ThreadStack", () => {
  it("reveals selectable From, To, and Cc fields and copies all participants", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    render(<ThreadStack messages={THREAD} />);

    fireEvent.click(screen.getByRole("button", { name: "Show recipient details" }));

    expect(screen.getByText("from:")).toBeTruthy();
    expect(screen.getByText("to:")).toBeTruthy();
    expect(screen.getByText("cc:")).toBeTruthy();
    expect(screen.getByText("to:").nextElementSibling?.textContent).toBe(THREAD[2].toHeader);
    expect(screen.getByText("cc:").nextElementSibling?.textContent).toBe(THREAD[2].ccHeader);

    fireEvent.click(
      screen.getByRole("button", { name: "Copy all 4 participant emails" })
    );

    expect(writeText).toHaveBeenCalledWith(
      "ashley@boston.gov, arturo@goamaru.com, jules_chen@hms.crestmoor.edu, meaghan_tarrant@hms.crestmoor.edu"
    );
    expect(await screen.findByText("4 addresses copied")).toBeTruthy();
  });

  it("stacks every message oldest first, newest last", () => {
    render(<ThreadStack messages={THREAD} />);

    const order = renderedTimes();
    expect(order[0]).toContain("8:35 AM");
    expect(order[1]).toContain("10:04 AM");
    expect(order[2]).toContain("1:03 PM");
  });

  it("opens the newest message and leaves the older ones collapsed", () => {
    render(<ThreadStack messages={THREAD} />);

    expect(expandedOf("1:03 PM")).toBe("true");
    expect(expandedOf("8:35 AM")).toBe("false");
    expect(expandedOf("10:04 AM")).toBe("false");
  });

  it("opens an explicitly linked original message instead of the newest reply", () => {
    render(<ThreadStack messages={THREAD} initialExpandedMessageId="m1" />);
    expect(expandedOf("8:35 AM")).toBe("true");
    expect(expandedOf("10:04 AM")).toBe("false");
    expect(expandedOf("1:03 PM")).toBe("false");
    expect(screen.getByText("Good morning all, are you able to login?")).toBeTruthy();
  });

  it("keeps a linked original visible even inside a long conversation's folded middle", () => {
    const long = Array.from({ length: 12 }, (_, index) => ({ ...THREAD[0], id: `m${index}`, time: `Message ${index}` }));
    render(<ThreadStack messages={long} initialExpandedMessageId="m3" />);
    expect(expandedOf("Message 3")).toBe("true");
    expect(expandedOf("Message 11")).toBe("false");
  });

  it("shows the newest message's body without a click", () => {
    render(<ThreadStack messages={THREAD} />);

    expect(screen.getByText("Great! Thank you for the update.")).toBeTruthy();
  });

  it("shows an attachment badge while its message is still collapsed", () => {
    const withAttachment: ThreadStackMessage[] = [
      {
        ...THREAD[0],
        attachments: [
          {
            attachmentId: "resume-pdf",
            filename: "resume.pdf",
            mimeType: "application/pdf",
            size: 42_000,
          },
        ],
      },
      THREAD[1],
    ];

    render(<ThreadStack messages={withAttachment} />);

    expect(expandedOf("8:35 AM")).toBe("false");
    expect(
      screen.getByLabelText("1 attachment", { selector: ".thread-stack-attachment" })
    ).toBeTruthy();
  });

  it("does not label inline message images as file attachments", () => {
    /* A signature logo is inline because the body draws it, which is exactly
       what the `cid:` reference here expresses. */
    const withInlineImage: ThreadStackMessage = {
      ...THREAD[2],
      body: '<p>Great! Thank you for the update.</p><img src="cid:signature-logo" alt="">',
      attachments: [
        {
          attachmentId: "signature-logo",
          filename: "logo.png",
          mimeType: "image/png",
          size: 1_200,
          contentId: "signature-logo",
          disposition: "inline",
        },
      ],
    };

    render(<ThreadStack messages={[withInlineImage]} />);

    expect(screen.queryByLabelText("1 attachment")).toBeNull();
  });

  it("counts a downloadable file that Gmail also gave a Content-ID", () => {
    /* The CliftonStrengths PDF that production hid: Gmail sent it as
       `Content-Disposition: attachment` and still assigned a Content-ID. */
    const withCarinPdf: ThreadStackMessage = {
      ...THREAD[2],
      attachments: [
        {
          attachmentId: "carin-pdf-attachment",
          filename: "Knowles-Carin-Isabel-SF_TOP_5.pdf",
          mimeType: "application/pdf",
          size: 249_271,
          contentId: "f_abc123xyz",
          disposition: "attachment",
        },
      ],
    };

    render(<ThreadStack messages={[withCarinPdf]} />);

    expect(
      screen.getByLabelText("1 attachment", { selector: ".thread-stack-attachment" })
    ).toBeTruthy();
  });

  it("preserves an ordered list from the received Gmail HTML", () => {
    const messageWithList: ThreadStackMessage = {
      ...THREAD[2],
      body: `
        <p>A few quick things attached:</p>
        <ol>
          <li><strong>Confidentiality agreement</strong></li>
          <li><strong>June 18 meeting summary</strong></li>
          <li><strong>LinkedIn announcement kit</strong></li>
        </ol>
      `,
    };

    const { container } = render(<ThreadStack messages={[messageWithList]} />);

    expect(container.querySelectorAll(".read-html ol")).toHaveLength(1);
    expect(container.querySelectorAll(".read-html ol > li")).toHaveLength(3);
    expect(container.querySelectorAll(".read-html strong")).toHaveLength(3);
  });

  /* The reported bug: clicking a message used to swap what the pane showed and
     reshuffle the list, so the conversation appeared to reorder itself. */
  it("does not reorder the thread when a message is opened", () => {
    render(<ThreadStack messages={THREAD} />);
    const before = renderedOrder();

    fireEvent.click(rowFor("8:35 AM"));
    expect(renderedOrder()).toEqual(before);

    fireEvent.click(rowFor("1:03 PM"));
    expect(renderedOrder()).toEqual(before);

    fireEvent.click(rowFor("10:04 AM"));
    expect(renderedOrder()).toEqual(before);
  });

  it("opens the clicked message in place", () => {
    render(<ThreadStack messages={THREAD} />);

    fireEvent.click(rowFor("8:35 AM"));

    expect(expandedOf("8:35 AM")).toBe("true");
    expect(
      screen.getByText("Good morning all, are you able to login?", {
        selector: ".read-html p",
      })
    ).toBeTruthy();
  });

  it("reports the message the reader opens for contextual actions", () => {
    const onMessageToggled = vi.fn();
    render(<ThreadStack messages={THREAD} onMessageToggled={onMessageToggled} />);

    fireEvent.click(rowFor("8:35 AM"));
    expect(onMessageToggled).toHaveBeenLastCalledWith("m1", true);

    fireEvent.click(rowFor("8:35 AM"));
    expect(onMessageToggled).toHaveBeenLastCalledWith("m1", false);
  });

  it("leaves the other messages as they were", () => {
    render(<ThreadStack messages={THREAD} />);

    fireEvent.click(rowFor("8:35 AM"));

    expect(expandedOf("1:03 PM")).toBe("true");
    expect(expandedOf("10:04 AM")).toBe("false");
  });

  it("closes a message that is clicked again, without touching the rest", () => {
    render(<ThreadStack messages={THREAD} />);

    fireEvent.click(rowFor("1:03 PM"));

    expect(expandedOf("1:03 PM")).toBe("false");
    expect(renderedTimes()).toHaveLength(3);
  });

  it("folds a long thread behind an earlier-messages control", () => {
    const long: ThreadStackMessage[] = Array.from({ length: 10 }, (_, index) => ({
      ...THREAD[0],
      id: `long${index}`,
      time: `message ${index}`,
      snippet: `snippet ${index}`,
    }));

    render(<ThreadStack messages={long} />);
    const earlier = screen.getByRole("button", { name: /4 earlier messages/ });

    fireEvent.click(earlier);

    expect(renderedTimes()).toHaveLength(10);
  });

  /* A draft rendered like received mail gave no way back into it. */
  it("offers to edit an unsent draft, collapsed or open", () => {
    const onEditDraft = vi.fn();
    const draft: ThreadStackMessage = {
      ...THREAD[2],
      id: "draft",
      senderName: "Arturo Natella",
      isDraft: true,
      canEditDraft: true,
    };
    render(
      <ThreadStack messages={[draft, THREAD[0], THREAD[1]]} onEditDraft={onEditDraft} />
    );

    fireEvent.click(screen.getByRole("button", { name: "Edit draft" }));

    expect(onEditDraft).toHaveBeenCalledWith("draft");
    expect(screen.getAllByRole("button", { name: "Edit draft" })).toHaveLength(1);
  });

  it("does not offer to edit a draft Gmail gave no draft id for", () => {
    render(
      <ThreadStack
        messages={[THREAD[0], { ...THREAD[1], isDraft: true }]}
        onEditDraft={vi.fn()}
      />
    );

    expect(screen.queryByRole("button", { name: "Edit draft" })).toBeNull();
  });

  /* A reply just sent, or one that arrives while the thread is open, is read
     the way the newest message is on arrival: open. */
  it("opens a message that joins the conversation while it is open", () => {
    const { rerender } = render(<ThreadStack messages={THREAD} />);
    const reply: ThreadStackMessage = {
      ...THREAD[0],
      id: "m4",
      time: "Thu, Jul 23, 2:15 PM",
      snippet: "Yes, I spoke with her this morning.",
      body: "<p>Yes, I spoke with her this morning.</p>",
    };

    rerender(<ThreadStack messages={[...THREAD, reply]} />);

    expect(expandedOf("2:15 PM")).toBe("true");
    expect(screen.getByText("Yes, I spoke with her this morning.")).toBeTruthy();
    // What the reader had open stays open.
    expect(expandedOf("1:03 PM")).toBe("true");
    expect(expandedOf("8:35 AM")).toBe("false");
  });

  it("shows a reply still in Outbox with its countdown and its controls", () => {
    const waiting: ThreadStackMessage = {
      ...THREAD[0],
      id: "outbox:outbox-1",
      time: "",
      snippet: "Yes, I spoke with her this morning.",
      body: "<p>Yes, I spoke with her this morning.</p>",
      pending: { tone: "waiting", status: "Sending in 42s" },
    };

    render(
      <ThreadStack
        messages={[...THREAD, waiting]}
        renderPendingActions={() => <button type="button">Send now</button>}
      />
    );

    const row = document.querySelector(".thread-stack-message.is-pending");
    expect(row?.textContent).toContain("Sending in 42s");
    expect(row?.textContent).toContain("Yes, I spoke with her this morning.");
    expect(screen.getByRole("button", { name: "Send now" })).toBeTruthy();
  });
});
