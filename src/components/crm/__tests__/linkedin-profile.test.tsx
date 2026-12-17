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
import type { ReactNode } from "react";
import { CrmProvider } from "../CrmProvider";
import { RecordForm } from "../RecordForm";
import { RecordDetail } from "../RecordBubble";
import type { UiRecord } from "../types";

/* A person's LinkedIn profile: shown and changed on Edit person, and taken off
   their record under "Known as". */

const person = "00000000-0000-4000-8000-000000000001";
const profile = (name: string) => `https://www.linkedin.com/in/${name}`;
let handler: (
  method: string,
  path: string,
  body: Record<string, unknown> | undefined,
) => unknown;
const requests: Array<{
  method: string;
  path: string;
  body: Record<string, unknown> | undefined;
}> = [];
const empty = { items: [], total: 0, nextCursor: null };
/** The server turning a request down, with its plain reason. */
const refusal = (status: number, error: string) =>
  Response.json({ error }, { status });
const writes = () => requests.filter((r) => r.method !== "GET");
function wrap(children: ReactNode) {
  return render(
    <CrmProvider>
      <div id="crm-app">{children}</div>
    </CrmProvider>,
  );
}
const sam = (
  identities = [
    { kind: "email", value: "sam@example.org" },
    { kind: "linkedin", value: profile("sam-old") },
  ],
): UiRecord => ({
  id: person,
  name: "Sam Example",
  title: "Director",
  company_id: null,
  notes: "",
  identities,
});
const linkedinBox = () =>
  screen.getByLabelText("LinkedIn profile") as HTMLInputElement;
const type = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const save = () =>
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
beforeEach(() => {
  requests.length = 0;
  handler = (method) =>
    method === "GET" ? empty : { id: person, name: "Sam Example" };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url, init) => {
      const path = String(url).replace("/api/crm/", "");
      const method = init?.method ?? "GET";
      const body = init?.body ? JSON.parse(init.body) : undefined;
      requests.push({ method, path, body });
      const result = await handler(method, path, body);
      return result instanceof Response
        ? result
        : new Response(JSON.stringify(result), {
            headers: { "Content-Type": "application/json" },
          });
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
describe("Edit person", () => {
  it("shows their LinkedIn profile, and saves the one typed in its place before the rest", async () => {
    handler = (method, path) =>
      path === `identity/${person}`
        ? { value: profile("sam-new") }
        : { id: person, name: "Sam Example" };
    const close = vi.fn();
    wrap(<RecordForm kind="people" record={sam()} onClose={close} />);
    expect(linkedinBox().value).toBe(profile("sam-old"));
    type("LinkedIn profile", "linkedin.com/in/sam-new");
    save();
    await waitFor(() => expect(close).toHaveBeenCalled());
    expect(writes()).toEqual([
      {
        method: "PATCH",
        path: `identity/${person}`,
        body: {
          kind: "linkedin",
          from: profile("sam-old"),
          to: "linkedin.com/in/sam-new",
        },
      },
      {
        method: "PATCH",
        path: `records/people/${person}`,
        // The record itself has no LinkedIn field; the server refuses one.
        body: expect.not.objectContaining({ linkedin: expect.anything() }),
      },
    ]);
  });
  it("takes their LinkedIn profile off when the box is cleared", async () => {
    handler = (method, path) =>
      path === `identity/${person}`
        ? { value: null }
        : { id: person, name: "Sam Example" };
    const close = vi.fn();
    wrap(<RecordForm kind="people" record={sam()} onClose={close} />);
    type("LinkedIn profile", "");
    save();
    await waitFor(() => expect(close).toHaveBeenCalled());
    expect(writes()[0]).toEqual({
      method: "PATCH",
      path: `identity/${person}`,
      body: { kind: "linkedin", from: profile("sam-old"), to: null },
    });
  });
  it("leaves their LinkedIn profile alone when the box isn't changed", async () => {
    const close = vi.fn();
    wrap(<RecordForm kind="people" record={sam()} onClose={close} />);
    type("Title", "Program director");
    save();
    await waitFor(() => expect(close).toHaveBeenCalled());
    expect(writes().map((r) => r.path)).toEqual([`records/people/${person}`]);
  });
  it("adds a LinkedIn profile for someone who has none", async () => {
    handler = (method, path) =>
      path === `identity/${person}`
        ? { value: profile("sam-new") }
        : { id: person, name: "Sam Example" };
    const close = vi.fn();
    wrap(
      <RecordForm
        kind="people"
        record={sam([{ kind: "email", value: "sam@example.org" }])}
        onClose={close}
      />,
    );
    expect(linkedinBox().value).toBe("");
    type("LinkedIn profile", "linkedin.com/in/sam-new");
    save();
    await waitFor(() => expect(close).toHaveBeenCalled());
    expect(writes()[0].body).toEqual({
      kind: "linkedin",
      from: null,
      to: "linkedin.com/in/sam-new",
    });
  });
  it("stays open with the server's plain reason, saving nothing else, when the link is refused", async () => {
    const reason = "That LinkedIn profile is already on Jo Rivera's record.";
    handler = (method, path) =>
      path === `identity/${person}`
        ? refusal(409, reason)
        : { id: person, name: "Sam Example" };
    const close = vi.fn();
    wrap(<RecordForm kind="people" record={sam()} onClose={close} />);
    type("Title", "Program director");
    type("LinkedIn profile", "linkedin.com/in/jo-rivera");
    save();
    expect((await screen.findByRole("alert")).textContent).toBe(reason);
    expect(writes().map((r) => r.path)).toEqual([`identity/${person}`]);
    expect(close).not.toHaveBeenCalled();
  });
  it("after a failed save, changes the profile it just saved rather than the one it opened with", async () => {
    let recordSaves = 0;
    handler = (method, path, body) => {
      if (path === `identity/${person}`)
        return { value: profile(String(body?.to).split("/in/")[1]) };
      if (path === `records/people/${person}` && ++recordSaves === 1)
        return refusal(500, "CRM could not complete this request.");
      return { id: person, name: "Sam Example" };
    };
    const close = vi.fn();
    wrap(<RecordForm kind="people" record={sam()} onClose={close} />);
    type("LinkedIn profile", "linkedin.com/in/sam-new");
    save();
    await screen.findByRole("alert");
    type("LinkedIn profile", "linkedin.com/in/sam-newer");
    save();
    await waitFor(() => expect(close).toHaveBeenCalled());
    expect(
      writes()
        .filter((r) => r.path === `identity/${person}`)
        .map((r) => r.body),
    ).toEqual([
      {
        kind: "linkedin",
        from: profile("sam-old"),
        to: "linkedin.com/in/sam-new",
      },
      {
        kind: "linkedin",
        from: profile("sam-new"),
        to: "linkedin.com/in/sam-newer",
      },
    ]);
  });
});
describe("Add person", () => {
  it("sends the LinkedIn profile with the new person, and leaves out boxes left blank", async () => {
    const close = vi.fn();
    wrap(<RecordForm kind="people" onClose={close} />);
    type("Name", "New Person");
    type("LinkedIn profile", "linkedin.com/in/new-person");
    type("Phone", "   ");
    save();
    await waitFor(() => expect(close).toHaveBeenCalled());
    expect(
      requests.find((r) => r.method === "POST" && r.path === "records/people")
        ?.body,
    ).toMatchObject({
      name: "New Person",
      identities: [{ kind: "linkedin", value: "linkedin.com/in/new-person" }],
    });
    expect(requests.some((r) => r.path.startsWith("identity/"))).toBe(false);
  });
});
describe("Known as, on their record", () => {
  /** Sam's record, served with whatever they're known by at the time. */
  function serveSam(identities: Array<{ kind: string; value: string }>) {
    handler = (method, path, body) => {
      if (method === "GET" && path === `records/people/${person}`)
        return { ...sam(identities), draft_ids: [], deals: [] };
      if (method === "PATCH" && path === `identity/${person}`) {
        identities = identities.filter(
          (i) => !(i.kind === body?.kind && i.value === body?.from),
        );
        return { value: null };
      }
      return method === "GET" ? empty : { ok: true };
    };
  }
  const rowOf = async (text: string) =>
    (await screen.findByText(text)).closest("p")!;
  it("takes a LinkedIn profile off with Remove", async () => {
    serveSam(sam().identities!);
    wrap(<RecordDetail kind="people" id={person} />);
    const row = await rowOf(profile("sam-old"));
    expect(row.textContent).toMatch(/^LinkedIn · /);
    fireEvent.click(within(row).getByRole("button", { name: "Remove" }));
    await waitFor(() =>
      expect(screen.queryByText(profile("sam-old"))).toBeNull(),
    );
    expect(writes()).toEqual([
      {
        method: "PATCH",
        path: `identity/${person}`,
        body: { kind: "linkedin", from: profile("sam-old"), to: null },
      },
    ]);
  });
  it("offers Remove for phone numbers, but not for emails, which sync files mail by", async () => {
    serveSam([
      { kind: "email", value: "sam@example.org" },
      { kind: "phone", value: "+16175550143" },
    ]);
    wrap(<RecordDetail kind="people" id={person} />);
    const phone = await rowOf("+16175550143");
    expect(within(phone).getByRole("button", { name: "Remove" })).toBeTruthy();
    const email = await rowOf("sam@example.org");
    expect(within(email).queryByRole("button", { name: "Remove" })).toBeNull();
  });
  it("names each type in Add identity, and its box says what to type", async () => {
    serveSam([{ kind: "email", value: "sam@example.org" }]);
    wrap(<RecordDetail kind="people" id={person} />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Add identity" }),
    );
    const types = screen.getByLabelText("Type");
    expect(
      within(types)
        .getAllByRole("option")
        .map((o) => o.textContent),
    ).toEqual(["Email", "LinkedIn", "Phone"]);
    fireEvent.change(types, { target: { value: "linkedin" } });
    type("LinkedIn profile", "linkedin.com/in/sam-new");
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    await waitFor(() =>
      expect(writes()).toEqual([
        {
          method: "POST",
          path: `identity/${person}`,
          body: { kind: "linkedin", value: "linkedin.com/in/sam-new" },
        },
      ]),
    );
  });
});
