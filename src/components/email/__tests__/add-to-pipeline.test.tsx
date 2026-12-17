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
import { CrmProvider } from "@/components/crm/CrmProvider";
import type { EmailPipelinePreview, PipelineDeal } from "@/lib/crm/types";
import {
  AddToPipeline,
  pipelineGroup,
  pipelineParticipants,
  type PipelineGroup,
} from "../add-to-pipeline";

/* Add to pipeline on an open email: a button beside the sender, and a short
   form filled in from the email. */

const acme = { id: "00000000-0000-4000-8000-0000000000c1", name: "Acme" };
const pilot: PipelineDeal = {
  id: "00000000-0000-4000-8000-0000000000d1",
  name: "Acme pilot",
  stage: "exploring",
  stage_label: "Exploring",
};
const sender = { email: "ada@acme.org", name: "Ada Lovelace" };
const cc = { email: "bo@acme.org", name: "Bo Chen" };
/** A deal with Ada herself, not with a company. */
const adaCoaching: PipelineDeal = {
  id: "00000000-0000-4000-8000-0000000000d2",
  name: "Ada Lovelace",
  stage: "exploring",
  stage_label: "Exploring",
};
/** Ada is on it under another company: the sync filed her under Acme. */
const engagement: PipelineDeal & { sender_on: boolean } = {
  id: "00000000-0000-4000-8000-0000000000d3",
  name: "Coaching engagement",
  stage: "exploring",
  stage_label: "Exploring",
  company_name: "Beacon Labs",
  collects: true,
  sender_on: true,
};
/** Bo, copied in, is on it; Ada, who wrote, isn't. */
const bosWorkshop: PipelineDeal & { sender_on: boolean } = {
  id: "00000000-0000-4000-8000-0000000000d9",
  name: "Beacon workshop",
  stage: "meeting",
  stage_label: "Meeting",
  company_name: "Beacon Labs",
  collects: true,
  sender_on: false,
};
const renewal: PipelineDeal = {
  id: "00000000-0000-4000-8000-0000000000d4",
  name: "Acme renewal",
  stage: "meeting",
  stage_label: "Meeting",
  company_name: "Acme",
  collects: true,
};
/** One amount, won: new email doesn't join it on its own. */
const retainer: PipelineDeal = {
  id: "00000000-0000-4000-8000-0000000000d5",
  name: "Acme retainer",
  stage: "customer",
  stage_label: "Customer",
  company_name: "Acme",
  collects: false,
};
const parked: PipelineDeal = {
  id: "00000000-0000-4000-8000-0000000000d6",
  name: "Beacon pilot",
  stage: "parked",
  stage_label: "Parked",
  company_name: "Beacon Labs",
  collects: false,
};
const northwind = { id: "00000000-0000-4000-8000-0000000000c2", name: "Northwind" };
const northwindDeal: PipelineDeal = {
  id: "00000000-0000-4000-8000-0000000000d7",
  name: "Northwind pilot",
  stage: "exploring",
  stage_label: "Exploring",
  company_name: "Northwind",
  collects: true,
};

let preview: EmailPipelinePreview;
let saveReply: { status: number; body: unknown };
let calls: Array<{ url: string; method: string; body: unknown }>;
/** How many checks of the email fail before one answers. */
let previewFailures: number;
/** While set, a check of the email waits for it before answering. */
let previewHeld: Promise<void> | null;
/** While set, a save waits for it before answering. */
let saveHeld: Promise<void> | null;
/** What a check of another company's deals answers. */
let pickedReply: () => Response | Promise<Response>;
/** What a search finds, for Company and for Another deal. */
let found: { companies: unknown[]; deals: unknown[] };
/** What Bring back answers, for someone deleted from Motion. */
let restoreReply: () => Response | Promise<Response>;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
const page = (items: unknown[]) => ({
  items,
  total: items.length,
  nextCursor: null,
});

beforeEach(() => {
  calls = [];
  previewFailures = 0;
  previewHeld = null;
  saveHeld = null;
  pickedReply = () =>
    json({ ...preview, company: northwind, open_deals: [northwindDeal] });
  found = { companies: [], deals: [] };
  restoreReply = () => json({ restored: [] });
  preview = {
    deal: null,
    people: [
      { email: sender.email, person_id: null, name: null },
      { email: cc.email, person_id: null, name: null },
    ],
    company: acme,
    domain: "acme.org",
    open_deals: [],
    person_deals: [],
    stages: [
      { key: "exploring", label: "Exploring", kind: "open" },
      { key: "meeting", label: "Meeting", kind: "open" },
      { key: "customer", label: "Customer", kind: "won" },
      { key: "parked", label: "Parked", kind: "parked" },
      { key: "not_a_fit", label: "Not a fit", kind: "lost" },
    ],
  };
  saveReply = {
    status: 200,
    body: {
      deal_id: pilot.id,
      created_deal: true,
      attached: true,
      next_sync: false,
      earlier: 0,
      skipped: [],
    },
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      const body =
        typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
      calls.push({ url, method, body });
      if (method === "GET" && url.startsWith("/api/crm/pipeline/email?")) {
        if (url.includes("&company=")) return pickedReply();
        if (previewHeld) await previewHeld;
        if (previewFailures > 0) {
          previewFailures--;
          return json({ error: "CRM request failed." }, 500);
        }
        return json(preview);
      }
      if (method === "POST" && url === "/api/crm/pipeline/email") {
        if (saveHeld) await saveHeld;
        return json(saveReply.body, saveReply.status);
      }
      if (method === "POST" && url === "/api/crm/records/people/restore")
        return restoreReply();
      // What the deal's record bubble loads.
      if (method === "GET" && url === `/api/crm/records/deals/${pilot.id}`)
        return json({ ...pilot, company_id: acme.id, pricing: "fixed" });
      if (method === "GET" && url === "/api/crm/settings")
        return json({ config: { stages: preview.stages } });
      if (method === "GET" && url.startsWith("/api/crm/records/companies?"))
        return json(page(found.companies));
      if (method === "GET" && url.startsWith("/api/crm/records/deals?"))
        return json(page(found.deals));
      return json(page([]));
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function renderButton(
  participants = [sender, cc],
  group?: PipelineGroup | null,
) {
  render(
    <CrmProvider>
      <AddToPipeline
        threadId="t1"
        participants={participants}
        group={group}
        place="row"
      />
    </CrmProvider>,
  );
}
async function openForm() {
  const button = await screen.findByRole("button", { name: "Add to pipeline" });
  await waitFor(() => expect(button).toHaveProperty("disabled", false));
  fireEvent.click(button);
  return screen.findByRole("dialog", { name: "Add to pipeline" });
}
const posts = () => calls.filter((c) => c.method === "POST");
/** The Deal choices, as they read, in order. */
const dealChoices = (dialog: HTMLElement) =>
  within(within(dialog).getByRole("group", { name: "Deal" }))
    .getAllByRole("radio")
    .map((radio) => radio.closest("label")!.textContent);
/** The notice after a save, without its buttons. */
const notice = async () =>
  (await screen.findByRole("status")).firstChild!.textContent;
async function save(dialog: HTMLElement) {
  fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
}

describe("Add to pipeline", () => {
  it("offers Add to pipeline, prefilled from the email", async () => {
    renderButton();
    const dialog = await openForm();
    expect(calls[0].url).toBe(
      "/api/crm/pipeline/email?thread=t1&emails=ada%40acme.org,bo%40acme.org",
    );
    expect(
      within(dialog).getByRole("combobox", { name: "Company (optional)" }),
    ).toHaveProperty("value", "Acme");
    expect(within(dialog).getByLabelText("Deal name")).toHaveProperty(
      "value",
      "Acme",
    );
    expect(within(dialog).getByLabelText("Stage")).toHaveProperty(
      "value",
      "exploring",
    );
    // Everyone on the email starts ticked.
    expect(
      within(dialog).getByRole("checkbox", { name: /Ada Lovelace/ }),
    ).toHaveProperty("checked", true);
    expect(
      within(dialog).getByRole("checkbox", { name: /Bo Chen/ }),
    ).toHaveProperty("checked", true);
    // Move is only for an email on a deal.
    expect(
      screen.queryByRole("button", { name: "Move to another deal" }),
    ).toBeNull();
  });

  it("saves the people you ticked as a new deal", async () => {
    renderButton();
    const dialog = await openForm();
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(posts()).toHaveLength(1);
    expect(posts()[0].body).toEqual({
      action_key: expect.stringMatching(
        /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/,
      ),
      thread_id: "t1",
      // The card asks about anyone new with the name of someone in Motion.
      same_name: "ask",
      people: [sender, cc],
      company: { id: acme.id },
      // Add deal's boxes, filled in for you. One amount is the server's
      // default, so pricing goes only for an ongoing deal, as Add deal sends it.
      deal: {
        name: "Acme",
        stage: "exploring",
        value_cents: null,
        currency: "USD",
        next_step: null,
        notes: "",
      },
    });
    expect((await screen.findByRole("status")).textContent).toContain(
      "Added to the pipeline.",
    );
  });

  it("says to try again when Gmail couldn't be read, as the email isn't on the deal yet", async () => {
    saveReply = {
      status: 200,
      body: { ...(saveReply.body as object), attached: false, next_sync: true },
    };
    renderButton();
    const dialog = await openForm();
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    expect(await notice()).toBe(
      "Added to the pipeline, but Gmail couldn't be read just now, so this email isn't on the deal yet. Try again in a minute.",
    );
  });

  it("says when Motion doesn't keep the email, so it isn't on the deal", async () => {
    saveReply = {
      status: 200,
      body: { ...(saveReply.body as object), attached: false, next_sync: false },
    };
    renderButton();
    const dialog = await openForm();
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    const notice = (await screen.findByRole("status")).textContent;
    expect(notice).toContain("Motion doesn't keep this kind of email");
    expect(notice).not.toContain("next sync");
  });

  it("offers the company's open deal first", async () => {
    preview = { ...preview, open_deals: [pilot] };
    renderButton();
    const dialog = await openForm();
    expect(
      within(dialog).getByRole("radio", {
        name: "Add this email to Acme pilot · Exploring",
      }),
    ).toHaveProperty("checked", true);
    expect(within(dialog).queryByLabelText("Deal name")).toBeNull();
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0].body).toMatchObject({ deal: { id: pilot.id } });
  });

  it("saves a deal with just the person when Company is left empty", async () => {
    const talia = { email: "taliaclark@gmail.com", name: "Talia Clark" };
    preview = {
      ...preview,
      people: [{ email: talia.email, person_id: null, name: null }],
      company: null,
      domain: null,
    };
    renderButton([talia]);
    const dialog = await openForm();
    expect(within(dialog).getByLabelText("Deal name")).toHaveProperty(
      "value",
      "Talia Clark",
    );
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0].body).toMatchObject({
      people: [talia],
      company: null,
      deal: { name: "Talia Clark", stage: "exploring" },
    });
  });

  it("clearing the company Motion guessed makes it a deal with the person", async () => {
    renderButton();
    const dialog = await openForm();
    fireEvent.change(
      within(dialog).getByRole("combobox", { name: "Company (optional)" }),
      { target: { value: "" } },
    );
    expect(within(dialog).getByLabelText("Deal name")).toHaveProperty(
      "value",
      "Ada Lovelace",
    );
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0].body).toMatchObject({
      company: null,
      deal: { name: "Ada Lovelace" },
    });
  });

  it("with Company empty, offers the deal the person already has", async () => {
    preview = {
      ...preview,
      company: null,
      open_deals: [pilot],
      person_deals: [adaCoaching],
    };
    renderButton();
    const dialog = await openForm();
    expect(
      within(dialog).getByRole("radio", {
        name: "Add this email to Ada Lovelace · Exploring",
      }),
    ).toHaveProperty("checked", true);
    expect(within(dialog).queryByRole("radio", { name: /Acme pilot/ })).toBeNull();
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0].body).toMatchObject({
      company: null,
      deal: { id: adaCoaching.id },
    });
  });

  it("won't save a company typed but never picked", async () => {
    renderButton();
    const dialog = await openForm();
    const company = within(dialog).getByRole("combobox", {
      name: "Company (optional)",
    });
    fireEvent.change(company, { target: { value: "Acm" } });
    const save = within(dialog).getByRole("button", { name: "Save" });
    expect(save).toHaveProperty("disabled", true);
    fireEvent.change(company, { target: { value: "" } });
    expect(save).toHaveProperty("disabled", false);
  });

  it("starts a new deal at any stage, however it's priced", async () => {
    renderButton();
    const dialog = await openForm();
    const stage = () => within(dialog).getByLabelText("Stage");
    const stageNames = () =>
      within(stage())
        .getAllByRole("option")
        .map((option) => option.textContent);
    // Every stage in Settings, the first open one until another is picked.
    const every = ["Exploring", "Meeting", "Customer", "Parked", "Not a fit"];
    expect(stageNames()).toEqual(every);
    expect(stage()).toHaveProperty("value", "exploring");
    fireEvent.change(stage(), { target: { value: "customer" } });
    // How it's priced changes the Value box, not the stages or the one picked.
    fireEvent.click(
      within(dialog).getByRole("radio", { name: "Ongoing, billed as you go" }),
    );
    expect(stageNames()).toEqual(every);
    expect(stage()).toHaveProperty("value", "customer");
    fireEvent.click(within(dialog).getByRole("radio", { name: "One amount" }));
    expect(stageNames()).toEqual(every);
    expect(stage()).toHaveProperty("value", "customer");
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(posts()).toHaveLength(1));
    // One amount, so pricing isn't sent: a customer who paid once.
    expect(posts()[0].body).toMatchObject({
      deal: { name: "Acme", stage: "customer" },
    });
    expect((posts()[0].body as { deal: object }).deal).not.toHaveProperty(
      "pricing",
    );
  });

  it.each([
    ["parked", "Parked"],
    ["not_a_fit", "Not a fit"],
  ])(
    "starts a new deal at %s and says later email won't follow",
    async (key, label) => {
      saveReply.body = {
        ...(saveReply.body as object),
        deal: {
          id: "d-new",
          name: "Acme",
          stage: key,
          stage_label: label,
          company_name: "Acme",
          collects: false,
        },
      };
      renderButton();
      const dialog = await openForm();
      fireEvent.change(within(dialog).getByLabelText("Stage"), {
        target: { value: key },
      });
      fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
      await waitFor(() => expect(posts()).toHaveLength(1));
      expect(posts()[0].body).toMatchObject({
        deal: { name: "Acme", stage: key },
      });
      expect(await notice()).toBe(
        `Added to the pipeline. Later emails won't join it on their own while it's at ${label}.`,
      );
    },
  );

  it("takes a new deal's value, currency, next step and notes", async () => {
    renderButton();
    const dialog = await openForm();
    const box = (label: string) => within(dialog).getByLabelText(label);
    const type = (label: string, value: string) =>
      fireEvent.change(box(label), { target: { value } });
    // Filled in as Add deal fills them in.
    expect(box("Value")).toHaveProperty("value", "");
    expect(box("Currency")).toHaveProperty("value", "USD");
    type("Stage", "meeting");
    type("Value", "$4,500");
    type("Currency", "other");
    fireEvent.change(
      within(dialog).getByRole("textbox", { name: "Three-letter code" }),
      { target: { value: "mxn" } },
    );
    type("Next step", "Send the invite");
    type("Notes", "Training in November, at a fixed price.");
    await save(dialog);
    expect((posts()[0].body as { deal: unknown }).deal).toEqual({
      name: "Acme",
      stage: "meeting",
      value_cents: 450000,
      currency: "mxn",
      next_step: "Send the invite",
      notes: "Training in November, at a fixed price.",
    });
  });

  it("outlines the new deal's box the save refused, as Add deal does", async () => {
    saveReply = {
      status: 400,
      body: {
        error: "Check Next step: keep it to 3,000 characters.",
        fields: ["deal.next_step"],
      },
    };
    renderButton();
    const dialog = await openForm();
    const outlined = (label: string) =>
      within(dialog).getByLabelText(label).getAttribute("aria-invalid");
    fireEvent.change(within(dialog).getByLabelText("Next step"), {
      target: { value: "Send the invite" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    expect((await within(dialog).findByRole("alert")).textContent).toBe(
      "Check Next step: keep it to 3,000 characters.",
    );
    expect(outlined("Next step")).toBe("true");
    expect(outlined("Deal name")).toBe("false");
    fireEvent.change(within(dialog).getByLabelText("Next step"), {
      target: { value: "Send it" },
    });
    expect(outlined("Next step")).toBe("false");
    // A refused name of someone on the email isn't the deal's name.
    saveReply = {
      status: 400,
      body: {
        error: "Check the fields and try again.",
        fields: ["people.0.name"],
      },
    };
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    await within(dialog).findByText("Check the fields and try again.");
    expect(outlined("Deal name")).toBe("false");
  });

  it("lets you fix a new person's name and shows Motion's name for someone it knows", async () => {
    const jdoe = { email: "jdoe@acme.org", name: "" };
    preview = {
      ...preview,
      people: [
        {
          email: sender.email,
          person_id: "00000000-0000-4000-8000-0000000000a1",
          name: "Ada King",
        },
        { email: jdoe.email, person_id: null, name: null },
      ],
      company: null,
    };
    renderButton([sender, jdoe]);
    const dialog = await openForm();
    // Ada is in Motion: she shows under the name it has for her, with no box
    // to change it.
    expect(
      within(dialog).getByRole("checkbox", { name: /Ada King/ }),
    ).toHaveProperty("checked", true);
    expect(within(dialog).queryByText(/Ada Lovelace/)).toBeNull();
    expect(
      within(dialog).queryByRole("textbox", {
        name: `Name for ${sender.email}`,
      }),
    ).toBeNull();
    // Someone new: the name the email gives them, else the address's, to fix.
    const name = within(dialog).getByRole("textbox", {
      name: `Name for ${jdoe.email}`,
    });
    expect(name).toHaveProperty("value", "jdoe");
    fireEvent.change(name, { target: { value: "Jane Doe" } });
    // With no company, the deal is named after the first person ticked, as
    // Motion knows her.
    expect(within(dialog).getByLabelText("Deal name")).toHaveProperty(
      "value",
      "Ada King",
    );
    await save(dialog);
    // Someone Motion has is found by address and keeps their name; the
    // email's goes along, as it always has. Someone new is saved as named.
    expect(posts()[0].body).toMatchObject({
      people: [sender, { email: jdoe.email, name: "Jane Doe" }],
    });
  });

  it("shows In pipeline · Exploring and opens the deal", async () => {
    preview = { ...preview, deal: pilot };
    renderButton();
    fireEvent.click(
      await screen.findByRole("button", { name: "In pipeline · Exploring" }),
    );
    await waitFor(() =>
      expect(
        calls.some((c) => c.url === `/api/crm/records/deals/${pilot.id}`),
      ).toBe(true),
    );
  });

  it("keeps the form open with the server's message", async () => {
    const refusal =
      "Motion isn't sure who Ada Lovelace (ada@acme.org) is yet. Sort it out in Today → Needs a look, then add them again.";
    saveReply = { status: 409, body: { error: refusal } };
    renderButton();
    const dialog = await openForm();
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    expect((await within(dialog).findByRole("alert")).textContent).toBe(
      refusal,
    );
    expect(screen.getByRole("dialog", { name: "Add to pipeline" })).toBeTruthy();
  });

  it("renders nothing outside the CRM", () => {
    render(<AddToPipeline threadId="t1" participants={[sender]} place="row" />);
    expect(screen.queryByRole("button")).toBeNull();
    expect(calls).toEqual([]);
  });

  it("says when it couldn't check the email, and checks again when pressed", async () => {
    previewFailures = 1;
    renderButton();
    const retry = await screen.findByRole("button", {
      name: "Couldn't check · Try again",
    });
    expect(retry.getAttribute("title")).toBe(
      "Motion couldn't check this email's deal. Try again.",
    );
    expect(retry).toHaveProperty("disabled", false);
    // Its own look and icon, which still tell where it shows only its icon.
    expect(retry.className).toBe("act-btn email-pipeline is-failed");
    expect(retry.querySelector("svg.lucide-refresh-cw")).not.toBeNull();
    expect(retry.querySelector("svg.lucide-square-kanban")).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Move to another deal" }),
    ).toBeNull();
    let release!: () => void;
    previewHeld = new Promise((resolve) => (release = resolve));
    retry.focus();
    fireEvent.click(retry);
    expect(screen.queryByRole("dialog")).toBeNull();
    // Checking again, it can't be pressed twice. It is aria-disabled, not
    // disabled, which would take the keyboard's focus off it.
    await waitFor(() =>
      expect(retry.getAttribute("aria-disabled")).toBe("true"),
    );
    expect(retry).toHaveProperty("disabled", false);
    fireEvent.click(retry);
    release();
    const add = await screen.findByRole("button", { name: "Add to pipeline" });
    // The same button, with the focus still on it, ready to press.
    expect(add).toBe(retry);
    expect(document.activeElement).toBe(add);
    expect(add.hasAttribute("aria-disabled")).toBe(false);
    expect(add.className).toBe("act-btn email-pipeline");
    expect(add.querySelector("svg.lucide-square-kanban")).not.toBeNull();
    expect(
      calls.filter((c) => c.url.startsWith("/api/crm/pipeline/email?")),
    ).toHaveLength(2);
    // It worked, so nothing more is said.
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("says why when checking again fails too", async () => {
    previewFailures = 2;
    render(
      <CrmProvider>
        <AddToPipeline threadId="t1" participants={[sender]} place="toolbar" />
      </CrmProvider>,
    );
    const retry = await screen.findByRole("button", {
      name: "Couldn't check · Try again",
    });
    expect(retry.className).toBe("rt-ico rt-labeled email-pipeline is-failed");
    // A check nobody asked for fails quietly, on the button alone.
    expect(screen.queryByRole("status")).toBeNull();
    retry.focus();
    fireEvent.click(retry);
    expect(retry).toHaveProperty("disabled", false);
    expect(await notice()).toBe(
      "Motion couldn't check this email's deal. CRM request failed.",
    );
    // Still there to try again, with the focus it was pressed with.
    const again = screen.getByRole("button", {
      name: "Couldn't check · Try again",
    });
    expect(again).toBe(retry);
    expect(document.activeElement).toBe(again);
    expect(again).toHaveProperty("disabled", false);
    expect(again.hasAttribute("aria-disabled")).toBe(false);
  });
});

describe("the deals Add to pipeline offers", () => {
  const acmePilot = { ...pilot, company_name: "Acme", collects: true };

  it("lists the deals the person is on whatever the Company box holds, with their company", async () => {
    preview = {
      ...preview,
      open_deals: [acmePilot],
      person_deals: [engagement],
    };
    found.companies = [];
    renderButton();
    const dialog = await openForm();
    // Hers first, saying which company it is with; then the company's own.
    expect(dealChoices(dialog)).toEqual([
      "Add this email to Coaching engagement · Exploring · Beacon Labs",
      "Add this email to Acme pilot · Exploring",
      "Another deal…",
      "New deal",
    ]);
    expect(
      within(dialog).getByRole("radio", {
        name: "Add this email to Coaching engagement · Exploring · Beacon Labs",
      }),
    ).toHaveProperty("checked", true);
    const company = within(dialog).getByRole("combobox", {
      name: "Company (optional)",
    });
    // A new company has no deals yet; hers are still there.
    fireEvent.change(company, { target: { value: "Beta Co" } });
    fireEvent.click(
      await within(dialog).findByRole("option", { name: "Add “Beta Co”" }),
    );
    expect(dealChoices(dialog)).toEqual([
      "Add this email to Coaching engagement · Exploring · Beacon Labs",
      "Another deal…",
      "New deal",
    ]);
    // And with Company empty.
    fireEvent.change(company, { target: { value: "" } });
    expect(dealChoices(dialog)).toEqual([
      "Add this email to Coaching engagement · Exploring · Beacon Labs",
      "Another deal…",
      "New deal",
    ]);
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0].body).toMatchObject({
      company: null,
      deal: { id: engagement.id },
    });
  });

  it("offers deals new email doesn't join on their own after the rest, and says so", async () => {
    preview = {
      ...preview,
      open_deals: [renewal, acmePilot, retainer],
      // Acme pilot is hers too: it is offered once, with hers.
      person_deals: [engagement, acmePilot, parked],
    };
    renderButton();
    const dialog = await openForm();
    expect(dealChoices(dialog)).toEqual([
      "Add this email to Coaching engagement · Exploring · Beacon Labs",
      "Add this email to Acme pilot · Exploring",
      "Add this email to Acme renewal · Meeting",
      "Add this email to Beacon pilot · Parked · Beacon Labs · later emails won't join it on their own",
      "Add this email to Acme retainer · Customer · later emails won't join it on their own",
      "Another deal…",
      "New deal",
    ]);
    fireEvent.click(
      within(dialog).getByRole("radio", {
        name: "Add this email to Acme retainer · Customer · later emails won't join it on their own",
      }),
    );
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0].body).toMatchObject({ deal: { id: retainer.id } });
  });

  it("puts a deal only someone copied in is on after the sender's and the company's", async () => {
    // Bo's deal changed last, so the server lists it first.
    preview = {
      ...preview,
      open_deals: [acmePilot],
      person_deals: [bosWorkshop, engagement],
    };
    renderButton();
    const dialog = await openForm();
    expect(dealChoices(dialog)).toEqual([
      "Add this email to Coaching engagement · Exploring · Beacon Labs",
      "Add this email to Acme pilot · Exploring",
      "Add this email to Beacon workshop · Meeting · Beacon Labs",
      "Another deal…",
      "New deal",
    ]);
    expect(
      within(dialog).getByRole("radio", {
        name: "Add this email to Coaching engagement · Exploring · Beacon Labs",
      }),
    ).toHaveProperty("checked", true);
  });

  it("doesn't choose a deal only someone copied in is on: it is there to pick", async () => {
    preview = { ...preview, open_deals: [acmePilot], person_deals: [bosWorkshop] };
    renderButton();
    const dialog = await openForm();
    // The company's own deal is chosen, not Bo's at another company.
    expect(
      within(dialog).getByRole("radio", {
        name: "Add this email to Acme pilot · Exploring",
      }),
    ).toHaveProperty("checked", true);
    // With Company empty, Bo's is the only deal, and a new one is chosen.
    fireEvent.change(
      within(dialog).getByRole("combobox", { name: "Company (optional)" }),
      { target: { value: "" } },
    );
    expect(dealChoices(dialog)).toEqual([
      "Add this email to Beacon workshop · Meeting · Beacon Labs",
      "Another deal…",
      "New deal",
    ]);
    expect(within(dialog).getByRole("radio", { name: "New deal" })).toHaveProperty(
      "checked",
      true,
    );
    fireEvent.click(
      within(dialog).getByRole("radio", {
        name: "Add this email to Beacon workshop · Meeting · Beacon Labs",
      }),
    );
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0].body).toMatchObject({
      company: null,
      deal: { id: bosWorkshop.id },
    });
  });

  it("doesn't choose a deal new email doesn't join on its own: it is there to pick", async () => {
    preview = {
      ...preview,
      open_deals: [retainer],
      person_deals: [{ ...parked, sender_on: true }],
    };
    renderButton();
    const dialog = await openForm();
    expect(dealChoices(dialog)).toEqual([
      "Add this email to Beacon pilot · Parked · Beacon Labs · later emails won't join it on their own",
      "Add this email to Acme retainer · Customer · later emails won't join it on their own",
      "Another deal…",
      "New deal",
    ]);
    expect(within(dialog).getByRole("radio", { name: "New deal" })).toHaveProperty(
      "checked",
      true,
    );
    expect(within(dialog).getByLabelText("Deal name")).toHaveProperty(
      "value",
      "Acme",
    );
  });

  it("finds any deal under Another deal, and saves the one picked", async () => {
    const workshop = { id: "00000000-0000-4000-8000-0000000000d8" };
    found.deals = [
      { ...workshop, name: "Spring workshop", company_name: "Beacon Labs" },
    ];
    // Acme pilot is offered, and the deal picked is saved instead.
    preview = { ...preview, open_deals: [acmePilot] };
    renderButton();
    const dialog = await openForm();
    fireEvent.click(within(dialog).getByRole("radio", { name: "Another deal…" }));
    expect(within(dialog).queryByLabelText("Deal name")).toBeNull();
    const save = within(dialog).getByRole("button", { name: "Save" });
    // Nothing picked yet.
    expect(save).toHaveProperty("disabled", true);
    await within(dialog).findByRole("option", {
      name: "Spring workshop · Beacon Labs",
    });
    expect(
      calls.some((c) => c.url.startsWith("/api/crm/records/deals?q=")),
    ).toBe(true);
    fireEvent.change(
      within(dialog).getByRole("combobox", { name: "Find a deal" }),
      { target: { value: workshop.id } },
    );
    expect(save).toHaveProperty("disabled", false);
    fireEvent.click(save);
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0].body).toMatchObject({ deal: { id: workshop.id } });
  });

  it("holds Save while a company picked in the box loads its deals, then offers them", async () => {
    found.companies = [northwind];
    let answer: ((response: Response) => void) | undefined;
    pickedReply = () => new Promise((resolve) => (answer = resolve));
    renderButton();
    const dialog = await openForm();
    fireEvent.change(
      within(dialog).getByRole("combobox", { name: "Company (optional)" }),
      { target: { value: "North" } },
    );
    fireEvent.click(
      await within(dialog).findByRole("option", { name: "Northwind" }),
    );
    await within(dialog).findByText("Loading Northwind's deals…");
    const save = within(dialog).getByRole("button", { name: "Save" });
    expect(save).toHaveProperty("disabled", true);
    await waitFor(() => expect(answer).toBeDefined());
    answer!(json({ ...preview, company: northwind, open_deals: [northwindDeal] }));
    expect(
      await within(dialog).findByRole("radio", {
        name: "Add this email to Northwind pilot · Exploring",
      }),
    ).toHaveProperty("checked", true);
    expect(within(dialog).queryByText("Loading Northwind's deals…")).toBeNull();
    expect(save).toHaveProperty("disabled", false);
  });

  it("says when a picked company's deals can't be loaded", async () => {
    found.companies = [northwind];
    pickedReply = () =>
      json({ error: "Motion couldn't load Northwind's deals." }, 500);
    renderButton();
    const dialog = await openForm();
    fireEvent.change(
      within(dialog).getByRole("combobox", { name: "Company (optional)" }),
      { target: { value: "North" } },
    );
    fireEvent.click(
      await within(dialog).findByRole("option", { name: "Northwind" }),
    );
    expect((await within(dialog).findByRole("alert")).textContent).toBe(
      "Motion couldn't load Northwind's deals.",
    );
    expect(within(dialog).queryByText("Loading Northwind's deals…")).toBeNull();
    // A new deal at Northwind can still be saved.
    expect(within(dialog).getByLabelText("Deal name")).toHaveProperty(
      "value",
      "Northwind",
    );
    expect(
      within(dialog).getByRole("button", { name: "Save" }),
    ).toHaveProperty("disabled", false);
  });

  it("holds Save again when a company whose deals couldn't be loaded is picked again", async () => {
    found.companies = [northwind];
    let answer: ((response: Response) => void) | undefined;
    const replies = [
      () => json({ error: "Motion couldn't load Northwind's deals." }, 500),
      () => new Promise<Response>((resolve) => (answer = resolve)),
    ];
    pickedReply = () => replies.shift()!();
    renderButton();
    const dialog = await openForm();
    const box = within(dialog).getByRole("combobox", {
      name: "Company (optional)",
    });
    const pickNorthwind = async () => {
      fireEvent.change(box, { target: { value: "North" } });
      fireEvent.click(
        await within(dialog).findByRole("option", { name: "Northwind" }),
      );
    };
    await pickNorthwind();
    await within(dialog).findByRole("alert");
    // Picked again to try again: the old error goes, and Save waits.
    await pickNorthwind();
    await within(dialog).findByText("Loading Northwind's deals…");
    expect(within(dialog).queryByRole("alert")).toBeNull();
    const save = within(dialog).getByRole("button", { name: "Save" });
    expect(save).toHaveProperty("disabled", true);
    await waitFor(() => expect(answer).toBeDefined());
    answer!(json({ ...preview, company: northwind, open_deals: [northwindDeal] }));
    expect(
      await within(dialog).findByRole("radio", {
        name: "Add this email to Northwind pilot · Exploring",
      }),
    ).toHaveProperty("checked", true);
    expect(save).toHaveProperty("disabled", false);
  });
});

describe("Move, for an email on a deal", () => {
  const onPilot = { ...pilot, company_name: "Acme", collects: true };

  it("sits right after In pipeline, styled as it is", async () => {
    preview = { ...preview, deal: onPilot };
    for (const place of ["row", "toolbar"] as const) {
      render(
        <CrmProvider>
          <AddToPipeline threadId="t1" participants={[sender]} place={place} />
        </CrmProvider>,
      );
      const inPipeline = await screen.findByRole("button", {
        name: "In pipeline · Exploring",
      });
      const move = screen.getByRole("button", { name: "Move to another deal" });
      expect(inPipeline.nextElementSibling).toBe(move);
      expect(move.textContent).toBe("Move");
      expect(move.getAttribute("title")).toBe("Move this email to another deal");
      expect(move.className).toBe(
        place === "row"
          ? "act-btn email-pipeline email-pipeline-move"
          : "rt-ico rt-labeled email-pipeline email-pipeline-move",
      );
      cleanup();
    }
  });

  it("offers every other deal, and the notice says where the email was", async () => {
    preview = {
      ...preview,
      deal: onPilot,
      open_deals: [onPilot, renewal],
      person_deals: [onPilot],
    };
    saveReply = {
      status: 200,
      body: {
        deal_id: renewal.id,
        created_deal: false,
        attached: true,
        next_sync: false,
        earlier: 0,
        skipped: [],
        deal: renewal,
        moved_from: { id: pilot.id, name: pilot.name },
        not_kept: null,
        left_out: [],
      },
    };
    renderButton();
    fireEvent.click(
      await screen.findByRole("button", { name: "Move to another deal" }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "Move to another deal",
    });
    expect(within(dialog).getByText("Now on Acme pilot · Exploring")).toBeTruthy();
    expect(dealChoices(dialog)).toEqual([
      "Move this email to Acme renewal · Meeting",
      "Another deal…",
      "New deal",
    ]);
    await save(dialog);
    expect(posts()[0].body).toMatchObject({ deal: { id: renewal.id } });
    expect(await notice()).toBe("Moved from Acme pilot to Acme renewal.");
  });

  it("won't move the email to the deal it is on", async () => {
    preview = { ...preview, deal: onPilot, open_deals: [onPilot] };
    found.deals = [{ id: pilot.id, name: pilot.name, company_name: "Acme" }];
    renderButton();
    fireEvent.click(
      await screen.findByRole("button", { name: "Move to another deal" }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "Move to another deal",
    });
    expect(dealChoices(dialog)).toEqual(["Another deal…", "New deal"]);
    fireEvent.click(within(dialog).getByRole("radio", { name: "Another deal…" }));
    await within(dialog).findByRole("option", { name: "Acme pilot · Acme" });
    fireEvent.change(
      within(dialog).getByRole("combobox", { name: "Find a deal" }),
      { target: { value: pilot.id } },
    );
    expect(
      within(dialog).getByText("This email is on Acme pilot already."),
    ).toBeTruthy();
    expect(
      within(dialog).getByRole("button", { name: "Save" }),
    ).toHaveProperty("disabled", true);
  });
});

describe("the notice after Add to pipeline", () => {
  const answer = (more: object) => {
    saveReply = {
      status: 200,
      body: { ...(saveReply.body as object), ...more },
    };
  };

  it.each([
    [1, "Added to the pipeline. 1 earlier conversation joined it too."],
    [3, "Added to the pipeline. 3 earlier conversations joined it too."],
  ])("counts %i earlier conversations that came along", async (earlier, said) => {
    answer({ earlier });
    renderButton();
    await save(await openForm());
    expect(await notice()).toBe(said);
  });

  it("names who was left out, and why", async () => {
    const cy = { email: "cy@acme.org", name: "" };
    answer({
      skipped: [cc.email, cy.email],
      left_out: [
        { email: cc.email, reason: "never_track", entry: "acme.org" },
        { email: cy.email, reason: "dismissed" },
        { email: "team@goamaru.com", reason: "internal" },
        { email: "me@example.org", reason: "yours" },
        { email: "not-an-address", reason: "invalid" },
        { email: "dee@acme.org", reason: "other" },
      ],
    });
    renderButton([sender, cc, cy]);
    await save(await openForm());
    expect(await notice()).toBe(
      "Added to the pipeline. Left out: Bo Chen (on your Never track list); cy@acme.org (set to Ignore in Needs a look); team@goamaru.com (an Amaru address); me@example.org (your own address); not-an-address (not an email address); dee@acme.org (not tracked).",
    );
  });

  it.each([
    ["amaru_toolkit", "Motion leaves Career Toolkit mail out"],
    ["never_track", "someone on it is on your Never track list"],
    ["internal", "it's only between you and the team"],
    ["label_excluded", "it's in Spam or Trash"],
    ["bulk", "it looks like a mailing you haven't answered"],
    ["google_voice", "Motion leaves texts out"],
    ["non_message_notification", "it's a LinkedIn notification"],
  ])("says why the email isn't on the deal: %s", async (reason, why) => {
    answer({ attached: false, next_sync: false, not_kept: reason });
    renderButton();
    await save(await openForm());
    expect(await notice()).toBe(
      `Added to the pipeline, but this email isn't on the deal: ${why}.`,
    );
  });

  it("says when new email won't join the deal on its own", async () => {
    answer({ deal_id: retainer.id, created_deal: false, deal: retainer });
    preview = { ...preview, open_deals: [retainer] };
    renderButton();
    const dialog = await openForm();
    fireEvent.click(
      within(dialog).getByRole("radio", { name: /Acme retainer/ }),
    );
    await save(dialog);
    expect(posts()[0].body).toMatchObject({ deal: { id: retainer.id } });
    expect(await notice()).toBe(
      "Added to the pipeline. Later emails won't join it on their own while it's at Customer.",
    );
  });

  it.each([
    [
      "read and not kept",
      { not_kept: "bulk", earlier: 2 },
      "Added to the pipeline, but this email isn't on the deal: it looks like a mailing you haven't answered. 2 earlier conversations joined the deal.",
    ],
    [
      "not read yet",
      { next_sync: true, earlier: 1 },
      "Added to the pipeline, but Gmail couldn't be read just now, so this email isn't on the deal yet. Try again in a minute. 1 earlier conversation joined the deal.",
    ],
  ])("says earlier conversations joined the deal, not this email too, when it is %s", async (_, more, said) => {
    answer({ attached: false, next_sync: false, ...more });
    renderButton();
    await save(await openForm());
    expect(await notice()).toBe(said);
  });

  it("says only where the email was moved from in an answer that doesn't name the deal", async () => {
    // Each new field of the answer is optional, and this one lacks `deal`.
    answer({ moved_from: { id: pilot.id, name: pilot.name } });
    renderButton();
    await save(await openForm());
    expect(await notice()).toBe("Moved from Acme pilot.");
  });

  it.each([
    [
      "to a deal that takes new email, with earlier email",
      { deal_id: renewal.id, deal: renewal, earlier: 2, reason: "never_track" },
      "Moved from Acme pilot to Acme renewal. 2 earlier conversations joined it too. Left out: Bo Chen (on your Never track list).",
    ],
    [
      "to one amount at Customer",
      { deal_id: retainer.id, deal: retainer, earlier: 0, reason: "dismissed" },
      "Moved from Acme pilot to Acme retainer. Left out: Bo Chen (set to Ignore in Needs a look). Later emails won't join it on their own while it's at Customer.",
    ],
  ])("says it all in order, moved %s", async (_, { reason, ...more }, said) => {
    answer({
      ...more,
      created_deal: false,
      moved_from: { id: pilot.id, name: pilot.name },
      not_kept: null,
      skipped: [cc.email],
      left_out: [{ email: cc.email, reason }],
    });
    renderButton();
    await save(await openForm());
    expect(await notice()).toBe(said);
  });

  it("doesn't say it moved when the email didn't land on the deal", async () => {
    // Read again, a Career Toolkit thread leaves the CRM, so it is on neither
    // deal.
    answer({
      attached: false,
      next_sync: false,
      moved_from: { id: pilot.id, name: pilot.name },
      not_kept: "amaru_toolkit",
    });
    renderButton();
    await save(await openForm());
    expect(await notice()).toBe(
      "Added to the pipeline, but this email isn't on the deal: Motion leaves Career Toolkit mail out.",
    );
  });
});

describe("the people Add to pipeline offers", () => {
  it("lists a thread's people once, the latest sender first, without you", () => {
    expect(
      pipelineParticipants(
        [
          {
            from: "Ada Lovelace <ada@acme.org>",
            to: "Arturo <arturo@goamaru.com>",
            cc: "Bo Chen <bo@acme.org>",
          },
          {
            from: "Arturo <arturo@goamaru.com>",
            to: "Ada Lovelace <ada@acme.org>, cy@acme.org",
            cc: "team@goamaru.com",
          },
          { from: "Bo Chen <BO@acme.org>", to: "arturo@goamaru.com", cc: "" },
        ],
        "arturo@goamaru.com",
      ),
    ).toEqual([
      { email: "bo@acme.org", name: "Bo Chen" },
      { email: "ada@acme.org", name: "Ada Lovelace" },
      { email: "cy@acme.org", name: "" },
    ]);
  });
  it("leaves out a personal address of yours as well as the team's", () => {
    expect(
      pipelineParticipants(
        [{ from: "Me <me@gmail.com>", to: "Dana <dana@x.org>", cc: "" }],
        "me@gmail.com",
      ),
    ).toEqual([{ email: "dana@x.org", name: "Dana" }]);
  });

  describe("on a group email (D39)", () => {
    const me = "arturo@goamaru.com";
    /** `n` people at city.gov, as a header lists them. */
    const others = (n: number) =>
      Array.from({ length: n }, (_, i) => `holder${i}@city.gov`).join(", ");

    it("names the last person who wrote, once more than 10 people are on it", () => {
      expect(
        pipelineGroup(
          [{ from: "Ada Lovelace <ada@acme.org>", to: others(10), cc: me }],
          me,
        ),
      ).toEqual({ lastWriter: "ada@acme.org" });
    });
    it("passes over your own reply to the outside writer before it", () => {
      expect(
        pipelineGroup(
          [
            { from: "Ada Lovelace <ADA@acme.org>", to: `${me}, ${others(10)}` },
            { from: `Arturo <${me}>`, to: "ada@acme.org", cc: others(10) },
          ],
          me,
        ),
      ).toEqual({ lastWriter: "ada@acme.org" });
    });
    it("passes over a no-reply sender to the person who wrote before it", () => {
      expect(
        pipelineGroup(
          [
            { from: "Dana Reyes <dana@city.gov>", to: others(10) },
            { from: "City of Revere <no-reply@city.gov>", to: others(10) },
          ],
          me,
        ),
      ).toEqual({ lastWriter: "dana@city.gov" });
    });
    it("names nobody when only you wrote", () => {
      expect(pipelineGroup([{ from: me, to: others(11) }], me)).toEqual({
        lastWriter: null,
      });
    });
    it("reads a sender whose name is written Last, First, unquoted", () => {
      expect(
        pipelineGroup(
          [{ from: "Reyes, Dana <dana@city.gov>", to: others(10) }],
          me,
        ),
      ).toEqual({ lastWriter: "dana@city.gov" });
    });
    it("doesn't count the pieces of names written Last, First as people", () => {
      // Six people: Dana and five more, each named Last, First.
      const five = Array.from(
        { length: 5 },
        (_, i) => `Last${i}, First${i} <p${i}@city.gov>`,
      ).join(", ");
      expect(
        pipelineGroup([{ from: "Reyes, Dana <dana@city.gov>", to: five }], me),
      ).toBeNull();
    });
    it("counts neither you, the team nor a machine address", () => {
      expect(
        pipelineGroup(
          [
            {
              from: "Ada Lovelace <ada@acme.org>",
              to: `${others(9)}, ${me}, team@goamaru.com`,
              cc: "no-reply@city.gov",
            },
          ],
          me,
        ),
      ).toBeNull();
    });
  });
});

describe("who joins the deal from Add to pipeline", () => {
  // Cy, copied in too, was deleted from Motion.
  const cy = { email: "cy@acme.org", name: "Cy Ward" };
  beforeEach(() => {
    preview = {
      ...preview,
      people: [
        ...preview.people,
        {
          email: cy.email,
          person_id: null,
          name: null,
          deleted: {
            id: "00000000-0000-4000-8000-0000000000a3",
            name: "Cy Ward",
          },
        },
      ],
    };
  });

  it("ticks everyone on the email but someone deleted from Motion, and says what the ticks do", async () => {
    renderButton([sender, cc, cy]);
    const dialog = await openForm();
    const ticked = (who: RegExp) =>
      within(dialog).getByRole<HTMLInputElement>("checkbox", { name: who })
        .checked;
    expect([/Ada Lovelace/, /Bo Chen/, /Cy Ward/].map(ticked)).toEqual([
      true,
      true,
      false,
    ]);
    // Said beside the ticks, and read out with them.
    const people = within(dialog).getByRole("group", { name: "People" });
    const said = document.getElementById(
      people.getAttribute("aria-describedby") ?? "",
    );
    expect(said?.textContent).toBe(
      "Everyone ticked joins the deal. Anyone unticked won't join it on their own.",
    );
    expect(people.contains(said)).toBe(true);
  });

  it("sends whoever is left unticked, as the email names them, so Motion keeps them off the deal", async () => {
    renderButton([sender, cc, cy]);
    const dialog = await openForm();
    // A name typed for Bo goes only with him ticked.
    fireEvent.change(
      within(dialog).getByRole("textbox", { name: `Name for ${cc.email}` }),
      { target: { value: "Bobby" } },
    );
    fireEvent.click(within(dialog).getByRole("checkbox", { name: /Bobby/ }));
    await save(dialog);
    expect(posts()[0].body).toMatchObject({
      people: [sender],
      unticked: [cc, cy],
    });
  });

  it("sends no one unticked when everyone is ticked", async () => {
    renderButton();
    await save(await openForm());
    expect(posts()[0].body).not.toHaveProperty("unticked");
  });

  describe("someone kept off the deal chosen", () => {
    // Bo, in Motion, was taken off Acme pilot, the deal chosen for you, and
    // Jane, whom Motion is asking about, was left unticked on a card for it.
    const jane = { email: "jane@acme.org", name: "Jane Doe" };
    beforeEach(() => {
      preview = {
        ...preview,
        people: [
          preview.people[0],
          {
            email: cc.email,
            person_id: "00000000-0000-4000-8000-0000000000b1",
            name: "Bo Chen",
            kept_off: [pilot.id],
          },
          preview.people[2],
          {
            email: jane.email,
            person_id: null,
            name: null,
            kept_off: [pilot.id],
          },
        ],
        open_deals: [{ ...pilot, collects: true }],
      };
    });
    const tickOf = (dialog: HTMLElement, who: RegExp) =>
      within(dialog).getByRole<HTMLInputElement>("checkbox", { name: who });

    it("starts them unticked and says why, but on another deal", async () => {
      renderButton([sender, cc, cy, jane]);
      const dialog = await openForm();
      expect(
        within(dialog).getByRole("radio", { name: /Acme pilot/ }),
      ).toHaveProperty("checked", true);
      for (const who of [/^Bo Chen/, /^Jane Doe/]) {
        expect(tickOf(dialog, who).checked).toBe(false);
        expect(
          tickOf(dialog, who).closest(".crm-check")?.textContent,
        ).toContain("kept off this deal");
      }
      // Nobody is kept off a new deal: they're ticked, as everyone is.
      fireEvent.click(within(dialog).getByRole("radio", { name: "New deal" }));
      for (const who of [/^Bo Chen/, /^Jane Doe/]) {
        expect(tickOf(dialog, who).checked).toBe(true);
        expect(
          tickOf(dialog, who).closest(".crm-check")?.textContent,
        ).not.toContain("kept off");
      }
      fireEvent.click(
        within(dialog).getByRole("radio", { name: /Acme pilot/ }),
      );
      await save(dialog);
      expect(posts()[0].body).toMatchObject({
        people: [sender],
        unticked: [cc, cy, jane],
        deal: { id: pilot.id },
      });
    });

    it("puts them back on it once they're ticked by hand", async () => {
      renderButton([sender, cc, cy, jane]);
      const dialog = await openForm();
      fireEvent.click(tickOf(dialog, /^Bo Chen/));
      expect(
        tickOf(dialog, /^Bo Chen/).closest(".crm-check")?.textContent,
      ).not.toContain("kept off");
      await save(dialog);
      expect(posts()[0].body).toMatchObject({
        people: [sender, cc],
        unticked: [cy, jane],
      });
    });
  });
});

describe("Add to pipeline on a group email (D39)", () => {
  // Dana wrote to ten others: Eli and nine more.
  const dana = { email: "dana@city.gov", name: "Dana Reyes" };
  const eli = { email: "eli@city.gov", name: "Eli Park" };
  const eleven = [
    dana,
    eli,
    ...Array.from({ length: 9 }, (_, i) => ({
      email: `holder${i}@city.gov`,
      name: `Holder ${i}`,
    })),
  ];
  beforeEach(() => {
    preview = {
      ...preview,
      people: eleven.map((p) => ({
        email: p.email,
        person_id: null,
        name: null,
      })),
    };
  });
  /** Who is ticked, by address. */
  const ticked = (dialog: HTMLElement) =>
    within(within(dialog).getByRole("group", { name: "People" }))
      .getAllByRole<HTMLInputElement>("checkbox")
      .filter((box) => box.checked)
      .map((box) => box.value);
  /** The lines read out with the people, in order. */
  const said = (dialog: HTMLElement) =>
    (
      within(dialog)
        .getByRole("group", { name: "People" })
        .getAttribute("aria-describedby") ?? ""
    )
      .split(" ")
      .map((line) => document.getElementById(line)?.textContent);
  const whatTicksDo =
    "Everyone ticked joins the deal. Anyone unticked won't join it on their own.";

  it("only the last person who wrote starts ticked, and a line says why", async () => {
    renderButton(eleven, { lastWriter: dana.email });
    const dialog = await openForm();
    expect(ticked(dialog)).toEqual([dana.email]);
    expect(said(dialog)).toEqual([
      "This email went to more than 10 people, so only Dana Reyes starts ticked.",
      whatTicksDo,
    ]);
    await save(dialog);
    expect(posts()[0].body).toMatchObject({ people: [dana] });
    expect(posts()[0].body).not.toHaveProperty("unticked");
  });

  it("when only you wrote, nobody starts ticked and Save waits", async () => {
    renderButton(eleven, { lastWriter: null });
    const dialog = await openForm();
    expect(ticked(dialog)).toEqual([]);
    expect(
      within(dialog).getByRole("button", { name: "Save" }),
    ).toHaveProperty("disabled", true);
    expect(said(dialog)).toEqual([
      "This email went to more than 10 people, so nobody starts ticked.",
      whatTicksDo,
    ]);
  });

  it("when the last writer was deleted from Motion, nobody starts ticked", async () => {
    preview = {
      ...preview,
      people: preview.people.map((k) =>
        k.email === dana.email
          ? {
              ...k,
              deleted: {
                id: "00000000-0000-4000-8000-0000000000a4",
                name: "Dana Reyes",
              },
            }
          : k,
      ),
    };
    renderButton(eleven, { lastWriter: dana.email });
    const dialog = await openForm();
    expect(ticked(dialog)).toEqual([]);
    expect(said(dialog)[0]).toBe(
      "This email went to more than 10 people, so nobody starts ticked.",
    );
  });

  it("only people you untick yourself are kept off", async () => {
    renderButton(eleven, { lastWriter: dana.email });
    const dialog = await openForm();
    fireEvent.click(
      within(dialog).getByRole("checkbox", { name: /Dana Reyes/ }),
    );
    fireEvent.click(within(dialog).getByRole("checkbox", { name: /Eli Park/ }));
    await save(dialog);
    expect(posts()[0].body).toMatchObject({
      people: [eli],
      unticked: [dana],
    });
  });

  it("isn't a group when Motion keeps 10 or fewer people for the thread: everyone starts ticked", async () => {
    // Motion leaves one of them out (on Never track, say), so the sync adds
    // the other ten when the email joins the deal: the card says so.
    preview = { ...preview, people_count: 10 };
    renderButton(eleven, { lastWriter: dana.email });
    const dialog = await openForm();
    expect(ticked(dialog)).toEqual(eleven.map((p) => p.email));
    expect(said(dialog)).toEqual([whatTicksDo]);
  });

  it("stays a group when Motion keeps more than 10 people for the thread", async () => {
    preview = { ...preview, people_count: 11 };
    renderButton(eleven, { lastWriter: dana.email });
    const dialog = await openForm();
    expect(ticked(dialog)).toEqual([dana.email]);
  });

  it("with 10 people everyone starts ticked, and there is no line", async () => {
    const ten = eleven.slice(0, 10);
    renderButton(ten);
    const dialog = await openForm();
    expect(ticked(dialog)).toEqual(ten.map((p) => p.email));
    expect(said(dialog)).toEqual([whatTicksDo]);
    expect(within(dialog).queryByText(/went to more than/)).toBeNull();
  });
});

describe("Add to pipeline while the thread loads", () => {
  // The reader draws the button beside the sender, or in the toolbar once a
  // conversation of several emails loads: a button drawn anew.
  const reader = (place: "row" | "toolbar") => (
    <CrmProvider>
      <div>
        {place === "toolbar" && (
          <AddToPipeline threadId="t1" participants={[sender, cc]} place="toolbar" />
        )}
      </div>
      <div>
        {place === "row" && (
          <AddToPipeline threadId="t1" participants={[sender, cc]} place="row" />
        )}
      </div>
    </CrmProvider>
  );

  it("keeps what you typed when the whole thread brings more people", async () => {
    const cy = { email: "cy@acme.org", name: "Cy Ward" };
    const button = (participants: Array<{ email: string; name: string }>) => (
      <CrmProvider>
        <AddToPipeline threadId="t1" participants={participants} place="row" />
      </CrmProvider>
    );
    const { rerender } = render(button([sender, cc]));
    const dialog = await openForm();
    const box = (label: string) => within(dialog).getByLabelText(label);
    const type = (label: string, value: string) =>
      fireEvent.change(box(label), { target: { value } });
    // Every box typed in: a new company, Bo unticked, Ada's name fixed, New
    // deal picked, and each of its boxes.
    fireEvent.change(
      within(dialog).getByRole("combobox", { name: "Company (optional)" }),
      { target: { value: "Beta Co" } },
    );
    fireEvent.click(
      await within(dialog).findByRole("option", { name: "Add “Beta Co”" }),
    );
    fireEvent.click(within(dialog).getByRole("checkbox", { name: /Bo Chen/ }));
    type(`Name for ${sender.email}`, "Ada King");
    fireEvent.click(within(dialog).getByRole("radio", { name: "New deal" }));
    type("Deal name", "Beta training");
    type("Stage", "meeting");
    type("Value", "$4,500");
    type("Currency", "other");
    fireEvent.change(
      within(dialog).getByRole("textbox", { name: "Three-letter code" }),
      { target: { value: "MXN" } },
    );
    type("Next step", "Send the invite");
    type("Notes", "Training in November");
    const allTyped = () => {
      expect(
        within(dialog).getByRole("combobox", { name: "Company (optional)" }),
      ).toHaveProperty("value", "Beta Co");
      expect(
        within(dialog).getByText("New company. It’s added when you save."),
      ).toBeTruthy();
      expect(
        within(dialog).getByRole("checkbox", { name: /Ada King/ }),
      ).toHaveProperty("checked", true);
      expect(
        within(dialog).getByRole("checkbox", { name: /Bo Chen/ }),
      ).toHaveProperty("checked", false);
      expect(box(`Name for ${sender.email}`)).toHaveProperty(
        "value",
        "Ada King",
      );
      expect(
        within(dialog).getByRole("radio", { name: "New deal" }),
      ).toHaveProperty("checked", true);
      expect(box("Deal name")).toHaveProperty("value", "Beta training");
      expect(box("Stage")).toHaveProperty("value", "meeting");
      expect(box("Value")).toHaveProperty("value", "$4,500");
      expect(box("Currency")).toHaveProperty("value", "other");
      expect(box("Three-letter code")).toHaveProperty("value", "MXN");
      expect(box("Next step")).toHaveProperty("value", "Send the invite");
      expect(box("Notes")).toHaveProperty("value", "Training in November");
    };
    allTyped();

    // The whole thread loads: Cy was copied in on an earlier email, so the
    // email is checked again with him. The answer waits until released.
    let release!: () => void;
    previewHeld = new Promise((resolve) => (release = resolve));
    preview = {
      ...preview,
      people: [
        ...preview.people,
        {
          email: cy.email,
          person_id: "00000000-0000-4000-8000-0000000000a3",
          name: "Cyrus Ward",
        },
      ],
    };
    rerender(button([sender, cc, cy]));
    await waitFor(() =>
      expect(calls.some((c) => c.url.includes("cy%40acme.org"))).toBe(true),
    );
    // The same form stays open while it checks, with everything typed...
    expect(screen.getByRole("dialog", { name: "Add to pipeline" })).toBe(
      dialog,
    );
    allTyped();
    // ...and Cy, on the email too, starts ticked, as everyone does.
    expect(
      within(dialog).getByRole("checkbox", { name: /Cy Ward/ }),
    ).toHaveProperty("checked", true);
    release();
    // Once the answer comes, Cy shows as Motion knows him, still ticked.
    expect(
      await within(dialog).findByRole("checkbox", { name: /Cyrus Ward/ }),
    ).toHaveProperty("checked", true);
    expect(screen.getByRole("dialog", { name: "Add to pipeline" })).toBe(
      dialog,
    );
    allTyped();

    await save(dialog);
    expect(posts()[0].body).toEqual({
      action_key: expect.any(String),
      thread_id: "t1",
      same_name: "ask",
      people: [{ email: sender.email, name: "Ada King" }, cy],
      unticked: [cc],
      company: { name: "Beta Co" },
      deal: {
        name: "Beta training",
        stage: "meeting",
        value_cents: 450000,
        currency: "MXN",
        next_step: "Send the invite",
        notes: "Training in November",
      },
    });
  });

  it("opens again where the button moves to, and not once it's closed or its email is gone", async () => {
    const { rerender, unmount } = render(reader("row"));
    let dialog = await openForm();
    const companyBox = () =>
      within(dialog).getByRole("combobox", { name: "Company (optional)" });
    const saveButton = () =>
      within(dialog).getByRole("button", { name: "Save" });
    fireEvent.click(within(dialog).getByRole("checkbox", { name: /Bo Chen/ }));
    fireEvent.change(within(dialog).getByLabelText("Next step"), {
      target: { value: "Send the invite" },
    });
    // A company typed over Motion's guess and not picked yet: Save waits.
    fireEvent.change(companyBox(), { target: { value: "Beacon La" } });
    expect(saveButton()).toHaveProperty("disabled", true);
    rerender(reader("toolbar"));
    dialog = screen.getByRole("dialog", { name: "Add to pipeline" });
    // Bo, unticked, stays so.
    expect(
      within(dialog).getByRole("checkbox", { name: /Bo Chen/ }),
    ).toHaveProperty("checked", false);
    expect(within(dialog).getByLabelText("Next step")).toHaveProperty(
      "value",
      "Send the invite",
    );
    // The typing in Company too, so Save still waits for a pick.
    expect(companyBox()).toHaveProperty("value", "Beacon La");
    expect(saveButton()).toHaveProperty("disabled", true);
    // Something's typed, so closing it still asks.
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    fireEvent.click(await screen.findByRole("button", { name: "Discard it" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    // Closed, it stays closed wherever the button goes.
    rerender(reader("row"));
    expect(screen.queryByRole("dialog")).toBeNull();
    // Left open as its email goes, it doesn't come back with the email.
    await openForm();
    unmount();
    renderButton();
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Add to pipeline" }),
      ).toHaveProperty("disabled", false),
    );
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("goes on with a save on its way where the button moves to: closed once saved, or saying why not", async () => {
    // Saved while the conversation loads, as Save is pressed straight away.
    let release!: () => void;
    saveHeld = new Promise((resolve) => (release = resolve));
    const first = render(reader("row"));
    let dialog = await openForm();
    fireEvent.change(within(dialog).getByLabelText("Next step"), {
      target: { value: "Send the invite" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    first.rerender(reader("toolbar"));
    dialog = screen.getByRole("dialog", { name: "Add to pipeline" });
    // Drawn anew, it's still saving, so nothing can be pressed twice...
    expect(
      within(dialog).getByRole("button", { name: "Saving…" }),
    ).toHaveProperty("disabled", true);
    expect(
      within(dialog).getByRole("button", { name: "Cancel" }),
    ).toHaveProperty("disabled", true);
    // ...and once it's saved, it closes, with the notice said once.
    release();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(await notice()).toBe("Added to the pipeline.");
    expect(posts()).toHaveLength(1);
    cleanup();

    // Refused, the card drawn anew says why, outlines the box, and can be
    // saved again.
    saveReply = {
      status: 400,
      body: {
        error: "Check Next step: keep it to 3,000 characters.",
        fields: ["deal.next_step"],
      },
    };
    saveHeld = new Promise((resolve) => (release = resolve));
    const second = render(reader("row"));
    dialog = await openForm();
    fireEvent.change(within(dialog).getByLabelText("Next step"), {
      target: { value: "Send the invite" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    second.rerender(reader("toolbar"));
    dialog = screen.getByRole("dialog", { name: "Add to pipeline" });
    release();
    expect((await within(dialog).findByRole("alert")).textContent).toBe(
      "Check Next step: keep it to 3,000 characters.",
    );
    expect(
      within(dialog).getByLabelText("Next step").getAttribute("aria-invalid"),
    ).toBe("true");
    expect(
      within(dialog).getByRole("button", { name: "Save" }),
    ).toHaveProperty("disabled", false);
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("goes on bringing someone back where the button moves to, and ticks them there", async () => {
    // Ada, who wrote, was deleted from Motion. Bringing her back waits until
    // released.
    const ada = "00000000-0000-4000-8000-0000000000a1";
    preview = {
      ...preview,
      people: [
        {
          email: sender.email,
          person_id: null,
          name: null,
          deleted: { id: ada, name: "Ada King" },
        },
        preview.people[1],
      ],
    };
    let restored!: () => void;
    const restoring = new Promise<void>((resolve) => (restored = resolve));
    restoreReply = async () => {
      await restoring;
      preview = {
        ...preview,
        people: [
          { email: sender.email, person_id: ada, name: "Ada King" },
          preview.people[1],
        ],
      };
      return json({ restored: [{ id: ada, name: "Ada King" }] });
    };
    const { rerender } = render(reader("row"));
    let dialog = await openForm();
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Bring back Ada King" }),
    );
    rerender(reader("toolbar"));
    dialog = screen.getByRole("dialog", { name: "Add to pipeline" });
    const saveButton = () =>
      within(dialog).getByRole("button", { name: "Save" });
    // Drawn anew, it's still bringing her back: Save waits, and Bring back
    // can't be pressed again.
    expect(saveButton()).toHaveProperty("disabled", true);
    const bringBack = within(dialog).getByRole("button", {
      name: "Bring back Ada King",
    });
    expect(bringBack.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(bringBack);
    restored();
    // Brought back, she's ticked on this card, beside Bo.
    await waitFor(() =>
      expect(
        within(dialog)
          .getByRole("checkbox", { name: /Ada King/ })
          .closest(".crm-check")!.textContent,
      ).toBe("Ada King · ada@acme.org · in Motion"),
    );
    for (const who of [/Ada King/, /Bo Chen/])
      expect(
        within(dialog).getByRole("checkbox", { name: who }),
      ).toHaveProperty("checked", true);
    expect(saveButton()).toHaveProperty("disabled", false);
    expect(
      calls.filter((c) => c.url === "/api/crm/records/people/restore"),
    ).toHaveLength(1);
  });

  it("keeps typing in the box it was in where the button moves to, and gives focus back to the button", async () => {
    const { rerender } = render(reader("row"));
    let dialog = await openForm();
    const next = within(dialog).getByLabelText("Next step");
    next.focus();
    fireEvent.change(next, { target: { value: "Send th" } });
    rerender(reader("toolbar"));
    dialog = screen.getByRole("dialog", { name: "Add to pipeline" });
    expect(document.activeElement).toBe(
      within(dialog).getByLabelText("Next step"),
    );
    // Closed, it gives focus to the button where it is now.
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    fireEvent.click(await screen.findByRole("button", { name: "Discard it" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Add to pipeline" }),
    );
  });
});

describe("someone deleted from Motion, on Add to pipeline", () => {
  const ada = "00000000-0000-4000-8000-0000000000a1";
  // Ada, who wrote, was deleted from Motion. Bo is new to it.
  beforeEach(() => {
    preview = {
      ...preview,
      people: [
        {
          email: sender.email,
          person_id: null,
          name: null,
          deleted: { id: ada, name: "Ada King" },
        },
        { email: cc.email, person_id: null, name: null },
      ],
    };
  });
  /** Ada's line on the card, as it reads. */
  const adaLine = (dialog: HTMLElement) =>
    within(dialog)
      .getByRole("checkbox", { name: /Ada King/ })
      .closest(".crm-check")!.textContent;
  const saves = () =>
    calls.filter(
      (c) => c.method === "POST" && c.url === "/api/crm/pipeline/email",
    );

  it("marks them, unticked, holds Save while they're ticked, and saves the rest without them", async () => {
    renderButton();
    const dialog = await openForm();
    // As Motion had her, with no box to name her: she isn't someone new.
    expect(adaLine(dialog)).toBe(
      "Ada King was deleted · Bring back · ada@acme.org",
    );
    expect(
      within(dialog).queryByRole("textbox", {
        name: `Name for ${sender.email}`,
      }),
    ).toBeNull();
    // She wrote, but isn't ticked: Save can't add her as she is. Bo is.
    const tick = within(dialog).getByRole("checkbox", { name: /Ada King/ });
    expect(tick).toHaveProperty("checked", false);
    const saveButton = within(dialog).getByRole("button", { name: "Save" });
    expect(saveButton).toHaveProperty("disabled", false);
    // Ticked, Save waits until she's brought back or unticked.
    fireEvent.click(tick);
    expect(saveButton).toHaveProperty("disabled", true);
    fireEvent.click(tick);
    await save(dialog);
    expect(saves()).toHaveLength(1);
    expect(saves()[0].body).toMatchObject({ people: [cc] });
    expect(
      calls.some((c) => c.url === "/api/crm/records/people/restore"),
    ).toBe(false);
  });

  it("Bring back brings them back and ticks them, on the same card with everything typed", async () => {
    // Bringing her back waits until she's restored.
    let restored!: () => void;
    const restoring = new Promise<void>((resolve) => (restored = resolve));
    restoreReply = async () => {
      await restoring;
      // Back in Motion: the email's next check finds her there.
      preview = {
        ...preview,
        people: [
          { email: sender.email, person_id: ada, name: "Ada King" },
          preview.people[1],
        ],
      };
      return json({ restored: [{ id: ada, name: "Ada King" }] });
    };
    renderButton();
    const dialog = await openForm();
    const saveButton = within(dialog).getByRole("button", { name: "Save" });
    const bringBack = within(dialog).getByRole("button", {
      name: "Bring back Ada King",
    });
    fireEvent.change(within(dialog).getByLabelText("Next step"), {
      target: { value: "Send the invite" },
    });
    // The email's next check waits until released.
    let release!: () => void;
    previewHeld = new Promise((resolve) => (release = resolve));
    fireEvent.click(bringBack);
    // While she's brought back, Save waits, and Bring back can't be pressed
    // twice, though it isn't disabled, so it keeps the keyboard's focus.
    expect(saveButton).toHaveProperty("disabled", true);
    expect(bringBack.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(bringBack);
    restored();
    // Brought back, she's ticked, and Save waits for the check to show her
    // in Motion.
    await waitFor(() =>
      expect(
        within(dialog).getByRole("checkbox", { name: /Ada King/ }),
      ).toHaveProperty("checked", true),
    );
    expect(
      calls
        .filter((c) => c.url === "/api/crm/records/people/restore")
        .map((c) => c.body),
    ).toEqual([{ ids: [ada] }]);
    expect(saveButton).toHaveProperty("disabled", true);
    release();
    await waitFor(() =>
      expect(adaLine(dialog)).toBe("Ada King · ada@acme.org · in Motion"),
    );
    // The same card, with everything typed in it.
    expect(screen.getByRole("dialog", { name: "Add to pipeline" })).toBe(
      dialog,
    );
    expect(
      within(dialog).getByRole("checkbox", { name: /Ada King/ }),
    ).toHaveProperty("checked", true);
    expect(
      within(dialog).getByRole("checkbox", { name: /Bo Chen/ }),
    ).toHaveProperty("checked", true);
    expect(within(dialog).getByLabelText("Next step")).toHaveProperty(
      "value",
      "Send the invite",
    );
    await save(dialog);
    expect(saves()[0].body).toMatchObject({
      people: [sender, cc],
      deal: { next_step: "Send the invite" },
    });
  });

  it("says why when they can't be brought back, and leaves them as they were", async () => {
    restoreReply = () => json({ error: "CRM request failed." }, 500);
    renderButton();
    const dialog = await openForm();
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Bring back Ada King" }),
    );
    expect((await within(dialog).findByRole("alert")).textContent).toBe(
      "CRM request failed.",
    );
    expect(adaLine(dialog)).toBe(
      "Ada King was deleted · Bring back · ada@acme.org",
    );
    expect(
      within(dialog).getByRole("checkbox", { name: /Ada King/ }),
    ).toHaveProperty("checked", false);
    expect(
      within(dialog)
        .getByRole("button", { name: "Bring back Ada King" })
        .getAttribute("aria-disabled"),
    ).toBeNull();
  });

  it("gives their checkbox the focus Bring back had, once the email's check shows them in Motion", async () => {
    restoreReply = async () => {
      preview = {
        ...preview,
        people: [
          { email: sender.email, person_id: ada, name: "Ada King" },
          preview.people[1],
        ],
      };
      return json({ restored: [{ id: ada, name: "Ada King" }] });
    };
    renderButton();
    const dialog = await openForm();
    const bringBack = within(dialog).getByRole("button", {
      name: "Bring back Ada King",
    });
    bringBack.focus();
    fireEvent.click(bringBack);
    expect(document.activeElement).toBe(bringBack);
    await waitFor(() =>
      expect(adaLine(dialog)).toBe("Ada King · ada@acme.org · in Motion"),
    );
    // Bring back went with her old line, so her checkbox takes the focus.
    await waitFor(() =>
      expect(document.activeElement).toBe(
        within(dialog).getByRole("checkbox", { name: /Ada King/ }),
      ),
    );
  });

  it("leaves the focus in a box typed in while they're brought back", async () => {
    let restored!: () => void;
    const restoring = new Promise<void>((resolve) => (restored = resolve));
    restoreReply = async () => {
      await restoring;
      preview = {
        ...preview,
        people: [
          { email: sender.email, person_id: ada, name: "Ada King" },
          preview.people[1],
        ],
      };
      return json({ restored: [{ id: ada, name: "Ada King" }] });
    };
    renderButton();
    const dialog = await openForm();
    const bringBack = within(dialog).getByRole("button", {
      name: "Bring back Ada King",
    });
    bringBack.focus();
    fireEvent.click(bringBack);
    const next = within(dialog).getByLabelText("Next step");
    next.focus();
    restored();
    await waitFor(() =>
      expect(adaLine(dialog)).toBe("Ada King · ada@acme.org · in Motion"),
    );
    expect(
      within(dialog).getByRole("checkbox", { name: /Ada King/ }),
    ).toHaveProperty("checked", true);
    expect(document.activeElement).toBe(next);
  });
});

describe("someone with the name of someone in Motion, on Add to pipeline", () => {
  // Motion has a Bo Chen at Northwind, and a Cy Ward; Bo and Cy on the email
  // are new to it.
  const cy = { email: "cy@acme.org", name: "Cy Ward" };
  const boInMotion = {
    id: "00000000-0000-4000-8000-0000000000b1",
    name: "Bo Chen",
    hidden: false,
    company_name: "Northwind",
    email: "bo@gmail.com",
  };
  const cyInMotion = {
    id: "00000000-0000-4000-8000-0000000000b2",
    name: "Cy Ward",
    hidden: true,
    company_name: null,
    email: "cy@gmail.com",
  };
  /** The save's answer: it saved nothing, and asks about these people. */
  const asks = (...people: Array<[string, object]>) => ({
    status: 200,
    body: {
      status: "same_name",
      people: people.map(([email, person]) => ({ email, person })),
    },
  });
  let saved: typeof saveReply;
  beforeEach(() => {
    saved = saveReply;
    preview = {
      ...preview,
      people: [
        ...preview.people,
        { email: cy.email, person_id: null, name: null },
      ],
    };
  });
  const saves = () =>
    calls.filter(
      (c) => c.method === "POST" && c.url === "/api/crm/pipeline/email",
    );
  /** Each person's line on the card, and what shows after it. */
  const lineOf = (dialog: HTMLElement, address: string) =>
    within(dialog)
      .getByRole("checkbox", { name: new RegExp(address) })
      .closest(".crm-check")!;

  it("asks beside them, saves nothing, keeps everything typed, and saves with the answer", async () => {
    saveReply = asks([cc.email, boInMotion]);
    renderButton([sender, cc, cy]);
    const dialog = await openForm();
    fireEvent.change(within(dialog).getByLabelText("Next step"), {
      target: { value: "Send the invite" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    const question = await within(dialog).findByRole("alert");
    expect(question.textContent).toBe(
      "You already have a Bo Chen (Northwind, bo@gmail.com). Is this someone else?",
    );
    // Right after Bo's line.
    expect(
      lineOf(dialog, cc.email).nextElementSibling?.contains(question),
    ).toBe(true);
    // Nothing is said or closed, and everything typed is kept.
    expect(screen.queryByRole("status")).toBeNull();
    expect(within(dialog).getByLabelText("Next step")).toHaveProperty(
      "value",
      "Send the invite",
    );
    saveReply = saved;
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Add as someone new" }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(await notice()).toBe("Added to the pipeline.");
    expect(saves().map((s) => s.body)).toMatchObject([
      {
        same_name: "ask",
        people: [sender, cc, cy],
        deal: { next_step: "Send the invite" },
      },
      {
        same_name: "ask",
        people: [sender, { ...cc, same_name: "new" }, cy],
        deal: { next_step: "Send the invite" },
      },
    ]);
    // One opening, one key: nothing was saved the first time.
    expect(saves()[1].body).toMatchObject({
      action_key: (saves()[0].body as { action_key: string }).action_key,
    });
  });

  it("Same person saves them as the person Motion has", async () => {
    saveReply = asks([cc.email, boInMotion]);
    renderButton([sender, cc, cy]);
    const dialog = await openForm();
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    await within(dialog).findByRole("alert");
    saveReply = saved;
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Same person" }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(saves()[1].body).toMatchObject({
      people: [sender, { ...cc, same_name: boInMotion.id }, cy],
    });
  });

  it("asks about each of them beside them, and asks again only about those not answered", async () => {
    saveReply = asks([cc.email, boInMotion], [cy.email, cyInMotion]);
    renderButton([sender, cc, cy]);
    const dialog = await openForm();
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(within(dialog).getAllByRole("alert")).toHaveLength(2),
    );
    const [aboutBo, aboutCy] = within(dialog).getAllByRole("alert");
    expect(lineOf(dialog, cc.email).nextElementSibling?.contains(aboutBo)).toBe(
      true,
    );
    expect(aboutCy.textContent).toBe(
      "Motion already has a Cy Ward, hidden from People (cy@gmail.com). Is this someone else?",
    );
    expect(lineOf(dialog, cy.email).nextElementSibling?.contains(aboutCy)).toBe(
      true,
    );
    // Bo answered: it asks again only about Cy.
    saveReply = asks([cy.email, cyInMotion]);
    fireEvent.click(
      within(
        lineOf(dialog, cc.email).nextElementSibling as HTMLElement,
      ).getByRole("button", { name: "Same person" }),
    );
    await waitFor(() =>
      expect(within(dialog).getAllByRole("alert")).toHaveLength(1),
    );
    expect(within(dialog).getByRole("alert").textContent).toContain("Cy Ward");
    saveReply = saved;
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Add as someone new" }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(saves().map((s) => (s.body as { people: unknown }).people)).toEqual([
      [sender, cc, cy],
      [sender, { ...cc, same_name: boInMotion.id }, cy],
      [
        sender,
        { ...cc, same_name: boInMotion.id },
        { ...cy, same_name: "new" },
      ],
    ]);
  });

  it("asks again once a name it asked about is changed, and not about someone unticked", async () => {
    saveReply = asks([cc.email, boInMotion], [cy.email, cyInMotion]);
    renderButton([sender, cc, cy]);
    const dialog = await openForm();
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(within(dialog).getAllByRole("alert")).toHaveLength(2),
    );
    // Another name may be someone else.
    fireEvent.change(
      within(dialog).getByRole("textbox", { name: `Name for ${cc.email}` }),
      { target: { value: "Bobby Chen" } },
    );
    // Unticked, Cy won't be added, so it doesn't ask about him.
    fireEvent.click(within(dialog).getByRole("checkbox", { name: /Cy Ward/ }));
    expect(within(dialog).queryByRole("alert")).toBeNull();
    saveReply = saved;
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(saves()[1].body).toMatchObject({
      people: [sender, { email: cc.email, name: "Bobby Chen" }],
      unticked: [cy],
    });
  });

  it("groups each pair of answers under whom it asks about, as they read the same", async () => {
    saveReply = asks([cc.email, boInMotion], [cy.email, cyInMotion]);
    renderButton([sender, cc, cy]);
    const dialog = await openForm();
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(within(dialog).getAllByRole("alert")).toHaveLength(2),
    );
    for (const who of [cc, cy]) {
      const group = within(dialog).getByRole("group", {
        name: `${who.name} · ${who.email}`,
      });
      expect(within(group).getByRole("alert").textContent).toContain(
        `a ${who.name}`,
      );
      expect(
        within(group)
          .getAllByRole("button")
          .map((b) => b.textContent),
      ).toEqual(["Add as someone new", "Same person"]);
    }
  });

  it("holds its answers while Save waits, as an answer saves the card", async () => {
    // Dee, on the email too, was deleted from Motion.
    const dee = { email: "dee@acme.org", name: "Dee Park" };
    preview = {
      ...preview,
      people: [
        ...preview.people,
        {
          email: dee.email,
          person_id: null,
          name: null,
          deleted: {
            id: "00000000-0000-4000-8000-0000000000a4",
            name: "Dee Park",
          },
        },
      ],
    };
    saveReply = asks([cc.email, boInMotion]);
    renderButton([sender, cc, cy, dee]);
    const dialog = await openForm();
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    await within(dialog).findByRole("alert");
    const answers = () =>
      ["Add as someone new", "Same person"].map(
        (name) =>
          within(dialog).getByRole<HTMLButtonElement>("button", { name })
            .disabled,
      );
    expect(answers()).toEqual([false, false]);
    // Someone deleted, ticked: Save waits until they're brought back.
    const deeTick = within(dialog).getByRole("checkbox", { name: /Dee Park/ });
    fireEvent.click(deeTick);
    expect(answers()).toEqual([true, true]);
    fireEvent.click(deeTick);
    expect(answers()).toEqual([false, false]);
    // A company typed and not picked yet: Save waits rather than drop it.
    fireEvent.change(
      within(dialog).getByRole("combobox", { name: "Company (optional)" }),
      { target: { value: "Beacon Labs" } },
    );
    expect(
      within(dialog).getByRole("button", { name: "Save" }),
    ).toHaveProperty("disabled", true);
    expect(answers()).toEqual([true, true]);
    expect(saves()).toHaveLength(1);
  });

  it("brings the question into view as it asks, and not again as a name is typed", async () => {
    // jsdom does not implement scrollIntoView.
    const scrolls = vi.fn();
    Element.prototype.scrollIntoView = scrolls;
    try {
      saveReply = asks([cc.email, boInMotion]);
      renderButton([sender, cc, cy]);
      const dialog = await openForm();
      fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
      const question = await within(dialog).findByRole("alert");
      await waitFor(() => expect(scrolls).toHaveBeenCalledTimes(1));
      expect((scrolls.mock.contexts[0] as Element).contains(question)).toBe(
        true,
      );
      // Cy, not asked about, gets his name fixed.
      const name = within(dialog).getByRole("textbox", {
        name: `Name for ${cy.email}`,
      });
      for (const typed of ["Cy", "Cy W", "Cy Wa"])
        fireEvent.change(name, { target: { value: typed } });
      expect(scrolls).toHaveBeenCalledTimes(1);
    } finally {
      delete (Element.prototype as Partial<Element>).scrollIntoView;
    }
  });

  it("keeps asking where the button moves to", async () => {
    saveReply = asks([cc.email, boInMotion]);
    const reader = (place: "row" | "toolbar") => (
      <CrmProvider>
        <div>
          {place === "toolbar" && (
            <AddToPipeline
              threadId="t1"
              participants={[sender, cc, cy]}
              place="toolbar"
            />
          )}
        </div>
        <div>
          {place === "row" && (
            <AddToPipeline
              threadId="t1"
              participants={[sender, cc, cy]}
              place="row"
            />
          )}
        </div>
      </CrmProvider>
    );
    const { rerender } = render(reader("row"));
    let dialog = await openForm();
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    await within(dialog).findByRole("alert");
    rerender(reader("toolbar"));
    dialog = screen.getByRole("dialog", { name: "Add to pipeline" });
    expect(within(dialog).getByRole("alert").textContent).toContain(
      "Is this someone else?",
    );
    saveReply = saved;
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Add as someone new" }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(saves()[1].body).toMatchObject({
      people: [sender, { ...cc, same_name: "new" }, cy],
    });
  });
});
