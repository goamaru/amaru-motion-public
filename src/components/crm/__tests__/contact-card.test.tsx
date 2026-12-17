/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { CrmAddress, CrmProvider } from "../CrmProvider";

/* The contact card a name or an address on an email opens: the person, when
   the CRM has the address, or Add to CRM for someone it doesn't have. */

const jane = {
  id: "00000000-0000-4000-8000-0000000000a1",
  name: "Jane Doe",
  title: null,
  company_id: null,
  identities: [{ kind: "email", value: "jane@northwind.org" }],
  notes: "",
  draft_ids: [],
  deals: [],
};

type Call = { path: string; method: string; body: unknown };
let calls: Call[] = [];
/** What Add to CRM answers. */
let added: unknown;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

beforeEach(() => {
  calls = [];
  added = jane;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input).replace("/api/crm/", "");
      const method = init?.method ?? "GET";
      const body =
        typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
      calls.push({ path, method, body });
      // Nobody in the CRM has the address yet.
      if (path.startsWith("identity?email=")) return json(null);
      if (method === "POST" && path === "records/people") return json(added);
      if (path === `records/people/${jane.id}`) return json(jane);
      return json({ items: [], total: 0, nextCursor: null });
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/** Opens the contact card from the link an email shows for `email`. */
async function openCard(email: string, name?: string) {
  render(
    <CrmProvider>
      <div id="crm-app">
        <CrmAddress email={email} name={name} />
      </div>
    </CrmProvider>,
  );
  // The link reads as it always has.
  fireEvent.click(screen.getByRole("button", { name: name || email }));
  return screen.findByRole("dialog", { name: "Email contact" });
}
/** What Add to CRM sent. */
const adds = () =>
  calls
    .filter((c) => c.method === "POST" && c.path === "records/people")
    .map((c) => c.body);
/** Whether a person's record opened. */
const opened = () =>
  calls.some(
    (c) => c.method === "GET" && c.path === `records/people/${jane.id}`,
  );

describe("the contact card from an email", () => {
  it("opens someone new under the name the email gives, and adds them by it", async () => {
    // A name in an email's details comes with its whole address line.
    const card = await openCard(
      "jane@northwind.org",
      '"Jane Doe" <jane@northwind.org>',
    );
    expect(
      within(card).getByRole("heading", { name: "Jane Doe" }),
    ).toBeTruthy();
    fireEvent.click(
      await within(card).findByRole("button", { name: "Add to CRM" }),
    );
    // Added, their record opens.
    await screen.findByRole("heading", { name: "Jane Doe", level: 1 });
    expect(adds()).toEqual([
      {
        name: "Jane Doe",
        identities: [{ kind: "email", value: "jane@northwind.org" }],
        same_name: "ask",
        says_why: true,
      },
    ]);
  });

  it("names someone after the part of their address before @ when the link is the address", async () => {
    const card = await openCard("jdoe@northwind.org");
    expect(within(card).getByRole("heading", { name: "jdoe" })).toBeTruthy();
    expect(within(card).getByText("jdoe@northwind.org")).toBeTruthy();
    fireEvent.click(
      await within(card).findByRole("button", { name: "Add to CRM" }),
    );
    await screen.findByRole("heading", { level: 1 });
    expect(opened()).toBe(true);
    expect(adds()).toEqual([
      {
        name: "jdoe",
        identities: [{ kind: "email", value: "jdoe@northwind.org" }],
        same_name: "ask",
        says_why: true,
      },
    ]);
  });

  it("doesn't offer Add to CRM for an Amaru address, and says why", async () => {
    const card = await openCard("bo@goamaru.com", "Bo Chen");
    expect(
      await within(card).findByText(
        "An Amaru address. Motion keeps Amaru people out of the CRM.",
      ),
    ).toBeTruthy();
    expect(within(card).queryByText("Not in your CRM yet")).toBeNull();
    expect(
      within(card).queryByRole("button", { name: "Add to CRM" }),
    ).toBeNull();
    expect(adds()).toEqual([]);
  });

  it("says why nobody was added, and points to Needs a look only for a question waiting there", async () => {
    const why: Array<[email: string, answer: object, said: string]> = [
      [
        "bo@stonefield.org",
        {
          status: "excluded",
          reason: "never_track",
          email: "bo@stonefield.org",
          domain: "stonefield.org",
        },
        "Motion doesn't track bo@stonefield.org: stonefield.org is on your Never track list in Settings. Remove it there, then add them again.",
      ],
      [
        "bo@stonefield.org",
        {
          status: "excluded",
          reason: "never_track",
          email: "bo@stonefield.org",
        },
        "Motion doesn't track bo@stonefield.org: it's on your Never track list in Settings. Remove it there, then add them again.",
      ],
      // Someone Motion keeps hidden as never tracked, for another address.
      [
        "bo@stonefield.org",
        {
          status: "excluded",
          reason: "never_track",
          people: [{ id: jane.id, name: "Bo Chen" }],
        },
        "Motion doesn't track bo@stonefield.org: another address of theirs, or its domain, is on your Never track list in Settings. Remove it there, then add them again.",
      ],
      // The team's, though not at goamaru.com itself.
      [
        "bo@mail.goamaru.com",
        {
          status: "excluded",
          reason: "internal",
          email: "bo@mail.goamaru.com",
        },
        "bo@mail.goamaru.com is an Amaru address, and Motion keeps Amaru people out of the CRM.",
      ],
      [
        "bo@stonefield.org",
        { status: "excluded", reason: "dismissed" },
        "Motion asked who bo@stonefield.org is in Today → Needs a look, and that was set to Ignore. Add them with People → Add person.",
      ],
    ];
    for (const [email, answer, said] of why) {
      added = answer;
      const card = await openCard(email, "Bo Chen");
      fireEvent.click(
        await within(card).findByRole("button", { name: "Add to CRM" }),
      );
      expect((await within(card).findByRole("alert")).textContent).toBe(said);
      // Nothing waits in Needs a look, so no notice sends them there.
      expect(screen.queryByRole("status")).toBeNull();
      expect(opened()).toBe(false);
      cleanup();
    }
    // A question Motion asks there: the notice says to look in Needs a look.
    added = {
      status: "review",
      reviewId: "00000000-0000-4000-8000-0000000000f1",
    };
    const card = await openCard("bo@stonefield.org", "Bo Chen");
    fireEvent.click(
      await within(card).findByRole("button", { name: "Add to CRM" }),
    );
    expect((await screen.findByRole("status")).firstChild!.textContent).toBe(
      "Review the possible match in Today → Needs a look.",
    );
    expect(within(card).queryByRole("alert")).toBeNull();
    expect(opened()).toBe(false);
  });

  it("asks there about someone with the name of someone in Motion, as Add person does, and adds them with the answer", async () => {
    const namesake = {
      id: "00000000-0000-4000-8000-0000000000b1",
      name: "Jane Doe",
      hidden: false,
      company_name: "Acme",
      email: "jane@acme.org",
    };
    for (const [answer, sent] of [
      ["Add as someone new", "new"],
      ["Same person", namesake.id],
    ]) {
      calls = [];
      added = { status: "same_name", person: namesake };
      const card = await openCard("jane@northwind.org", "Jane Doe");
      fireEvent.click(
        await within(card).findByRole("button", { name: "Add to CRM" }),
      );
      expect((await within(card).findByRole("alert")).textContent).toBe(
        "You already have a Jane Doe (Acme, jane@acme.org). Is this someone else?",
      );
      // Nothing was added, and nothing waits in Needs a look. Its two
      // answers take Add to CRM's place.
      expect(screen.queryByRole("status")).toBeNull();
      expect(opened()).toBe(false);
      expect(
        within(card).queryByRole("button", { name: "Add to CRM" }),
      ).toBeNull();
      added = jane;
      fireEvent.click(within(card).getByRole("button", { name: answer }));
      await screen.findByRole("heading", { name: "Jane Doe", level: 1 });
      expect(adds()).toEqual(
        ["ask", sent].map((same_name) => ({
          name: "Jane Doe",
          identities: [{ kind: "email", value: "jane@northwind.org" }],
          same_name,
          says_why: true,
        })),
      );
      cleanup();
    }
  });
});
