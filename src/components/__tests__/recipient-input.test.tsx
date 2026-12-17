/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { useState } from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { RecipientInput } from "../recipient-input";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

type Source = "recent" | "client" | "mailbox" | "crm" | "contact";
const person = (name: string, email: string, source: Source) => ({ email, displayName: name, source });

/** Answers every suggestion request with these people, and keeps the requests. */
function serve(people: ReturnType<typeof person>[]): URL[] {
  const requests: URL[] = [];
  vi.stubGlobal("fetch", vi.fn(async (input: string) => {
    const url = new URL(input, "https://motion.example.test");
    requests.push(url);
    return new Response(JSON.stringify(people), { headers: { "Content-Type": "application/json" } });
  }));
  return requests;
}

function ToBox() {
  const [value, setValue] = useState("");
  return <RecipientInput id="to" value={value} onChange={setValue} />;
}

function type(text: string) {
  const box = screen.getByRole("textbox");
  fireEvent.focus(box);
  fireEvent.change(box, { target: { value: text, selectionStart: text.length } });
}

/** The suggestion row whose name and address read `label`. */
function row(label: string): HTMLElement {
  return screen.getByText(label).closest("div.flex.items-center.justify-between") as HTMLElement;
}

describe("the To box's suggestions", () => {
  it("asks for up to twelve people and lists every one", async () => {
    const twelve = Array.from({ length: 12 }, (_, i) => person(`Brian ${i}`, `b${i}@example.test`, "crm"));
    const requests = serve(twelve);
    render(<ToBox />);
    type("brian");
    await screen.findByText("Brian 11 <b11@example.test>");
    expect(requests.at(-1)?.searchParams.get("limit")).toBe("12");
  });

  it("says where each person came from, and lets only addresses saved in Motion be edited", async () => {
    serve([
      person("Brian Maddox", "bmallory@example.test", "contact"),
      person("Brian Ortiz", "bortiz@example.test", "crm"),
      person("Brian Eastman", "beisen@example.test", "mailbox"),
      person("Brianne Marlow", "bmarlow@example.test", "recent"),
    ]);
    render(<ToBox />);
    type("brian");
    await screen.findByText("Brian Maddox <bmallory@example.test>");
    expect(within(row("Brian Maddox <bmallory@example.test>")).getByText("Contact")).toBeTruthy();
    expect(within(row("Brian Ortiz <bortiz@example.test>")).getByText("CRM")).toBeTruthy();
    expect(within(row("Brian Eastman <beisen@example.test>")).getByText("History")).toBeTruthy();
    expect(within(row("Brianne Marlow <bmarlow@example.test>")).getByText("Recent")).toBeTruthy();
    expect(screen.getAllByRole("button", { name: /^Edit saved email/ })).toHaveLength(1);
  });

  it("keeps the list for what's typed now when an earlier one answers late", async () => {
    const answer = new Map<string, (people: ReturnType<typeof person>[]) => void>();
    vi.stubGlobal("fetch", vi.fn((input: string) => new Promise<Response>((resolve) => {
      const q = new URL(input, "https://motion.example.test").searchParams.get("q") ?? "";
      answer.set(q, (people) => resolve(new Response(JSON.stringify(people), { headers: { "Content-Type": "application/json" } })));
    })));
    render(<ToBox />);
    type("br");
    await waitFor(() => expect(answer.has("br")).toBe(true));
    type("brian");
    await waitFor(() => expect(answer.has("brian")).toBe(true));
    answer.get("brian")!([person("Brian Maddox", "bmallory@example.test", "crm")]);
    await screen.findByText("Brian Maddox <bmallory@example.test>");
    answer.get("br")!([person("Bradley Cole", "bcole@example.test", "crm")]);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(screen.queryByText("Bradley Cole <bcole@example.test>")).toBeNull();
    expect(screen.getByText("Brian Maddox <bmallory@example.test>")).toBeTruthy();
  });

  it("fills in the chosen person's name and address", async () => {
    serve([person("Brian Maddox", "bmallory@example.test", "contact")]);
    render(<ToBox />);
    type("brian");
    fireEvent.mouseDown(await screen.findByText("Brian Maddox <bmallory@example.test>"));
    expect((screen.getByRole("textbox") as HTMLInputElement).value).toBe("Brian Maddox <bmallory@example.test>, ");
  });
});
