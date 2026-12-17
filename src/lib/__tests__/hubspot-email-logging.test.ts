import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { getSetting } = vi.hoisted(() => ({ getSetting: vi.fn() }));

vi.mock("@/lib/settings", () => ({ getSetting }));

import { ensureHubSpotContacts, logEmailToHubSpot } from "@/lib/hubspot";

let uploadedFileCounter = 0;
let fileUploadStatus = 201;
let contactCreateStatus = 201;
let contactSearchResults: Array<{
  id: string;
  properties: { firstname: string; lastname: string; email: string };
}> = [];
let emailCreateStatuses: number[] = [];

const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input);
  if (url.endsWith("/crm/v3/objects/contacts")) {
    const { properties } = JSON.parse(String(init?.body));
    if (contactCreateStatus === 409) {
      // HubSpot's real duplicate response: the existing record's id is only in the message.
      return new Response(
        JSON.stringify({
          status: "error",
          message: "Contact already exists. Existing ID: 901",
          correlationId: "019dad37-533c-764f-85f8-92b55f214d36",
          category: "CONFLICT",
        }),
        { status: 409, headers: { "Content-Type": "application/json" } }
      );
    }
    if (contactCreateStatus !== 201) {
      return new Response(
        JSON.stringify({
          status: "error",
          message: "This app hasn't been granted all required scopes to make this call.",
          correlationId: "019dad37-533c-764f-85f8-92b55f214d37",
          category: "MISSING_SCOPES",
        }),
        { status: contactCreateStatus, headers: { "Content-Type": "application/json" } }
      );
    }
    const id = `contact-${String(properties.email).split("@")[0]}`;
    return new Response(
      JSON.stringify({
        id,
        properties: { ...properties, hs_object_id: id },
        createdAt: "2026-09-16T14:00:00.000Z",
        updatedAt: "2026-09-16T14:00:00.000Z",
        archived: false,
      }),
      { status: 201, headers: { "Content-Type": "application/json" } }
    );
  }
  if (url.endsWith("/files/v3/files")) {
    uploadedFileCounter += 1;
    if (fileUploadStatus !== 201) {
      return new Response(JSON.stringify({ message: "Upload rejected" }), {
        status: fileUploadStatus,
        headers: { "Content-Type": "application/json" },
      });
    }
    return new Response(JSON.stringify({ id: `file-${uploadedFileCounter}` }), {
      status: 201,
      headers: { "Content-Type": "application/json" },
    });
  }
  if (url.endsWith("/crm/v3/objects/emails")) {
    if (emailCreateStatuses.shift() === 429) {
      // HubSpot's real secondly-limit response. Retry-After is tiny so the retry
      // runs on real timers without slowing the suite.
      return new Response(
        JSON.stringify({
          status: "error",
          message: "You have reached your secondly limit.",
          errorType: "RATE_LIMIT",
          correlationId: "019dad37-533c-764f-85f8-92b55f214d38",
          policyName: "SECONDLY",
          groupName: "publicapi",
        }),
        { status: 429, headers: { "Content-Type": "application/json", "Retry-After": "0.01" } }
      );
    }
    return new Response(JSON.stringify({ id: "email-1" }), {
      status: 201,
      headers: { "Content-Type": "application/json" },
    });
  }
  if (url.endsWith("/crm/v3/objects/contacts/search")) {
    return new Response(JSON.stringify({ results: contactSearchResults }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }
  if (url.includes("/crm/v4/objects/emails/email-1/associations/")) {
    return new Response(null, { status: 204 });
  }
  throw new Error(`Unexpected HubSpot request: ${url}`);
});

function createdEmailProperties(): Record<string, unknown> {
  const call = fetchMock.mock.calls.find(([input]) =>
    String(input).endsWith("/crm/v3/objects/emails")
  );
  expect(call).toBeDefined();
  const options = call?.[1];
  if (!options) throw new Error("HubSpot email request had no options");
  return JSON.parse(String(options.body)).properties;
}

beforeEach(() => {
  uploadedFileCounter = 0;
  fileUploadStatus = 201;
  contactCreateStatus = 201;
  contactSearchResults = [];
  emailCreateStatuses = [];
  getSetting.mockReset();
  getSetting.mockResolvedValue("test-token");
  fetchMock.mockClear();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("HubSpot email bodies", () => {
  it("logs the complete HTML body and a readable plain-text twin", async () => {
    const prose = `${"x".repeat(66_000)}Actual message content`;
    const html = `<html><head><style>.hidden{display:none}</style></head><body><p>${prose}</p></body></html>`;

    const result = await logEmailToHubSpot({
      to: "carla@example.com",
      from: "arturo@goamaru.com",
      subject: "A complete message",
      body: html,
      direction: "EMAIL",
    });

    expect(result.success).toBe(true);
    expect(createdEmailProperties()).toMatchObject({
      hs_email_html: html,
      hs_email_text: prose.substring(0, 65_535),
      hs_email_status: "SENT",
    });
  });

  it("does not stamp received mail as SENT", async () => {
    await logEmailToHubSpot({
      to: "arturo@goamaru.com",
      from: "carla@example.com",
      subject: "Incoming reply",
      body: "<p>Received message</p>",
      direction: "INCOMING_EMAIL",
      contactEmail: "carla@example.com",
    });

    expect(createdEmailProperties()).not.toHaveProperty("hs_email_status");
  });
});

describe("HubSpot email associations", () => {
  it("associates Melissa and Danielle automatically from the email participants", async () => {
    contactSearchResults = [
      {
        id: "contact-melissa",
        properties: {
          firstname: "Melissa",
          lastname: "Lopez",
          email: "melissa_lopez@crestmoor.edu",
        },
      },
      {
        id: "contact-danielle",
        properties: {
          firstname: "Danielle",
          lastname: "Ellery",
          email: "danielle_ellery@crestmoor.edu",
        },
      },
    ];

    const result = await logEmailToHubSpot({
      to: "melissa_lopez@crestmoor.edu",
      from: "arturo@goamaru.com",
      subject: "Small Business Workshops",
      body: "<p>Hi team</p>",
      direction: "EMAIL",
      contactEmail: "melissa_lopez@crestmoor.edu",
      contactEmails: ["melissa_lopez@crestmoor.edu", "danielle_ellery@crestmoor.edu"],
      toEmails: ["melissa_lopez@crestmoor.edu"],
      ccEmails: ["danielle_ellery@crestmoor.edu"],
    });

    expect(result).toMatchObject({ success: true, contactId: "contact-melissa" });
    const associationUrls = fetchMock.mock.calls
      .map(([input]) => String(input))
      .filter((url) => url.includes("/crm/v4/objects/emails/email-1/associations/contacts/"));
    expect(associationUrls).toEqual([
      "https://api.hubapi.com/crm/v4/objects/emails/email-1/associations/contacts/contact-melissa",
      "https://api.hubapi.com/crm/v4/objects/emails/email-1/associations/contacts/contact-danielle",
    ]);

    const headers = JSON.parse(String(createdEmailProperties().hs_email_headers));
    expect(headers.to).toEqual([
      { email: "melissa_lopez@crestmoor.edu", firstName: "", lastName: "" },
    ]);
    expect(headers.cc).toEqual([
      { email: "danielle_ellery@crestmoor.edu", firstName: "", lastName: "" },
    ]);
  });

  it("associates an additional selected contact with the logged email", async () => {
    const result = await logEmailToHubSpot({
      to: "arturo@goamaru.com",
      from: "melissa@example.com",
      subject: "Workshop",
      body: "<p>Danielle is copied.</p>",
      direction: "INCOMING_EMAIL",
      contactEmail: "melissa@example.com",
      associations: [{ objectType: "contact", objectId: "contact-2" }],
    });

    expect(result.success).toBe(true);
    const associationCall = fetchMock.mock.calls.find(([input]) =>
      String(input).endsWith("/crm/v4/objects/emails/email-1/associations/contacts/contact-2")
    );
    expect(associationCall).toBeDefined();
    expect(JSON.parse(String(associationCall?.[1]?.body))).toEqual([
      { associationCategory: "HUBSPOT_DEFINED", associationTypeId: 198 },
    ]);
  });
});

describe("HubSpot email attachments", () => {
  it("keeps different files with the same filename in separate dedupe folders", async () => {
    await logEmailToHubSpot({
      to: "carla@example.com",
      from: "arturo@goamaru.com",
      subject: "Two calendar files",
      body: "<p>Attached.</p>",
      attachments: [
        {
          filename: "invite.ics",
          mimeType: "text/calendar",
          content: Buffer.from("first invitation"),
        },
        {
          filename: "invite.ics",
          mimeType: "text/calendar",
          content: Buffer.from("second invitation"),
        },
      ],
    });

    const uploadCalls = fetchMock.mock.calls.filter(([input]) =>
      String(input).endsWith("/files/v3/files")
    );
    const folderPaths = uploadCalls.map(([, init]) =>
      String((init?.body as FormData).get("folderPath"))
    );

    expect(folderPaths).toHaveLength(2);
    expect(folderPaths[0]).toMatch(/^\/Amaru Motion\/Email Attachments\/[a-f0-9]{64}$/);
    expect(folderPaths[1]).toMatch(/^\/Amaru Motion\/Email Attachments\/[a-f0-9]{64}$/);
    expect(folderPaths[0]).not.toBe(folderPaths[1]);
  });

  it("uploads files privately and attaches every returned file id to the email", async () => {
    const result = await logEmailToHubSpot({
      to: "carla@example.com",
      from: "arturo@goamaru.com",
      subject: "Proposal files",
      body: "<p>Attached.</p>",
      direction: "EMAIL",
      attachments: [
        {
          filename: "proposal.pdf",
          mimeType: "application/pdf",
          content: Buffer.from("proposal"),
        },
        {
          filename: "budget.xlsx",
          mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          content: Buffer.from("budget"),
        },
      ],
    });

    expect(result.success).toBe(true);
    const uploadCalls = fetchMock.mock.calls.filter(([input]) =>
      String(input).endsWith("/files/v3/files")
    );
    expect(uploadCalls).toHaveLength(2);

    const expectedFiles = [
      { name: "proposal.pdf", type: "application/pdf", content: "proposal" },
      {
        name: "budget.xlsx",
        type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        content: "budget",
      },
    ];
    for (const [index, [, init]] of uploadCalls.entries()) {
      const form = init?.body as FormData;
      expect(form).toBeInstanceOf(FormData);
      const file = form.get("file");
      expect(file).toBeInstanceOf(Blob);
      if (!(file instanceof Blob)) throw new Error("HubSpot upload had no file blob");
      expect((file as File).name).toBe(expectedFiles[index].name);
      expect(file.type).toBe(expectedFiles[index].type);
      expect(await file.text()).toBe(expectedFiles[index].content);
      expect(String(form.get("folderPath"))).toMatch(
        /^\/Amaru Motion\/Email Attachments\/[a-f0-9]{64}$/
      );
      expect(JSON.parse(String(form.get("options")))).toEqual({
        access: "PRIVATE",
        duplicateValidationScope: "EXACT_FOLDER",
        duplicateValidationStrategy: "RETURN_EXISTING",
      });
    }

    expect(createdEmailProperties()).toMatchObject({
      hs_attachment_ids: "file-1;file-2",
    });
  });

  it("does not create an attachment-less email when a file upload fails", async () => {
    fileUploadStatus = 403;

    const result = await logEmailToHubSpot({
      to: "carla@example.com",
      from: "arturo@goamaru.com",
      subject: "Proposal files",
      body: "<p>Attached.</p>",
      attachments: [
        {
          filename: "proposal.pdf",
          mimeType: "application/pdf",
          content: Buffer.from("proposal"),
        },
      ],
    });

    expect(result).toMatchObject({ success: false });
    expect(result.error).toContain("attachment upload failed");
    expect(
      fetchMock.mock.calls.some(([input]) =>
        String(input).endsWith("/crm/v3/objects/emails")
      )
    ).toBe(false);
  });
});

describe("HubSpot email timing and rate limits", () => {
  function emailCreateCalls(): number {
    return fetchMock.mock.calls.filter(([input]) =>
      String(input).endsWith("/crm/v3/objects/emails")
    ).length;
  }

  it("stamps the email with the time it was sent", async () => {
    await logEmailToHubSpot({
      to: "arturo@goamaru.com",
      from: "nmiller@brightlab.org",
      subject: "Re: Lab Ready update",
      body: "<p>Thank you!</p>",
      direction: "INCOMING_EMAIL",
      contactEmail: "nmiller@brightlab.org",
      timestamp: "2026-08-27T14:15:00.000Z",
    });

    expect(createdEmailProperties().hs_timestamp).toBe("2026-08-27T14:15:00.000Z");
  });

  it("waits and retries when HubSpot rate-limits the call", async () => {
    emailCreateStatuses = [429];

    const result = await logEmailToHubSpot({
      to: "carla@example.com",
      from: "arturo@goamaru.com",
      subject: "Proposal",
      body: "<p>Attached.</p>",
    });

    expect(result).toMatchObject({ success: true, emailId: "email-1" });
    expect(emailCreateCalls()).toBe(2);
  });

  it("reports the rate limit once the retries run out", async () => {
    emailCreateStatuses = [429, 429, 429];

    const result = await logEmailToHubSpot({
      to: "carla@example.com",
      from: "arturo@goamaru.com",
      subject: "Proposal",
      body: "<p>Attached.</p>",
    });

    expect(result.success).toBe(false);
    expect(result.error).toContain("429");
    expect(emailCreateCalls()).toBe(3);
  });
});

describe("ensureHubSpotContacts", () => {
  const CONTACT_CREATE_URL = "https://api.hubapi.com/crm/v3/objects/contacts";

  it("creates people HubSpot doesn't have, with their names", async () => {
    const ids = await ensureHubSpotContacts([
      { email: "savannah@lcsharbor.org", firstName: "Sav", lastName: "Hart" },
    ]);

    expect(Object.fromEntries(ids)).toEqual({ "savannah@lcsharbor.org": "contact-savannah" });
    const create = fetchMock.mock.calls.find(([input]) => String(input) === CONTACT_CREATE_URL);
    expect(JSON.parse(String(create?.[1]?.body))).toEqual({
      properties: { email: "savannah@lcsharbor.org", firstname: "Sav", lastname: "Hart" },
    });
  });

  it("reuses the record HubSpot names when the address already exists", async () => {
    contactCreateStatus = 409;

    const ids = await ensureHubSpotContacts([{ email: "savannah@lcsharbor.org" }]);

    expect(Object.fromEntries(ids)).toEqual({ "savannah@lcsharbor.org": "901" });
  });

  it("doesn't create someone the lookup already finds", async () => {
    contactSearchResults = [
      {
        id: "contact-sav",
        properties: { firstname: "Sav", lastname: "Hart", email: "savannah@lcsharbor.org" },
      },
    ];

    const ids = await ensureHubSpotContacts([{ email: "savannah@lcsharbor.org" }]);

    expect(Object.fromEntries(ids)).toEqual({ "savannah@lcsharbor.org": "contact-sav" });
    expect(fetchMock.mock.calls.some(([input]) => String(input) === CONTACT_CREATE_URL)).toBe(false);
  });

  it("names whoever couldn't be added", async () => {
    contactCreateStatus = 403;

    await expect(
      ensureHubSpotContacts([{ email: "savannah@lcsharbor.org" }])
    ).rejects.toThrow("savannah@lcsharbor.org");
  });

  it("makes no HubSpot requests when nobody was ticked", async () => {
    expect((await ensureHubSpotContacts([])).size).toBe(0);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
