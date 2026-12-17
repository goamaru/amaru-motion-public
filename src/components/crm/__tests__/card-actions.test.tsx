/** @vitest-environment jsdom */
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { CardActionRow } from "@/lib/crm/types";
import { CrmProvider } from "../CrmProvider";
import { useCardActions } from "../useCardActions";

/* The buttons Today's card and Home's card share (D37). What each press does is tested through Today's card; here,
   what the piece tells the card that draws it, and which buttons a row's facts allow. */

const danaId = "00000000-0000-4000-8000-000000000001";
const rowId = "00000000-0000-4000-8000-0000000000aa";

/** A reply he owes Dana: an email, sorted, their word last. */
const reply = (patch: Partial<CardActionRow> = {}): CardActionRow => ({
  id: rowId,
  kind: "conversation",
  title: "Pricing for the toolkit pilot",
  channel: "email",
  external_id: "thread-1",
  bucket: "your_move",
  not_sorted: false,
  last_inbound_at: "2026-11-16T15:00:00.000Z",
  replied_at: null,
  reminder_if_replied: "2026-11-24",
  deal_id: null,
  people: [{ id: danaId, name: "Dana Reyes" }],
  ...patch,
});

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });
}

type Call = { url: string; method: string; body: unknown };
let calls: Call[] = [];
const posts = () => calls.filter((call) => call.method === "POST").map((call) => [call.url, call.body]);

function stubServer(overrides: Record<string, () => Response | Promise<Response>> = {}) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      calls.push({ url, method, body: typeof init?.body === "string" ? JSON.parse(init.body) : init?.body });
      const key = `${method} ${url}`;
      if (overrides[key]) return overrides[key]();
      if (key === "POST /api/crm/followups") return json({ ok: true, undo_id: "undo-1" });
      if (key === "POST /api/crm/followups/undo-1/undo") return json({ ok: true });
      if (key === "POST /api/email/actions") return json({ ok: true });
      if (key === "GET /api/email/labels")
        return json([
          { id: "INBOX", name: "INBOX", type: "system" },
          { id: "Label_1", name: "Clients", type: "user" },
        ]);
      if (key === `GET /api/crm/never-track/conversation/${rowId}`)
        return json({ people: [{ id: danaId, name: "Dana Reyes", emails: ["dana@brightlab.org"], wrote: true }], domains: [] });
      if (key === "POST /api/crm/never-track/conversation")
        return json({ undo_id: "spam-1", entries: ["dana@brightlab.org"], blocked: ["dana@brightlab.org"] });
      if (key === "POST /api/crm/never-track/spam-1/undo") return json({ ok: true, reread: false });
      return json({});
    }),
  );
}

const QUIET = { open: false, bound: false, inOutbox: false };

/** A card in small: every button the piece hands over, its boxes, and the card's one error line. */
function Probe({
  row,
  replying = QUIET,
  openInEmail,
  describedBy,
  onChanged,
  onRestored,
}: {
  row: CardActionRow;
  replying?: { open: boolean; bound: boolean; inOutbox: boolean };
  openInEmail?: () => void;
  describedBy?: string;
  onChanged?: () => void;
  onRestored?: () => void;
}) {
  const [error, setError] = useState("");
  const actions = useCardActions({ row, replying, error, setError, openInEmail, describedBy, onChanged, onRestored });
  const email = row.kind === "conversation" && row.channel === "email";
  return (
    <article>
      {actions.snoozeButton}
      {actions.repliedElsewhereButton}
      {email ? actions.doneButton : actions.handledButton}
      {actions.noActionButton}
      {actions.notInterestedButton}
      {actions.hideButton}
      {actions.spamButton}
      {actions.mailButtons}
      {error && <p role="alert">{error}</p>}
      {actions.dialogs}
    </article>
  );
}

function renderProbe(props: Parameters<typeof Probe>[0]) {
  const onChanged = vi.fn();
  const onRestored = vi.fn();
  render(
    <CrmProvider>
      <div id="crm-app">
        <Probe onChanged={onChanged} onRestored={onRestored} {...props} />
      </div>
    </CrmProvider>,
  );
  return { onChanged, onRestored, card: screen.getByRole("article") };
}

const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
/** The names of the card's buttons, in the order they are drawn. */
const buttons = (card: HTMLElement) =>
  within(card)
    .getAllByRole("button")
    .map((button) => button.getAttribute("aria-label") ?? button.textContent);

beforeEach(() => {
  calls = [];
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("what the shared buttons tell their card", () => {
  it("tells the card when a press closed the item, and again when Undo put it back", async () => {
    stubServer();
    const { onChanged, onRestored } = renderProbe({ row: reply() });
    press("Done");
    // Not before it is saved: a card that goes early would be gone for a press that failed.
    expect(onChanged).not.toHaveBeenCalled();

    const toast = await screen.findByText("Done. It comes back if they write again.");
    expect(onChanged).toHaveBeenCalledTimes(1);
    expect(onRestored).not.toHaveBeenCalled();

    fireEvent.click(within(toast).getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(onRestored).toHaveBeenCalledTimes(1));
    expect(posts().map(([url]) => url)).toEqual(["/api/crm/followups", "/api/crm/followups/undo-1/undo"]);
  });

  it("says nothing to the card when the save fails, and says why on the card", async () => {
    stubServer({
      "POST /api/crm/followups": () =>
        json({ error: "You wrote last in this conversation, so their answer will still show. Use Done to stop reminders." }, 409),
    });
    const { onChanged } = renderProbe({ row: reply() });
    press("No action needed");

    expect((await screen.findByRole("alert")).textContent).toContain("You wrote last in this conversation");
    expect(onChanged).not.toHaveBeenCalled();
    // The buttons work again.
    expect(screen.getByRole("button", { name: "Done" })).toHaveProperty("disabled", false);
  });

  it("tells the card after Delete, and after its Undo", async () => {
    stubServer();
    const { onChanged, onRestored } = renderProbe({ row: reply() });
    press("Delete");

    const toast = await screen.findByText("Deleted. You won't be reminded about this conversation again.");
    expect(onChanged).toHaveBeenCalledTimes(1);
    fireEvent.click(within(toast).getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(onRestored).toHaveBeenCalledTimes(1));
    expect(posts().map(([url, body]) => [url, (body as { action: string }).action ?? null])).toEqual([
      ["/api/email/actions", "trash"],
      ["/api/crm/followups", "done"],
      ["/api/email/actions", "untrash"],
      ["/api/crm/followups/undo-1/undo", null],
    ]);
  });

  it("keeps quiet when Gmail took the email but the card couldn't be closed", async () => {
    stubServer({ "POST /api/crm/followups": () => json({ error: "The CRM is busy." }, 503) });
    const { onChanged } = renderProbe({ row: reply() });
    press("Delete");

    const toast = await screen.findByText(/^The email is in Trash, but the card couldn't be marked done\./);
    expect(within(toast).getByRole("button", { name: "Undo" })).toBeTruthy();
    // The item is still open, so the card that drew it stays.
    expect(onChanged).not.toHaveBeenCalled();
  });

  it("doesn't count Move to folder as closing the card", async () => {
    stubServer();
    const { onChanged } = renderProbe({ row: reply() });
    press("Move to folder");
    const dialog = await screen.findByRole("dialog", { name: "Move to folder" });
    fireEvent.click(await within(dialog).findByRole("button", { name: /Clients/ }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Move" }));

    await screen.findByText("Moved to Clients in Gmail. The card stays here until you reply or close it.");
    expect(onChanged).not.toHaveBeenCalled();
  });

  it("tells the card when Spam marked them, and when its Undo brought them back", async () => {
    stubServer();
    const { onChanged, onRestored } = renderProbe({ row: reply() });
    press("Spam");
    const dialog = await screen.findByRole("dialog", { name: "Mark as spam?" });
    await within(dialog).findByRole("checkbox", { name: "Dana Reyes · dana@brightlab.org" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Mark as spam" }));

    const toast = await screen.findByText("dana@brightlab.org is blocked. Their email goes to Gmail's Spam.");
    expect(onChanged).toHaveBeenCalledTimes(1);
    fireEvent.click(within(toast).getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(onRestored).toHaveBeenCalledTimes(1));
  });

  it("tells the card when a snooze is saved", async () => {
    stubServer();
    const { onChanged } = renderProbe({ row: reply() });
    press("Snooze");
    const dialog = await screen.findByRole("dialog", { name: "Snooze follow-up" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Next week" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Snooze" }));

    await screen.findByText("Follow-up snoozed.");
    expect(onChanged).toHaveBeenCalledTimes(1);
  });
});

describe("which buttons a row's facts allow", () => {
  it("gives a reply he owes every button, with Open in Email when the card can open it", () => {
    stubServer();
    const { card } = renderProbe({ row: reply(), openInEmail: () => {} });
    expect(buttons(card)).toEqual([
      "Snooze",
      "Replied elsewhere",
      "Done",
      "No action needed",
      "Not interested",
      "Spam",
      "Move to folder",
      "Delete",
      "Open in Email",
    ]);
  });

  it("names its card to a screen reader on every button, when the card says how", () => {
    stubServer();
    render(
      <CrmProvider>
        <h3 id="card-title">Reply to Dana</h3>
        <Probe row={reply()} openInEmail={() => {}} describedBy="card-title" />
      </CrmProvider>,
    );
    const all = within(screen.getByRole("article")).getAllByRole("button");
    expect(all).toHaveLength(9);
    for (const button of all) expect(button.getAttribute("aria-describedby")).toBe("card-title");
  });

  it("adds nothing to a card that names itself another way", () => {
    stubServer();
    const { card } = renderProbe({ row: reply(), openInEmail: () => {} });
    for (const button of within(card).getAllByRole("button")) expect(button.hasAttribute("aria-describedby")).toBe(false);
  });

  it("offers no Open in Email without a way to open it", () => {
    stubServer();
    const { card } = renderProbe({ row: reply() });
    expect(buttons(card)).not.toContain("Open in Email");
    expect(buttons(card)).toContain("Delete");
  });

  it.each<[string, Partial<CardActionRow>, string[]]>([
    ["a follow-up, where he wrote last", { bucket: "follow_up", replied_at: "2026-11-10T15:00:00.000Z" }, ["Replied elsewhere", "No action needed"]],
    ["an email not sorted yet", { not_sorted: true }, ["Replied elsewhere"]],
    ["an email with no one on it", { people: [] }, ["Spam"]],
    ["an email Gmail holds no thread for", { external_id: undefined }, ["Replied elsewhere", "Move to folder", "Delete"]],
  ])("leaves out what doesn't fit %s", (_name, patch, missing) => {
    stubServer();
    const { card } = renderProbe({ row: reply(patch) });
    for (const name of missing) expect(buttons(card)).not.toContain(name);
    expect(buttons(card)).toContain("Done");
    expect(buttons(card)).toContain("Snooze");
  });

  it("gives a LinkedIn message Done, Not interested and Snooze, and Hide while it isn't sorted", () => {
    stubServer();
    const { card } = renderProbe({ row: reply({ channel: "linkedin", external_id: undefined, not_sorted: true }) });
    expect(buttons(card)).toEqual(["Snooze", "Done", "Not interested", "Hide"]);
  });

  it("gives a meeting recap Snooze and Done alone", () => {
    stubServer();
    const { card } = renderProbe({
      row: { id: "recap-1", kind: "meeting", title: "Program planning", bucket: "follow_up", people: [{ id: danaId, name: "Dana Reyes" }] },
    });
    expect(buttons(card)).toEqual(["Snooze", "Done"]);
  });

  it("takes Move and Delete away while a reply is in Outbox, and Delete while one is being written", () => {
    stubServer();
    const { card } = renderProbe({ row: reply(), replying: { open: false, bound: false, inOutbox: true } });
    expect(buttons(card)).not.toContain("Move to folder");
    expect(buttons(card)).not.toContain("Delete");
    cleanup();
    const writing = renderProbe({ row: reply(), replying: { open: true, bound: false, inOutbox: false } });
    expect(buttons(writing.card)).toContain("Move to folder");
    expect(buttons(writing.card)).not.toContain("Delete");
  });
});
