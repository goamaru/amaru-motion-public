/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { EmailHoldDialog } from "../email-hold-dialog";
const profile = { id: "zoom30", name: "Intro call", enabled: true, isDefault: true, durationMinutes: 30, meetingMode: "zoom", bookingLink: "https://example.test/book" };
const prepared = { slots: [1,2,3].map((day) => ({ start: `2027-03-0${day}T16:00:00Z`, end: `2027-03-0${day}T16:30:00Z` })), emailDraft: "Hi Maya, offer", emailOffer: "Here are three times.", timeZone: "America/New_York", durationMinutes: 30, meetingMode: "zoom" };
const props = () => ({ open: true, recipientHeader: "Maya Chen <maya@example.test>", onOpenChange: vi.fn(), onCreated: vi.fn() });
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("email meeting times", () => {
  it("requires explicit lookup and review before creating holds, then returns the real hold id", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(json([profile])).mockResolvedValueOnce(json(prepared)).mockResolvedValueOnce(json({ id: "hold-created", expires_at: "2027-03-04T00:00:00Z" }, 201));
    vi.stubGlobal("fetch", fetchMock);
    const p = props(); render(<EmailHoldDialog {...p} />);
    expect(screen.queryByRole("button", { name: "Find available times" })).toBeNull();
    fireEvent.click(await screen.findByRole("button", { name: /Intro call/ }));
    const find = screen.getByRole("button", { name: "Find available times" });
    await waitFor(() => expect(find).toHaveProperty("disabled", false));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    fireEvent.click(find);
    await screen.findByText("Review your three options");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(screen.getAllByText("11:00 AM EST – 11:30 AM EST")).toHaveLength(3);
    fireEvent.click(screen.getByRole("button", { name: "Create holds & add times" }));
    await waitFor(() => expect(p.onCreated).toHaveBeenCalledOnce());
    expect(p.onCreated.mock.calls[0][0]).toMatchObject({ emailOffer: prepared.emailOffer, prospectEmail: "maya@example.test", hold: { id: "hold-created", proposedCount: 3 } });
  });
  it("allows cancelling a lookup without creating holds", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(json([profile])).mockImplementationOnce(() => new Promise(() => {}));
    vi.stubGlobal("fetch", fetchMock);
    const p = props(); const { unmount } = render(<EmailHoldDialog {...p} />);
    fireEvent.click(await screen.findByRole("button", { name: /Intro call/ }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Find available times" })).toHaveProperty("disabled", false));
    fireEvent.click(screen.getByRole("button", { name: "Find available times" }));
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(p.onOpenChange).toHaveBeenCalledWith(false);
    expect(fetchMock.mock.calls[1][1].signal.aborted).toBe(true);
    expect(p.onCreated).not.toHaveBeenCalled();
    unmount();
  });
  it("requires a fresh lookup when calendar availability changed", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(json([profile])).mockResolvedValueOnce(json(prepared)).mockResolvedValueOnce(json({ code: "HOLD_CONFLICT", error: "Calendar availability changed. Find new times." }, 409));
    vi.stubGlobal("fetch", fetchMock);
    const p = props(); render(<EmailHoldDialog {...p} />);
    fireEvent.click(await screen.findByRole("button", { name: /Intro call/ }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Find available times" })).toHaveProperty("disabled", false));
    fireEvent.click(screen.getByRole("button", { name: "Find available times" }));
    fireEvent.click(await screen.findByRole("button", { name: "Create holds & add times" }));
    await screen.findByRole("alert");
    expect(screen.queryByRole("button", { name: "Create holds & add times" })).toBeNull();
    expect(p.onCreated).not.toHaveBeenCalled();
  });
});


it("keeps the selected type and context while navigating back, and uses its saved booking details", async () => {
  const profiles = [profile, { ...profile, id: "sales", name: "Sales meeting", isDefault: false, durationMinutes: 45, bookingLink: "https://example.test/sales" }];
  const lookups: unknown[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (url === "/api/meeting-types") return json(profiles);
    if (url === "/api/holds/prepare") { lookups.push(JSON.parse(String(init?.body))); return json({ ...prepared, durationMinutes: 45, bookingLink: "https://example.test/sales" }); }
    throw new Error("No holds should be created in this test");
  }));
  render(<EmailHoldDialog {...props()} loadContext={async () => ({ mode: "reply", recipientHeader: "maya@example.test" })} />);
  fireEvent.click(await screen.findByRole("button", { name: /Sales meeting/ }));
  expect(document.activeElement).toBe(screen.getByRole("heading", { name: "A little context" }));
  fireEvent.change(screen.getByLabelText("Anything to include? (optional)"), { target: { value: "Discuss the proposal" } });
  fireEvent.click(screen.getByRole("button", { name: "Back" }));
  const selected = await screen.findByRole("button", { name: /Sales meeting/ });
  expect(selected.getAttribute("aria-pressed")).toBe("true");
  fireEvent.click(selected);
  expect(screen.getByLabelText("Anything to include? (optional)")).toHaveProperty("value", "Discuss the proposal");
  fireEvent.click(screen.getByRole("button", { name: "Times only" }));
  fireEvent.click(screen.getByRole("button", { name: "Find available times" }));
  await screen.findByText("Review your three options");
  expect(lookups).toEqual([{ prospect_name: "Maya Chen", duration_minutes: 45, booking_link: "https://example.test/sales", meeting_mode: "zoom" }]);
  fireEvent.click(screen.getByRole("button", { name: "Change details" }));
  expect(screen.getByText("Sales meeting")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Change meeting type" }));
  fireEvent.click(await screen.findByRole("button", { name: /Intro call/ }));
  fireEvent.click(screen.getByRole("button", { name: "Find available times" }));
  await waitFor(() => expect(lookups).toHaveLength(2));
  expect(lookups[1]).toEqual({ prospect_name: "Maya Chen", duration_minutes: 30, booking_link: profile.bookingLink, meeting_mode: "zoom" });
});

it("can retry a failed type lookup without creating a hold", async () => {
  const fetcher = vi.fn().mockResolvedValueOnce(json({ error: "Connection failed" }, 503)).mockResolvedValueOnce(json([profile]));
  vi.stubGlobal("fetch", fetcher);
  render(<EmailHoldDialog {...props()} />);
  await screen.findByRole("alert");
  expect(screen.queryByRole("button", { name: "Find available times" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  fireEvent.click(await screen.findByRole("button", { name: /Intro call/ }));
  await waitFor(() => expect(screen.getByRole("button", { name: "Find available times" })).toHaveProperty("disabled", false));
  expect(fetcher.mock.calls.every(([url]) => url === "/api/meeting-types")).toBe(true);
});


it("previews a contextual reply, retains edits and creates holds only on explicit use", async () => {
  const p = props();
  const loadContext = vi.fn(async () => ({ mode: "reply" as const, recipientHeader: "maya@example.test" }));
  const intro = "Hi Maya,\n\nLet's review the revised scope together.";
  const requests: Array<{ url: string; body: Record<string, unknown> }> = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (url === "/api/meeting-types") return json([profile]);
    requests.push({ url, body: JSON.parse(String(init?.body)) });
    if (url === "/api/holds/prepare") return json({ ...prepared, emailIntro: intro });
    return json({ id: "contextual-hold" });
  }));
  render(<EmailHoldDialog {...p} draftText="Please focus on the budget" loadContext={loadContext} />);
  fireEvent.click(await screen.findByRole("button", { name: /Intro call/ }));
  await waitFor(() => expect(screen.getByRole("button", { name: "Find times & draft reply" })).toHaveProperty("disabled", false));
  fireEvent.click(screen.getByRole("button", { name: "Find times & draft reply" }));
  await screen.findByText("Review your reply and times");
  expect(requests).toHaveLength(1);
  expect(requests[0].body).toMatchObject({ write_reply: true, draft_notes: "Please focus on the budget", meeting_type_name: "Intro call", draft_context: { mode: "reply" } });
  expect(p.onCreated).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText("Meeting reply opening"), { target: { value: "Hi Maya,\n\nMy reviewed wording." } });
  fireEvent.click(screen.getByRole("button", { name: "Use reply & hold times" }));
  await waitFor(() => expect(p.onCreated).toHaveBeenCalledOnce());
  expect(requests[1].body).toMatchObject({ recheck_availability: true, proposed_times: prepared.slots, message_draft: `Hi Maya,\n\nMy reviewed wording.\n\n${prepared.emailOffer}` });
  expect(p.onCreated.mock.calls[0][0]).toMatchObject({ emailIntro: "Hi Maya,\n\nMy reviewed wording.", emailOffer: prepared.emailOffer });
});

describe("meals", () => {
  const inPerson = { ...profile, id: "in-person", name: "In person", isDefault: false, durationMinutes: 60, meetingMode: "in_person" };
  const lookupsFor = (profiles: unknown[]) => {
    const lookups: Array<Record<string, unknown>> = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      if (url === "/api/meeting-types") return json(profiles);
      if (url === "/api/holds/prepare") { lookups.push(JSON.parse(String(init?.body))); return json({ ...prepared, durationMinutes: 60, meetingMode: "in_person" }); }
      throw new Error("No holds should be created in this test");
    }));
    return lookups;
  };

  it("starts an in-person meeting at the meal the subject names, and looks up that meal's times", async () => {
    const lookups = lookupsFor([profile, inPerson]);
    render(<EmailHoldDialog {...props()} subject="Re: Lunch" />);
    fireEvent.click(await screen.findByRole("button", { name: /In person/ }));
    expect(screen.getByRole("button", { name: "Lunch" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByText("Lunch options start at 12:00, 12:30, or 1:00 PM.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Find available times" }));
    await screen.findByText("Review your three options");
    expect(lookups[0]).toMatchObject({ meeting_mode: "in_person", meal: "lunch" });
    expect(screen.getByText(/Lunch · 60 minutes in person/)).toBeTruthy();
  });

  it("takes the meal from his notes, and lets him choose any time instead", async () => {
    const lookups = lookupsFor([profile, inPerson]);
    render(<EmailHoldDialog {...props()} draftText="can you offer some dates for an in person dinner?" />);
    fireEvent.click(await screen.findByRole("button", { name: /In person/ }));
    expect(screen.getByRole("button", { name: "Dinner" }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Any time" }));
    expect(screen.getByRole("button", { name: "Any time" }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Find available times" }));
    await waitFor(() => expect(lookups).toHaveLength(1));
    expect(lookups[0]).not.toHaveProperty("meal");
  });

  it.each([
    ["Lunch next week?", "Lunch is tough that week, but breakfast works for me."],
    ["Re: Lunch?", "I'm free after lunch on Tuesday"],
  ])("starts at any time when his draft talks about meals another way (%s)", async (subject, draftText) => {
    lookupsFor([profile, inPerson]);
    render(<EmailHoldDialog {...props()} subject={subject} draftText={draftText} />);
    fireEvent.click(await screen.findByRole("button", { name: /In person/ }));
    expect(screen.getByRole("button", { name: "Any time" }).getAttribute("aria-pressed")).toBe("true");
  });

  it("follows a meal he types into the notes the reply is written from", async () => {
    const lookups = lookupsFor([profile, inPerson]);
    render(<EmailHoldDialog {...props()} subject="Re: Catching up" draftText="Great to hear from you." loadContext={async () => ({ mode: "reply" as const })} />);
    fireEvent.click(await screen.findByRole("button", { name: /In person/ }));
    expect(screen.getByRole("button", { name: "Any time" }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.change(screen.getByLabelText("Anything to include? (optional)"), { target: { value: "Let's make it dinner near Back Bay" } });
    expect(screen.getByRole("button", { name: "Dinner" }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Find times & draft reply" }));
    await waitFor(() => expect(lookups).toHaveLength(1));
    expect(lookups[0]).toMatchObject({ meal: "dinner", draft_notes: "Let's make it dinner near Back Bay" });
  });

  it("keeps a Zoom meeting at any time unless he picks a meal", async () => {
    const lookups = lookupsFor([profile, inPerson]);
    render(<EmailHoldDialog {...props()} subject="Re: Lunch" />);
    fireEvent.click(await screen.findByRole("button", { name: /Intro call/ }));
    expect(screen.getByRole("button", { name: "Any time" }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Breakfast" }));
    fireEvent.click(screen.getByRole("button", { name: "Find available times" }));
    await waitFor(() => expect(lookups).toHaveLength(1));
    expect(lookups[0]).toMatchObject({ meeting_mode: "zoom", meal: "breakfast" });
  });
});
