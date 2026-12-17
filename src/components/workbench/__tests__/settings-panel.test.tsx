/** @vitest-environment jsdom */
import { Activity } from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
vi.mock("next-auth/react", () => ({ useSession: () => ({ data: { user: { name: "Preview User", email: "preview@example.test" } } }) }));
vi.mock("@/lib/use-motion-profile", () => ({ useMotionProfile: () => ({ reduced: true }) }));
import { SettingsPanel } from "../settings-panel";
import { MeetingTypesEditor } from "../meeting-types-editor";

const profile = { id: "intro", name: "Intro call", enabled: true, isDefault: true, durationMinutes: 30, meetingMode: "zoom", bookingLink: "https://example.test/book", keywords: [] };
function stubFetch() {
  const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === "PUT") return Response.json({ error: "Save unavailable" }, { status: 503 });
    if (url === "/api/meeting-types") return Response.json([profile]);
    if (url === "/api/settings") return Response.json({ calendar: [{ key: "default_booking_link", value: "https://example.test/book" }] });
    if (url.includes("calendar")) return Response.json([]);
    return Response.json({ configured: false });
  });
  vi.stubGlobal("fetch", fetcher);
  return fetcher;
}
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("Settings workspaces", () => {
  it("validates a booking link locally and keeps edits when saving fails", async () => {
    const fetcher = stubFetch();
    render(<SettingsPanel />);
    await screen.findByRole("button", { name: "Edit display name" });
    fireEvent.click(screen.getByRole("button", { name: "Scheduling" }));
    fireEvent.click(screen.getByRole("button", { name: "Edit booking link" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Booking URL" }), { target: { value: "invalid" } });
    fireEvent.click(screen.getByRole("button", { name: "Save booking link" }));
    expect(screen.getByRole("alert").textContent).toContain("complete http");
    expect(fetcher.mock.calls.filter(([, init]) => init?.method === "PUT")).toHaveLength(0);
    fireEvent.change(screen.getByRole("textbox", { name: "Booking URL" }), { target: { value: "https://example.test/new-link" } });
    fireEvent.click(screen.getByRole("button", { name: "Save booking link" }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("Save unavailable"));
    expect((screen.getByRole("textbox", { name: "Booking URL" }) as HTMLInputElement).value).toBe("https://example.test/new-link");
    expect(JSON.parse(String(fetcher.mock.calls.find(([, init]) => init?.method === "PUT")?.[1]?.body))).toEqual({ updates: [{ key: "default_booking_link", value: "https://example.test/new-link" }] });
  });

  it("preserves a writing voice draft between sections", async () => {
    stubFetch();
    render(<SettingsPanel />);
    await screen.findByRole("button", { name: "Edit display name" });
    fireEvent.click(screen.getByRole("button", { name: "Email" }));
    fireEvent.click(screen.getByRole("button", { name: "Teach AI" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Writing voice examples" }), { target: { value: "A voice example I am still editing." } });
    fireEvent.click(screen.getByRole("button", { name: "Scheduling" }));
    expect(screen.queryByRole("textbox", { name: "Writing voice examples" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Email" }));
    expect((screen.getByRole("textbox", { name: "Writing voice examples" }) as HTMLTextAreaElement).value).toBe("A voice example I am still editing.");
  });

  it("keeps a meeting type editor open if Settings cannot refresh on return", async () => {
    const fetcher = stubFetch();
    const { rerender } = render(<Activity mode="visible"><SettingsPanel /></Activity>);
    await screen.findByRole("button", { name: "Edit display name" });
    fireEvent.click(screen.getByRole("button", { name: "Scheduling" }));
    fireEvent.click(await screen.findByRole("button", { name: "Edit meeting types" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Name" }), { target: { value: "Still editing" } });
    const original = fetcher.getMockImplementation()!;
    fetcher.mockImplementation((url, init) => url === "/api/settings" ? Promise.resolve(Response.json({ error: "Refresh unavailable" }, { status: 503 })) : original(url, init));
    rerender(<Activity mode="hidden"><SettingsPanel /></Activity>);
    rerender(<Activity mode="visible"><SettingsPanel /></Activity>);
    await screen.findByText("Refresh unavailable");
    await waitFor(() => expect((screen.getByRole("textbox", { name: "Name" }) as HTMLInputElement).value).toBe("Still editing"));
  });

  it("does not overwrite a meeting type draft when the workspace becomes visible again", async () => {
    stubFetch();
    const { rerender } = render(<Activity mode="visible"><MeetingTypesEditor /></Activity>);
    fireEvent.click(await screen.findByRole("button", { name: "Edit meeting types" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Name" }), { target: { value: "Unsaved meeting name" } });
    rerender(<Activity mode="hidden"><MeetingTypesEditor /></Activity>);
    rerender(<Activity mode="visible"><MeetingTypesEditor /></Activity>);
    await waitFor(() => expect((screen.getByRole("textbox", { name: "Name" }) as HTMLInputElement).value).toBe("Unsaved meeting name"));
  });

  describe("new AI writer rows", () => {
    function stubSavingFetch(putStatus = 200) {
      const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
        if (init?.method === "PUT") return putStatus === 200 ? Response.json({ ok: true }) : Response.json({ error: "Save unavailable" }, { status: putStatus });
        if (url === "/api/settings") return Response.json({ email: [] });
        if (url === "/api/meeting-types") return Response.json([profile]);
        if (url.includes("calendar")) return Response.json([]);
        return Response.json({ configured: false });
      });
      vi.stubGlobal("fetch", fetcher);
      return fetcher;
    }
    const puts = (fetcher: ReturnType<typeof vi.fn>) =>
      fetcher.mock.calls.filter(([, init]) => init?.method === "PUT").map(([, init]) => JSON.parse(String(init.body)));
    async function openEmail() {
      render(<SettingsPanel />);
      await screen.findByRole("button", { name: "Edit display name" });
      fireEvent.click(screen.getByRole("button", { name: "Email" }));
    }

    it("saves About you text and links in one update", async () => {
      const fetcher = stubSavingFetch();
      await openEmail();
      expect(screen.getByText("Not set. Drafts leave a bracket where only you can answer.")).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Add" }));
      fireEvent.change(screen.getByRole("textbox", { name: "About you" }), { target: { value: "Amaru prepares job seekers for interviews." } });
      expect(screen.getByText("6 of 1,500 words")).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Add a link" }));
      fireEvent.change(screen.getByRole("textbox", { name: "Link label 1" }), { target: { value: "Post a Job" } });
      fireEvent.change(screen.getByRole("textbox", { name: "Link address 1" }), { target: { value: "https://goamaru.com/post-a-job" } });
      fireEvent.click(screen.getByRole("button", { name: "Save About you" }));
      expect(await screen.findByText("Saved")).toBeTruthy();
      expect(puts(fetcher)).toEqual([{ updates: [
        { key: "about_you_text", value: "Amaru prepares job seekers for interviews." },
        { key: "about_you_links", value: JSON.stringify([{ label: "Post a Job", url: "https://goamaru.com/post-a-job" }]) },
      ] }]);
      expect(screen.getByText("6 words · 1 link saved")).toBeTruthy();
      expect(screen.getByRole("button", { name: "Edit" })).toBeTruthy();
    });

    it("refuses About you over 1,500 words without saving", async () => {
      const fetcher = stubSavingFetch();
      await openEmail();
      fireEvent.click(screen.getByRole("button", { name: "Add" }));
      fireEvent.change(screen.getByRole("textbox", { name: "About you" }), { target: { value: Array(1501).fill("word").join(" ") } });
      fireEvent.click(screen.getByRole("button", { name: "Save About you" }));
      expect(screen.getByRole("alert").textContent).toBe("Keep About you to 1,500 words or fewer.");
      expect(puts(fetcher)).toHaveLength(0);
    });

    it("keeps the editor open with the error when saving About you fails", async () => {
      stubSavingFetch(503);
      await openEmail();
      fireEvent.click(screen.getByRole("button", { name: "Add" }));
      fireEvent.change(screen.getByRole("textbox", { name: "About you" }), { target: { value: "Kept text." } });
      fireEvent.click(screen.getByRole("button", { name: "Save About you" }));
      await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("Save unavailable"));
      expect((screen.getByRole("textbox", { name: "About you" }) as HTMLTextAreaElement).value).toBe("Kept text.");
    });

    it("turns the new AI writer on with its switch", async () => {
      const fetcher = stubSavingFetch();
      await openEmail();
      const toggle = screen.getByRole("switch", { name: "New AI writer for replies" });
      expect(toggle.getAttribute("aria-checked")).toBe("false");
      fireEvent.click(toggle);
      await waitFor(() => expect(puts(fetcher)).toEqual([{ updates: [{ key: "draft_writer_enabled", value: "true" }] }]));
      expect(screen.getByRole("switch", { name: "New AI writer for replies" }).getAttribute("aria-checked")).toBe("true");
    });

    it("saves the writer's thinking level", async () => {
      const fetcher = stubSavingFetch();
      await openEmail();
      const select = screen.getByRole("combobox", { name: "Writer thinking" }) as HTMLSelectElement;
      expect(select.value).toBe("low");
      fireEvent.change(select, { target: { value: "medium" } });
      await waitFor(() => expect(puts(fetcher)).toEqual([{ updates: [{ key: "draft_writer_effort", value: "medium" }] }]));
      expect((screen.getByRole("combobox", { name: "Writer thinking" }) as HTMLSelectElement).value).toBe("medium");
    });

    it("puts the thinking level back and shows the error when saving fails", async () => {
      stubSavingFetch(503);
      await openEmail();
      fireEvent.change(screen.getByRole("combobox", { name: "Writer thinking" }), { target: { value: "medium" } });
      await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("Save unavailable"));
      expect((screen.getByRole("combobox", { name: "Writer thinking" }) as HTMLSelectElement).value).toBe("low");
    });

    it("links to the comparison page", async () => {
      stubSavingFetch();
      await openEmail();
      expect(screen.getByRole("link", { name: "Compare drafts" }).getAttribute("href")).toBe("/draft-compare");
    });
  });
});
