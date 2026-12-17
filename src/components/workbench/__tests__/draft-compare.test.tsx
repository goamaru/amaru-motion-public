// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { DraftCompare, parseThreadLines } from "../draft-compare";
import { CHECKS } from "@/lib/draft-writer/compare-checks";
import type { CompareDraft, CompareResult } from "@/lib/draft-writer/compare";

const STORAGE_KEY = "motion.draftCompare.threads";
const SAMPLES = [
  { id: "s1", title: "Lunch request", row: "1" },
  { id: "s2", title: "Pricing question", row: "2" },
];

function draft(overrides: Partial<CompareDraft> = {}): CompareDraft {
  return { draft: "Hello", heldTimes: [], ms: 5400, firstTextMs: 2100, checks: [], ...overrides };
}
function result(id: string, overrides: Partial<CompareResult> = {}): CompareResult {
  return {
    id,
    title: `Case ${id}`,
    asOf: "2026-11-02",
    replyingTo: { from: "Pat <pat@example.com>", subject: `Subject ${id}`, date: "2026-11-02" },
    old: draft({ draft: `old ${id}` }),
    new: draft({ draft: `new ${id}`, tokens: { input: 1200, output: 80 }, costUsd: 0.0123 }),
    ...overrides,
  };
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

type Post = { body: { case: { kind: string; id?: string; threadId?: string }; effort: string }; signal: AbortSignal };
function stubFetch(onPost: (post: Post) => Promise<Response> | Response) {
  const posts: Post[] = [];
  const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
    if (!init || init.method !== "POST") return json({ samples: SAMPLES });
    const post = { body: JSON.parse(String(init.body)), signal: init.signal as AbortSignal };
    posts.push(post);
    return onPost(post);
  });
  vi.stubGlobal("fetch", fetchMock);
  return posts;
}

beforeEach(() => localStorage.clear());
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("parseThreadLines", () => {
  it("parses thread lines with a message id and notes", () => {
    expect(parseThreadLines("18c2a/18c3b | Thank her for the deck\n18d00")).toEqual([
      { kind: "thread", threadId: "18c2a", messageId: "18c3b", notes: "Thank her for the deck" },
      { kind: "thread", threadId: "18d00" },
    ]);
  });
  it("skips blank lines and lines with no id", () => {
    expect(parseThreadLines("\n  \n | just notes\n  abc  ")).toEqual([{ kind: "thread", threadId: "abc" }]);
  });
});

describe("DraftCompare", () => {
  it("runs each case in turn and shows both drafts with their checks", async () => {
    let release: (response: Response) => void = () => {};
    const posts = stubFetch(({ body }) => {
      if (body.case.id === "s1") {
        return Promise.resolve(
          json(
            result("s1", {
              old: draft({ draft: "old s1", checks: [{ name: CHECKS.strays, ok: false, detail: "Invented 3 PM" }] }),
              new: draft({ draft: "new s1", checks: [{ name: CHECKS.voice, ok: true }], costUsd: 0.01 }),
            })
          )
        );
      }
      return new Promise<Response>((resolve) => (release = resolve));
    });
    render(<DraftCompare />);
    await screen.findByRole("button", { name: "Run made-up cases" });
    fireEvent.click(screen.getByRole("button", { name: "Run made-up cases" }));
    await screen.findByText("new s1");
    expect(screen.getByText("old s1")).toBeTruthy();
    expect(screen.getByText(/✗ No invented times or links/)).toBeTruthy();
    expect(screen.getByText(/Invented 3 PM/)).toBeTruthy();
    expect(screen.getByText(/✓ His voice/)).toBeTruthy();
    await waitFor(() => expect(posts).toHaveLength(2));
    expect(posts.map((p) => p.body.case.id)).toEqual(["s1", "s2"]);
    expect(posts[0].body.effort).toBe("low");
    expect((screen.getByRole("button", { name: "Run made-up cases" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "Run my threads" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "Stop" }) as HTMLButtonElement).disabled).toBe(false);
    await act(async () => release(json(result("s2"))));
    await screen.findByText("new s2");
    await waitFor(() => expect((screen.getByRole("button", { name: "Stop" }) as HTMLButtonElement).disabled).toBe(true));
    expect(screen.getByText(/2 cases · invented times or links 1 today, 0 new · voice problems 0 today, 0 new/)).toBeTruthy();
    expect(screen.getByText(/new writer \$0\.0223$/)).toBeTruthy();
  });

  it("keeps his thread list in this browser", async () => {
    stubFetch(() => json(result("x")));
    const { unmount } = render(<DraftCompare />);
    fireEvent.change(screen.getByLabelText("Threads to compare"), { target: { value: "18c2a | hi" } });
    expect(localStorage.getItem(STORAGE_KEY)).toBe("18c2a | hi");
    unmount();
    render(<DraftCompare />);
    await waitFor(() => expect((screen.getByLabelText("Threads to compare") as HTMLTextAreaElement).value).toBe("18c2a | hi"));
  });

  it("Stop ends the run after the request in flight", async () => {
    const posts = stubFetch(
      ({ signal }) =>
        new Promise<Response>((_, reject) => {
          signal.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
        })
    );
    render(<DraftCompare />);
    fireEvent.click(await screen.findByRole("button", { name: "Run made-up cases" }));
    await waitFor(() => expect(posts).toHaveLength(1));
    fireEvent.click(screen.getByRole("button", { name: "Stop" }));
    await screen.findByText("Stopped");
    expect(posts[0].signal.aborted).toBe(true);
    await new Promise((r) => setTimeout(r, 20));
    expect(posts).toHaveLength(1);
    expect((screen.getByRole("button", { name: "Run made-up cases" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("shows a failed case's own error and keeps going", async () => {
    stubFetch(({ body }) =>
      body.case.id === "s1" ? json({ error: "Thread not found." }, 400) : json(result("s2"))
    );
    render(<DraftCompare />);
    fireEvent.click(await screen.findByRole("button", { name: "Run made-up cases" }));
    await screen.findByText("Thread not found.");
    await screen.findByText("new s2");
  });

  it("ends the run on a 403 and shows the server's message", async () => {
    const posts = stubFetch(() => json({ error: "Only Motion's owner can open this." }, 403));
    render(<DraftCompare />);
    fireEvent.click(await screen.findByRole("button", { name: "Run made-up cases" }));
    await screen.findByText("Only Motion's owner can open this.");
    await new Promise((r) => setTimeout(r, 20));
    expect(posts).toHaveLength(1);
  });

  it("disables Run my threads until the box has a thread, then runs them with the thinking level", async () => {
    const posts = stubFetch(() => json(result("t")));
    render(<DraftCompare />);
    const run = await screen.findByRole("button", { name: "Run my threads" });
    expect((run as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Threads to compare"), { target: { value: "abc/def | note" } });
    fireEvent.change(screen.getByLabelText("Writer thinking"), { target: { value: "medium" } });
    fireEvent.click(run);
    await screen.findByText("You didn't reply to this one");
    expect(posts[0].body).toEqual({ case: { kind: "thread", threadId: "abc", messageId: "def", notes: "note" }, effort: "medium" });
  });

  it("shows what he sent, or why nothing, and counts errors and medians", async () => {
    stubFetch(({ body }) =>
      body.case.id === "s1"
        ? json(result("s1", { sent: "I sent this" }))
        : json(result("s2", { old: draft({ draft: "", error: "Writer failed", ms: 0, firstTextMs: 0 }) }))
    );
    render(<DraftCompare />);
    fireEvent.click(await screen.findByRole("button", { name: "Run made-up cases" }));
    await screen.findByText("Writer failed");
    expect(screen.getByText("I sent this")).toBeTruthy();
    expect(screen.getByText("Nothing sent (made-up case)")).toBeTruthy();
    expect(screen.getByText(/median first text 2\.1 s today, 2\.1 s new · median done 5\.4 s today, 5\.4 s new/)).toBeTruthy();
    expect(screen.getByText(/ · errors 1 today, 0 new/)).toBeTruthy();
  });

  it("shows email-derived text as plain text, never as HTML", async () => {
    stubFetch(() =>
      json(result("s1", { new: draft({ draft: "<b>bold</b>", heldTimes: ["<i>Mon</i>"], notice: "<u>n</u>" }) }))
    );
    const { container } = render(<DraftCompare />);
    fireEvent.click(await screen.findByRole("button", { name: "Run made-up cases" }));
    const [bold] = await screen.findAllByText("<b>bold</b>");
    expect(container.querySelector("b, i, u")).toBeNull();
    const column = bold.closest("section") as HTMLElement;
    expect(within(column).getByText("<i>Mon</i>")).toBeTruthy();
  });

  it("counts a failed case in the summary", async () => {
    stubFetch(({ body }) => (body.case.id === "s1" ? json({ error: "Nope." }, 400) : json(result("s2"))));
    render(<DraftCompare />);
    fireEvent.click(await screen.findByRole("button", { name: "Run made-up cases" }));
    await screen.findByText("new s2");
    expect(screen.getByText(/^2 cases · 1 failed · invented times or links 0 today, 0 new/)).toBeTruthy();
  });

  it("says so when the made-up cases don't load", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => json({ error: "x" }, 500)));
    render(<DraftCompare />);
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe("Couldn't load the made-up cases. Reload the page to try again.");
  });
});
