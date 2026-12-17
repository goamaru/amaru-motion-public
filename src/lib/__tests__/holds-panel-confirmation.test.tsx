// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import type { Hold } from "@/lib/types";

vi.mock("motion/react", () => ({
  AnimatePresence: ({ children }: { children: ReactNode }) => children,
  motion: {
    div: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  },
}));
vi.mock("@/components/motion/stagger", () => ({
  Stagger: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  StaggerItem: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));
vi.mock("@/lib/use-motion-profile", () => ({
  useMotionProfile: () => ({ reduced: true }),
}));

import { HoldsPanel } from "@/components/workbench/holds-panel";

const proposedTimes = [
  {
    start: "2026-07-28T14:00:00.000Z",
    end: "2026-07-28T14:30:00.000Z",
    google_event_id: "event-1",
  },
  {
    start: "2026-07-29T15:00:00.000Z",
    end: "2026-07-29T15:30:00.000Z",
    google_event_id: "event-2",
  },
  {
    start: "2026-07-30T16:00:00.000Z",
    end: "2026-07-30T16:30:00.000Z",
    google_event_id: "event-3",
  },
];

const hold: Hold = {
  id: "hold-1",
  prospect_name: "Jane",
  prospect_email: "jane@example.com",
  proposed_times: proposedTimes,
  status: "pending",
  confirmed_time: null,
  google_event_ids: ["event-1", "event-2", "event-3"],
  outreach_channel: "email",
  message_draft: "Three proposed times",
  expires_at: "2026-07-28T14:00:00.000Z",
  created_at: "2026-07-27T12:00:00.000Z",
  updated_at: "2026-07-27T12:00:00.000Z",
};

function jsonResponse(payload: unknown, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

beforeEach(() => {
  vi.restoreAllMocks();
});

describe("HoldsPanel confirmation", () => {
  it("lets the user choose a proposed time before confirming the hold", async () => {
    const patchBodies: Array<Record<string, unknown>> = [];
    let holds: Hold[] = [hold];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const url =
          typeof input === "string"
            ? input
            : input instanceof URL
              ? input.toString()
              : input.url;

        if (url === "/api/settings") return jsonResponse({});
        if (url === "/api/holds" && !init?.method) return jsonResponse(holds);
        if (url === "/api/holds/hold-1" && init?.method === "PATCH") {
          patchBodies.push(JSON.parse(String(init.body)));
          holds = [];
          return jsonResponse({
            ...hold,
            status: "confirmed",
            confirmed_time: proposedTimes[1].start,
            proposed_times: [proposedTimes[1]],
            google_event_ids: ["event-2"],
          });
        }

        return jsonResponse({ error: `Unexpected request: ${url}` }, 500);
      })
    );

    render(<HoldsPanel />);

    const viewButton = await screen.findByRole("button", {
      name: "View held times for Jane",
    });
    fireEvent.click(viewButton);

    expect(
      screen.getByText(
        (_content, element) =>
          element?.tagName === "P" &&
          element.textContent?.includes("every other option is discarded") === true
      )
    ).toBeTruthy();
    expect(screen.getByText("Three proposed times")).toBeTruthy();
    const radios = screen.getAllByRole("radio");
    expect(radios).toHaveLength(3);
    expect((screen.getByRole("button", { name: "Confirm selected time" }) as HTMLButtonElement).disabled).toBe(true);
    expect(radios.every((radio) => !(radio as HTMLInputElement).checked)).toBe(true);
    fireEvent.click(radios[1]);
    fireEvent.click(
      screen.getByRole("button", {
        name: "Confirm selected time",
      })
    );

    await waitFor(() => expect(patchBodies).toHaveLength(1));
    expect(patchBodies[0]).toEqual({
      status: "confirmed",
      confirmed_time: proposedTimes[1].start,
    });
  });
});


afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const prepared = { slots: proposedTimes, emailDraft: "Three times for Jane", bookingLink: "https://example.test/book", durationMinutes: 30, timeZone: "America/New_York", meetingMode: "zoom", protectedMinutes: 30 };

const meetingProfile = { id: "coaching", name: "Coaching session", enabled: true, isDefault: true, durationMinutes: 60, meetingMode: "zoom", bookingLink: "https://example.test/coaching", keywords: [] };

async function prepareForm() {
  fireEvent.click(screen.getByRole("button", { name: "Schedule a meeting" }));
  fireEvent.click(await screen.findByRole("button", { name: /Coaching session/ }));
  fireEvent.click(screen.getByRole("button", { name: "Times only" }));
  fireEvent.change(screen.getByLabelText("Person’s name"), { target: { value: "Jane" } });
  await waitFor(() => expect(screen.getByRole("button", { name: "Find available times" })).toHaveProperty("disabled", false));
  fireEvent.click(screen.getByRole("button", { name: "Find available times" }));
}

it("reviews three options before reserving them and rechecks availability on create", async () => {
  const creates: unknown[] = [];
  const lookups: unknown[] = [];
  vi.stubGlobal("fetch", vi.fn(async (input: string, init?: RequestInit) => {
    if (input === "/api/meeting-types") return jsonResponse([meetingProfile]);
    if (input === "/api/holds/prepare") { lookups.push(JSON.parse(String(init?.body))); return jsonResponse(prepared); }
    if (input === "/api/holds" && init?.method === "POST") { creates.push(JSON.parse(String(init.body))); return jsonResponse({ id: "new-hold" }); }
    return jsonResponse(input === "/api/holds" ? [] : {});
  }));
  render(<HoldsPanel />);
  await prepareForm();
  await screen.findByText("Review your three options");
  expect(creates).toHaveLength(0);
  expect(lookups).toEqual([{ prospect_name: "Jane", duration_minutes: 60, meeting_mode: "zoom", booking_link: "https://example.test/coaching" }]);
  fireEvent.change(screen.getByLabelText("Email draft offering three meeting times"), { target: { value: "My edited offer" } });
  fireEvent.click(screen.getByRole("button", { name: "Create 3 calendar holds" }));
  await screen.findByText("Your times are reserved");
  expect(creates).toEqual([expect.objectContaining({ recheck_availability: true, prospect_name: "Jane", proposed_times: proposedTimes, message_draft: "My edited offer" })]);
});

it("ignores a late availability response after cancelling and reopening", async () => {
  let resolvePreparation!: (response: Response) => void;
  let signal: AbortSignal | null | undefined;
  vi.stubGlobal("fetch", vi.fn(async (input: string, init?: RequestInit) => {
    if (input === "/api/meeting-types") return jsonResponse([meetingProfile]);
    if (input === "/api/holds/prepare") { signal = init?.signal; return new Promise<Response>((resolve) => { resolvePreparation = resolve; }); }
    return jsonResponse(input === "/api/holds" ? [] : {});
  }));
  render(<HoldsPanel />);
  await prepareForm();
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  expect(signal?.aborted).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Schedule a meeting" }));
  await act(async () => { resolvePreparation(jsonResponse(prepared)); });
  expect(screen.getByText("What kind of meeting?")).toBeTruthy();
  fireEvent.click(await screen.findByRole("button", { name: /Coaching session/ }));
  expect(screen.queryByText("Review your three options")).toBeNull();
  expect((screen.getByLabelText("Person’s name") as HTMLInputElement).value).toBe("");
});


it("drafts a scheduling email from a pasted LinkedIn conversation without an inbox thread", async () => {
  const requests: Array<Record<string, unknown>> = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (url === "/api/meeting-types") return jsonResponse([meetingProfile]);
    if (url === "/api/holds/prepare") { requests.push(JSON.parse(String(init?.body))); return jsonResponse({ ...prepared, emailDraft: "Hi Jane,\n\nLet's talk about your next career move.\n\nThree verified options.\n\nBest,\nArturo" }); }
    return jsonResponse(url === "/api/holds" ? [] : {});
  }));
  render(<HoldsPanel />);
  fireEvent.click(screen.getByRole("button", { name: "Schedule a meeting" }));
  fireEvent.click(await screen.findByRole("button", { name: /Coaching session/ }));
  fireEvent.change(screen.getByLabelText("Person’s name"), { target: { value: "Jane" } });
  fireEvent.change(screen.getByLabelText("Conversation or notes (optional)"), { target: { value: "LinkedIn: I’m ready to discuss my next career move." } });
  await waitFor(() => expect(screen.getByRole("button", { name: "Find times & draft email" })).toHaveProperty("disabled", false));
  fireEvent.click(screen.getByRole("button", { name: "Find times & draft email" }));
  await screen.findByText("Review your three options");
  expect(requests).toEqual([expect.objectContaining({ conversation_excerpt: "LinkedIn: I’m ready to discuss my next career move.", write_reply: true, meeting_type_name: "Coaching session", include_signoff: true, draft_context: { mode: "new", recipientHeader: "Jane" } })]);
  expect(screen.getByLabelText("Email draft offering three meeting times")).toHaveProperty("value", expect.stringContaining("next career move"));
});
