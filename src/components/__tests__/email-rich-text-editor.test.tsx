/** @vitest-environment jsdom */

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { removeEmailHoldOffer } from "@/lib/email-draft-sections";
import { EmailRichTextEditor } from "../email-rich-text-editor";

afterEach(cleanup);

function placeCaretAtEnd(editor: HTMLElement): void {
  editor.focus();
  const range = document.createRange();
  range.selectNodeContents(editor);
  range.collapse(false);

  const selection = window.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
}

describe("EmailRichTextEditor paste formatting", () => {
  it("keeps the template's paragraphs, numbered list, and bold text from rich clipboard HTML", () => {
    const onChange = vi.fn();
    const { container } = render(
      <EmailRichTextEditor value="" onChange={onChange} showToolbar={false} />
    );
    const editor = container.querySelector<HTMLElement>('[contenteditable="true"]');
    if (!editor) throw new Error("Rich text editor did not render");
    placeCaretAtEnd(editor);

    const templateHtml = `
      <div style="font-family: Georgia; color: blue">
        <p>Hi [First Name],</p>
        <p>Thank you again for joining the Amaru Veteran Advisory Committee.</p>
        <ol>
          <li><span style="font-weight: 700">Confidentiality agreement</span> — a short one-pager.</li>
          <li><b>June 18 meeting summary</b> — a recap of what we covered.</li>
          <li><span style="font-weight: bold">LinkedIn announcement kit</span> (optional).</li>
        </ol>
        <p>Our next session is <span style="font-weight: 600">Thursday, September 17 at 7:00 PM ET</span>.</p>
        <script>window.alert("not allowed")</script>
      </div>
    `;

    fireEvent.paste(editor, {
      clipboardData: {
        getData: (type: string) =>
          type === "text/html"
            ? templateHtml
            : "Hi [First Name],\nThank you again\nConfidentiality agreement",
      },
    });

    expect(editor.querySelectorAll("ol")).toHaveLength(1);
    expect(editor.querySelectorAll("li")).toHaveLength(3);
    expect(editor.querySelectorAll("strong, b")).toHaveLength(4);
    expect(editor.querySelector("p")?.textContent).toBe("Hi [First Name],");
    expect(editor.innerHTML).not.toContain("font-family");
    expect(editor.innerHTML).not.toContain("<script");
    expect(onChange).toHaveBeenCalledTimes(1);

    const emittedHtml = onChange.mock.calls[0][0] as string;
    expect(emittedHtml).toContain("<ol>");
    expect(emittedHtml).toContain("<strong>Confidentiality agreement</strong>");
    expect(emittedHtml).toContain("<b>June 18 meeting summary</b>");
  });

  it("still converts a plain-text-only paste into email paragraphs", () => {
    const onChange = vi.fn();
    const { container } = render(
      <EmailRichTextEditor value="" onChange={onChange} showToolbar={false} />
    );
    const editor = container.querySelector<HTMLElement>('[contenteditable="true"]');
    if (!editor) throw new Error("Rich text editor did not render");
    placeCaretAtEnd(editor);

    fireEvent.paste(editor, {
      clipboardData: {
        getData: (type: string) => (type === "text/plain" ? "First\n\nSecond" : ""),
      },
    });

    expect(onChange).toHaveBeenCalledWith("<p>First</p><p>Second</p>");
  });

  it("flushes the current body and moves Tab to the primary send action", () => {
    const onChange = vi.fn();
    const onTabForward = vi.fn();
    const { container } = render(
      <EmailRichTextEditor
        value=""
        onChange={onChange}
        onTabForward={onTabForward}
        showToolbar={false}
      />
    );
    const editor = container.querySelector<HTMLElement>('[contenteditable="true"]');
    if (!editor) throw new Error("Rich text editor did not render");
    editor.innerHTML = "<p>Ready to send</p>";

    fireEvent.input(editor);
    fireEvent.keyDown(editor, { key: "Tab" });

    expect(onChange).toHaveBeenCalledWith("<p>Ready to send</p>");
    expect(onTabForward).toHaveBeenCalledTimes(1);
  });
});


it("keeps meeting offers separate from the closing text through editing and undo", () => {
  const onChange = vi.fn();
  const { container } = render(<EmailRichTextEditor
    value={'<p>My introduction.</p><div data-motion-hold="h1"><p>Meeting options.</p></div><p>My closing.</p>'}
    onChange={onChange} showToolbar={false} />);
  const editor = container.querySelector<HTMLElement>('[contenteditable="true"]')!;
  expect(editor.querySelector('[data-motion-hold]')?.textContent).toBe("Meeting options.");
  editor.insertAdjacentHTML("beforeend", "<div>One more detail.</div>");
  fireEvent.input(editor);
  fireEvent.blur(editor);
  const html = onChange.mock.calls.at(-1)?.[0] as string;
  const withoutOffer = removeEmailHoldOffer(html, "h1");
  expect(withoutOffer).toContain("My introduction.");
  expect(withoutOffer).toContain("My closing.");
  expect(withoutOffer).toContain("One more detail.");
  expect(withoutOffer).not.toContain("Meeting options.");
});
