/** @vitest-environment jsdom */
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";

afterEach(cleanup);

/** The dim backdrop DialogContent draws behind its box. */
const backdrop = () => document.querySelector<HTMLElement>('[data-slot="dialog-overlay"]');

describe("DialogContent's backdrop", () => {
  // A box that takes over from another box, whose dim is already up, can ask for a backdrop that doesn't fade in again.
  it("takes the classes a caller gives it, beside its own", () => {
    render(
      <Dialog open>
        <DialogContent overlayClassName="data-open:animate-none">
          <DialogTitle>Edit task</DialogTitle>
        </DialogContent>
      </Dialog>,
    );
    const classes = backdrop()?.className.split(/\s+/) ?? [];
    expect(classes).toContain("data-open:animate-none");
    // Its own classes stay beside it, such as the fade on the way out.
    expect(classes).toEqual(expect.arrayContaining(["data-closed:animate-out", "data-closed:fade-out-0"]));
    // The class is the backdrop's, not the box's.
    expect(document.querySelector('[data-slot="dialog-content"]')?.className).not.toContain("animate-none");
  });

  it("fades in as before when no class is given", () => {
    render(
      <Dialog open>
        <DialogContent>
          <DialogTitle>Edit task</DialogTitle>
        </DialogContent>
      </Dialog>,
    );
    const classes = backdrop()?.className.split(/\s+/) ?? [];
    expect(classes).toEqual(expect.arrayContaining(["data-open:animate-in", "data-open:fade-in-0"]));
    expect(classes.some((name) => name.includes("animate-none"))).toBe(false);
  });
});
