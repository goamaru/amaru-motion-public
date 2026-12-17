import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FullMessage } from "@/lib/google-gmail";

const { getSetting, loadGmailAttachmentsForHubSpot } = vi.hoisted(() => ({
  getSetting: vi.fn(),
  loadGmailAttachmentsForHubSpot: vi.fn(),
}));

vi.mock("@/lib/settings", () => ({ getSetting }));
vi.mock("@/lib/hubspot-email-attachments", () => ({ loadGmailAttachmentsForHubSpot }));

import { logThreadToHubSpot } from "@/lib/hubspot-thread-log";

const ME = "arturo@goamaru.com";

/* ─── A small in-memory HubSpot ────────────────────────────────────────────
   Enough of the contacts, emails, files and associations APIs to run the
   thread logger end to end. Records created during a test start out missing
   from search, like HubSpot's real indexing delay. */

interface CrmEmail {
  id: string;
  searchable: boolean;
  properties: Record<string, string>;
}
interface CrmContact {
  id: string;
  searchable: boolean;
  properties: { email: string; firstname: string; lastname: string };
}
interface SearchFilter {
  propertyName: string;
  operator: string;
  value: string;
}
interface SearchBody {
  filterGroups: Array<{ filters: SearchFilter[] }>;
  properties?: string[];
  after?: string;
}

/** HubSpot may return fewer results than asked for; make paging real. */
const FAKE_PAGE_SIZE = 2;

let crmEmails: CrmEmail[];
let crmContacts: CrmContact[];
let associations: string[];
let emailSearchStatus: number;
let contactCreateStatus: number;
let failEmailCreateWhenTextIncludes: string | null;
let uploadedFiles: number;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function matchesFilter(email: CrmEmail, filter: SearchFilter): boolean {
  const value = email.properties[filter.propertyName] ?? "";
  if (filter.operator === "EQ") return value.toLowerCase() === filter.value.toLowerCase();
  if (filter.operator === "GTE") return Date.parse(value) >= Number(filter.value);
  throw new Error(`Fake HubSpot doesn't support ${filter.operator}`);
}

function searchIndexCatchesUp(): void {
  for (const record of [...crmEmails, ...crmContacts]) record.searchable = true;
}

const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input);
  const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
  const timestamps = {
    createdAt: "2026-09-16T14:00:00.000Z",
    updatedAt: "2026-09-16T14:00:00.000Z",
    archived: false,
  };

  if (url.endsWith("/crm/v3/objects/emails/search")) {
    if (emailSearchStatus !== 200) {
      return json(
        { status: "error", message: "Internal error", category: "INTERNAL_ERROR" },
        emailSearchStatus
      );
    }
    const { filterGroups, properties = [], after } = body as SearchBody;
    const matches = crmEmails.filter(
      (email) =>
        email.searchable &&
        filterGroups.some((group) => group.filters.every((filter) => matchesFilter(email, filter)))
    );
    const start = Number(after ?? 0);
    const page = matches.slice(start, start + FAKE_PAGE_SIZE).map((email) => ({
      id: email.id,
      properties: Object.fromEntries(properties.map((name) => [name, email.properties[name] ?? null])),
      ...timestamps,
    }));
    const next = start + FAKE_PAGE_SIZE;
    return json({
      total: matches.length,
      results: page,
      ...(next < matches.length ? { paging: { next: { after: String(next) } } } : {}),
    });
  }

  if (url.endsWith("/crm/v3/objects/contacts/search")) {
    const wanted = (body as SearchBody).filterGroups.map((group) => group.filters[0].value);
    const results = crmContacts
      .filter((contact) => contact.searchable && wanted.includes(contact.properties.email))
      .map((contact) => ({ id: contact.id, properties: contact.properties, ...timestamps }));
    return json({ total: results.length, results });
  }

  if (url.endsWith("/crm/v3/objects/contacts")) {
    const { properties } = body as { properties: { email: string; firstname?: string; lastname?: string } };
    if (contactCreateStatus !== 201) {
      return json(
        {
          status: "error",
          message: "This app hasn't been granted all required scopes to make this call.",
          category: "MISSING_SCOPES",
        },
        contactCreateStatus
      );
    }
    const existing = crmContacts.find((contact) => contact.properties.email === properties.email);
    if (existing) {
      return json(
        {
          status: "error",
          message: `Contact already exists. Existing ID: ${existing.id}`,
          category: "CONFLICT",
        },
        409
      );
    }
    const created: CrmContact = {
      id: `contact-${properties.email.split("@")[0]}`,
      searchable: false,
      properties: { firstname: "", lastname: "", ...properties },
    };
    crmContacts.push(created);
    return json({ id: created.id, properties: created.properties, ...timestamps }, 201);
  }

  if (url.endsWith("/crm/v3/objects/emails")) {
    const { properties } = body as { properties: Record<string, string> };
    if (failEmailCreateWhenTextIncludes && properties.hs_email_text.includes(failEmailCreateWhenTextIncludes)) {
      return json(
        { status: "error", message: "Property values were not valid", category: "VALIDATION_ERROR" },
        400
      );
    }
    const created: CrmEmail = { id: `email-${crmEmails.length + 1}`, searchable: false, properties };
    crmEmails.push(created);
    return json({ id: created.id, properties, ...timestamps }, 201);
  }

  const association = url.match(/\/crm\/v4\/objects\/emails\/([^/]+)\/associations\/([^/]+)\/([^/]+)$/);
  if (association && init?.method === "PUT") {
    associations.push(`${association[1]} → ${association[2]}/${association[3]}`);
    return json({
      fromObjectTypeId: "0-49",
      fromObjectId: association[1],
      toObjectTypeId: association[2],
      toObjectId: association[3],
      labels: [],
    });
  }

  if (url.endsWith("/files/v3/files")) {
    uploadedFiles += 1;
    return json({ id: `file-${uploadedFiles}` }, 201);
  }

  throw new Error(`Unexpected HubSpot request: ${init?.method ?? "GET"} ${url}`);
});

/* ─── The BrightLab thread from the screenshot, oldest first ───────────── */

function gmailMessage(
  fields: Pick<FullMessage, "id" | "from" | "to" | "date" | "body"> & Partial<FullMessage>
): FullMessage {
  return {
    threadId: "thread-brightlab",
    subject: "Re: Lab Ready update",
    snippet: "",
    isRead: true,
    labels: ["INBOX"],
    attachments: [],
    ...fields,
  };
}

const FAREWELL = gmailMessage({
  id: "m1",
  subject: "Lab Ready update",
  from: '"Natalie Miller" <nmiller@brightlab.org>',
  to: "Lab Ready partners <partners@brightlab.org>",
  cc: "Arturo Natella <arturo@goamaru.com>, Ben Ortiz <bortiz@brightlab.org>",
  date: "Fri, 21 Aug 2026 09:02:00 -0400",
  body: "<p>Hi Lab Ready industry partners, I have some bittersweet news to share.</p>",
});
const REPLY = gmailMessage({
  id: "m2",
  from: "Arturo Natella <arturo@goamaru.com>",
  to: '"Natalie Miller" <nmiller@brightlab.org>',
  labels: ["SENT"],
  date: "Fri, 21 Aug 2026 11:40:00 -0400",
  body:
    "<p>Oh no! I wish you the best of luck in your new venture.</p>" +
    "<blockquote>On Fri, Aug 21, 2026, Natalie Miller &lt;nmiller@brightlab.org&gt; wrote: Hi Lab Ready industry partners</blockquote>",
});
const THANKS = gmailMessage({
  id: "m3",
  from: '"Natalie Miller" <nmiller@brightlab.org>',
  to: "Arturo Natella <arturo@goamaru.com>",
  date: "Thu, 27 Aug 2026 10:15:00 -0400",
  body: "<p>I know - it's bittersweet. I'm wishing you the best in your current and future ventures too!</p>",
});
const THREAD = [FAREWELL, REPLY, THANKS];
const SENT_AT = {
  m1: "2026-08-21T13:02:00.000Z",
  m2: "2026-08-21T15:40:00.000Z",
  m3: "2026-08-27T14:15:00.000Z",
};

function logThread(options: Partial<Parameters<typeof logThreadToHubSpot>[0]> = {}) {
  return logThreadToHubSpot({
    messages: THREAD,
    myEmail: ME,
    fallbackCounterpartyEmail: "nmiller@brightlab.org",
    ...options,
  });
}

function emailLoggedAt(sentAt: string): CrmEmail {
  const email = crmEmails.find((candidate) => candidate.properties.hs_timestamp === sentAt);
  if (!email) throw new Error(`No email logged at ${sentAt}`);
  return email;
}

function linksOf(email: CrmEmail): string[] {
  const prefix = `${email.id} → `;
  return associations
    .filter((link) => link.startsWith(prefix))
    .map((link) => link.slice(prefix.length))
    .sort();
}

beforeEach(() => {
  crmEmails = [];
  crmContacts = [
    {
      id: "contact-natalie",
      searchable: true,
      properties: { email: "nmiller@brightlab.org", firstname: "Natalie", lastname: "Miller" },
    },
  ];
  associations = [];
  emailSearchStatus = 200;
  contactCreateStatus = 201;
  failEmailCreateWhenTextIncludes = null;
  uploadedFiles = 0;
  getSetting.mockReset();
  getSetting.mockResolvedValue("test-token");
  loadGmailAttachmentsForHubSpot.mockReset();
  loadGmailAttachmentsForHubSpot.mockResolvedValue([]);
  fetchMock.mockClear();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("logThreadToHubSpot", () => {
  it("logs every email oldest first, each at the time it was sent", async () => {
    const result = await logThread();

    expect(result).toEqual({
      logged: [
        { messageId: "m1", emailId: "email-1" },
        { messageId: "m2", emailId: "email-2" },
        { messageId: "m3", emailId: "email-3" },
      ],
      alreadyLogged: [],
      failed: [],
      associationErrors: [],
    });
    expect(
      crmEmails.map((email) => [email.properties.hs_timestamp, email.properties.hs_email_direction])
    ).toEqual([
      [SENT_AT.m1, "INCOMING_EMAIL"],
      [SENT_AT.m2, "EMAIL"],
      [SENT_AT.m3, "INCOMING_EMAIL"],
    ]);
  });

  it("skips drafts", async () => {
    const draft = gmailMessage({
      id: "m4",
      labels: ["DRAFT"],
      from: "Arturo Natella <arturo@goamaru.com>",
      to: '"Natalie Miller" <nmiller@brightlab.org>',
      date: "Mon, 14 Sep 2026 08:00:00 -0400",
      body: "<p>Unsent thoughts</p>",
    });

    const result = await logThread({ messages: [...THREAD, draft] });

    expect(result).toMatchObject({
      logged: [{ messageId: "m1" }, { messageId: "m2" }, { messageId: "m3" }],
    });
    expect(crmEmails.map((email) => email.properties.hs_email_text)).not.toContain("Unsent thoughts");
  });

  it("links each email to the people on it and puts the tags on every email", async () => {
    crmContacts.push({
      id: "contact-ben",
      searchable: true,
      properties: { email: "bortiz@brightlab.org", firstname: "Ben", lastname: "Ortiz" },
    });

    await logThread({ associations: [{ objectType: "company", objectId: "company-brightlab" }] });

    expect(linksOf(emailLoggedAt(SENT_AT.m1))).toEqual([
      "companies/company-brightlab",
      "contacts/contact-ben",
      "contacts/contact-natalie",
    ]);
    expect(linksOf(emailLoggedAt(SENT_AT.m2))).toEqual([
      "companies/company-brightlab",
      "contacts/contact-natalie",
    ]);
    expect(linksOf(emailLoggedAt(SENT_AT.m3))).toEqual([
      "companies/company-brightlab",
      "contacts/contact-natalie",
    ]);
  });

  it("adds a ticked person once and links them only to the emails they're on", async () => {
    const result = await logThread({ newContacts: [{ email: "bortiz@brightlab.org", name: "Ortiz, Ben" }] });

    expect(result).toMatchObject({ failed: [] });
    const creates = fetchMock.mock.calls.filter(([input]) =>
      String(input).endsWith("/crm/v3/objects/contacts")
    );
    expect(creates.map(([, init]) => JSON.parse(String(init?.body)))).toEqual([
      { properties: { email: "bortiz@brightlab.org", firstname: "Ben", lastname: "Ortiz" } },
    ]);
    // Linked by id: the new contact isn't searchable yet.
    expect(linksOf(emailLoggedAt(SENT_AT.m1))).toContain("contacts/contact-bortiz");
    expect(linksOf(emailLoggedAt(SENT_AT.m2))).not.toContain("contacts/contact-bortiz");
    expect(linksOf(emailLoggedAt(SENT_AT.m3))).not.toContain("contacts/contact-bortiz");
  });

  it("still adds ticked people when every email is already in HubSpot", async () => {
    await logThread();
    searchIndexCatchesUp();

    const again = await logThread({ newContacts: [{ email: "bortiz@brightlab.org", name: "Ben Ortiz" }] });

    expect(again).toMatchObject({ logged: [], alreadyLogged: ["m1", "m2", "m3"] });
    expect(crmContacts.map((contact) => contact.id)).toContain("contact-bortiz");
  });

  it("skips an email logged earlier, even stamped at the click and quoting an address", async () => {
    crmEmails.push({
      id: "logged-earlier",
      searchable: true,
      properties: {
        hs_email_subject: "Re: Lab Ready update",
        // Logged by clicking on Sep 10, before sent times were used.
        hs_timestamp: "2026-09-10T18:00:00.000Z",
        // As stored: plain text, with the quoted address's angle brackets intact.
        hs_email_text:
          "Oh no! I wish you the best of luck in your new venture.\nOn Fri, Aug 21, 2026, Natalie Miller <nmiller@brightlab.org> wrote: Hi Lab Ready industry partners",
        hs_email_html:
          "<p>Oh no! I wish you the best of luck in your new venture.</p><blockquote>On Fri, Aug 21, 2026, Natalie Miller &lt;nmiller@brightlab.org&gt; wrote: Hi Lab Ready industry partners</blockquote>",
      },
    });

    const result = await logThread();

    expect(result).toMatchObject({
      logged: [{ messageId: "m1" }, { messageId: "m3" }],
      alreadyLogged: ["m2"],
    });
  });

  it("recognizes HubSpot's own logs by their HTML when they carry no text", async () => {
    crmEmails.push({
      id: "logged-by-hubspot",
      searchable: true,
      properties: {
        hs_email_subject: "Re: Lab Ready update",
        hs_timestamp: SENT_AT.m3,
        hs_email_text: "",
        hs_email_html:
          "<div>I know - it's bittersweet. I'm wishing you the best in your current and future ventures too!</div>",
      },
    });

    const result = await logThread();

    expect(result).toMatchObject({ alreadyLogged: ["m3"] });
  });

  it("skips everything a first run logged once HubSpot's search catches up", async () => {
    await logThread();
    searchIndexCatchesUp();

    const again = await logThread();

    expect(again).toEqual({
      logged: [],
      alreadyLogged: ["m1", "m2", "m3"],
      failed: [],
      associationErrors: [],
    });
    expect(crmEmails).toHaveLength(3);
  });

  it("skips emails logged moments ago that search can't show yet", async () => {
    const first = await logThread();
    if ("error" in first) throw new Error(first.error);

    const again = await logThread({ skipMessageIds: first.logged.map((entry) => entry.messageId) });

    expect(again).toMatchObject({ logged: [], alreadyLogged: ["m1", "m2", "m3"] });
    expect(crmEmails).toHaveLength(3);
  });

  it("never treats an empty email as already logged", async () => {
    const empty = gmailMessage({
      id: "m5",
      from: '"Natalie Miller" <nmiller@brightlab.org>',
      to: "Arturo Natella <arturo@goamaru.com>",
      date: "Fri, 28 Aug 2026 09:00:00 -0400",
      body: "",
    });
    crmEmails.push({
      id: "blank-earlier",
      searchable: true,
      properties: {
        hs_email_subject: "Re: Lab Ready update",
        hs_timestamp: "2026-08-28T13:00:00.000Z",
        hs_email_text: "",
        hs_email_html: "",
      },
    });

    const result = await logThread({ messages: [empty] });

    expect(result).toMatchObject({ logged: [{ messageId: "m5" }], alreadyLogged: [] });
  });

  it("doesn't search for an empty subject", async () => {
    const untitled = gmailMessage({
      id: "m6",
      subject: "",
      from: '"Natalie Miller" <nmiller@brightlab.org>',
      to: "Arturo Natella <arturo@goamaru.com>",
      date: "Mon, 31 Aug 2026 09:00:00 -0400",
      body: "<p>Quick question</p>",
    });

    const result = await logThread({ messages: [untitled] });

    expect(result).toMatchObject({ logged: [{ messageId: "m6" }] });
    expect(
      fetchMock.mock.calls.some(([input]) => String(input).endsWith("/crm/v3/objects/emails/search"))
    ).toBe(false);
  });

  it("logs a message with an unparseable date at 'now', searching only by subject", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-09-16T15:00:00.000Z"));
    try {
      const undated = gmailMessage({
        id: "m8",
        from: '"Natalie Miller" <nmiller@brightlab.org>',
        to: "Arturo Natella <arturo@goamaru.com>",
        date: "not a date",
        body: "<p>No date on this one.</p>",
      });

      const result = await logThread({ messages: [undated] });

      expect(result).toMatchObject({ logged: [{ messageId: "m8" }] });
      expect(emailLoggedAt("2026-09-16T15:00:00.000Z").properties.hs_timestamp).toBe(
        "2026-09-16T15:00:00.000Z"
      );

      const searchCall = fetchMock.mock.calls.find(([input]) =>
        String(input).endsWith("/crm/v3/objects/emails/search")
      );
      expect(searchCall).toBeDefined();
      const searchBody = JSON.parse(String(searchCall?.[1]?.body));
      expect(searchBody.filterGroups).toEqual([
        { filters: [{ propertyName: "hs_email_subject", operator: "EQ", value: undated.subject }] },
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("attributes calendar mail to the counterparty the popover resolved", async () => {
    const booking = gmailMessage({
      id: "m7",
      subject: "Appointment booked",
      from: "Arturo Natella <arturo@goamaru.com>",
      to: "Arturo Natella <arturo@goamaru.com>",
      date: "Mon, 31 Aug 2026 12:00:00 -0400",
      body: "<p>Your calendar has a new booking.</p>",
    });

    await logThread({ messages: [booking], fallbackCounterpartyEmail: "nmiller@brightlab.org" });

    expect(linksOf(emailLoggedAt("2026-08-31T16:00:00.000Z"))).toEqual(["contacts/contact-natalie"]);
  });

  it("logs nothing when the duplicate check fails", async () => {
    emailSearchStatus = 500;

    const result = await logThread({ newContacts: [{ email: "bortiz@brightlab.org", name: "Ben Ortiz" }] });

    expect(result).toEqual({
      error: expect.stringContaining("Couldn't check which emails are already in HubSpot"),
    });
    expect(crmEmails).toEqual([]);
    expect(crmContacts.map((contact) => contact.id)).toEqual(["contact-natalie"]);
  });

  it("logs nothing when a ticked person can't be added", async () => {
    contactCreateStatus = 403;

    const result = await logThread({ newContacts: [{ email: "bortiz@brightlab.org", name: "Ben Ortiz" }] });

    expect(result).toEqual({ error: expect.stringContaining("bortiz@brightlab.org") });
    expect(crmEmails).toEqual([]);
  });

  it("keeps logging the rest when one email fails", async () => {
    failEmailCreateWhenTextIncludes = "Oh no!";

    const result = await logThread();

    expect(result).toEqual({
      logged: [
        { messageId: "m1", emailId: "email-1" },
        { messageId: "m3", emailId: "email-2" },
      ],
      alreadyLogged: [],
      failed: [
        { messageId: "m2", from: REPLY.from, date: REPLY.date, error: expect.stringContaining("400") },
      ],
      associationErrors: [],
    });
  });

  it("attaches each email's own files", async () => {
    loadGmailAttachmentsForHubSpot.mockImplementation(async (messageId: string) =>
      messageId === "m3"
        ? [{ filename: "toolkit.pdf", mimeType: "application/pdf", content: Buffer.from("toolkit") }]
        : []
    );

    await logThread();

    expect(emailLoggedAt(SENT_AT.m3).properties.hs_attachment_ids).toBe("file-1");
    expect(emailLoggedAt(SENT_AT.m1).properties).not.toHaveProperty("hs_attachment_ids");
  });
});
