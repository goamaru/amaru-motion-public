/** @vitest-environment jsdom */
import { useState } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { useNavigationHistory } from "@/lib/use-navigation-history";
import { EmailPhoneDrawer } from "../email-phone-drawer";
import { EmailPhoneSheet } from "../email-phone-sheets";

afterEach(cleanup);

function Harness() {
  const [page, setPage] = useState("inbox");
  const [drawer, setDrawer] = useState(false);
  const [more, setMore] = useState(false);
  const [move, setMove] = useState(false);
  const [pending, setPending] = useState(false);
  useNavigationHistory("email-history-test-page", page, (next) => setPage(next));
  return <>
    <h1>{page === "reader" ? "Workshop invitation" : page === "command" ? "Calendar" : "Inbox"}</h1>
    <button onClick={() => setPage("reader")}>Open email</button>
    <button onClick={() => setMore(true)}>Open actions</button>
    <button onClick={() => setDrawer(true)}>Open folders</button>
    <EmailPhoneSheet open={more} onClose={() => setMore(false)} title="Conversation actions">
      <button onClick={() => { setMore(false); setMove(true); }}>Move to folder</button>
    </EmailPhoneSheet>
    <EmailPhoneSheet open={move} onClose={() => setMove(false)} title="Move to folder" locked={pending}>
      <button onClick={() => setPending(true)}>Choose Clients</button>
      <button onClick={() => { setPending(false); setMove(false); }}>Finish move</button>
    </EmailPhoneSheet>
    {page !== "command" && <EmailPhoneDrawer open={drawer} onClose={() => setDrawer(false)}
      activeFolder="inbox" activeLabelId={null} activeCategory="all" labels={[]}
      onSelectFolder={() => {}} onSelectLabel={() => {}} onSelectCategory={() => {}}
      onNavigate={(tab) => setPage(tab)}
      onRefresh={() => {}} refreshing={false} onEditSignature={() => {}} />}
  </>;
}

const historyIndex = () => window.history.state?.__motionNavigation?.index as number;

async function backTo(index: number) {
  await browserBack();
  await waitFor(() => expect(historyIndex()).toBe(index));
}

async function browserBack() {
  await act(async () => {
    const popped = new Promise<void>((resolve) => window.addEventListener("popstate", () => resolve(), { once: true }));
    window.history.back();
    await popped;
  });
}

describe("phone email overlays in Android/browser Back history", () => {
  it("closes the top overlay, consumes UI dismissal, replaces sibling sheets, and blocks Back during a move", async () => {
    render(<Harness />);
    const inboxIndex = historyIndex();
    fireEvent.click(screen.getByRole("button", { name: "Open email" }));
    await waitFor(() => expect(historyIndex()).toBe(inboxIndex + 1));
    const readerIndex = historyIndex();

    fireEvent.click(screen.getByRole("button", { name: "Open actions" }));
    await waitFor(() => expect(historyIndex()).toBe(readerIndex + 1));
    await backTo(readerIndex);
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Conversation actions" })).toBeNull());
    expect(screen.getByRole("heading", { name: "Workshop invitation" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Open actions" }));
    await waitFor(() => expect(historyIndex()).toBe(readerIndex + 1));
    fireEvent.click(within(screen.getByRole("dialog", { name: "Conversation actions" })).getByRole("button", { name: "Close" }));
    await waitFor(() => expect(historyIndex()).toBe(readerIndex));
    await backTo(inboxIndex);
    await waitFor(() => expect(screen.getByRole("heading", { name: "Inbox" })).toBeTruthy());

    fireEvent.click(screen.getByRole("button", { name: "Open email" }));
    await waitFor(() => expect(historyIndex()).toBe(readerIndex));
    fireEvent.click(screen.getByRole("button", { name: "Open actions" }));
    await waitFor(() => expect(historyIndex()).toBe(readerIndex + 1));
    fireEvent.click(within(screen.getByRole("dialog", { name: "Conversation actions" })).getByRole("button", { name: "Move to folder" }));
    await waitFor(() => expect(screen.getByRole("dialog", { name: "Move to folder" })).toBeTruthy());
    await backTo(readerIndex);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.getByRole("heading", { name: "Workshop invitation" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Open actions" }));
    await waitFor(() => expect(historyIndex()).toBe(readerIndex + 1));
    fireEvent.click(within(screen.getByRole("dialog", { name: "Conversation actions" })).getByRole("button", { name: "Move to folder" }));
    const moveSheet = await screen.findByRole("dialog", { name: "Move to folder" });
    fireEvent.click(within(moveSheet).getByRole("button", { name: "Choose Clients" }));
    await browserBack();
    await waitFor(() => expect(historyIndex()).toBe(readerIndex + 1));
    expect(screen.getByRole("dialog", { name: "Move to folder" })).toBeTruthy();
    expect((within(moveSheet).getByRole("button", { name: "Close" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(within(moveSheet).getByRole("button", { name: "Finish move" }));
    await waitFor(() => expect(historyIndex()).toBe(readerIndex));

    fireEvent.click(screen.getByRole("button", { name: "Open folders" }));
    await waitFor(() => expect(historyIndex()).toBe(readerIndex + 1));
    await backTo(readerIndex);
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Motion" })).toBeNull());
    expect(screen.getByRole("heading", { name: "Workshop invitation" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Open folders" }));
    await waitFor(() => expect(historyIndex()).toBe(readerIndex + 1));
    fireEvent.click(screen.getByRole("button", { name: "Close folders" }));
    await waitFor(() => expect(historyIndex()).toBe(readerIndex));
    await backTo(inboxIndex);
    await waitFor(() => expect(screen.getByRole("heading", { name: "Inbox" })).toBeTruthy());

    // Workspace navigation can unmount the drawer immediately. Its dismissal
    // must still be recorded, without an extra stale drawer stop on Back.
    fireEvent.click(screen.getByRole("button", { name: "Open folders" }));
    await waitFor(() => expect(historyIndex()).toBe(inboxIndex + 1));
    fireEvent.click(within(screen.getByRole("dialog", { name: "Motion" })).getByRole("button", { name: "Calendar" }));
    await waitFor(() => expect(screen.getByRole("heading", { name: "Calendar" })).toBeTruthy());
    await waitFor(() => expect(historyIndex()).toBe(inboxIndex + 1));
    await backTo(inboxIndex);
    await waitFor(() => expect(screen.getByRole("heading", { name: "Inbox" })).toBeTruthy());
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
