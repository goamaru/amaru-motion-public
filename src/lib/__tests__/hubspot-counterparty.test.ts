import { describe, it, expect } from "vitest";
import {
  resolveCounterpartyFromHeaders,
  resolveEmailParticipants,
  extractCounterpartyFromBody,
  resolveCounterparty,
  buildLogAttribution,
  buildEmailLogPayload,
  describeThreadLogResult,
  resolveThreadParticipants,
  statusForThread,
  tickedPeopleToAdd,
  toNewContact,
  type ThreadLogResult,
} from "@/lib/hubspot-counterparty";

const ME = "arturo@goamaru.com";

describe("resolveCounterpartyFromHeaders", () => {
  it("uses the sender for received mail", () => {
    expect(
      resolveCounterpartyFromHeaders(
        { from: "Carla Rowan <crowan@hallettpryor.com>", to: "arturo@goamaru.com" },
        ME
      )
    ).toEqual({ email: "crowan@hallettpryor.com", name: "Carla Rowan", source: "header" });
  });

  it("uses the first non-self recipient for mail the owner sent", () => {
    expect(
      resolveCounterpartyFromHeaders(
        { from: "Arturo Natella <arturo@goamaru.com>", to: "Brianne Marlow <brianne@crestmoor.edu>" },
        ME
      )
    ).toEqual({ email: "brianne@crestmoor.edu", name: "Brianne Marlow", source: "header" });
  });

  it("is case-insensitive about the owner address", () => {
    expect(
      resolveCounterpartyFromHeaders(
        { from: "ARTURO@GOAMARU.COM", to: "brianne@crestmoor.edu" },
        ME
      )?.email
    ).toBe("brianne@crestmoor.edu");
  });

  it("falls through cc when every to-recipient is the owner", () => {
    expect(
      resolveCounterpartyFromHeaders(
        { from: "arturo@goamaru.com", to: "arturo@goamaru.com", cc: "Dana <dana@x.com>" },
        ME
      )?.email
    ).toBe("dana@x.com");
  });

  it("returns null when every party is the owner (automated mail)", () => {
    expect(
      resolveCounterpartyFromHeaders({ from: "arturo@goamaru.com", to: "arturo@goamaru.com" }, ME)
    ).toBeNull();
  });
});

describe("resolveEmailParticipants", () => {
  it("returns Melissa and Danielle from a sent email while excluding the owner", () => {
    expect(
      resolveEmailParticipants(
        {
          from: "Arturo Natella <arturo@goamaru.com>",
          to: '"Lopez, Melissa" <melissa_lopez@crestmoor.edu>',
          cc: '"Ellery, Danielle" <danielle_ellery@crestmoor.edu>',
        },
        ME
      )
    ).toEqual([
      { email: "melissa_lopez@crestmoor.edu", name: "Lopez, Melissa" },
      { email: "danielle_ellery@crestmoor.edu", name: "Ellery, Danielle" },
    ]);
  });

  it("deduplicates a person appearing in more than one header", () => {
    expect(
      resolveEmailParticipants(
        {
          from: "Melissa <melissa@crestmoor.edu>",
          to: "Arturo <arturo@goamaru.com>, Melissa <MELISSA@crestmoor.edu>",
          cc: "Danielle <danielle@crestmoor.edu>",
        },
        ME
      )
    ).toEqual([
      { email: "melissa@crestmoor.edu", name: "Melissa" },
      { email: "danielle@crestmoor.edu", name: "Danielle" },
    ]);
  });
});

describe("extractCounterpartyFromBody", () => {
  it("extracts a 'Booked by NAME <email>' counterparty", () => {
    expect(
      extractCounterpartyFromBody("Booked by Shirley Lin sclin12@gmail.com 617-555-0188")
    ).toEqual({ email: "sclin12@gmail.com", name: "Shirley Lin", source: "body" });
  });

  it("returns null when no address is present", () => {
    expect(extractCounterpartyFromBody("Your appointment is confirmed.")).toBeNull();
    expect(extractCounterpartyFromBody("")).toBeNull();
  });
});

describe("resolveCounterparty", () => {
  it("prefers headers, then falls back to the body", () => {
    expect(
      resolveCounterparty(
        { from: "arturo@goamaru.com", to: "arturo@goamaru.com", body: "Booked by Shirley Lin sclin12@gmail.com" },
        ME
      )
    ).toEqual({ email: "sclin12@gmail.com", name: "Shirley Lin", source: "body" });
  });

  it("returns null when neither headers nor body yield a counterparty", () => {
    expect(resolveCounterparty({ from: ME, to: ME, body: "no address here" }, ME)).toBeNull();
  });
});

describe("buildLogAttribution", () => {
  it("attributes mail the owner SENT as outgoing (from=owner, to=counterparty)", () => {
    expect(
      buildLogAttribution({
        messageFrom: "Arturo Natella <arturo@goamaru.com>",
        counterpartyEmail: "brianne@crestmoor.edu",
        myEmail: ME,
      })
    ).toEqual({
      from: ME,
      to: "brianne@crestmoor.edu",
      direction: "EMAIL",
      contactEmail: "brianne@crestmoor.edu",
    });
  });

  it("attributes RECEIVED mail as incoming, swapping from/to but still associating the counterparty", () => {
    expect(
      buildLogAttribution({
        messageFrom: "Carla Rowan <crowan@hallettpryor.com>",
        counterpartyEmail: "crowan@hallettpryor.com",
        myEmail: ME,
      })
    ).toEqual({
      from: "crowan@hallettpryor.com",
      to: ME,
      direction: "INCOMING_EMAIL",
      contactEmail: "crowan@hallettpryor.com",
    });
  });

  it("is case-insensitive about the owner address", () => {
    expect(
      buildLogAttribution({
        messageFrom: "ARTURO@GOAMARU.COM",
        counterpartyEmail: "x@y.com",
        myEmail: ME,
      }).direction
    ).toBe("EMAIL");
  });

  it("falls back to outgoing when the owner address is unknown (no session)", () => {
    const attr = buildLogAttribution({
      messageFrom: "crowan@hallettpryor.com",
      counterpartyEmail: "crowan@hallettpryor.com",
      myEmail: "",
    });
    expect(attr.direction).toBe("EMAIL");
    expect(attr.contactEmail).toBe("crowan@hallettpryor.com");
  });
});

describe("buildEmailLogPayload", () => {
  it("passes the complete message body instead of truncating the first 500 characters", () => {
    const body = `<html><head>${"x".repeat(600)}</head><body>Actual message</body></html>`;

    expect(
      buildEmailLogPayload({
        message: {
          id: "gmail-message-1",
          from: "Carla Rowan <crowan@hallettpryor.com>",
          to: "Arturo Natella <arturo@goamaru.com>",
          subject: "Job Search Update",
          body,
          snippet: "Actual message",
        },
        counterpartyEmail: "crowan@hallettpryor.com",
        myEmail: ME,
        associations: [
          { objectType: "contact", objectId: "contact-2" },
          { objectType: "deal", objectId: "deal-1" },
        ],
      })
    ).toEqual({
      from: "crowan@hallettpryor.com",
      to: ME,
      direction: "INCOMING_EMAIL",
      contactEmail: "crowan@hallettpryor.com",
      subject: "Job Search Update",
      body,
      messageId: "gmail-message-1",
      contactEmails: ["crowan@hallettpryor.com"],
      toEmails: ["arturo@goamaru.com"],
      ccEmails: [],
      associations: [
        { objectType: "contact", objectId: "contact-2" },
        { objectType: "deal", objectId: "deal-1" },
      ],
    });
  });

  it("carries every non-owner From/To/CC address into the logging payload", () => {
    expect(
      buildEmailLogPayload({
        message: {
          id: "gmail-message-2",
          from: "Arturo Natella <arturo@goamaru.com>",
          to: '"Lopez, Melissa" <melissa_lopez@crestmoor.edu>',
          cc: '"Ellery, Danielle" <danielle_ellery@crestmoor.edu>',
          subject: "Small Business Workshops",
          body: "<p>Hi team</p>",
          snippet: "Hi team",
        },
        counterpartyEmail: "melissa_lopez@crestmoor.edu",
        myEmail: ME,
      }).contactEmails
    ).toEqual(["melissa_lopez@crestmoor.edu", "danielle_ellery@crestmoor.edu"]);
  });
});

describe("toNewContact", () => {
  it.each([
    [
      "first and last name",
      { email: "Savannah@lcsharbor.org", name: "Sav Hart" },
      { email: "savannah@lcsharbor.org", firstName: "Sav", lastName: "Hart" },
    ],
    [
      "Outlook's Last, First",
      { email: "melissa_lopez@crestmoor.edu", name: "Lopez, Melissa" },
      { email: "melissa_lopez@crestmoor.edu", firstName: "Melissa", lastName: "Lopez" },
    ],
    [
      "a single name",
      { email: "maxwell@lcsharbor.org", name: "Maxwell" },
      { email: "maxwell@lcsharbor.org", firstName: "Maxwell" },
    ],
    [
      "the address standing in for a name",
      { email: "maxwell@lcsharbor.org", name: "maxwell@lcsharbor.org" },
      { email: "maxwell@lcsharbor.org" },
    ],
    [
      "no name",
      { email: "maxwell@lcsharbor.org", name: null },
      { email: "maxwell@lcsharbor.org" },
    ],
    [
      "a credential after the full name",
      { email: "jdoe@example.org", name: "Jane Doe, PhD" },
      { email: "jdoe@example.org", firstName: "Jane", lastName: "Doe" },
    ],
    [
      "Last, First with a credential tacked on",
      { email: "jdoe@mgb.org", name: "Doe, Jane,M.D." },
      { email: "jdoe@mgb.org", firstName: "Jane", lastName: "Doe" },
    ],
    [
      "Last, First plus middle initial and a credential",
      { email: "jsmith@example.org", name: "Smith, John M.,PhD" },
      { email: "jsmith@example.org", firstName: "John M.", lastName: "Smith" },
    ],
  ])("handles %s", (_label, person, expected) => {
    expect(toNewContact(person)).toEqual(expected);
  });
});

describe("tickedPeopleToAdd", () => {
  it("sends every ticked non-matched person, but not a matched or unticked one", () => {
    const participants = [
      { email: "missing-ticked@example.org", name: "Missing Ticked", status: "missing" },
      { email: "error-ticked@example.org", name: "Error Ticked", status: "error" },
      { email: "matching-ticked@example.org", name: "Matching Ticked", status: "matching" },
      { email: "matched-ticked@example.org", name: "Matched Ticked", status: "matched" },
      { email: "missing-unticked@example.org", name: "Missing Unticked", status: "missing" },
    ];
    const ticked = new Set([
      "missing-ticked@example.org",
      "error-ticked@example.org",
      "matching-ticked@example.org",
      "matched-ticked@example.org",
    ]);

    expect(tickedPeopleToAdd(participants, ticked)).toEqual([
      { email: "missing-ticked@example.org", name: "Missing Ticked" },
      { email: "error-ticked@example.org", name: "Error Ticked" },
      { email: "matching-ticked@example.org", name: "Matching Ticked" },
    ]);
  });
});

describe("resolveThreadParticipants", () => {
  it("lists everyone across the thread once, skipping the owner and drafts", () => {
    expect(
      resolveThreadParticipants(
        [
          {
            from: "nmiller@brightlab.org",
            to: "Arturo Natella <arturo@goamaru.com>",
            labels: ["INBOX"],
          },
          {
            from: "Arturo Natella <arturo@goamaru.com>",
            to: '"Natalie Miller" <nmiller@brightlab.org>',
            cc: "Ben Ortiz <bortiz@brightlab.org>",
            labels: ["SENT"],
          },
          {
            from: "Arturo Natella <arturo@goamaru.com>",
            to: "Draft Only <draft-only@brightlab.org>",
            labels: ["DRAFT"],
          },
        ],
        ME
      )
    ).toEqual([
      // A later display name fills in the bare address seen first.
      { email: "nmiller@brightlab.org", name: "Natalie Miller" },
      { email: "bortiz@brightlab.org", name: "Ben Ortiz" },
    ]);
  });
});

describe("describeThreadLogResult", () => {
  const NATALIE = '"Natalie Miller" <nmiller@brightlab.org>';
  const run = (overrides: Partial<ThreadLogResult>): ThreadLogResult => ({
    logged: [],
    alreadyLogged: [],
    failed: [],
    associationErrors: [],
    ...overrides,
  });
  const logged = (...ids: string[]) => ids.map((id) => ({ messageId: id, emailId: `email-${id}` }));

  it.each([
    ["one email logged", run({ logged: logged("m1") }), "Logged to HubSpot"],
    ["a whole thread logged", run({ logged: logged("m1", "m2", "m3") }), "Logged 3 emails to HubSpot"],
    [
      "some already there",
      run({ logged: logged("m2", "m3"), alreadyLogged: ["m1"] }),
      "Logged 2 emails · 1 already in HubSpot",
    ],
    ["everything already there", run({ alreadyLogged: ["m1", "m2", "m3"] }), "All 3 emails are already in HubSpot"],
    ["a single email already there", run({ alreadyLogged: ["m1"] }), "This email is already in HubSpot"],
    ["nothing to log", run({}), "Nothing to log in this thread"],
    [
      "tags that failed",
      run({ logged: logged("m1", "m2"), associationErrors: ["company 123: 404 not found"] }),
      "Logged 2 emails to HubSpot, but some tags failed: company 123: 404 not found",
    ],
    [
      "an email that failed",
      run({
        logged: logged("m1"),
        alreadyLogged: ["m2"],
        failed: [
          {
            messageId: "m3",
            from: NATALIE,
            date: "Thu, 27 Aug 2026 10:15:00 -0400",
            error: "HubSpot 400: Property values were not valid",
          },
        ],
      }),
      "Logged 1 of 2 emails · 1 already in HubSpot. Couldn't log the Aug 27 email from Natalie Miller: HubSpot 400: Property values were not valid",
    ],
  ])("describes %s", (_label, result, expected) => {
    expect(describeThreadLogResult(result)).toBe(expected);
  });
});

describe("statusForThread", () => {
  const LOGGED = { threadId: "thread-brightlab", text: "Logged 3 emails to HubSpot" };

  it("shows a status line on the thread it describes", () => {
    expect(statusForThread(LOGGED, "thread-brightlab")).toBe("Logged 3 emails to HubSpot");
  });

  it("hides it once a different thread is open", () => {
    expect(statusForThread(LOGGED, "thread-mlcs")).toBeNull();
    expect(statusForThread(LOGGED, undefined)).toBeNull();
    expect(statusForThread(null, "thread-brightlab")).toBeNull();
  });
});
