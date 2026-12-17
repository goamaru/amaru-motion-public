/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { CrmProvider } from "../CrmProvider";
import { SyncSettings } from "../SyncSettings";

/* Settings, Never track: an entry Spam on a Today card also blocked says so
   beside it (D36). Removing an entry is what unblocks it. */

type Entry = { kind: string; value: string; blocked?: boolean };
let excluded: Entry[] = [];
let posts: Array<{ path: string; body: unknown }> = [];
const status = () => ({
  config: {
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
    stages: [{ key: "exploring", label: "Exploring", kind: "open" }],
  },
  usage: {
    attempts: 0,
    unmeasured: 0,
    measured_usd: 0,
    reserved_usd: 0,
    input_tokens: "0",
    output_tokens: "0",
  },
  excluded,
  testDrive: null,
  sync: { state: null, queue: [], channels: [] },
});
const HELP =
  "Blocked: their new email also goes to Gmail's Spam. Removing one unblocks it.";

beforeEach(() => {
  posts = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      const path = String(url).replace("/api/crm/", "");
      if (init?.method === "POST")
        posts.push({ path, body: JSON.parse(String(init.body)) });
      return new Response(
        JSON.stringify(
          path === "settings"
            ? status()
            : // Settings' Skipped as sales pitches list (D35) reads its own
              // pages; none were skipped here.
              path.startsWith("pitches?")
              ? { items: [], total: 0 }
              : { ok: true },
        ),
        { headers: { "Content-Type": "application/json" } },
      );
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/** The Never track section, once Settings has loaded. */
async function neverTrack() {
  render(
    <CrmProvider>
      <div id="crm-app">
        <SyncSettings />
      </div>
    </CrmProvider>,
  );
  return (await screen.findByRole("heading", { name: "Never track" })).closest(
    "section",
  ) as HTMLElement;
}
/** The line for one entry: what it says, without its button. */
const lineOf = (section: HTMLElement, value: string) =>
  within(section).getByText(value).closest("p") as HTMLElement;
const wordsOf = (line: HTMLElement) =>
  line.textContent?.replace("Remove exclusion", "").trim();

describe("Settings, Never track", () => {
  it("says blocked beside an entry Spam blocked, and nothing beside the others", async () => {
    excluded = [
      { kind: "domain", value: "leadflow.io", blocked: false },
      { kind: "email", value: "deirdre@example.pro", blocked: true },
      // From a server that says nothing about blocking.
      { kind: "email", value: "sam@other.org" },
    ];
    const section = await neverTrack();
    expect(wordsOf(lineOf(section, "deirdre@example.pro"))).toBe(
      "deirdre@example.pro · blocked",
    );
    expect(wordsOf(lineOf(section, "leadflow.io"))).toBe("leadflow.io");
    expect(wordsOf(lineOf(section, "sam@other.org"))).toBe("sam@other.org");
    // What blocked means, and how to undo it.
    expect(within(section).getByText(HELP)).toBeTruthy();
  });

  it("says nothing about blocking while no entry is blocked", async () => {
    excluded = [{ kind: "domain", value: "leadflow.io", blocked: false }];
    const section = await neverTrack();
    expect(within(section).queryByText(HELP)).toBeNull();
    expect(within(section).queryByText(/blocked/i)).toBeNull();
  });

  it("removes a blocked entry as it removes any other, which is what unblocks it", async () => {
    excluded = [{ kind: "email", value: "deirdre@example.pro", blocked: true }];
    const section = await neverTrack();
    fireEvent.click(
      within(lineOf(section, "deirdre@example.pro")).getByRole("button", {
        name: "Remove exclusion",
      }),
    );
    await waitFor(() =>
      expect(posts).toEqual([
        {
          path: "never-track",
          body: { kind: "email", value: "deirdre@example.pro", remove: true },
        },
      ]),
    );
    // The server refuses a key it doesn't know: only these three are sent.
    expect(Object.keys(posts[0].body as object)).toEqual(["kind", "value", "remove"]);
  });
});
