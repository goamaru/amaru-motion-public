/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
vi.mock("@/lib/use-motion-profile", () => ({ useMotionProfile: () => ({ reduced: true }) }));
import { OnboardingPanel } from "../onboarding-panel";
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("Onboarding preview and delivery", () => {
  it("previews without saving, then keeps a failed client save visible in send review", async () => {
    Object.defineProperty(HTMLElement.prototype, "scrollTo", { configurable: true, value: vi.fn() });
    const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === "POST") return Response.json({ error: "Client could not be saved" }, { status: 503 });
      if (url === "/api/settings") return Response.json({ calendar: [{ key: "default_booking_link", value: "https://example.test/book" }] });
      return Response.json([]);
    });
    vi.stubGlobal("fetch", fetcher);
    render(<OnboardingPanel />);
    for (const [name, value] of [["Full name", "Maya Chen"], ["Email address", "maya@example.test"], ["Scope of work", "Six coaching sessions"], ["Fee", "$2,400"], ["Invoice link", "https://example.test/invoice"], ["Calendar link", "https://example.test/book"]]) {
      fireEvent.change(screen.getByRole("textbox", { name }), { target: { value } });
    }
    fireEvent.click(screen.getByRole("button", { name: "Preview agreement & email" }));
    expect(screen.getByRole("heading", { name: "Review your engagement" })).toBeTruthy();
    expect(fetcher.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "Review & send" }));
    const review = await screen.findByRole("dialog");
    fireEvent.click(within(review).getByRole("button", { name: "Send onboarding email" }));
    expect(await within(review).findByText("Client could not be saved")).toBeTruthy();
    expect(fetcher.mock.calls.filter(([, init]) => init?.method === "POST").map(([url]) => url)).toEqual(["/api/clients"]);
  });
});
