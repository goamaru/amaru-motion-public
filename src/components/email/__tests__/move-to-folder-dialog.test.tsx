/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import {
  MOVE_TIMEOUT_MS,
  MoveToFolderDialog,
  moveOutOfTrash,
  moveThread,
  moveToTrash,
} from "../move-to-folder-dialog";

/* Move to folder for one conversation, behind a Today card's button: Email's
   own move dialog, plus a way to make a folder that doesn't exist yet. */

type GmailLabel = { id: string; name: string; type: "system" | "user" };

const gmailLabels: GmailLabel[] = [
  { id: "INBOX", name: "INBOX", type: "system" },
  { id: "STARRED", name: "STARRED", type: "system" },
  { id: "Label_2", name: "Partnerships", type: "user" },
  { id: "Label_1", name: "Clients", type: "user" },
  { id: "CATEGORY_SOCIAL", name: "CATEGORY_SOCIAL", type: "system" },
];

const UNCONFIRMED =
  "Gmail didn't answer in time, so it may have moved anyway. Open it in Email to check, and try again if it's still in Inbox.";
/* Moving to Inbox itself: "still in Inbox" would describe a move that worked. */
const UNCONFIRMED_TO_INBOX =
  "Gmail didn't answer in time, so it may have moved anyway. Open it in Email to check, and try again if it hasn't moved.";
const SCOPE_MESSAGE =
  "Google permissions are out of date. Reconnect Google to grant Gmail write access.";

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

type Call = { url: string; method: string; body: unknown };
let calls: Call[] = [];
const actionCalls = () => calls.filter((call) => call.url === "/api/email/actions");
const labelCalls = () => calls.filter((call) => call.method === "POST" && call.url === "/api/email/labels");

/** The server as the dialog sees it; `overrides` answers a request its own way. */
function stubServer(
  overrides: Record<string, (init?: RequestInit) => Response | Promise<Response>> = {},
  labels: GmailLabel[] = gmailLabels,
) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : init?.body;
    calls.push({ url, method, body });
    const key = `${method} ${url}`;
    if (overrides[key]) return overrides[key](init);
    if (key === "GET /api/email/labels") return json(labels);
    if (key === "POST /api/email/labels") {
      return json({ id: "Label_9", name: (body as { name: string }).name, type: "user" }, 201);
    }
    if (key === "POST /api/email/actions") return json({ ok: true });
    throw new Error(`Unexpected request: ${key}`);
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function renderDialog(props: Partial<Parameters<typeof MoveToFolderDialog>[0]> = {}) {
  const onOpenChange = vi.fn();
  const onMoved = vi.fn();
  const view = render(
    <MoveToFolderDialog
      open
      threadId="thread-1"
      subject="Pricing for the toolkit pilot"
      onOpenChange={onOpenChange}
      onMoved={onMoved}
      {...props}
    />,
  );
  return { onOpenChange, onMoved, ...view };
}

const search = () => screen.getByRole("textbox", { name: "Search folders" });
const folderList = () => screen.findByRole("list", { name: "Folders" });
const rows = () => {
  const list = screen.queryByRole("list", { name: "Folders" });
  return list ? within(list).getAllByRole("listitem") : [];
};
const rowNames = () => rows().map((row) => row.querySelector("p")?.textContent);
const rowSubtitles = () => rows().map((row) => row.querySelectorAll("p")[1]?.textContent);
/** The row the Enter key and the Move button act on. */
const highlighted = () =>
  rows()
    .filter((row) => row.querySelector("button")?.getAttribute("aria-current") === "true")
    .map((row) => row.querySelector("p")?.textContent);
const type = (value: string) => fireEvent.change(search(), { target: { value } });
const press = (key: string) => fireEvent.keyDown(search(), { key });
const rowButton = (name: string | RegExp) => screen.getByRole("button", { name });
const moveButton = () => screen.getByRole("button", { name: /^Moving\.\.\.$|^Move$/ });

beforeEach(() => {
  calls = [];
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("the folders it offers", () => {
  it("offers Inbox and your own folders, not Gmail's filters", async () => {
    stubServer();
    renderDialog();

    await folderList();

    expect(rowNames()).toEqual(["Inbox", "Clients", "Partnerships"]);
    expect(rowSubtitles()).toEqual(["System folder", "Gmail label", "Gmail label"]);
    expect(screen.queryByText(/Starred|STARRED|CATEGORY_SOCIAL|Important/i)).toBeNull();
  });

  it("asks for the folders only once it is open", async () => {
    const fetchMock = stubServer();
    const { rerender, onOpenChange, onMoved } = renderDialog({ open: false });

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();

    rerender(
      <MoveToFolderDialog open threadId="thread-1" subject="x" onOpenChange={onOpenChange} onMoved={onMoved} />,
    );
    await folderList();
    expect(fetchMock).toHaveBeenCalledExactlyOnceWith("/api/email/labels", expect.anything());
  });

  it("says what it is for, and what it is moving", async () => {
    stubServer();
    renderDialog();

    const dialog = await screen.findByRole("dialog", { name: "Move to folder" });
    expect(dialog.textContent).toContain(
      "Choose a destination. A custom folder keeps the conversation out of Inbox.",
    );
    expect(dialog.textContent).toContain("Moving: Pricing for the toolkit pilot");
    expect(screen.getByRole("textbox", { name: "Search folders" }).getAttribute("placeholder")).toBe(
      "Search folders and labels...",
    );
  });

  it("names a conversation with no subject", async () => {
    stubServer();
    renderDialog({ subject: "   " });

    await folderList();

    expect(screen.getByRole("dialog").textContent).toContain("Moving: (No subject)");
  });

  it("starts with the search box ready to type in", async () => {
    stubServer();
    renderDialog();

    await folderList();

    await waitFor(() => expect(document.activeElement).toBe(search()));
  });

  it("says it is loading the folders while they come", async () => {
    let release: () => void = () => {};
    stubServer({
      "GET /api/email/labels": () =>
        new Promise<Response>((resolve) => {
          release = () => resolve(json(gmailLabels));
        }),
    });
    renderDialog();

    expect((await screen.findByText("Loading folders…")).textContent).toBe("Loading folders…");
    expect(moveButton()).toHaveProperty("disabled", true);

    release();
    await folderList();
    expect(screen.queryByText("Loading folders…")).toBeNull();
  });

  it("says so when your folders can't load, and tries again", async () => {
    let attempts = 0;
    stubServer({
      "GET /api/email/labels": () => (++attempts === 1 ? json({ error: "Failed to list labels" }, 500) : json(gmailLabels)),
    });
    renderDialog();

    await screen.findByText("Couldn't load your folders.");
    expect(screen.queryByRole("list", { name: "Folders" })).toBeNull();
    expect(moveButton()).toHaveProperty("disabled", true);

    fireEvent.click(screen.getByRole("button", { name: "Try again" }));

    await folderList();
    expect(rowNames()).toEqual(["Inbox", "Clients", "Partnerships"]);
    expect(screen.queryByText("Couldn't load your folders.")).toBeNull();
    expect(attempts).toBe(2);
  });

  it("treats a lost connection like any other failed load", async () => {
    stubServer({
      "GET /api/email/labels": () => {
        throw new TypeError("Failed to fetch");
      },
    });
    renderDialog();

    await screen.findByText("Couldn't load your folders.");
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  });

  it("gives up on folders that never come, rather than loading for good", async () => {
    stubServer({ "GET /api/email/labels": () => new Promise<Response>(() => {}) });
    vi.useFakeTimers({ shouldAdvanceTime: true });
    renderDialog();
    await screen.findByText("Loading folders…");

    await act(async () => {
      await vi.advanceTimersByTimeAsync(MOVE_TIMEOUT_MS);
    });

    expect(screen.getByText("Couldn't load your folders.")).toBeTruthy();
  });
});

describe("choosing a folder", () => {
  it("narrows the list as you type and moves with Enter", async () => {
    stubServer();
    const { onMoved, onOpenChange } = renderDialog();
    await folderList();

    type("part");

    expect(rowNames()).toEqual(["Partnerships", 'New folder "part"']);
    press("Enter");

    await waitFor(() => expect(onMoved).toHaveBeenCalledTimes(1));
    expect(actionCalls()).toHaveLength(1);
    expect(actionCalls()[0].method).toBe("POST");
    expect(actionCalls()[0].body).toEqual({
      threadId: "thread-1",
      targetType: "thread",
      action: "move",
      addLabelIds: ["Label_2"],
      removeLabelIds: ["INBOX"],
    });
    expect(onMoved).toHaveBeenCalledWith({ id: "Label_2", name: "Partnerships", type: "label" });
    expect(labelCalls()).toEqual([]);
    expect(onOpenChange).toHaveBeenCalledWith(false);
    // The card hears of the move before the dialog closes over it.
    expect(onMoved.mock.invocationCallOrder[0]).toBeLessThan(onOpenChange.mock.invocationCallOrder[0]);
  });

  it("matches the way Email's dialog does, by any word's start and without regard to case", async () => {
    stubServer({}, [
      ...gmailLabels,
      { id: "Label_5", name: "Grants & Funding", type: "user" },
    ]);
    renderDialog();
    await folderList();

    type("fund");

    expect(rowNames()).toEqual(["Grants & Funding", 'New folder "fund"']);
    type("GRANTS AND");
    expect(rowNames()).toEqual(["Grants & Funding", 'New folder "GRANTS AND"']);
  });

  it("puts the closest name first", async () => {
    stubServer({}, [
      ...gmailLabels,
      { id: "Label_6", name: "Alumni partners", type: "user" },
      { id: "Label_7", name: "Partners", type: "user" },
    ]);
    renderDialog();
    await folderList();

    type("partners");

    // The whole name, then a name that starts with it, then one that has it further in.
    expect(rowNames()).toEqual(["Partners", "Partnerships", "Alumni partners"]);
    expect(highlighted()).toEqual(["Partners"]);
  });

  it("says nothing matched, and still offers to make the folder", async () => {
    stubServer();
    renderDialog();
    await folderList();

    type("zzz");

    expect(screen.getByText('No folders matched "zzz".')).toBeTruthy();
    expect(rowNames()).toEqual(['New folder "zzz"']);
  });

  it("moves the highlight with the arrow keys, round the ends, and moves to what is highlighted", async () => {
    stubServer();
    const { onMoved } = renderDialog();
    await folderList();

    expect(highlighted()).toEqual([]);
    press("ArrowDown");
    expect(highlighted()).toEqual(["Inbox"]);
    press("ArrowDown");
    expect(highlighted()).toEqual(["Clients"]);
    press("ArrowUp");
    press("ArrowUp");
    expect(highlighted()).toEqual(["Partnerships"]);
    press("ArrowDown");
    expect(highlighted()).toEqual(["Inbox"]);
    press("ArrowDown");
    press("Enter");

    await waitFor(() => expect(onMoved).toHaveBeenCalledTimes(1));
    expect(onMoved).toHaveBeenCalledWith({ id: "Label_1", name: "Clients", type: "label" });
    expect(actionCalls()[0].body).toMatchObject({ addLabelIds: ["Label_1"], removeLabelIds: ["INBOX"] });
  });

  it("starts the arrow keys from the last folder when Up is the first key pressed", async () => {
    stubServer();
    renderDialog();
    await folderList();

    press("ArrowUp");

    expect(highlighted()).toEqual(["Partnerships"]);
  });

  it("chooses nothing for him before he types: Move is off, and Enter does nothing", async () => {
    stubServer();
    const { onMoved } = renderDialog();
    await folderList();

    expect(highlighted()).toEqual([]);
    expect(moveButton()).toHaveProperty("disabled", true);
    press("Enter");
    fireEvent.click(moveButton());
    expect(actionCalls()).toEqual([]);

    type("cli");
    expect(moveButton()).toHaveProperty("disabled", false);
    type("");
    expect(highlighted()).toEqual([]);
    expect(moveButton()).toHaveProperty("disabled", true);
    expect(onMoved).not.toHaveBeenCalled();
  });

  it("highlights the best match again when you type, whatever you had picked", async () => {
    stubServer();
    renderDialog();
    await folderList();
    press("ArrowDown");
    press("ArrowDown");
    press("ArrowDown");
    expect(highlighted()).toEqual(["Partnerships"]);

    type("c");

    expect(highlighted()).toEqual([rowNames()[0]]);
    expect(highlighted()).toEqual(["Clients"]);
  });

  it("picks a folder by clicking it, then moves with the Move button", async () => {
    stubServer();
    const { onMoved } = renderDialog();
    await folderList();

    fireEvent.click(rowButton(/Partnerships/));
    expect(highlighted()).toEqual(["Partnerships"]);
    expect(actionCalls()).toEqual([]);
    fireEvent.click(moveButton());

    await waitFor(() => expect(onMoved).toHaveBeenCalledTimes(1));
    expect(onMoved).toHaveBeenCalledWith({ id: "Label_2", name: "Partnerships", type: "label" });
  });

  it("moves to Inbox without taking anything off it", async () => {
    stubServer();
    const { onMoved } = renderDialog();
    await folderList();

    fireEvent.click(rowButton(/Inbox/));
    fireEvent.click(moveButton());

    await waitFor(() => expect(onMoved).toHaveBeenCalledTimes(1));
    expect(onMoved).toHaveBeenCalledWith({ id: "INBOX", name: "Inbox", type: "system" });
    expect(actionCalls()[0].body).toMatchObject({ addLabelIds: ["INBOX"], removeLabelIds: [] });
  });

  it("leaves with Escape and with Cancel, moving nothing", async () => {
    stubServer();
    const { onOpenChange, onMoved } = renderDialog();
    await folderList();

    press("Escape");
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    onOpenChange.mockClear();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(onMoved).not.toHaveBeenCalled();
    expect(actionCalls()).toEqual([]);
  });

  it("forgets what was typed once it has closed", async () => {
    stubServer();
    const { rerender, onOpenChange, onMoved } = renderDialog();
    await folderList();
    type("part");

    const props = { threadId: "thread-1", subject: "x", onOpenChange, onMoved };
    rerender(<MoveToFolderDialog open={false} {...props} />);
    rerender(<MoveToFolderDialog open {...props} />);
    await folderList();

    expect(search()).toHaveProperty("value", "");
    expect(rowNames()).toEqual(["Inbox", "Clients", "Partnerships"]);
  });

  it("gives focus back to the button that opened it", async () => {
    stubServer();
    function Opener() {
      const [open, setOpen] = useState(false);
      return (
        <>
          <button type="button" onClick={() => setOpen(true)}>
            Move to folder
          </button>
          <MoveToFolderDialog open={open} threadId="thread-1" subject="x" onOpenChange={setOpen} onMoved={() => {}} />
        </>
      );
    }
    render(<Opener />);
    const opener = screen.getByRole("button", { name: "Move to folder" });
    opener.focus();
    fireEvent.click(opener);
    await folderList();

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(opener));
  });
});

describe("moving", () => {
  it("says it may have moved anyway when Gmail doesn't answer in 15 seconds", async () => {
    stubServer({ "POST /api/email/actions": () => new Promise<Response>(() => {}) });
    const { onMoved, onOpenChange } = renderDialog();
    await folderList();
    type("part");

    vi.useFakeTimers({ shouldAdvanceTime: true });
    fireEvent.click(moveButton());
    await screen.findByRole("button", { name: "Moving..." });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(MOVE_TIMEOUT_MS - 1_000);
    });
    expect(screen.queryByRole("alert")).toBeNull();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });

    expect(screen.getByRole("alert").textContent).toBe(UNCONFIRMED);
    expect(screen.getByRole("dialog", { name: "Move to folder" })).toBeTruthy();
    expect(onMoved).not.toHaveBeenCalled();
    expect(onOpenChange).not.toHaveBeenCalled();
    // He can look, or try once more.
    expect(moveButton()).toHaveProperty("disabled", false);
    expect(screen.getByRole("button", { name: "Cancel" })).toHaveProperty("disabled", false);
  });

  it("asks him to check whether it moved, not whether it is still in Inbox, when a move to Inbox gets no answer", async () => {
    stubServer({ "POST /api/email/actions": () => new Promise<Response>(() => {}) });
    const { onMoved, onOpenChange } = renderDialog();
    await folderList();
    fireEvent.click(rowButton(/Inbox/));

    vi.useFakeTimers({ shouldAdvanceTime: true });
    fireEvent.click(moveButton());
    await screen.findByRole("button", { name: "Moving..." });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(MOVE_TIMEOUT_MS);
    });

    expect(screen.getByRole("alert").textContent).toBe(UNCONFIRMED_TO_INBOX);
    expect(screen.getByRole("alert").textContent).not.toContain("still in Inbox");
    expect(actionCalls()[0].body).toMatchObject({ addLabelIds: ["INBOX"], removeLabelIds: [] });
    expect(onMoved).not.toHaveBeenCalled();
    expect(onOpenChange).not.toHaveBeenCalled();
    // He can look, or try once more.
    expect(moveButton()).toHaveProperty("disabled", false);
  });

  it("shows Gmail's reason and stays open when the move fails", async () => {
    stubServer({
      "POST /api/email/actions": () => json({ error: SCOPE_MESSAGE, code: "GOOGLE_REAUTH_REQUIRED" }, 403),
    });
    const { onMoved, onOpenChange } = renderDialog();
    await folderList();
    type("part");

    press("Enter");

    expect((await screen.findByRole("alert")).textContent).toBe(SCOPE_MESSAGE);
    expect(onMoved).not.toHaveBeenCalled();
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog", { name: "Move to folder" })).toBeTruthy();
    expect(moveButton()).toHaveProperty("disabled", false);
  });

  it("clears the reason when he tries again and it works", async () => {
    let attempts = 0;
    stubServer({
      "POST /api/email/actions": () => (++attempts === 1 ? json({ error: "Gmail is busy." }, 500) : json({ ok: true })),
    });
    const { onMoved, onOpenChange } = renderDialog();
    await folderList();
    type("part");
    press("Enter");
    await screen.findByText("Gmail is busy.");

    press("Enter");

    await waitFor(() => expect(onMoved).toHaveBeenCalledTimes(1));
    expect(screen.queryByText("Gmail is busy.")).toBeNull();
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(actionCalls()).toHaveLength(2);
  });

  it("puts the reason away when he starts choosing again", async () => {
    stubServer({ "POST /api/email/actions": () => json({ error: "Gmail is busy." }, 500) });
    renderDialog();
    await folderList();
    type("part");
    press("Enter");
    await screen.findByText("Gmail is busy.");

    type("clie");
    expect(screen.queryByRole("alert")).toBeNull();

    press("Enter");
    await screen.findByText("Gmail is busy.");
    press("ArrowDown");
    expect(screen.queryByRole("alert")).toBeNull();

    press("Enter");
    await screen.findByText("Gmail is busy.");
    fireEvent.click(rowButton(/Clients/));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("tells him when nothing came back from the server at all", async () => {
    stubServer({
      "POST /api/email/actions": () => {
        throw new TypeError("Failed to fetch");
      },
    });
    renderDialog();
    await folderList();
    type("part");

    press("Enter");

    expect((await screen.findByRole("alert")).textContent).toBe("This email could not be moved. Please try again.");
  });

  it("waits for the answer: Move reads Moving..., nothing else can be pressed, and Escape stays shut", async () => {
    let answer: (response: Response) => void = () => {};
    stubServer({
      "POST /api/email/actions": () =>
        new Promise<Response>((resolve) => {
          answer = resolve;
        }),
    });
    const { onOpenChange, onMoved } = renderDialog();
    await folderList();
    type("part");
    expect(screen.getByRole("button", { name: "Close" })).toBeTruthy();

    press("Enter");
    press("Enter");
    fireEvent.click(await screen.findByRole("button", { name: "Moving..." }));
    press("Escape");

    expect(screen.getByRole("button", { name: "Moving..." })).toHaveProperty("disabled", true);
    expect(screen.getByRole("button", { name: "Cancel" })).toHaveProperty("disabled", true);
    // The corner Close would do nothing, so it is taken away.
    expect(screen.queryByRole("button", { name: "Close" })).toBeNull();
    expect(actionCalls()).toHaveLength(1);
    expect(onOpenChange).not.toHaveBeenCalled();

    answer(json({ ok: true }));
    await waitFor(() => expect(onMoved).toHaveBeenCalledTimes(1));
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
});

describe("moveThread", () => {
  it("files the conversation under the folder and takes it out of Inbox", async () => {
    stubServer();

    expect(await moveThread("thread-1", "Label_2")).toEqual({ ok: true });

    expect(actionCalls()).toHaveLength(1);
    expect(actionCalls()[0].body).toEqual({
      threadId: "thread-1",
      targetType: "thread",
      action: "move",
      addLabelIds: ["Label_2"],
      removeLabelIds: ["INBOX"],
    });
  });

  it("moves back to Inbox by taking the folder off", async () => {
    stubServer();

    expect(await moveThread("thread-1", "INBOX", "Label_2")).toEqual({ ok: true });

    expect(actionCalls()[0].body).toEqual({
      threadId: "thread-1",
      targetType: "thread",
      action: "move",
      addLabelIds: ["INBOX"],
      removeLabelIds: ["Label_2"],
    });
  });

  it("adds Inbox and takes nothing off when it is only told where to", async () => {
    stubServer();

    await moveThread("thread-1", "INBOX");

    expect(actionCalls()[0].body).toMatchObject({ addLabelIds: ["INBOX"], removeLabelIds: [] });
  });

  it("answers with the server's reason when it refuses", async () => {
    stubServer({ "POST /api/email/actions": () => json({ error: SCOPE_MESSAGE }, 403) });

    expect(await moveThread("thread-1", "Label_2")).toEqual({ ok: false, message: SCOPE_MESSAGE });
  });

  it("answers in plain words when the refusal has no reason", async () => {
    stubServer({ "POST /api/email/actions": () => new Response("Bad gateway", { status: 502 }) });

    expect(await moveThread("thread-1", "Label_2")).toEqual({
      ok: false,
      message: "This email could not be moved. Please try again.",
    });
  });

  it("answers in plain words when the request can't be made at all", async () => {
    stubServer({
      "POST /api/email/actions": () => {
        throw new TypeError("Failed to fetch");
      },
    });

    expect(await moveThread("thread-1", "Label_2")).toEqual({
      ok: false,
      message: "This email could not be moved. Please try again.",
    });
  });

  it("answers unconfirmed, not failed, when nothing comes back in 15 seconds", async () => {
    stubServer({ "POST /api/email/actions": () => new Promise<Response>(() => {}) });
    vi.useFakeTimers();

    const outcome = moveThread("thread-1", "Label_2");
    await vi.advanceTimersByTimeAsync(MOVE_TIMEOUT_MS);

    expect(MOVE_TIMEOUT_MS).toBe(15_000);
    await expect(outcome).resolves.toEqual({ ok: "unconfirmed" });
  });
});

/* Delete on a Today card: the whole conversation to Gmail's Trash, as Email's
   Delete sends it, and out again for Undo. */
describe("moveToTrash and moveOutOfTrash", () => {
  const DELETE_FAILED = "This email could not be deleted. Please try again.";
  const UNTRASH_FAILED = "This email could not be taken out of Trash. Please try again.";

  it("sends the whole conversation to Trash, as Email's Delete does", async () => {
    stubServer();

    expect(await moveToTrash("thread-1")).toEqual({ ok: true });

    expect(actionCalls().map((call) => call.body)).toEqual([
      { threadId: "thread-1", targetType: "thread", action: "trash" },
    ]);
  });

  it("takes it out of Trash again", async () => {
    stubServer();

    expect(await moveOutOfTrash("thread-1")).toEqual({ ok: true });

    expect(actionCalls().map((call) => call.body)).toEqual([
      { threadId: "thread-1", targetType: "thread", action: "untrash" },
    ]);
  });

  it("answers with the server's reason when it refuses", async () => {
    stubServer({ "POST /api/email/actions": () => json({ error: SCOPE_MESSAGE }, 403) });

    expect(await moveToTrash("thread-1")).toEqual({ ok: false, message: SCOPE_MESSAGE });
    expect(await moveOutOfTrash("thread-1")).toEqual({ ok: false, message: SCOPE_MESSAGE });
  });

  it("answers in plain words when the refusal has no reason, or nothing came back at all", async () => {
    stubServer({ "POST /api/email/actions": () => new Response("Bad gateway", { status: 502 }) });

    expect(await moveToTrash("thread-1")).toEqual({ ok: false, message: DELETE_FAILED });
    expect(await moveOutOfTrash("thread-1")).toEqual({ ok: false, message: UNTRASH_FAILED });

    stubServer({
      "POST /api/email/actions": () => {
        throw new TypeError("Failed to fetch");
      },
    });

    expect(await moveToTrash("thread-1")).toEqual({ ok: false, message: DELETE_FAILED });
    expect(await moveOutOfTrash("thread-1")).toEqual({ ok: false, message: UNTRASH_FAILED });
  });

  it("answers unconfirmed, not failed, when nothing comes back in 15 seconds", async () => {
    stubServer({ "POST /api/email/actions": () => new Promise<Response>(() => {}) });
    vi.useFakeTimers();

    const trashed = moveToTrash("thread-1");
    const back = moveOutOfTrash("thread-1");
    await vi.advanceTimersByTimeAsync(MOVE_TIMEOUT_MS);

    await expect(trashed).resolves.toEqual({ ok: "unconfirmed" });
    await expect(back).resolves.toEqual({ ok: "unconfirmed" });
  });

  it("waits out Gmail's limit with Move: once Gmail says to wait, neither asks it again until then", async () => {
    // An hour ago, so the wait is long over once this test ends.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() - 3_600_000);
    const limited =
      "Gmail is temporarily rate-limiting this mailbox. Wait 30 seconds, then try again. Unfinished changes have not been confirmed.";
    stubServer({
      "POST /api/email/actions": () =>
        json({ error: limited, code: "GMAIL_QUOTA_EXCEEDED", retryAfterSeconds: 30 }, 429),
    });

    expect(await moveThread("thread-1", "Label_2")).toEqual({ ok: false, message: limited });
    // The words Email gives while its own wait lasts.
    expect(await moveToTrash("thread-1")).toEqual({
      ok: false,
      message: "Gmail is temporarily rate-limiting this mailbox. Wait 30 seconds, then try again.",
    });
    expect(actionCalls()).toHaveLength(1);
  });
});

describe("a new folder", () => {
  it("offers a new folder for a name you don't have, and files the email there", async () => {
    stubServer();
    const { onMoved, onOpenChange } = renderDialog();
    await folderList();

    type("Grants");

    expect(rowNames()).toEqual(['New folder "Grants"']);
    expect(rowSubtitles()).toEqual(["Creates it in Gmail"]);
    press("Enter");

    await waitFor(() => expect(onMoved).toHaveBeenCalledTimes(1));
    expect(labelCalls()).toHaveLength(1);
    expect(labelCalls()[0].body).toEqual({ name: "Grants" });
    expect(actionCalls()).toHaveLength(1);
    expect(actionCalls()[0].body).toEqual({
      threadId: "thread-1",
      targetType: "thread",
      action: "move",
      addLabelIds: ["Label_9"],
      removeLabelIds: ["INBOX"],
    });
    // The folder is made before the email goes into it.
    expect(calls.map((call) => `${call.method} ${call.url}`)).toEqual([
      "GET /api/email/labels",
      "POST /api/email/labels",
      "POST /api/email/actions",
    ]);
    expect(onMoved).toHaveBeenCalledWith({ id: "Label_9", name: "Grants", type: "label" });
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("offers it last, below the folders that do match, and makes it from the Move button too", async () => {
    stubServer();
    const { onMoved } = renderDialog();
    await folderList();

    type("client");

    expect(rowNames()).toEqual(["Clients", 'New folder "client"']);
    fireEvent.click(rowButton(/New folder "client"/));
    expect(highlighted()).toEqual(['New folder "client"']);
    fireEvent.click(moveButton());

    await waitFor(() => expect(onMoved).toHaveBeenCalledTimes(1));
    expect(labelCalls()[0].body).toEqual({ name: "client" });
    expect(onMoved).toHaveBeenCalledWith({ id: "Label_9", name: "client", type: "label" });
  });

  it("picks the new folder with the arrow keys", async () => {
    stubServer();
    const { onMoved } = renderDialog();
    await folderList();
    type("client");

    press("ArrowDown");
    expect(highlighted()).toEqual(['New folder "client"']);
    press("Enter");

    await waitFor(() => expect(onMoved).toHaveBeenCalledTimes(1));
    expect(labelCalls()[0].body).toEqual({ name: "client" });
  });

  it("makes the folder under the name as typed, without the spaces round it", async () => {
    stubServer();
    renderDialog();
    await folderList();

    type("  Grants  ");

    expect(rowNames()).toEqual(['New folder "Grants"']);
    press("Enter");
    await waitFor(() => expect(labelCalls()).toHaveLength(1));
    expect(labelCalls()[0].body).toEqual({ name: "Grants" });
  });

  it("doesn't offer a new folder for a name you already have", async () => {
    stubServer();
    renderDialog();
    await folderList();

    type("clients");
    expect(rowNames()).toEqual(["Clients"]);
    expect(screen.queryByText(/New folder/)).toBeNull();

    type(" PARTNERSHIPS ");
    expect(rowNames()).toEqual(["Partnerships"]);
    type("Inbox");
    expect(rowNames()).toEqual(["Inbox"]);
  });

  it("doesn't offer one before there is anything typed, or before the folders have loaded", async () => {
    let release: () => void = () => {};
    stubServer({
      "GET /api/email/labels": () =>
        new Promise<Response>((resolve) => {
          release = () => resolve(json(gmailLabels));
        }),
    });
    renderDialog();
    await screen.findByText("Loading folders…");

    type("Grants");
    expect(screen.queryByText(/New folder/)).toBeNull();

    release();
    await folderList();
    expect(rowNames()).toEqual(['New folder "Grants"']);
    type("   ");
    expect(rowNames()).toEqual(["Inbox", "Clients", "Partnerships"]);
  });

  it("says why a new folder couldn't be made, and moves nothing", async () => {
    stubServer({
      "POST /api/email/labels": () => json({ error: "A folder with that name already exists." }, 409),
    });
    const { onMoved, onOpenChange } = renderDialog();
    await folderList();
    type("Grants");

    press("Enter");

    expect((await screen.findByRole("alert")).textContent).toBe("A folder with that name already exists.");
    expect(actionCalls()).toEqual([]);
    expect(onMoved).not.toHaveBeenCalled();
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(moveButton()).toHaveProperty("disabled", false);
  });

  it("shows the folder that turned out to exist, so he can pick it", async () => {
    let listing: GmailLabel[] = gmailLabels;
    stubServer({
      "GET /api/email/labels": () => json(listing),
      "POST /api/email/labels": () => {
        // Made in Gmail a moment ago, after the list on screen was read.
        listing = [...gmailLabels, { id: "Label_8", name: "Grants", type: "user" }];
        return json({ error: "A folder with that name already exists." }, 409);
      },
    });
    const { onMoved } = renderDialog();
    await folderList();
    type("Grants");
    press("Enter");

    await waitFor(() => expect(rowNames()).toEqual(["Grants"]));
    expect(screen.getByRole("alert").textContent).toBe("A folder with that name already exists.");
    expect(highlighted()).toEqual(["Grants"]);
    press("Enter");

    await waitFor(() => expect(onMoved).toHaveBeenCalledTimes(1));
    expect(onMoved).toHaveBeenCalledWith({ id: "Label_8", name: "Grants", type: "label" });
    expect(labelCalls()).toHaveLength(1);
  });

  it("keeps the new folder in the list, and says why, when it was made but the move failed", async () => {
    let moves = 0;
    stubServer({
      "POST /api/email/actions": () => (++moves === 1 ? json({ error: "Gmail is busy." }, 500) : json({ ok: true })),
    });
    const { onMoved, onOpenChange } = renderDialog();
    await folderList();
    type("Grants");

    press("Enter");

    expect((await screen.findByRole("alert")).textContent).toBe("Gmail is busy.");
    expect(onMoved).not.toHaveBeenCalled();
    expect(onOpenChange).not.toHaveBeenCalled();
    // The folder now exists, so it is a folder like any other: listed, picked, and no longer offered as new.
    expect(rowNames()).toEqual(["Grants"]);
    expect(rowSubtitles()).toEqual(["Gmail label"]);
    expect(highlighted()).toEqual(["Grants"]);
    type("");
    expect(rowNames()).toEqual(["Inbox", "Clients", "Grants", "Partnerships"]);

    // Trying again files the email there without making the folder a second time.
    type("Grants");
    press("Enter");
    await waitFor(() => expect(onMoved).toHaveBeenCalledTimes(1));
    expect(labelCalls()).toHaveLength(1);
    expect(actionCalls()).toHaveLength(2);
    expect(actionCalls()[1].body).toMatchObject({ addLabelIds: ["Label_9"], removeLabelIds: ["INBOX"] });
    expect(onMoved).toHaveBeenCalledWith({ id: "Label_9", name: "Grants", type: "label" });
  });

  it("tries the folder it made, not another with the same words, when the move is tried again", async () => {
    let moves = 0;
    stubServer(
      {
        "POST /api/email/actions": () => (++moves === 1 ? json({ error: "Gmail is busy." }, 500) : json({ ok: true })),
      },
      [...gmailLabels, { id: "Label_5", name: "Q and A", type: "user" }]
    );
    const { onMoved } = renderDialog();
    await folderList();
    // "Q&A" reads as the same words as the "Q and A" folder, which would be listed first.
    type("Q&A");
    expect(highlighted()).toEqual(["Q and A"]);
    press("ArrowDown");
    expect(highlighted()).toEqual(['New folder "Q&A"']);
    press("Enter");
    await screen.findByText("Gmail is busy.");

    expect(rowNames()).toEqual(["Q and A", "Q&A"]);
    expect(highlighted()).toEqual(["Q&A"]);
    press("Enter");

    await waitFor(() => expect(onMoved).toHaveBeenCalledTimes(1));
    expect(onMoved).toHaveBeenCalledWith({ id: "Label_9", name: "Q&A", type: "label" });
    expect(labelCalls()).toHaveLength(1);
  });

  it("says it may have moved anyway when the move to a new folder gets no answer", async () => {
    stubServer({ "POST /api/email/actions": () => new Promise<Response>(() => {}) });
    const { onMoved } = renderDialog();
    await folderList();
    type("Grants");
    vi.useFakeTimers({ shouldAdvanceTime: true });
    press("Enter");
    await screen.findByRole("button", { name: "Moving..." });
    await waitFor(() => expect(actionCalls()).toHaveLength(1));

    await act(async () => {
      await vi.advanceTimersByTimeAsync(MOVE_TIMEOUT_MS);
    });

    expect(screen.getByRole("alert").textContent).toBe(UNCONFIRMED);
    expect(onMoved).not.toHaveBeenCalled();
    expect(rowNames()).toEqual(["Grants"]);
  });

  it("stops waiting on a folder that never gets made, and says nothing has moved", async () => {
    stubServer({ "POST /api/email/labels": () => new Promise<Response>(() => {}) });
    const { onMoved } = renderDialog();
    await folderList();
    type("Grants");
    vi.useFakeTimers({ shouldAdvanceTime: true });
    press("Enter");
    await screen.findByRole("button", { name: "Moving..." });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(MOVE_TIMEOUT_MS);
    });

    expect(screen.getByRole("alert").textContent).toBe(
      "Gmail didn't answer in time, so the folder may have been made, but nothing has moved. Check the list, and try again.",
    );
    expect(actionCalls()).toEqual([]);
    expect(onMoved).not.toHaveBeenCalled();
    expect(moveButton()).toHaveProperty("disabled", false);
  });
});
