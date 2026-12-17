/** @vitest-environment jsdom */

/**
 * Regression guard for the "pasted email makes the dialog unreachable" bug.
 *
 * Pasting a long email into the AI draft prompt grew the Textarea to ~4800px
 * (`field-sizing: content` with no max-height). The Dialog popup is
 * position:fixed and vertically centered, so it spilled ~2100px off both the
 * top and bottom of the viewport. A fixed element adds no document scroll
 * height, and Base UI locks body scroll while a dialog is open, so nothing on
 * the page could scroll: Generate/Cancel and the close button were all
 * unreachable.
 *
 * jsdom has no layout engine, so heights can't be measured here. What these
 * tests lock in is the class contract: the shared primitives must bound their
 * own height and scroll their own overflow, so no caller can accidentally
 * build an unreachable dialog again.
 */

import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";

afterEach(cleanup);

describe("Textarea growth is bounded", () => {
  it("caps its own height and scrolls internally instead of growing forever", () => {
    render(<Textarea data-testid="ta" defaultValue={"line\n".repeat(400)} />);
    const cls = screen.getByTestId("ta").className;

    expect(cls).toMatch(/(^|\s)max-h-\[/);
    expect(cls).toMatch(/(^|\s)overflow-y-auto(\s|$)/);
  });

  it("still lets a caller override the cap", () => {
    render(<Textarea data-testid="ta" className="max-h-[20vh]" />);
    const cls = screen.getByTestId("ta").className;

    expect(cls).toContain("max-h-[20vh]");
    expect(cls).not.toMatch(/max-h-\[50vh\]/);
  });
});

describe("DialogContent stays inside the viewport", () => {
  it("bounds its height and scrolls its own overflow", () => {
    render(
      <Dialog open>
        <DialogContent data-testid="popup">
          <DialogTitle>Prompt reply draft</DialogTitle>
          <p>{"very long body ".repeat(500)}</p>
        </DialogContent>
      </Dialog>,
    );
    const cls = screen.getByTestId("popup").className;

    expect(cls).toMatch(/(^|\s)max-h-\[/);
    expect(cls).toMatch(/(^|\s)overflow-y-auto(\s|$)/);
  });

  it("lets a caller override the height bound", () => {
    render(
      <Dialog open>
        <DialogContent data-testid="popup" className="max-h-[90vh] overflow-hidden">
          <DialogTitle>Custom</DialogTitle>
        </DialogContent>
      </Dialog>,
    );
    const cls = screen.getByTestId("popup").className;

    expect(cls).toContain("max-h-[90vh]");
    expect(cls).toContain("overflow-hidden");
    expect(cls).not.toMatch(/overflow-y-auto/);
  });
});
