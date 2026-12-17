/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, it, expect, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { CrmAddress, CrmProvider, RecordLink, useCrm } from "../CrmProvider";
import { CrmApp } from "../CrmApp";
import { TodayView } from "../TodayView";
import { ActivityList } from "../ActivityList";
import { DealsView } from "../DealsView";
import { RecordsView } from "../RecordsView";
import { SyncSettings } from "../SyncSettings";
import { RecordForm } from "../RecordForm";
import { ReviewList } from "../ReviewList";
import { JobsPanel } from "../ToolsPanel";
import { Activity, useEffect, type ReactNode } from "react";
import { requestCrmToday } from "../api";
import { dateLabel } from "../ui/Badges";
import { todayBuckets } from "@/lib/crm/types";
const person = "00000000-0000-4000-8000-000000000001",
  company = "00000000-0000-4000-8000-000000000002",
  deal = "00000000-0000-4000-8000-000000000003";
let handler: (
  path: string,
  body: Record<string, unknown> | undefined,
) => unknown;
const requests: Array<{
  path: string;
  body: Record<string, unknown> | undefined;
}> = [];
const empty = { items: [], total: 0, nextCursor: null };
/** Settings' Skipped as sales pitches list asks here for its pages; none
 * unless a test says otherwise, whatever `handler` answers for the rest. */
let pitchAnswer: (path: string) => unknown;
// "legacy": a server from before the one-request Today (e.g. mid-deploy).
let overviewShape: "buckets" | "legacy" = "buckets";
const config = {
  sync_enabled: false,
  test_drive_done_at: null,
  ai_enabled: true,
  proactive_enabled: false,
  rhythm_days: [4, 7, 14],
  gone_quiet_days: 90,
  backfill_months: 12,
  ai_daily_limit: 3000,
  ai_daily_budget_usd: "1",
  ai_model: "gpt-6-luna",
  stages: [
    { key: "exploring", label: "Exploring", kind: "open" },
    { key: "meeting", label: "Meeting", kind: "open" },
  ],
};
const status = () => ({
  config: { ...config },
  usage: {
    attempts: 0,
    unmeasured: 0,
    measured_usd: 0,
    reserved_usd: 0,
    input_tokens: "0",
    output_tokens: "0",
  },
  excluded: [],
  testDrive: null,
  sync: { state: null, queue: [], channels: [] },
});
function wrap(children: ReactNode) {
  return render(
    <CrmProvider>
      <div id="crm-app">{children}</div>
    </CrmProvider>,
  );
}
/** Reloads the CRM the way the minute timer, window focus or a saved change
 * does. */
let reload: () => void = () => {};
function ReloadProbe() {
  const { invalidate } = useCrm();
  useEffect(() => {
    reload = invalidate;
  }, [invalidate]);
  return null;
}
const quietLine =
  /^Couldn't refresh — showing what loaded at \d{1,2}:\d{2} [AP]M\. Trying again\.$/;
/** Today's queue tab, by the words before its count. */
async function openQueue(name: string) {
  fireEvent.click(
    await screen.findByRole("button", { name: new RegExp(`^${name}`) }),
  );
}
/** Opens a folded group in Today's side column. */
async function openSide(name: string) {
  const group = (await screen.findByText(name)).closest(
    "details",
  ) as HTMLElement;
  fireEvent.click(group.querySelector("summary")!);
  return group;
}
/** Today drew its queue and both side groups' counts from what loaded. */
async function todayShown() {
  await screen.findByText("You're caught up on replies.");
  await waitFor(() =>
    expect(
      [...document.querySelectorAll(".crm-side-count")].map(
        (count) => count.textContent,
      ),
    ).toEqual(["0", "0"]),
  );
}
/** Every CRM request fails while `offline()` says so, as in a network blip. */
function goesOffline(offline: () => boolean) {
  const base = handler;
  handler = (path, body) => {
    if (offline()) throw new TypeError("Failed to fetch");
    return base(path, body);
  };
}
beforeEach(() => {
  requests.length = 0;
  overviewShape = "buckets";
  pitchAnswer = () => ({ items: [], total: 0 });
  handler = (path) => {
    if (path === `records/people/${person}`)
      return {
        id: person,
        name: "Sam Example",
        title: "Director",
        company_id: company,
        company_name: "Example Organization",
        identities: [{ kind: "email", value: "sam@example.org" }],
        notes: "Context",
        draft_ids: [],
        deals: [],
      };
    if (path === `records/companies/${company}`)
      return {
        id: company,
        name: "Example Organization",
        notes: "",
        website: null,
      };
    if (path === "settings") return status();
    if (path.startsWith("today?"))
      return {
        ...empty,
        counts: { your_move: 0, follow_up: 0, coming_up: 0, not_contacted: 0 },
        nextOffset: null,
      };
    return empty;
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url, init) => {
      const path = String(url).replace("/api/crm/", "");
      const body = init?.body ? JSON.parse(init.body) : undefined;
      requests.push({ path, body });
      // The server builds the overview from each bucket's first page.
      const result =
        path === "today?view=overview" && overviewShape === "buckets"
          ? {
              buckets: Object.fromEntries(
                await Promise.all(
                  todayBuckets.map(async (bucket) => [
                    bucket,
                    await handler(
                      `today?bucket=${bucket}&offset=0&later=false`,
                      undefined,
                    ),
                  ]),
                ),
              ),
            }
          : path.startsWith("pitches?")
            ? await pitchAnswer(path)
            : await handler(path, body);
      // A handler can answer as the server would when it says no.
      if (result instanceof Response) return result;
      return new Response(JSON.stringify(result), {
        headers: { "Content-Type": "application/json" },
      });
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.body.style.overflow = "";
});
describe("CRM workspace interactions", () => {
  it("takes the sender's name from the email when the CRM only has their address", async () => {
    const base = handler;
    let current = "mcheungr";
    handler = (path, body) => {
      if (path.startsWith("identity?email="))
        return { id: person, name: current, company_id: null };
      if (path === "identity/name") {
        current = String(body?.name);
        return { renamed: true };
      }
      if (path === `records/people/${person}`)
        return { ...(base(path, body) as object), name: current };
      return base(path, body);
    };
    wrap(
      <CrmAddress
        email="mcheungr@wilton.edu"
        name="Maria Jose Cheung Robles"
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Maria Jose Cheung Robles" }));
    await waitFor(() =>
      expect(requests.find((r) => r.path === "identity/name")?.body).toEqual({
        email: "mcheungr@wilton.edu",
        name: "Maria Jose Cheung Robles",
      }),
    );
    await waitFor(() => expect(screen.queryByText("mcheungr")).toBeNull());
    expect(requests.filter((r) => r.path === "identity/name")).toHaveLength(1);
  });
  it("leaves a real name alone when opening a sender's record", async () => {
    const base = handler;
    handler = (path, body) =>
      path.startsWith("identity?email=")
        ? { id: person, name: "Sam Example", company_id: null }
        : base(path, body);
    wrap(<CrmAddress email="sam@example.org" name="Sam E." />);
    fireEvent.click(screen.getByRole("button", { name: "Sam E." }));
    await screen.findByRole("heading", { name: "Sam Example" });
    expect(requests.some((r) => r.path === "identity/name")).toBe(false);
  });
  it("shares one People lookup across every Needs a look picker", async () => {
    const base = handler;
    handler = (path, body) =>
      path.startsWith("reviews")
        ? {
            items: [1, 2, 3].map((n) => ({
              id: `review-${n}`,
              kind: "identity_match",
              payload: {
                name: `Person ${n}`,
                identities: [{ kind: "email", value: `p${n}@example.org` }],
              },
            })),
            total: 3,
          }
        : base(path, body);
    wrap(<ReviewList />);
    await screen.findByText("Who is Person 3?");
    const lookups = () =>
      requests
        .filter((r) => r.path.startsWith("records/people"))
        .map((r) => r.path);
    await waitFor(() => expect(lookups().length).toBeGreaterThan(0));
    // Pickers list names only, so they skip the follow-up computation.
    expect(lookups()).toEqual(["records/people?q=&fields=basic"]);
  });
  it("falls back to loading each bucket when the server has no overview", async () => {
    overviewShape = "legacy";
    wrap(<TodayView />);
    await todayShown();
    expect(
      requests
        .filter((r) => r.path.startsWith("today?bucket="))
        .map((r) => r.path)
        .sort(),
    ).toEqual(
      todayBuckets
        .map((bucket) => `today?bucket=${bucket}&offset=0&later=false`)
        .sort(),
    );
  });
  it("loads every Today bucket with one request", async () => {
    wrap(<TodayView />);
    await todayShown();
    expect(
      requests.filter((r) => r.path.startsWith("today")).map((r) => r.path),
    ).toEqual(["today?view=overview"]);
  });
  it("separates recent activity from upcoming meetings and resets pagination when filters change", async () => {
    handler = (path) => {
      const params = new URL(path, "https://fixture.test").searchParams;
      const upcoming = params.get("period") === "upcoming";
      return {
        items: [
          {
            id: upcoming ? "meeting:1" : "message:1",
            kind: upcoming ? "meeting" : "email",
            at: upcoming ? "2027-01-01T15:00:00Z" : "2026-10-07T15:00:00Z",
            title: upcoming ? "Next coaching session" : "Recent conversation",
            people: [],
          },
        ],
        total: 2,
        nextCursor: params.has("cursor") ? null : "next-page",
      };
    };
    wrap(<ActivityList kind="people" id={person} />);
    await screen.findByText("Recent conversation");
    expect(screen.queryByText("Next coaching session")).toBeNull();
    fireEvent.change(screen.getByLabelText("Filter activity channel"), {
      target: { value: "email" },
    });
    await screen.findByText("Recent conversation");
    fireEvent.click(screen.getByRole("button", { name: "Older activity" }));
    await screen.findByRole("button", { name: "Newest activity" });
    await waitFor(() =>
      expect(requests.at(-1)?.path).toContain("cursor=next-page"),
    );
    fireEvent.click(screen.getByRole("button", { name: "Upcoming meetings" }));
    await screen.findByText("Next coaching session");
    expect(requests.at(-1)?.path).toBe(
      `activity?period=upcoming&kind=people&id=${person}`,
    );
    expect(screen.queryByLabelText("Filter activity channel")).toBeNull();
    expect(screen.queryByText("Recent conversation")).toBeNull();
    const time = screen.getByText(/Jan 1/);
    expect(time.getAttribute("datetime")).toBe("2027-01-01T15:00:00Z");
    expect(time.textContent).toMatch(/\d+:\d{2} [AP]M/);
    fireEvent.click(screen.getByRole("button", { name: "Later meetings" }));
    await waitFor(() =>
      expect(requests.at(-1)?.path).toContain("cursor=next-page"),
    );
    fireEvent.click(screen.getByRole("button", { name: "Recent activity" }));
    await screen.findByText("Recent conversation");
    expect(requests.at(-1)?.path).toBe(
      `activity?period=history&kind=people&id=${person}&channel=email`,
    );
    expect(
      (screen.getByLabelText("Filter activity channel") as HTMLSelectElement)
        .value,
    ).toBe("email");
    fireEvent.click(screen.getByRole("button", { name: "Older activity" }));
    await waitFor(() =>
      expect(requests.at(-1)?.path).toContain("cursor=next-page"),
    );
    fireEvent.change(screen.getByLabelText("Filter activity channel"), {
      target: { value: "meeting" },
    });
    await waitFor(() =>
      expect(requests.at(-1)?.path).toBe(
        `activity?period=history&kind=people&id=${person}&channel=meeting`,
      ),
    );
  });
  it("navigates within a bubble, expands, and closes without losing list context", async () => {
    document.body.style.overflow = "auto";
    wrap(
      <>
        <input aria-label="Search people" defaultValue="Sam" />
        <RecordLink kind="people" id={person}>
          Open Sam
        </RecordLink>
      </>,
    );
    const opener = screen.getByRole("button", { name: "Open Sam" });
    opener.focus();
    fireEvent.click(opener);
    await screen.findByRole("heading", { name: "Sam Example" });
    expect(document.body.style.overflow).toBe("hidden");
    fireEvent.click(
      screen.getByRole("button", { name: "Example Organization" }),
    );
    await screen.findByRole("heading", { name: "Example Organization" });
    fireEvent.click(screen.getByRole("button", { name: "← Back" }));
    await screen.findByRole("heading", { name: "Sam Example" });
    fireEvent.click(screen.getByRole("button", { name: "Expand ↗" }));
    expect(
      screen.getByRole("button", { name: "← Back to workspace" }),
    ).toBeTruthy();
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(
      (screen.getByLabelText("Search people") as HTMLInputElement).value,
    ).toBe("Sam");
    expect(document.activeElement).toBe(opener);
    expect(document.body.style.overflow).toBe("auto");
  });
  it("closes the record when its Open email & reply opens Email, so the email isn't hidden behind it", async () => {
    const base = handler;
    handler = (path, body) =>
      path.startsWith("activity?")
        ? {
            items: [
              {
                id: "message:1",
                kind: "email",
                at: "2026-10-21T15:00:00Z",
                title: "Re: Your revised resume",
                people: [],
                external_id: "gmail-message-1",
              },
            ],
            total: 1,
            nextCursor: null,
          }
        : base(path, body);
    const opened: unknown[] = [];
    const email = (event: Event) =>
      opened.push((event as CustomEvent).detail);
    window.addEventListener("motion:crm-email", email);
    try {
      wrap(
        <RecordLink kind="people" id={person}>
          Open Sam
        </RecordLink>,
      );
      fireEvent.click(screen.getByRole("button", { name: "Open Sam" }));
      fireEvent.click(
        await screen.findByRole("button", { name: "Open email & reply" }),
      );
      expect(opened).toEqual([
        expect.objectContaining({ messageId: "gmail-message-1" }),
      ]);
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    } finally {
      window.removeEventListener("motion:crm-email", email);
    }
  });
  it("closes on the backdrop and restores scrolling when opened outside CRM", async () => {
    render(
      <CrmProvider>
        <RecordLink kind="people" id={person}>
          Sam from Email
        </RecordLink>
      </CrmProvider>,
    );
    fireEvent.click(screen.getByText("Sam from Email"));
    await screen.findByRole("heading", { name: "Sam Example" });
    fireEvent.mouseDown(document.querySelector("[data-crm-overlay]")!);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(document.body.style.overflow).toBe("");
  });
  it("keeps an unsaved form open until the person chooses to discard it", async () => {
    const close = vi.fn();
    wrap(<RecordForm kind="companies" onClose={close} />);
    fireEvent.change(screen.getByLabelText("Name"), {
      target: { value: "Unsaved company" },
    });
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.getByText("You have not saved this yet.")).toBeTruthy();
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Keep editing" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Keep editing" }));
    expect(close).not.toHaveBeenCalled();
    expect((screen.getByLabelText("Name") as HTMLInputElement).value).toBe(
      "Unsaved company",
    );
    fireEvent.keyDown(document, { key: "Escape" });
    fireEvent.click(screen.getByRole("button", { name: "Discard it" }));
    expect(close).toHaveBeenCalledOnce();
  });
  it("keeps a half-typed Log note when the record can't reload", async () => {
    let offline = false;
    goesOffline(() => offline);
    wrap(
      <>
        <ReloadProbe />
        <RecordLink kind="people" id={person}>
          Open Sam
        </RecordLink>
      </>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Open Sam" }));
    await screen.findByRole("heading", { name: "Sam Example" });
    fireEvent.click(screen.getByRole("button", { name: "Log activity" }));
    fireEvent.change(screen.getByLabelText("What happened?"), {
      target: { value: "Called Sam about the pilot." },
    });

    offline = true;
    act(() => reload());

    const bubble = screen.getByRole("dialog", { name: "CRM record" });
    await within(bubble).findByText(quietLine);
    expect(screen.queryByText("Failed to fetch")).toBeNull();
    expect(
      screen.getByRole("dialog", { name: "Log activity · Sam Example" }),
    ).toBeTruthy();
    expect(
      (screen.getByLabelText("What happened?") as HTMLTextAreaElement).value,
    ).toBe("Called Sam about the pilot.");
    expect(
      within(bubble).getByRole("heading", { name: "Sam Example" }),
    ).toBeTruthy();
  });
  it.each([
    ["Edit", "Edit person"],
    ["Email", "Email · Sam Example"],
  ])(
    "keeps a record's %s form open when the record can't reload",
    async (button, title) => {
      let offline = false;
      goesOffline(() => offline);
      wrap(
        <>
          <ReloadProbe />
          <RecordLink kind="people" id={person}>
            Open Sam
          </RecordLink>
        </>,
      );
      fireEvent.click(screen.getByRole("button", { name: "Open Sam" }));
      await screen.findByRole("heading", { name: "Sam Example" });
      fireEvent.click(screen.getByRole("button", { name: button }));
      const form = screen.getByRole("dialog", { name: title });

      offline = true;
      act(() => reload());

      await screen.findByText(quietLine);
      expect(form.isConnected).toBe(true);
      expect(screen.getByRole("dialog", { name: title })).toBe(form);
    },
  );
  it("keeps the People list when a reload fails", async () => {
    const base = handler;
    handler = (path, body) =>
      path.startsWith("records/people?")
        ? {
            items: [{ id: person, name: "Sam Example", title: "Director" }],
            total: 1,
            nextCursor: null,
          }
        : base(path, body);
    let offline = false;
    goesOffline(() => offline);
    wrap(
      <>
        <ReloadProbe />
        <CrmApp />
      </>,
    );
    fireEvent.click(screen.getByRole("button", { name: "People" }));
    await screen.findByRole("button", { name: "Sam Example" });

    offline = true;
    act(() => reload());

    await screen.findByText(quietLine);
    expect(screen.getByRole("button", { name: "Sam Example" })).toBeTruthy();
    expect(screen.queryByText("Failed to fetch")).toBeNull();
  });
  // Home's All emails: the CRM is kept behind Home in an Activity, and a
  // hidden one hears no events, so it looks again when it shows.
  it("lands on Today when Home asks, from any tab, hidden or not", async () => {
    const workspace = (mode: "visible" | "hidden") => (
      <CrmProvider>
        <div id="crm-app">
          <Activity mode={mode}>
            <CrmApp />
          </Activity>
        </div>
      </CrmProvider>
    );
    const current = () =>
      within(screen.getByRole("navigation", { name: "CRM sections", hidden: true }))
        .getAllByRole("button", { hidden: true })
        .filter((tab) => tab.getAttribute("aria-current") === "page")
        .map((tab) => tab.textContent);
    const view = render(workspace("visible"));
    await todayShown();
    fireEvent.click(screen.getByRole("button", { name: "People" }));
    expect(current()).toEqual(["People"]);

    view.rerender(workspace("hidden"));
    act(() => requestCrmToday());
    expect(current()).toEqual(["People"]);
    view.rerender(workspace("visible"));
    expect(current()).toEqual(["Today"]);

    // On screen already, it goes at once; and only when asked.
    fireEvent.click(screen.getByRole("button", { name: "People" }));
    act(() => requestCrmToday());
    expect(current()).toEqual(["Today"]);
    fireEvent.click(screen.getByRole("button", { name: "People" }));
    view.rerender(workspace("hidden"));
    view.rerender(workspace("visible"));
    expect(current()).toEqual(["People"]);
  });
  it("shows Today's error once, not in every list, when nothing has loaded", async () => {
    const base = handler;
    handler = (path, body) => {
      if (path.startsWith("today?")) throw new TypeError("Failed to fetch");
      return base(path, body);
    };
    wrap(<TodayView />);
    await screen.findByText("Failed to fetch");
    expect(screen.getAllByText("Failed to fetch")).toHaveLength(1);
    expect(screen.queryByText("Loading…")).toBeNull();
  });
  it("replies on the card and preserves Undo after a Today item disappears", async () => {
    let closed = false;
    const base = handler;
    handler = (path, body) => {
      if (path.startsWith("today?bucket=your_move"))
        return {
          ...empty,
          items: closed
            ? []
            : [
                {
                  id: person,
                  kind: "conversation",
                  title: "Meeting request",
                  channel: "email",
                  external_id: "gmail-thread",
                  bucket: "your_move",
                  state: "your_move",
                  due_on: "2026-10-08",
                  reason: "Reply needed",
                },
              ],
          total: closed ? 0 : 1,
          counts: { your_move: closed ? 0 : 1 },
          nextOffset: null,
        };
      if (path === "followups") {
        closed = true;
        expect(body?.action).toBe("done");
        return { ok: true, undo_id: "undo-receipt" };
      }
      if (path === "followups/undo-receipt/undo") {
        closed = false;
        return { ok: true };
      }
      return base(path, body);
    };
    const email = vi.fn();
    window.addEventListener("motion:crm-email", email);
    wrap(<TodayView />);
    await screen.findAllByText("Meeting request");
    fireEvent.click(screen.getByRole("button", { name: "Reply" }));
    expect(await screen.findByRole("button", { name: "Send" })).toBeTruthy();
    expect(email).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    await waitFor(() =>
      expect(screen.queryAllByText("Meeting request")).toHaveLength(0),
    );
    fireEvent.click(
      within(screen.getByRole("status")).getByRole("button", { name: "Undo" }),
    );
    await screen.findAllByText("Meeting request");
    window.removeEventListener("motion:crm-email", email);
  });
  it.each([false, true])(
    "shows follow-up context and a safe source action (unsorted: %s)",
    async (notSorted) => {
      const base = handler;
      handler = (path, body) =>
        path.startsWith("today?bucket=follow_up")
          ? {
              ...empty,
              total: 1,
              nextOffset: null,
              items: [
                {
                  id: person,
                  kind: "conversation",
                  title: "Workshop ideas",
                  not_sorted: notSorted,
                  people: [{ id: person, name: "Sam Example" }],
                  channel: "email",
                  external_id: "follow-up-thread",
                  bucket: "follow_up",
                  state: "waiting",
                  due_on: "2026-10-07",
                  reason: "Follow-up 1 of 3",
                  context: {
                    elapsed: "You last reached out 21 days ago.",
                    summary:
                      "You asked Sam which workshop topics would be useful.",
                    why: "No newer human reply is recorded. Your first follow-up is due.",
                  },
                },
              ],
            }
          : base(path, body);
      const email = vi.fn();
      window.addEventListener("motion:crm-email", email);
      try {
        wrap(<TodayView />);
        // A follow-up due today waits under Due today.
        await openQueue("Due today");
        // Who and what: the person, then the conversation's subject.
        const item = (await screen.findAllByText("Sam Example"))[0].closest(
          "article",
        ) as HTMLElement;
        expect(
          within(item).getByRole("button", { name: "Sam Example" }),
        ).toBeTruthy();
        expect(within(item).getByText("Workshop ideas")).toBeTruthy();
        // When: due since Oct 7, in the due colour.
        const when = item.querySelector(".crm-card-when");
        expect(when?.textContent).toBe("Due Oct 7");
        expect(when?.getAttribute("data-tone")).toBe("due");
        // Why, in one plain line, once the conversation is sorted. Unsorted,
        // Motion doesn't claim a follow-up is owed.
        expect(item.querySelector(".crm-card-note")?.textContent ?? null).toBe(
          notSorted ? null : "First of three follow-ups.",
        );
        if (notSorted) {
          // Unconfirmed: a neutral way into the conversation, not a reply.
          expect(item.querySelector(".crm-btn-primary")).toBeNull();
          fireEvent.click(
            screen.getByRole("button", { name: "Open conversation" }),
          );
          expect(email.mock.calls[0][0].detail.threadId).toBe(
            "follow-up-thread",
          );
        } else {
          expect(
            screen.queryByRole("button", { name: "Open conversation" }),
          ).toBeNull();
          fireEvent.click(screen.getByRole("button", { name: "Follow up" }));
          expect(
            await screen.findByRole("button", { name: "Send" }),
          ).toBeTruthy();
          expect(email).not.toHaveBeenCalled();
        }
        expect(requests.every((request) => request.body === undefined)).toBe(
          true,
        );
        fireEvent.click(screen.getByRole("button", { name: "Snooze" }));
        expect(
          screen.getByRole("dialog", { name: "Snooze follow-up" }),
        ).toBeTruthy();
      } finally {
        window.removeEventListener("motion:crm-email", email);
      }
    },
  );
  it("shows meeting evidence in a dialog without creating or sending an email", async () => {
    const base = handler;
    handler = (path, body) =>
      path.startsWith("today?bucket=follow_up")
        ? {
            counts: {},
            total: 1,
            nextOffset: null,
            items: [
              {
                id: "meeting-action",
                kind: "meeting",
                title: "Program planning",
                bucket: "follow_up",
                due_on: "2026-10-08",
                reason: "Suggested meeting recap",
                people: [{ id: person, name: "Sam Example" }],
                meeting: {
                  starts_at: "2026-10-07T14:00:00Z",
                  ends_at: "2026-10-07T15:00:00Z",
                },
                context: {
                  elapsed: "Meeting on 2026-10-07",
                  why: "Suggested from your calendar. No commitment has been confirmed.",
                  summary: null,
                },
              },
            ],
          }
        : base(path, body);
    wrap(<TodayView />);
    // A meeting recap is a follow-up: due today, it waits under Due today.
    await openQueue("Due today");
    fireEvent.click(
      await screen.findByRole("button", { name: "View meeting" }),
    );
    expect(
      screen.getByRole("dialog", { name: "Program planning" }),
    ).toBeTruthy();
    expect(screen.getByText("With Sam Example")).toBeTruthy();
    expect(
      screen
        .getByRole("link", { name: "Open calendar day" })
        .getAttribute("href"),
    ).toBe("https://calendar.google.com/calendar/u/0/r/day/2026/10/07");
    expect(requests.every((request) => request.body === undefined)).toBe(true);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
  });
  it("keeps unclassified conversations in review with a neutral open action", async () => {
    const base = handler;
    handler = (path, body) =>
      path.startsWith("today?bucket=needs_review")
        ? {
            counts: {},
            total: 1,
            nextOffset: null,
            items: [
              {
                id: "uncertain",
                kind: "conversation",
                title: "Introductions",
                people: [{ id: person, name: "Sam Example" }],
                state: "needs_review",
                bucket: "needs_review",
                due_on: null,
                reason: "Response needed has not been confirmed",
                not_sorted: true,
                channel: "email",
                external_id: "review-thread",
              },
            ],
          }
        : base(path, body);
    wrap(<TodayView />);
    // Unsorted conversations wait at the side, under Review suggestions.
    const review = await openSide("Review suggestions");
    const item = (await within(review).findAllByText("Sam Example"))[0].closest(
      "article",
    ) as HTMLElement;
    expect(item.closest("details")).toBe(review);
    expect(item.querySelector(".crm-btn-primary")).toBeNull();
    expect(screen.queryByRole("button", { name: "Open & reply" })).toBeNull();
    expect(
      screen.getByRole("button", { name: "Open conversation" }),
    ).toBeTruthy();
  });
  it("submits board moves with the displayed revision and complete totals", async () => {
    const base = handler;
    handler = (path, body) =>
      path === "board"
        ? {
            stages: config.stages,
            totals: [
              {
                stage: "exploring",
                count: 80,
                value_cents: "2400000",
                currency: "USD",
              },
            ],
            deals: [
              {
                id: deal,
                name: "Pilot",
                stage: "exploring",
                revision: 7,
                value_cents: 1000,
                currency: "USD",
              },
            ],
          }
        : base(path, body);
    wrap(<DealsView />);
    fireEvent.change(await screen.findByLabelText("Stage for Pilot"), {
      target: { value: "meeting" },
    });
    await waitFor(() =>
      expect(requests).toContainEqual({
        path: `deals/${deal}/stage`,
        body: { stage: "meeting", revision: 7 },
      }),
    );
    expect(
      screen.getByRole("button", { name: "View all 80 deals" }),
    ).toBeTruthy();
    expect(screen.getAllByText(/24,000/).length).toBeGreaterThan(0);
  });
  it("says on each board card who the deal is for, and opens them", async () => {
    const personal = "00000000-0000-4000-8000-000000000004";
    const base = handler;
    handler = (path, body) =>
      path === "board"
        ? {
            stages: config.stages,
            totals: [
              { stage: "exploring", count: 2, value_cents: "0", currency: "USD" },
            ],
            deals: [
              {
                id: deal,
                name: "Career Coaching 2026",
                company_id: company,
                company_name: "Example Organization",
                people: null,
                stage: "exploring",
                revision: 1,
                value_cents: null,
                currency: "USD",
              },
              {
                id: personal,
                name: "Coaching",
                company_id: null,
                company_name: null,
                people: [{ id: person, name: "Sam Example" }],
                stage: "exploring",
                revision: 1,
                value_cents: null,
                currency: "USD",
              },
            ],
          }
        : base(path, body);
    wrap(<DealsView />);
    const card = (
      await screen.findByRole("button", { name: "Career Coaching 2026" })
    ).closest("article")!;
    expect(card.textContent).toContain("Example Organization");
    const other = screen
      .getByRole("button", { name: "Coaching" })
      .closest("article")!;
    expect(other.textContent).toContain("with Sam Example");
    fireEvent.click(
      within(card).getByRole("button", { name: "Example Organization" }),
    );
    await screen.findByRole("heading", { name: "Example Organization" });
  });
  it("moves a parked deal back out from the Parked list", async () => {
    const base = handler;
    const stages = [
      ...config.stages,
      { key: "parked", label: "Parked", kind: "parked" },
    ];
    handler = (path, body) =>
      path.startsWith("records/deals?")
        ? {
            items: [
              {
                id: deal,
                name: "Career Coaching 2026",
                company_id: company,
                company_name: "Example Organization",
                stage: "parked",
                revision: 4,
                value_cents: null,
                currency: "USD",
              },
            ],
            total: 1,
            nextCursor: null,
          }
        : path === "settings"
          ? { ...status(), config: { ...config, stages } }
          : base(path, body);
    wrap(<RecordsView kind="deals" initialStage="parked" />);
    const stage = (await screen.findByLabelText(
      "Stage for Career Coaching 2026",
    )) as HTMLSelectElement;
    await waitFor(() =>
      expect(stage.selectedOptions[0]?.textContent).toBe("Parked"),
    );
    fireEvent.change(stage, { target: { value: "meeting" } });
    await waitFor(() =>
      expect(requests).toContainEqual({
        path: `deals/${deal}/stage`,
        body: { stage: "meeting", revision: 4 },
      }),
    );
    expect(
      await screen.findByText("Moved Career Coaching 2026 to Meeting."),
    ).toBeTruthy();
  });
  it("says who a deal without a company is with, and opens them", async () => {
    const base = handler;
    handler = (path, body) =>
      path === `records/deals/${deal}`
        ? {
            id: deal,
            name: "Coaching",
            company_id: null,
            company_name: null,
            people: [{ id: person, name: "Sam Example" }],
            pricing: "fixed",
            value_cents: null,
            currency: "USD",
            notes: "",
            stageEvents: [],
          }
        : base(path, body);
    wrap(
      <RecordLink kind="deals" id={deal}>
        Open Coaching
      </RecordLink>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Open Coaching" }));
    const heading = await screen.findByRole("heading", { name: "Coaching" });
    const header = heading.closest("header")!;
    expect(header.textContent).toContain("with Sam Example");
    fireEvent.click(within(header).getByRole("button", { name: "Sam Example" }));
    await screen.findByRole("heading", { name: "Sam Example" });
  });
  it("lists who a deal without a company is with", async () => {
    const base = handler;
    handler = (path, body) =>
      path.startsWith("records/deals?")
        ? {
            items: [
              {
                id: deal,
                name: "Coaching",
                company_id: null,
                company_name: null,
                people: [{ id: person, name: "Sam Example" }],
                stage: "exploring",
                revision: 1,
                value_cents: null,
                currency: "USD",
              },
            ],
            total: 1,
            nextCursor: null,
          }
        : base(path, body);
    wrap(<RecordsView kind="deals" />);
    const row = (await screen.findByRole("button", { name: "Coaching" })).closest(
      "tr",
    )!;
    expect(row.textContent).toContain("with Sam Example");
    expect(within(row).getByRole("button", { name: "Sam Example" })).toBeTruthy();
  });
  it("refreshes the retained workspace for clock-only transitions and focus", async () => {
    const interval = vi.spyOn(window, "setInterval");
    const base = handler;
    let due = false;
    handler = (path, body) =>
      path.startsWith("today?") && path.includes("bucket=your_move")
        ? {
            ...empty,
            items: due
              ? [
                  {
                    id: person,
                    kind: "conversation",
                    title: "Now due",
                    state: "your_move",
                    bucket: "your_move",
                    reason: "Time elapsed",
                    due_on: "2026-10-07",
                    channel: "email",
                    draft_ids: [],
                  },
                ]
              : [],
            total: due ? 1 : 0,
            nextOffset: null,
          }
        : base(path, body);
    wrap(<CrmApp />);
    await screen.findByText("You're caught up on replies.");
    const tick = interval.mock.calls.find((call) => call[1] === 60000)?.[0];
    expect(typeof tick).toBe("function");
    due = true;
    act(() => {
      (tick as () => void)();
    });
    await screen.findAllByText("Now due");
    due = false;
    fireEvent.focus(window);
    await waitFor(() =>
      expect(screen.queryAllByText("Now due")).toHaveLength(0),
    );
  });
  it("says in words what each sync step last did, with the note Today shows", async () => {
    handler = () => ({
      ...status(),
      config: { ...config, sync_enabled: true, test_drive_done_at: "2026-10-07T12:00:00Z" },
      sync: {
        state: {
          gmail_last_sync_at: new Date().toISOString(),
          gmail_retry_after: null,
          calendar_last_sync_at: null,
          backfill_status: "done",
          last_error: "403",
          last_run_at: new Date().toISOString(),
        },
        queue: [],
        channels: [{ channel: "email", count: 12 }],
        health: {
          note: "Meetings aren't syncing: Google refused access. Email is still coming in.",
          action: "open_settings",
        },
        steps: [
          { step: "gmail", label: "Email", text: "Synced just now", trouble: false },
          {
            step: "calendar",
            label: "Meetings",
            text: "Not working since 9:10 AM: Google refused access",
            trouble: true,
          },
          { step: "sorting", label: "AI sorting", text: "Up to date", trouble: false },
        ],
      },
    });
    wrap(<SyncSettings />);
    const note = await screen.findByRole("status");
    expect(note.textContent).toBe(
      "Meetings aren't syncing: Google refused access. Email is still coming in.",
    );
    const steps = within(document.querySelector(".crm-sync-steps") as HTMLElement);
    const meetings = steps.getByText("Meetings").parentElement!;
    expect(meetings.hasAttribute("data-trouble")).toBe(true);
    expect(meetings.textContent).toBe(
      "MeetingsNot working since 9:10 AM: Google refused access",
    );
    expect(steps.getByText("Email").parentElement!.hasAttribute("data-trouble")).toBe(false);
    expect(screen.getByText("Past email: Done")).toBeTruthy();
    // No raw code: the old "Last sync issue: 403" line is gone.
    expect(screen.queryByText(/Last sync issue/)).toBeNull();
  });
  it("shows a saved Gmail cooldown and prevents premature continuation", async () => {
    handler = () => ({
      ...status(),
      testDrive: {
        id: person,
        status: "sampling",
        sample_scanned: 44,
        source_ids: Array(12).fill({}),
        next_item: 0,
        results: [],
        reviewed_at: null,
        error_code: "GMAIL_QUOTA_EXCEEDED",
        retry_after: new Date(Date.now() + 120000).toISOString(),
      },
    });
    wrap(<SyncSettings />);
    const resume = (await screen.findByRole("button", {
      name: "Continue test drive",
    })) as HTMLButtonElement;
    expect(resume.disabled).toBe(true);
    expect(
      screen.getByText(/44 messages checked · 12 eligible candidates/),
    ).toBeTruthy();
    expect(screen.getByText(/Gmail paused requests until/)).toBeTruthy();
    fireEvent.click(resume);
    expect(requests.some((r) => r.path === "test-drive")).toBe(false);
    expect(
      (screen.getByRole("button", { name: "Enable sync" }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
  });
  it("continues a started test drive through checkpoints and stops on quota without retrying", async () => {
    const run = {
      id: person,
      status: "sampling",
      sample_scanned: 44,
      source_ids: [],
      next_item: 0,
      results: [],
      reviewed_at: null,
      error_code: null as string | null,
      retry_after: null as string | null,
    };
    let batches = 0;
    handler = (path) => {
      if (path === "test-drive") {
        batches++;
        run.sample_scanned++;
        if (batches === 2) {
          run.error_code = "GMAIL_QUOTA_EXCEEDED";
          run.retry_after = new Date(Date.now() + 120000).toISOString();
        }
        return { ...run };
      }
      return { ...status(), testDrive: { ...run } };
    };
    wrap(<SyncSettings />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Continue test drive" }),
    );
    await screen.findByText(/Gmail paused requests until/);
    expect(
      requests.filter((r) => r.path === "test-drive").map((r) => r.body),
    ).toEqual([
      { action: "continue", id: person },
      { action: "continue", id: person },
    ]);
    expect(
      (
        screen.getByRole("button", {
          name: "Continue test drive",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
  });
  it("stops automatic continuation on AI configuration failure and explains recovery", async () => {
    const run = { id: person, status: "running", source_ids: Array(50).fill({}),
      next_item: 0, results: [], reviewed_at: null, error_code: null as string | null };
    handler = path => {
      if (path === "test-drive") {
        run.error_code = "AI_CONFIGURATION_ERROR";
        return { ...run };
      }
      return { ...status(), testDrive: { ...run } };
    };
    wrap(<SyncSettings />);
    fireEvent.click(await screen.findByRole("button", { name: "Continue test drive" }));
    await screen.findByText(/OpenAI connection is not configured correctly/);
    expect(screen.getByText(/Your progress is saved/)).toBeTruthy();
    expect(requests.filter(r => r.path === "test-drive")).toHaveLength(1);
    expect(screen.queryByText(/Could not classify/)).toBeNull();
  });
  it("keeps sync disabled until the completed test drive is reviewed", async () => {
    wrap(<SyncSettings />);
    const enable = (await screen.findByRole("button", {
      name: "Enable sync",
    })) as HTMLButtonElement;
    expect(enable.disabled).toBe(true);
    fireEvent.click(enable);
    expect(requests.some((r) => r.body?.sync_enabled === true)).toBe(false);
  });
});
describe("Skipped as sales pitches", () => {
  // November 10 this year, at noon here, so it reads "Nov 10" anywhere.
  const nov10 = new Date(new Date().getFullYear(), 10, 10, 12).toISOString();
  const pitch = (n: number, change: Record<string, string> = {}) => ({
    conversation_id: `00000000-0000-4000-8000-0000000001${String(n).padStart(2, "0")}`,
    name: `Rep ${n}`,
    email: `rep${n}@leadlists.example`,
    subject: `Pitch ${n}`,
    at: nov10,
    ...change,
  });
  const pat = pitch(1, {
    name: "Pat Pitch",
    email: "pat@pressfirm.example",
    subject: "Media feature about Amaru?",
  });
  const nameless = pitch(2, {
    name: "",
    email: "quiet@nameless.example",
    subject: "Quick question",
  });
  /** The list pages through `all`, 20 at a time, from its own address.
   * Settings' own answer carries none of them. */
  function pitchesAre(all: ReturnType<typeof pitch>[]) {
    pitchAnswer = (path) => {
      const offset = Number(path.split("=")[1]);
      return { items: all.slice(offset, offset + 20), total: all.length };
    };
  }
  /** The section, once its own first load has answered: rows, the empty
   * line or an error. */
  const section = async () => {
    const list = within(
      (
        await screen.findByRole("heading", { name: "Skipped as sales pitches" })
      ).closest("section") as HTMLElement,
    );
    await waitFor(() =>
      expect(
        list.queryAllByRole("listitem").length > 0 ||
          !!list.queryByText("No pitches skipped yet.") ||
          !!list.queryByRole("alert"),
      ).toBe(true),
    );
    return list;
  };
  const rows = (list: ReturnType<typeof within>): string[] =>
    list
      .queryAllByRole("listitem")
      .map((row: HTMLElement) => row.textContent ?? "");
  it("lists rows with the exact copy", async () => {
    pitchesAre([pat, nameless]);
    wrap(<SyncSettings />);
    const list = await section();
    expect(
      list.getByText(
        "People you've never written to who emailed to sell you something. They aren't in People or on Today. Reply to one, or press Track, and it's tracked like any other email.",
      ),
    ).toBeTruthy();
    expect(rows(list)).toEqual([
      "Pat Pitch · pat@pressfirm.example" +
        "Media feature about Amaru? · Nov 10" +
        "Track",
      // No name: the address alone.
      "quiet@nameless.example" + "Quick question · Nov 10" + "Track",
    ]);
    // The address is the muted part. On a phone the dot stays with the
    // address it introduces and the date stays in one piece (crm.css keeps
    // each of these from wrapping), and an address wraps between its parts.
    const address = list.getByText(
      (_, el) =>
        !!el?.classList.contains("crm-pitch-address") &&
        el.textContent === "· pat@pressfirm.example",
    );
    expect(address.className).toContain("crm-muted");
    expect(address.innerHTML).toBe(
      "· <span>pat@<wbr>pressfirm<wbr>.example</span>",
    );
    expect(
      list.getAllByText("· Nov 10").map((el) => el.className),
    ).toEqual(["crm-pitch-when", "crm-pitch-when"]);
    // No name: the address alone, wrapping the same way.
    expect(
      list
        .getAllByRole("listitem")[1]
        .querySelector("p")?.innerHTML,
    ).toBe("quiet@<wbr>nameless<wbr>.example");
    expect(list.getAllByRole("button", { name: "Track" })).toHaveLength(2);
    expect(list.queryByRole("button", { name: /^Show \d+ more$/ })).toBeNull();
    expect(list.queryByText("No pitches skipped yet.")).toBeNull();
  });
  it("loads its first page itself, not from Settings' answer", async () => {
    pitchesAre([pat]);
    wrap(<SyncSettings />);
    const list = await section();
    await waitFor(() => expect(rows(list)).toHaveLength(1));
    expect(requests.map((r) => r.path)).toContain("pitches?offset=0");
  });
  it("a failed first load shows the error and offers nothing", async () => {
    pitchAnswer = () =>
      Response.json(
        {
          error:
            "CRM could not complete this request. Try again; your saved records remain available.",
        },
        { status: 500 },
      );
    wrap(<SyncSettings />);
    const list = await section();
    expect((await list.findByRole("alert")).textContent).toBe(
      "CRM could not complete this request. Try again; your saved records remain available.",
    );
    expect(rows(list)).toEqual([]);
    expect(list.queryByRole("button")).toBeNull();
    expect(list.queryByText("No pitches skipped yet.")).toBeNull();
    // The rest of Settings is there as usual.
    expect(screen.getByRole("heading", { name: "Never track" })).toBeTruthy();
  });
  it("shows the empty line when there are none", async () => {
    pitchesAre([]);
    wrap(<SyncSettings />);
    const list = await section();
    expect(list.getByText("No pitches skipped yet.")).toBeTruthy();
    expect(rows(list)).toEqual([]);
    expect(list.queryByRole("button", { name: "Track" })).toBeNull();
  });
  it("Show n more loads the next page", async () => {
    const all = Array.from({ length: 45 }, (_, n) => pitch(n + 1));
    pitchesAre(all);
    wrap(<SyncSettings />);
    const list = await section();
    expect(rows(list)).toHaveLength(20);
    fireEvent.click(list.getByRole("button", { name: "Show 20 more" }));
    await waitFor(() => expect(rows(list)).toHaveLength(40));
    expect(requests.map((r) => r.path)).toContain("pitches?offset=20");
    fireEvent.click(list.getByRole("button", { name: "Show 5 more" }));
    await waitFor(() => expect(rows(list)).toHaveLength(45));
    expect(rows(list).map((row) => row.split(" · ")[0])).toEqual(
      all.map((p) => p.name),
    );
    expect(list.queryByRole("button", { name: /^Show \d+ more$/ })).toBeNull();
  });
  it("Track removes the row", async () => {
    const all = [pat, nameless];
    pitchesAre(all);
    let finish!: () => void;
    const base = handler;
    handler = (path, body) => {
      if (path !== "pitch-track") return base(path, body);
      return new Promise((resolve) => {
        finish = () => {
          // Tracked: the server lists it no more.
          all.splice(0, 1);
          resolve({ tracked: true });
        };
      });
    };
    wrap(<SyncSettings />);
    const list = await section();
    const track = list.getAllByRole("button", {
      name: "Track",
    })[0] as HTMLButtonElement;
    fireEvent.click(track);
    // Slow: the button can't be pressed twice.
    await waitFor(() => expect(track.disabled).toBe(true));
    expect(
      requests.filter((r) => r.path === "pitch-track").map((r) => r.body),
    ).toEqual([{ conversation_id: pat.conversation_id }]);
    await act(async () => finish());
    await waitFor(() =>
      expect(rows(list)).toEqual([
        "quiet@nameless.example" + "Quick question · Nov 10" + "Track",
      ]),
    );
  });
  it("a failed Track shows the error and keeps the row", async () => {
    pitchesAre([pat]);
    const base = handler;
    handler = (path, body) =>
      path === "pitch-track"
        ? Response.json(
            {
              error:
                "CRM could not complete this request. Try again; your saved records remain available.",
            },
            { status: 500 },
          )
        : base(path, body);
    wrap(<SyncSettings />);
    const list = await section();
    fireEvent.click(list.getByRole("button", { name: "Track" }));
    expect((await list.findByRole("alert")).textContent).toBe(
      "CRM could not complete this request. Try again; your saved records remain available.",
    );
    expect(rows(list)).toEqual([
      "Pat Pitch · pat@pressfirm.example" +
        "Media feature about Amaru? · Nov 10" +
        "Track",
    ]);
    expect(
      (list.getByRole("button", { name: "Track" }) as HTMLButtonElement)
        .disabled,
    ).toBe(false);
  });
});
describe("What was entered, in the same words", () => {
  const renewal = "00000000-0000-4000-8000-000000000005";
  // Settings' stages: two open ones as above, then Proposal and Not a fit.
  const stages = [
    ...config.stages,
    { key: "proposal", label: "Proposal", kind: "open" },
    { key: "not_a_fit", label: "Not a fit", kind: "lost" },
  ];
  const settings = () => ({ ...status(), config: { ...config, stages } });
  // It keeps a Target close date and a Next step date saved before they
  // left the forms. Motion keeps them, unseen.
  const training = {
    id: deal,
    name: "Acme training",
    company_id: company,
    company_name: "Example Organization",
    stage: "proposal",
    stage_label: "Proposal",
    pricing: "fixed",
    value_cents: 450000,
    currency: "USD",
    close_on: "2026-11-30",
    next_step: "Send the invite",
    next_step_on: "2026-10-30",
    notes: "",
    revision: 3,
    stageEvents: [],
  };
  /** Neither saved date, in any form a date takes on screen. */
  const noDates = (text: string | null) => {
    for (const shown of [
      "Target close date",
      "Next step date",
      "2026-11-30",
      "2026-10-30",
      dateLabel("2026-11-30"),
      dateLabel("2026-10-30"),
    ])
      expect(text).not.toContain(shown);
  };
  /** The same company's renewal, with nothing past its value filled in. */
  const bare = {
    ...training,
    id: renewal,
    name: "Acme renewal",
    close_on: null,
    next_step: null,
    next_step_on: null,
  };
  async function open(kind: "people" | "companies" | "deals", id: string) {
    wrap(
      <RecordLink kind={kind} id={id}>
        Open it
      </RecordLink>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Open it" }));
    return screen.findByRole("dialog", { name: "CRM record" });
  }
  it("shows neither of a deal's saved dates on its page or its board card", async () => {
    const base = handler;
    handler = (path, body) =>
      path === `records/deals/${deal}`
        ? training
        : path === `records/deals/${renewal}`
          ? bare
          : path === "settings"
            ? settings()
            : path === "board"
              ? {
                  stages,
                  totals: [
                    {
                      stage: "proposal",
                      count: 2,
                      value_cents: "900000",
                      currency: "USD",
                    },
                  ],
                  deals: [training, bare],
                }
              : base(path, body);
    const page = await open("deals", deal);
    await within(page).findByRole("heading", { name: "Acme training" });
    const facts = page.querySelector(".crm-record-facts") as HTMLElement;
    // In the field list's order, under the field list's labels.
    expect(
      [...facts.children].map((fact) => fact.firstChild?.textContent),
    ).toEqual(["Stage", "Value", "Next step"]);
    // The next step on its own, without the date it was saved with.
    expect(facts.lastElementChild!.textContent).toBe(
      "Next stepSend the invite",
    );
    noDates(page.textContent);
    cleanup();
    const empty = await open("deals", renewal);
    await within(empty).findByRole("heading", { name: "Acme renewal" });
    const none = empty.querySelector(".crm-record-facts") as HTMLElement;
    expect(none.textContent).not.toContain("Not set");
    expect(none.textContent).toContain("No next step yet");
    cleanup();

    wrap(<DealsView />);
    const card = (
      await screen.findByRole("button", { name: "Acme training" })
    ).closest("article")!;
    expect(
      [...card.querySelectorAll("small")].map((line) => line.textContent),
    ).toEqual(["Send the invite"]);
    noDates(card.textContent);
    const other = screen
      .getByRole("button", { name: "Acme renewal" })
      .closest("article")!;
    // An empty next step reads as it does on the deal's page.
    expect(other.textContent).toContain("No next step yet");
  });
  it("says each stage move in its stages' names, and a hand move once", async () => {
    const base = handler;
    const event = (id: string, more: object) => ({
      id,
      undone_at: null,
      created_at: "2026-10-20T14:00:00.000Z",
      ...more,
    });
    handler = (path, body) =>
      path === `records/deals/${deal}`
        ? {
            ...training,
            stageEvents: [
              event("e3", {
                from_stage: "exploring",
                to_stage: "not_a_fit",
                changed_by: "user",
                reason: null,
              }),
              // Saved, before hand moves went without one, with this reason.
              event("e2", {
                from_stage: "meeting",
                to_stage: "proposal",
                changed_by: "user",
                reason: "Moved by you",
              }),
              // To a stage Settings no longer has.
              event("e1", {
                from_stage: "exploring",
                to_stage: "pilot",
                changed_by: "ai",
                reason: "They asked for a trial",
              }),
            ],
          }
        : path === "settings"
          ? settings()
          : base(path, body);
    const page = await open("deals", deal);
    const history = (
      await within(page).findByRole("heading", { name: "Stage history" })
    ).closest("section")!;
    await waitFor(() =>
      expect(
        [...history.querySelectorAll("p")].map((p) => p.textContent!.trim()),
      ).toEqual([
        "Exploring → Not a fit · Moved by you",
        "Meeting → Proposal · Moved by you",
        "Exploring → pilot · Moved by AI: They asked for a trial Undo",
      ]),
    );
  });
  it("shows a company's category and priority, and its deals by their stages' names", async () => {
    const base = handler;
    handler = (path, body) =>
      path === `records/companies/${company}`
        ? {
            id: company,
            name: "Example Organization",
            notes: "",
            website: null,
            category: "Workforce",
            priority: "top10",
          }
        : path.startsWith(`records/deals?companyId=${company}`)
          ? {
              items: [
                { ...bare, stage: "not_a_fit", stage_label: "Not a fit" },
              ],
              total: 1,
              nextCursor: null,
            }
          : base(path, body);
    const page = await open("companies", company);
    const heading = await within(page).findByRole("heading", {
      name: "Example Organization",
    });
    expect(heading.closest("header")!.textContent).toContain(
      "Workforce · Priority: Top 10",
    );
    const deals = (
      await within(page).findByRole("heading", { name: /^Deals/ })
    ).closest("section")!;
    const row = (
      await within(deals).findByRole("button", { name: "Acme renewal" })
    ).closest(".crm-related-row")!;
    expect(row.textContent).toContain("Not a fit");
    expect(row.textContent).not.toContain("not_a_fit");
  });
  it("reads a person's relationship and priority in words", async () => {
    const base = handler;
    handler = (path, body) =>
      path === `records/people/${person}`
        ? {
            ...(base(path, body) as object),
            relationship: "prospect",
            category: "Workforce",
            priority: "top10",
          }
        : base(path, body);
    const page = await open("people", person);
    await within(page).findByText("Prospect · Workforce · Priority: Top 10");
  });
  it("exports deals with their stages' names, and neither saved date", async () => {
    const base = handler;
    handler = (path, body) =>
      path.startsWith("records/deals?")
        ? {
            items: [
              { ...training, stage: "not_a_fit", stage_label: "Not a fit" },
            ],
            total: 1,
            nextCursor: null,
          }
        : path === "settings"
          ? settings()
          : base(path, body);
    // jsdom has neither object URLs nor the download a link click starts.
    const files: Blob[] = [];
    Object.defineProperty(URL, "createObjectURL", {
      configurable: true,
      value: vi.fn((file: Blob) => {
        files.push(file);
        return "blob:deals";
      }),
    });
    Object.defineProperty(URL, "revokeObjectURL", {
      configurable: true,
      value: vi.fn(),
    });
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    try {
      wrap(<RecordsView kind="deals" />);
      await screen.findByRole("button", { name: "Acme training" });
      fireEvent.click(
        screen.getByRole("button", { name: "Export spreadsheet" }),
      );
      await waitFor(() => expect(files).toHaveLength(1));
      const text = new TextDecoder().decode(await files[0].arrayBuffer());
      const [header, row] = text
        .replace(/^﻿/, "")
        .split("\r\n")
        .map((line) => line.slice(1, -1).split('","'));
      const cell = (column: string) => row[header.indexOf(column)];
      expect(cell("stage")).toBe("Not a fit");
      expect(cell("next_step")).toBe("Send the invite");
      // In the field list's order: Currency, then Next step.
      expect(
        header.slice(
          header.indexOf("currency"),
          header.indexOf("next_step") + 1,
        ),
      ).toEqual(["currency", "next_step"]);
      expect(header).not.toContain("close_on");
      expect(header).not.toContain("next_step_on");
      noDates(text);
    } finally {
      Reflect.deleteProperty(URL, "createObjectURL");
      Reflect.deleteProperty(URL, "revokeObjectURL");
    }
  });
  it("lists deals with their next step, without its date, and their stages' names before Settings load", async () => {
    const base = handler;
    let release!: () => void;
    const loaded = new Promise<void>((resolve) => (release = resolve));
    handler = async (path, body) => {
      if (path === "settings") {
        await loaded;
        return settings();
      }
      if (path.startsWith("records/deals?"))
        return {
          items: [
            { ...training, stage: "not_a_fit", stage_label: "Not a fit" },
          ],
          total: 1,
          nextCursor: null,
        };
      return base(path, body);
    };
    wrap(<RecordsView kind="deals" />);
    const row = () =>
      screen.getByRole("button", { name: "Acme training" }).closest("tr")!;
    await screen.findByRole("button", { name: "Acme training" });
    expect(within(row()).queryByRole("combobox")).toBeNull();
    expect(row().textContent).toContain("Not a fit");
    expect(row().textContent).not.toContain("not_a_fit");
    expect(row().lastElementChild!.textContent).toBe("Send the invite");
    noDates(row().textContent);
    // Its sorts say what they sort deals by. Deals have no next step's date
    // to sort by now.
    expect(
      [
        ...(screen.getByLabelText("Sort records") as HTMLSelectElement).options,
      ].map((o) => [o.value, o.textContent]),
    ).toEqual([
      ["name", "Name"],
      ["last_contact", "Recently changed"],
    ]);
    release();
    await waitFor(() =>
      expect(
        (
          within(row()).getByLabelText(
            "Stage for Acme training",
          ) as HTMLSelectElement
        ).selectedOptions[0]?.textContent,
      ).toBe("Not a fit"),
    );
  });
  it("shows what an approved KITT change saved without a deal's saved dates", async () => {
    const base = handler;
    handler = (path, body) =>
      path === "jobs"
        ? [
            {
              id: "00000000-0000-4000-8000-0000000000f1",
              kind: "user_action",
              status: "done",
              input: {
                action: "edit",
                record_type: "deals",
                record_id: deal,
                fields: { next_step: "Send the invite" },
                reason: "Asked for it",
              },
              // The deal as the edit left it, every column.
              result_refs: { result: training },
              error_code: null,
              created_at: "2026-10-27T15:00:00.000Z",
            },
          ]
        : base(path, body);
    wrap(<JobsPanel />);
    fireEvent.click(await screen.findByText(/View result/));
    const result = document.querySelector(".crm-job details pre")!;
    expect(result.textContent).toContain('"next_step": "Send the invite"');
    expect(result.textContent).not.toMatch(/close_on|next_step_on/);
    noDates(result.textContent);
  });
  it("reads priorities and relationships in words in People", async () => {
    const base = handler;
    handler = (path, body) =>
      path.startsWith("records/people?")
        ? {
            items: [
              {
                id: person,
                name: "Sam Example",
                priority: "top10",
                category: "Workforce",
                followup_status: "none",
              },
            ],
            total: 1,
            nextCursor: null,
          }
        : base(path, body);
    wrap(<RecordsView kind="people" />);
    const row = (
      await screen.findByRole("button", { name: "Sam Example" })
    ).closest("tr")!;
    expect(row.textContent).toContain("Top 10 · Workforce");
    const options = (label: string) =>
      [...(screen.getByLabelText(label) as HTMLSelectElement).options].map(
        (o) => [o.value, o.textContent],
      );
    expect(options("Priority")).toEqual([
      ["", "All priorities"],
      ["top10", "Top 10"],
      ["high", "High"],
      ["medium", "Medium"],
      ["explore", "Explore"],
    ]);
    expect(options("Relationship").slice(0, 3)).toEqual([
      ["", "All relationships"],
      ["prospect", "Prospect"],
      ["customer", "Customer"],
    ]);
    // People sort by when you last talked and by their next follow-up.
    expect(
      [
        ...(screen.getByLabelText("Sort records") as HTMLSelectElement).options,
      ].map((o) => o.textContent),
    ).toEqual(["Name", "Last contact", "Next follow-up"]);
  });
});
