/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type { FullMessage, InboxMessage } from "@/lib/google-gmail";
import type { TodayRow } from "@/lib/crm/types";
import { CrmProvider } from "../CrmProvider";
import { TodayView } from "../TodayView";
import { TodayCard } from "../TodayCard";
import { todayBuckets } from "@/lib/crm/types";
import {
  forgetLoadedThread,
  forgetLoadedThreads,
  latestPreview,
  loadFullThread,
  toThreadStackMessages,
} from "../TodayEmail";

const dana = '"Dana Reyes" <dana@brightlab.org>';
const me = "Arturo Natella <arturo@goamaru.com>";

function summary(
  message: Partial<InboxMessage> & Pick<InboxMessage, "id">,
): InboxMessage {
  return {
    threadId: "thread-1",
    from: dana,
    to: me,
    subject: "Pricing for the toolkit pilot",
    snippet: "",
    date: "Thu, 02 Oct 2026 09:00:00 -0400",
    isRead: true,
    labels: ["INBOX"],
    ...message,
  };
}

function full(
  message: Partial<FullMessage> & Pick<FullMessage, "id">,
): FullMessage {
  return {
    ...summary(message),
    body: "",
    attachments: [],
    messageId: `<${message.id}@mail.test>`,
    cc: "",
    ...message,
  };
}

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  forgetLoadedThreads();
});

describe("toThreadStackMessages", () => {
  // Run on a non-New-York clock (Vercel runs on UTC) so a time formatted
  // without the New York zone can't pass by matching this machine's zone.
  const originalTimeZone = process.env.TZ;
  beforeEach(() => {
    process.env.TZ = "UTC";
  });
  afterEach(() => {
    process.env.TZ = originalTimeZone;
  });

  it("names you as 'me', shows New York times, and leaves unsent drafts out", () => {
    const thread = [
      full({
        id: "m1",
        from: dana,
        to: me,
        snippet: "Thanks, reviewing with Sam",
        date: "Wed, 01 Oct 2026 10:00:00 -0400",
        labels: ["INBOX"],
      }),
      full({
        id: "m2",
        from: me,
        to: dana,
        cc: "Sam Ortiz <sam@brightlab.org>",
        snippet: "Here is the pricing",
        date: "Thu, 02 Oct 2026 09:05:00 -0400",
        labels: ["SENT"],
      }),
      full({
        id: "m3",
        from: me,
        to: dana,
        snippet: "unsent words",
        date: "Fri, 03 Oct 2026 08:00:00 -0400",
        labels: ["DRAFT"],
      }),
    ];

    expect(
      toThreadStackMessages(thread).map((message) => ({
        id: message.id,
        senderName: message.senderName,
        senderEmail: message.senderEmail,
        toLine: message.toLine,
        time: message.time,
      })),
    ).toEqual([
      {
        id: "m1",
        senderName: "Dana Reyes",
        senderEmail: "dana@brightlab.org",
        toLine: "to me",
        time: "Oct 1, 10:00 AM",
      },
      {
        id: "m2",
        senderName: "Arturo Natella",
        senderEmail: "arturo@goamaru.com",
        toLine: "to Dana Reyes",
        time: "Oct 2, 9:05 AM",
      },
    ]);
  });
});

describe("loadFullThread", () => {
  it("reads a conversation afresh once it is forgotten, whatever its last message", async () => {
    const fetchMock = vi.fn(async () => json([full({ id: "m1" })]));
    vi.stubGlobal("fetch", fetchMock);
    const reads = (threadId: string) =>
      fetchMock.mock.calls.filter(
        (call: unknown[]) => String(call[0]) === `/api/email/thread/${threadId}`,
      ).length;
    const before = "2026-10-12T20:12:00.000Z",
      after = "2026-10-13T09:00:00.000Z";

    await loadFullThread("thread-1", before);
    await loadFullThread("thread-1", after);
    await loadFullThread("thread-10", before);
    await loadFullThread("thread-1", before);
    expect(reads("thread-1")).toBe(2);

    forgetLoadedThread("thread-1");
    await loadFullThread("thread-1", before);
    await loadFullThread("thread-1", after);
    expect(reads("thread-1")).toBe(4);
    // Another conversation stays remembered, even one whose id starts the same.
    await loadFullThread("thread-10", before);
    expect(reads("thread-10")).toBe(1);
  });
});

describe("latestPreview", () => {
  it.each<[string, InboxMessage[], ReturnType<typeof latestPreview>]>([
    [
      "their newest message, with Gmail's entities decoded",
      [
        summary({ id: "a", snippet: "Older note" }),
        summary({
          id: "b",
          snippet: "Could you send pricing? We&#39;d like to start in spring.",
        }),
      ],
      {
        text: "Could you send pricing? We'd like to start in spring.",
        fromMe: false,
        hasDraft: false,
      },
    ],
    [
      "your own newest message",
      [
        summary({ id: "a", snippet: "Could you send pricing?" }),
        summary({
          id: "b",
          from: me,
          to: dana,
          labels: ["SENT"],
          snippet: "Sharing the overview",
        }),
      ],
      { text: "Sharing the overview", fromMe: true, hasDraft: false },
    ],
    [
      "the newest sent or received message, never an unsent draft, and says a draft waits",
      [
        summary({ id: "a", snippet: "Could you send pricing?" }),
        summary({
          id: "b",
          from: me,
          labels: ["DRAFT"],
          snippet: "half-written",
        }),
      ],
      { text: "Could you send pricing?", fromMe: false, hasDraft: true },
    ],
    [
      "nothing when only a draft exists",
      [summary({ id: "a", labels: ["DRAFT"], snippet: "draft" })],
      null,
    ],
    [
      "their message, never your own automatic reply to it",
      [
        summary({
          id: "a",
          from: "Jane Doe <jane@acme.example>",
          snippet: "Could we meet next week?",
        }),
        summary({
          id: "b",
          from: me,
          to: "Jane Doe <jane@acme.example>",
          labels: ["SENT"],
          subject: "Out of Office Re: Pricing for the toolkit pilot",
          snippet:
            "Thank you for your email. I am out of the office until March 9.",
        }),
      ],
      { text: "Could we meet next week?", fromMe: false, hasDraft: false },
    ],
    [
      "their automatic reply, which says when they're back",
      [
        summary({
          id: "a",
          from: me,
          to: "Jane Doe <jane@acme.example>",
          labels: ["SENT"],
          snippet: "Sharing the overview",
        }),
        summary({
          id: "b",
          from: "Jane Doe <jane@acme.example>",
          subject: "Automatic reply: Pricing for the toolkit pilot",
          snippet: "I am out of the office until March 9.",
        }),
      ],
      {
        text: "I am out of the office until March 9.",
        fromMe: false,
        hasDraft: false,
      },
    ],
  ])("previews %s", (_name, messages, want) => {
    expect(latestPreview(messages)).toEqual(want);
  });
});

describe("a card's preview (useThreadPreview)", () => {
  // Each test uses its own conversation id: previews are remembered for the
  // whole session, so a shared id would let one test answer another.
  function previewRow(threadId: string, lastMessageAt: string | null): TodayRow {
    return {
      id: `row-${threadId}`,
      kind: "conversation",
      title: "Pricing for the toolkit pilot",
      channel: "email",
      external_id: threadId,
      last_message_at: lastMessageAt,
      people: [{ id: "00000000-0000-4000-8000-000000000001", name: "Dana Reyes" }],
      not_sorted: false,
      bucket: "your_move",
      state: "your_move",
      due_on: null,
      nudge_number: 0,
      reason: "Reply needed",
    };
  }
  function cards(...rows: TodayRow[]) {
    return (
      <CrmProvider>
        <div id="crm-app">
          {rows.map((row) => (
            <TodayCard key={row.id} row={row} />
          ))}
        </div>
      </CrmProvider>
    );
  }
  /** What every words box on the screen says. */
  const words = () =>
    [...document.querySelectorAll(".crm-card-words")].map((box) => box.textContent);

  it("shows the newest message and asks Gmail again only when the conversation changes", async () => {
    const fetchMock = vi.fn(async () =>
      json([summary({ id: "b", snippet: "Could you send pricing for 40 seats?" })]),
    );
    vi.stubGlobal("fetch", fetchMock);

    const { rerender } = render(
      cards(previewRow("thread-changes", "2026-10-12T20:12:00.000Z")),
    );

    await waitFor(() =>
      expect(words()).toEqual(["Could you send pricing for 40 seats?"]),
    );
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/email/thread/thread-changes?view=summary",
      expect.anything(),
    );

    rerender(cards(previewRow("thread-changes", "2026-10-12T20:12:00.000Z")));
    expect(fetchMock).toHaveBeenCalledTimes(1);

    rerender(cards(previewRow("thread-changes", "2026-10-13T14:00:00.000Z")));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
  });

  it("labels a preview of your own message", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        json([
          summary({
            id: "b",
            from: me,
            to: dana,
            labels: ["SENT"],
            snippet: "Sharing the overview",
          }),
        ]),
      ),
    );

    render(cards(previewRow("thread-yours", null)));

    await waitFor(() => expect(words()).toEqual(["You: Sharing the overview"]));
    expect(document.querySelector(".crm-card-words .crm-card-you")?.textContent).toBe(
      "You:",
    );
    // The words, "You:" and all, are the box's name.
    expect(screen.getByRole("button", { name: "You: Sharing the overview" })).toBeTruthy();
  });

  it("stays quiet when Gmail can't provide a preview", async () => {
    const fetchMock = vi.fn(async () =>
      json({ error: "Failed to fetch thread" }, 503),
    );
    vi.stubGlobal("fetch", fetchMock);

    render(cards(previewRow("thread-unavailable", null)));

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(words()).toEqual([]);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("asks Gmail for at most two previews at a time", async () => {
    const pending: Array<(response: Response) => void> = [];
    const fetchMock = vi.fn(
      () => new Promise<Response>((resolve) => pending.push(resolve)),
    );
    vi.stubGlobal("fetch", fetchMock);

    render(
      cards(
        ...["q1", "q2", "q3", "q4"].map((id) => previewRow(`thread-${id}`, null)),
      ),
    );

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(fetchMock).toHaveBeenCalledTimes(2);

    pending.shift()!(json([summary({ id: "a", snippet: "First preview" })]));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));
    await waitFor(() => expect(words()).toEqual(["First preview"]));

    pending.splice(0).forEach((resolve) => resolve(json([])));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(4));
    pending.splice(0).forEach((resolve) => resolve(json([])));
  });

  it("reuses a preview it already has for the same message", async () => {
    const fetchMock = vi.fn(async () =>
      json([summary({ id: "a", snippet: "Kept from before" })]),
    );
    vi.stubGlobal("fetch", fetchMock);

    const first = render(
      cards(previewRow("thread-cached", "2026-10-12T20:12:00.000Z")),
    );
    await waitFor(() => expect(words()).toEqual(["Kept from before"]));
    first.unmount();

    render(cards(previewRow("thread-cached", "2026-10-12T20:12:00.000Z")));

    await waitFor(() => expect(words()).toEqual(["Kept from before"]));
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("holds off previews while Gmail asks Motion to wait", async () => {
    // Only the clock is faked, at a date long past, so the pause this test
    // starts is already over for every test that runs after it.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-01-05T12:00:00Z"));
    try {
      const fetchMock = vi.fn(async () =>
        json(
          {
            error: "Gmail asked Motion to wait 60 seconds.",
            code: "GMAIL_QUOTA_EXCEEDED",
            retryAfterSeconds: 60,
          },
          429,
        ),
      );
      vi.stubGlobal("fetch", fetchMock);

      render(cards(previewRow("thread-busy-1", null)));
      await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
      await new Promise((resolve) => setTimeout(resolve, 20));

      render(cards(previewRow("thread-busy-2", null)));
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(fetchMock).toHaveBeenCalledTimes(1);

      vi.setSystemTime(new Date("2026-01-05T12:01:01Z"));
      fetchMock.mockImplementation(async () =>
        json([summary({ id: "a", snippet: "Back again" })]),
      );
      render(cards(previewRow("thread-busy-3", null)));

      expect(await screen.findByText("Back again")).toBeTruthy();
      expect(fetchMock).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("Today email cards", () => {
  const row = {
    id: "00000000-0000-4000-8000-0000000000aa",
    kind: "conversation",
    title: "Pricing for the toolkit pilot",
    channel: "email",
    external_id: "thread-1",
    last_message_at: "2026-10-12T20:12:00.000Z",
    people: [{ id: "00000000-0000-4000-8000-000000000001", name: "Dana Reyes" }],
    not_sorted: false,
    bucket: "your_move",
    state: "your_move",
    due_on: "2026-10-13",
    nudge_number: 0,
    reason: "Reply needed",
    context: {
      elapsed: "Dana wrote yesterday.",
      summary: "Dana asked for pricing for 40 seats.",
      why: "She asked a question that needs your answer.",
    },
    draft_ids: [],
    deal_id: null,
  };
  const summaries = [
    summary({
      id: "m1",
      snippet: "Thanks, reviewing with Sam",
      date: "Wed, 01 Oct 2026 10:00:00 -0400",
    }),
    summary({
      id: "m2",
      snippet: "Could you send pricing for 40 seats?",
      date: "Sun, 12 Oct 2026 16:12:00 -0400",
    }),
  ];
  const thread = [
    full({
      id: "m1",
      snippet: "Thanks, reviewing with Sam",
      body: "<p>Thanks, reviewing with Sam. EARLIER-BODY-ONLY</p>",
      date: "Wed, 01 Oct 2026 10:00:00 -0400",
    }),
    full({
      id: "m2",
      snippet: "Could you send pricing for 40 seats?",
      body: "<p>Could you send pricing for 40 seats? I need numbers for our budget meeting on October 21.</p>",
      date: "Sun, 12 Oct 2026 16:12:00 -0400",
    }),
  ];

  function stubRoutes(threadResponse: () => Response) {
    const fetchMock = vi.fn<
      (url: RequestInfo | URL, init?: RequestInit) => Promise<Response>
    >(async (url) => {
      const path = String(url);
      const page = (items: unknown[]) => ({
        items,
        total: items.length,
        counts: { your_move: 1 },
        nextOffset: null,
      });
      // The Today screen loads every bucket's first page in one request.
      if (path === "/api/crm/today?view=overview")
        return json({
          buckets: Object.fromEntries(
            todayBuckets.map((bucket) => [
              bucket,
              page(bucket === "your_move" ? [row] : []),
            ]),
          ),
          counts: { your_move: 1 },
        });
      if (path.startsWith("/api/crm/today?bucket=your_move"))
        return json(page([row]));
      if (path.startsWith("/api/crm/today?"))
        return json({ items: [], total: 0, counts: {}, nextOffset: null });
      if (path === "/api/email/thread/thread-1?view=summary")
        return json(summaries);
      if (path === "/api/email/thread/thread-1") return threadResponse();
      return json({ items: [], total: 0, nextCursor: null });
    });
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
  }

  function renderToday() {
    return render(
      <CrmProvider>
        <div id="crm-app">
          <TodayView />
        </div>
      </CrmProvider>,
    );
  }

  it("shares Today's counts with the workspace menu", async () => {
    stubRoutes(() => json(thread));
    const shared: unknown[] = [];
    const listen = (event: Event) => shared.push((event as CustomEvent).detail);
    window.addEventListener("motion:crm-counts", listen);
    try {
      renderToday();
      await waitFor(() => expect(shared).toEqual([{ your_move: 1 }]));
    } finally {
      window.removeEventListener("motion:crm-counts", listen);
    }
  });

  it("opens the whole email on the card without sending anything or changing the follow-up", async () => {
    const fetchMock = stubRoutes(() => json(thread));
    renderToday();

    expect(
      await screen.findByText("Could you send pricing for 40 seats?"),
    ).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Show email" }));

    expect(
      await screen.findByText(
        /I need numbers for our budget meeting on October 21/,
      ),
    ).toBeTruthy();
    expect(screen.queryByText(/EARLIER-BODY-ONLY/)).toBeNull();
    const hide = screen.getByRole("button", { name: "Hide email" });
    expect(hide.getAttribute("aria-expanded")).toBe("true");

    fireEvent.click(hide);
    expect(
      screen.queryByText(/I need numbers for our budget meeting/),
    ).toBeNull();
    expect(
      fetchMock.mock.calls.every(
        ([, init]) => !init?.method || init.method === "GET",
      ),
    ).toBe(true);
  });

  it("explains when the email can't load and tries again", async () => {
    let fail = true;
    stubRoutes(() =>
      fail ? json({ error: "Failed to fetch thread" }, 500) : json(thread),
    );
    renderToday();

    fireEvent.click(await screen.findByRole("button", { name: "Show email" }));
    expect((await screen.findByRole("alert")).textContent).toContain(
      "Couldn't load this email",
    );

    fail = false;
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(
      await screen.findByText(
        /I need numbers for our budget meeting on October 21/,
      ),
    ).toBeTruthy();
  });

  // Red is for what is due and for Send.
  it("offers Try again in ink, not the red link", async () => {
    stubRoutes(() => json({ error: "Failed to fetch thread" }, 500));
    renderToday();

    fireEvent.click(await screen.findByRole("button", { name: "Show email" }));
    await screen.findByRole("alert");
    const again = screen.getByRole("button", { name: "Try again" });
    expect(again.classList.contains("crm-ink-link")).toBe(true);
    expect([...again.classList].filter((name) => /heat|accent|red|rose/.test(name))).toEqual([]);
  });

  it("lists the email's files on the card, each with its own Download", async () => {
    const withFiles = [
      thread[0],
      {
        ...thread[1],
        attachments: [
          {
            attachmentId: "att-slides",
            filename: "Workshop slides.pdf",
            mimeType: "application/pdf",
            size: 6 * 1024 * 1024,
            disposition: "attachment" as const,
          },
          {
            attachmentId: "att-form",
            filename: "Nomination form.docx",
            mimeType:
              "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            size: 40 * 1024,
          },
        ],
      },
    ];
    const fetchMock = stubRoutes(() => json(withFiles));
    const routes = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (url, init) =>
      String(url).includes("/attachments/")
        ? new Response(new Blob(["%PDF"]))
        : routes(url, init),
    );
    URL.createObjectURL = vi.fn(() => "blob:slides");
    URL.revokeObjectURL = vi.fn();
    const saved: string[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(
      function (this: HTMLAnchorElement) {
        saved.push(this.download);
      },
    );
    renderToday();

    fireEvent.click(await screen.findByRole("button", { name: "Show email" }));

    expect(await screen.findByText("Workshop slides.pdf")).toBeTruthy();
    expect(screen.getByText("Nomination form.docx")).toBeTruthy();
    expect(screen.getByText("6.0 MB • PDF")).toBeTruthy();
    expect(screen.getByText("40 KB • DOCX")).toBeTruthy();
    const downloads = screen.getAllByRole("button", { name: "Download" });
    expect(downloads).toHaveLength(2);

    fireEvent.click(downloads[0]);
    await waitFor(() => expect(saved).toEqual(["Workshop slides.pdf"]));
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/email/m2/attachments/att-slides",
    );
  });

  it("says so when a file won't download", async () => {
    const withFile = [
      thread[0],
      {
        ...thread[1],
        attachments: [
          {
            attachmentId: "att-slides",
            filename: "Workshop slides.pdf",
            mimeType: "application/pdf",
            size: 1024,
          },
        ],
      },
    ];
    const fetchMock = stubRoutes(() => json(withFile));
    const routes = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (url, init) =>
      String(url).includes("/attachments/")
        ? json({ error: "Failed to fetch attachment" }, 500)
        : routes(url, init),
    );
    vi.spyOn(console, "error").mockImplementation(() => {});
    renderToday();

    fireEvent.click(await screen.findByRole("button", { name: "Show email" }));
    fireEvent.click(await screen.findByRole("button", { name: "Download" }));

    expect((await screen.findByRole("alert")).textContent).toContain(
      "Couldn't download this file",
    );
  });

  it("opens the conversation in Email, where it can be archived or moved", async () => {
    stubRoutes(() => json(thread));
    const opened: unknown[] = [];
    const listen = (event: Event) =>
      opened.push((event as CustomEvent).detail);
    window.addEventListener("motion:crm-email", listen);
    try {
      renderToday();
      fireEvent.click(
        await screen.findByRole("button", { name: "Open in Email" }),
      );
      expect(opened).toEqual([
        expect.objectContaining({ threadId: "thread-1" }),
      ]);
    } finally {
      window.removeEventListener("motion:crm-email", listen);
    }
  });

  it("replies on the card instead of leaving for Email", async () => {
    stubRoutes(() => json(thread));
    const email = vi.fn();
    window.addEventListener("motion:crm-email", email);
    try {
      renderToday();
      fireEvent.click(await screen.findByRole("button", { name: "Reply" }));
      expect(await screen.findByRole("button", { name: "Send" })).toBeTruthy();
      expect(email).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener("motion:crm-email", email);
    }
  });
});
