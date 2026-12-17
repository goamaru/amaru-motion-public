/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
vi.mock("@/lib/use-motion-profile", () => ({ useMotionProfile: () => ({ reduced: false }) }));
import { ViewTransition } from "../view-transition";
afterEach(cleanup);
it("makes an outgoing workspace inert while the incoming workspace becomes interactive", () => {
  const { rerender } = render(<ViewTransition k="holds"><button>Old workspace</button></ViewTransition>);
  rerender(<ViewTransition k="command"><button>New workspace</button></ViewTransition>);
  const exiting = screen.getByText("Old workspace").parentElement!;
  expect(exiting.hasAttribute("inert")).toBe(true);
  expect(exiting.style.pointerEvents).toBe("none");
  expect(screen.queryByRole("button", { name: "Old workspace" })).toBeNull();
  const incoming = screen.getByRole("button", { name: "New workspace" }).parentElement!;
  expect(incoming.hasAttribute("inert")).toBe(false);
  expect(incoming.style.pointerEvents).toBe("auto");
});
