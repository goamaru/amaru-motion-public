/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { CrmProvider } from "../CrmProvider";
import { RecordForm } from "../RecordForm";

/* Add person: adding someone new, someone whose email, LinkedIn link or phone
   is already on a record, someone with the same name, and someone Motion
   can't add. Add company: a company Motion already has by the name typed. */

const person = "00000000-0000-4000-8000-000000000001";
/** The Jo Rivera already in the CRM, at Acme. */
const namesake = "00000000-0000-4000-8000-000000000002";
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
const writes = () => requests.filter((r) => r.method !== "GET");
const scrollIntoView = vi.fn();
/** Whether the form scrolled to this message, which shows below the boxes. */
const scrolledTo = (message: HTMLElement) =>
  scrollIntoView.mock.contexts.some((node) =>
    (node as Element).contains(message),
  );
function wrap(children: ReactNode) {
  return render(
    <CrmProvider>
      <div id="crm-app">{children}</div>
    </CrmProvider>,
  );
}
/** A person's row as the server sends it back. */
const row = (fields: Record<string, unknown>) => ({
  id: person,
  user_id: "00000000-0000-4000-8000-0000000000aa",
  name: "Sam Example",
  normalized_name: "sam example",
  title: null,
  company_id: null,
  relationship: null,
  category: null,
  priority: null,
  notes: "",
  hidden: false,
  hidden_reason: null,
  locked_fields: [],
  source: "sync",
  last_contact_at: null,
  last_inbound_at: null,
  last_outbound_at: null,
  archived_at: null,
  merged_into: null,
  draft_ids: [],
  created_at: "2026-10-01T14:00:00.000Z",
  updated_at: "2026-10-02T14:00:00.000Z",
  ...fields,
});
/** Sam, after Arturo filled in the record. */
const sam = row({
  title: "Director",
  relationship: "customer",
  priority: "high",
  notes: "Pilot signed in September",
  locked_fields: ["notes", "priority", "relationship", "title"],
});
/** Jo, whom Motion kept hidden from an email, now shown in People. */
const jo = row({ name: "Jo Rivera", normalized_name: "jo rivera" });
const type = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const save = () =>
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
/** Jo typed in as someone new: name, email, Prospect and a note. */
function typeJo() {
  type("Name", "Jo Rivera");
  type("Email", "jo@acme.org");
  fireEvent.change(screen.getByLabelText("Relationship"), {
    target: { value: "prospect" },
  });
  type("Notes", "Met at the workforce summit");
}
/** What Add person sends for Jo, typed in as someone new. */
const joTyped = {
  name: "Jo Rivera",
  notes: "Met at the workforce summit",
  relationship: "prospect",
  identities: [{ kind: "email", value: "jo@acme.org" }],
};
/** The server's question when someone else has the name typed. */
const sameName = (fields: Record<string, unknown> = {}) => ({
  status: "same_name",
  person: {
    id: namesake,
    name: "Jo Rivera",
    hidden: false,
    company_name: "Acme",
    email: "jo@acme.org",
    ...fields,
  },
});
beforeEach(() => {
  requests.length = 0;
  handler = () => empty;
  scrollIntoView.mockReset();
  // jsdom does not implement scrollIntoView.
  Element.prototype.scrollIntoView = scrollIntoView;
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
describe("Add person", () => {
  it("leaves someone already in the CRM as they were", async () => {
    handler = (method, path) =>
      method === "POST" && path === "records/people"
        ? { ...sam, matched: true }
        : empty;
    const saved = vi.fn(),
      close = vi.fn();
    wrap(<RecordForm kind="people" onClose={close} onSaved={saved} />);
    type("Name", "Sam E.");
    type("Email", "sam@example.org");
    save();
    await waitFor(() => expect(close).toHaveBeenCalled());
    // Only the look-up: no edit that would blank Sam's notes and the rest.
    expect(writes()).toEqual([
      {
        method: "POST",
        path: "records/people",
        body: {
          name: "Sam E.",
          identities: [{ kind: "email", value: "sam@example.org" }],
          same_name: "ask",
        },
      },
    ]);
    expect(saved).toHaveBeenCalledWith(expect.objectContaining({ id: person }));
    await screen.findByText(
      "Sam Example is already in your CRM, so nothing was changed. Press Edit to add what you typed.",
    );
  });
  it("shows someone Motion kept hidden in People, and says what you typed wasn't saved", async () => {
    handler = (method, path) =>
      method === "POST" && path === "records/people"
        ? { ...jo, matched: true, was_hidden: true }
        : empty;
    const saved = vi.fn(),
      close = vi.fn();
    wrap(<RecordForm kind="people" onClose={close} onSaved={saved} />);
    typeJo();
    save();
    await waitFor(() => expect(close).toHaveBeenCalled());
    expect(writes().map((r) => `${r.method} ${r.path}`)).toEqual([
      "POST records/people",
    ]);
    expect(saved).toHaveBeenCalledWith(expect.objectContaining({ id: person }));
    await screen.findByText(
      "Jo Rivera was already in Motion, hidden from People. They show there now; press Edit to add what you typed.",
    );
  });
  it("opens someone deleted as they are, so they can be brought back", async () => {
    handler = (method, path) =>
      method === "POST" && path === "records/people"
        ? {
            ...row({ name: "Greg Alvarado" }),
            archived_at: "2026-10-22T03:00:00.000Z",
            matched: true,
          }
        : empty;
    const saved = vi.fn(),
      close = vi.fn();
    wrap(<RecordForm kind="people" onClose={close} onSaved={saved} />);
    type("Name", "Greg A");
    type("Email", "greg@wideviewcomm.com");
    save();
    await waitFor(() => expect(close).toHaveBeenCalled());
    expect(writes().map((r) => `${r.method} ${r.path}`)).toEqual([
      "POST records/people",
    ]);
    expect(saved).toHaveBeenCalledWith(expect.objectContaining({ id: person }));
    await screen.findByText(
      "Greg Alvarado was deleted, so nothing was changed. Press Bring back to restore them, then Edit to add what you typed.",
    );
  });
  it("adds someone new in one step, sending only the boxes filled in", async () => {
    handler = (method, path) =>
      method === "POST" && path === "records/people"
        ? { ...jo, matched: false }
        : empty;
    const saved = vi.fn(),
      close = vi.fn();
    wrap(<RecordForm kind="people" onClose={close} onSaved={saved} />);
    typeJo();
    save();
    await waitFor(() => expect(close).toHaveBeenCalled());
    // Title, company, category and priority were left empty, so they aren't
    // sent: Motion can fill them in later from Jo's email.
    expect(writes()).toEqual([
      {
        method: "POST",
        path: "records/people",
        body: { ...joTyped, same_name: "ask" },
      },
    ]);
    expect(saved).toHaveBeenCalledWith(expect.objectContaining({ id: person }));
    expect(screen.queryByText(/already/)).toBeNull();
  });
  it("after a failed save, Save again adds them with everything typed", async () => {
    let tries = 0;
    handler = (method, path) =>
      method === "POST" && path === "records/people"
        ? ++tries === 1
          ? Response.json(
              { error: "CRM could not complete this request." },
              { status: 500 },
            )
          : { ...jo, matched: false }
        : empty;
    const close = vi.fn();
    wrap(<RecordForm kind="people" onClose={close} />);
    typeJo();
    save();
    await screen.findByText("CRM could not complete this request.");
    expect(screen.getByLabelText("Notes")).toHaveProperty(
      "value",
      "Met at the workforce summit",
    );
    save();
    await waitFor(() => expect(close).toHaveBeenCalled());
    expect(writes().map((r) => r.body)).toEqual([
      { ...joTyped, same_name: "ask" },
      { ...joTyped, same_name: "ask" },
    ]);
  });
  it("says why it can't add someone, and keeps what was typed", async () => {
    const why =
      "dana@goamaru.com is an Amaru address, and Motion keeps Amaru people out of the CRM. To add them, use an email that isn't @goamaru.com.";
    handler = (method, path) =>
      method === "POST" && path === "records/people"
        ? Response.json({ error: why }, { status: 409 })
        : empty;
    const close = vi.fn();
    wrap(<RecordForm kind="people" onClose={close} />);
    type("Name", "Dana Cruz");
    type("Email", "dana@goamaru.com");
    type("Notes", "Runs the Boston cohort");
    save();
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe(why);
    // It scrolls once the message has shown, a moment after.
    await waitFor(() => expect(scrolledTo(alert)).toBe(true));
    // The form asks: the server says why instead of filing it somewhere.
    expect(writes()[0].body).toMatchObject({ same_name: "ask" });
    expect(close).not.toHaveBeenCalled();
    expect(screen.getByLabelText("Email")).toHaveProperty(
      "value",
      "dana@goamaru.com",
    );
    expect(screen.getByLabelText("Notes")).toHaveProperty(
      "value",
      "Runs the Boston cohort",
    );
    expect(screen.queryByText(/needs a look/)).toBeNull();
  });
  describe("when someone else has the name typed", () => {
    /** Jo typed in with an email the Jo in the CRM doesn't have. */
    function typeNewJo() {
      typeJo();
      type("Email", "jo@newco.org");
    }
    const newJo = {
      ...joTyped,
      identities: [{ kind: "email", value: "jo@newco.org" }],
    };
    it("asks whether it's someone else, and Add as someone new saves everything typed", async () => {
      handler = (method, path, body) =>
        method === "POST" && path === "records/people"
          ? body?.same_name === "new"
            ? { ...jo, matched: false }
            : sameName()
          : empty;
      const saved = vi.fn(),
        close = vi.fn();
      wrap(<RecordForm kind="people" onClose={close} onSaved={saved} />);
      typeNewJo();
      save();
      const question = await screen.findByRole("alert");
      expect(question.textContent).toBe(
        "You already have a Jo Rivera (Acme, jo@acme.org). Is this someone else?",
      );
      await waitFor(() =>
        expect(
          scrolledTo(screen.getByRole("button", { name: "Same person" })),
        ).toBe(true),
      );
      expect(close).not.toHaveBeenCalled();
      fireEvent.click(
        screen.getByRole("button", { name: "Add as someone new" }),
      );
      await waitFor(() => expect(close).toHaveBeenCalled());
      expect(writes().map((r) => r.body)).toEqual([
        { ...newJo, same_name: "ask" },
        { ...newJo, same_name: "new" },
      ]);
      expect(saved).toHaveBeenCalledWith(
        expect.objectContaining({ id: person }),
      );
    });
    it("Same person puts the email typed on the Jo you have, and opens them", async () => {
      handler = (method, path, body) =>
        method === "POST" && path === "records/people"
          ? body?.same_name === namesake
            ? { ...jo, id: namesake, matched: true }
            : sameName()
          : empty;
      const saved = vi.fn(),
        close = vi.fn();
      wrap(<RecordForm kind="people" onClose={close} onSaved={saved} />);
      typeNewJo();
      save();
      fireEvent.click(
        await screen.findByRole("button", { name: "Same person" }),
      );
      await waitFor(() => expect(close).toHaveBeenCalled());
      expect(writes().map((r) => r.body)).toEqual([
        { ...newJo, same_name: "ask" },
        { ...newJo, same_name: namesake },
      ]);
      expect(saved).toHaveBeenCalledWith(
        expect.objectContaining({ id: namesake }),
      );
      await screen.findByText(
        "jo@newco.org is now on Jo Rivera's record. Nothing else was changed; press Edit to add what you typed.",
      );
    });
    it("says when the Jo Motion has is hidden, and that Same person shows them in People", async () => {
      handler = (method, path, body) =>
        method === "POST" && path === "records/people"
          ? body?.same_name === namesake
            ? { ...jo, id: namesake, matched: true, was_hidden: true }
            : sameName({ hidden: true, company_name: null })
          : empty;
      const close = vi.fn();
      wrap(<RecordForm kind="people" onClose={close} />);
      typeNewJo();
      save();
      expect((await screen.findByRole("alert")).textContent).toBe(
        "Motion already has a Jo Rivera, hidden from People (jo@acme.org). Is this someone else?",
      );
      fireEvent.click(screen.getByRole("button", { name: "Same person" }));
      await waitFor(() => expect(close).toHaveBeenCalled());
      await screen.findByText(
        "Jo Rivera was already in Motion, hidden from People. They show there now, with jo@newco.org on their record; press Edit to add what you typed.",
      );
    });
    it("asks again after the name or an email changes, but not after a note", async () => {
      handler = (method, path) =>
        method === "POST" && path === "records/people" ? sameName() : empty;
      wrap(<RecordForm kind="people" onClose={vi.fn()} />);
      typeNewJo();
      save();
      await screen.findByRole("button", { name: "Same person" });
      type("Notes", "Met at the workforce summit, then again in Lowell");
      screen.getByRole("button", { name: "Same person" });
      type("Email", "jo.rivera@newco.org");
      expect(screen.queryByRole("button", { name: "Same person" })).toBeNull();
      expect(screen.queryByRole("alert")).toBeNull();
    });
  });
});
describe("Add company", () => {
  /** The Acme Inc already in Motion, and the copy Add anyway makes. */
  const acme = "00000000-0000-4000-8000-0000000000c1";
  const copy = "00000000-0000-4000-8000-0000000000c2";
  /** The server's answer when Motion has a company by the name typed. */
  const inMotion = {
    status: "same_name",
    company: { id: acme, name: "Acme Inc" },
  };
  /** What Add company sends for Acme Inc typed with two spaces. */
  const acmeTyped = {
    name: "Acme  Inc",
    notes: "",
    category: null,
    priority: null,
    website: null,
    description: "Workforce training",
  };
  function typeAcme() {
    type("Name", "Acme  Inc");
    type("What they do", "Workforce training");
  }
  it("says when Motion has the company already, and Open it opens that one", async () => {
    handler = (method, path) =>
      method === "POST" && path === "records/companies"
        ? inMotion
        : path === `records/companies/${acme}`
          ? { id: acme, name: "Acme Inc", notes: "", website: null }
          : empty;
    const close = vi.fn();
    wrap(<RecordForm kind="companies" onClose={close} />);
    typeAcme();
    save();
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Acme Inc is already in Motion.",
    );
    await waitFor(() =>
      expect(scrolledTo(screen.getByRole("button", { name: "Open it" }))).toBe(
        true,
      ),
    );
    expect(close).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Open it" }));
    expect(close).toHaveBeenCalled();
    await screen.findByRole("heading", { name: "Acme Inc" });
    // Nothing was added.
    expect(writes().map((r) => r.body)).toEqual([
      { ...acmeTyped, same_name: "ask" },
    ]);
  });
  it("Add anyway adds it, with everything typed", async () => {
    handler = (method, path, body) =>
      method === "POST" && path === "records/companies"
        ? body?.same_name === "new"
          ? { id: copy, name: "Acme  Inc" }
          : inMotion
        : empty;
    const saved = vi.fn(),
      close = vi.fn();
    wrap(<RecordForm kind="companies" onClose={close} onSaved={saved} />);
    typeAcme();
    save();
    fireEvent.click(await screen.findByRole("button", { name: "Add anyway" }));
    await waitFor(() => expect(close).toHaveBeenCalled());
    expect(writes().map((r) => r.body)).toEqual([
      { ...acmeTyped, same_name: "ask" },
      { ...acmeTyped, same_name: "new" },
    ]);
    expect(saved).toHaveBeenCalledWith(expect.objectContaining({ id: copy }));
  });
  it("asks again once the name changes, but not after a note", async () => {
    handler = (method, path) =>
      method === "POST" && path === "records/companies" ? inMotion : empty;
    wrap(<RecordForm kind="companies" onClose={vi.fn()} />);
    typeAcme();
    save();
    await screen.findByRole("button", { name: "Add anyway" });
    type("Notes", "Met at the fair");
    screen.getByRole("button", { name: "Add anyway" });
    type("Name", "Acme Labs");
    expect(screen.queryByRole("button", { name: "Add anyway" })).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
describe("A person's and a company's boxes", () => {
  const outlined = (label: string) =>
    screen.getByLabelText(label).getAttribute("aria-invalid");
  it("outlines the box the server refused, until it is changed", async () => {
    handler = (method, path) =>
      method === "POST" && path === "records/people"
        ? Response.json(
            {
              error: "Check Category: keep it to 150 characters.",
              fields: ["category"],
            },
            { status: 400 },
          )
        : empty;
    wrap(<RecordForm kind="people" onClose={vi.fn()} />);
    typeJo();
    type("Category", "Workforce ".repeat(16));
    save();
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Check Category: keep it to 150 characters.",
    );
    expect(outlined("Category")).toBe("true");
    expect(outlined("Name")).toBe("false");
    type("Category", "Workforce");
    expect(outlined("Category")).toBe("false");
  });
  it("outlines a company's Website the server refused", async () => {
    handler = (method, path) =>
      method === "PATCH" && path === `records/companies/${person}`
        ? Response.json(
            {
              error:
                "Check Website: type its whole address, like https://acme.com.",
              fields: ["website"],
            },
            { status: 400 },
          )
        : empty;
    wrap(
      <RecordForm
        kind="companies"
        record={{ id: person, name: "Acme", website: "acme.com, acme.org" }}
        onClose={vi.fn()}
      />,
    );
    save();
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Check Website: type its whole address, like https://acme.com.",
    );
    expect(outlined("Website")).toBe("true");
    expect(outlined("What they do")).toBe("false");
  });
  it("reads Priority and Relationship in words, and sends them as saved", async () => {
    handler = (method, path) =>
      method === "POST" && path === "records/people"
        ? { ...jo, matched: false }
        : empty;
    const close = vi.fn();
    wrap(<RecordForm kind="people" onClose={close} />);
    const options = (label: string) =>
      [...(screen.getByLabelText(label) as HTMLSelectElement).options].map(
        (o) => o.textContent,
      );
    expect(options("Priority")).toEqual([
      "No priority",
      "Top 10",
      "High",
      "Medium",
      "Explore",
    ]);
    expect(options("Relationship")).toEqual([
      "Not set",
      "Prospect",
      "Customer",
      "Partner",
      "Funder",
      "Vendor",
      "Personal",
      "Other",
    ]);
    typeJo();
    fireEvent.change(screen.getByLabelText("Priority"), {
      target: { value: "high" },
    });
    save();
    await waitFor(() => expect(close).toHaveBeenCalled());
    expect(writes()[0].body).toMatchObject({
      relationship: "prospect",
      priority: "high",
    });
  });
});
