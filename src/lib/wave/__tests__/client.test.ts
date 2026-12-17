import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { getSetting } = vi.hoisted(() => ({ getSetting: vi.fn() }));
vi.mock("@/lib/settings", () => ({ getSetting }));

import {
  WAVE_ENDPOINT,
  WaveError,
  listBusinesses,
  listCustomers,
  listInvoices,
  resolveBusinessId,
  waveQuery,
  type WaveErrorKind,
} from "../client";
import businessesOne from "./fixtures/businesses-one.json";
import businessesTwo from "./fixtures/businesses-two.json";
import customersPage1 from "./fixtures/customers-page-1.json";
import customersPage2 from "./fixtures/customers-page-2.json";
import customerExists from "./fixtures/customer-exists.json";
import invoicesEmpty from "./fixtures/invoices-empty.json";
import invoicesPage1 from "./fixtures/invoices-page-1.json";
import invoicesPage2 from "./fixtures/invoices-page-2.json";
import notFound from "./fixtures/error-not-found.json";

/* ─── Helpers ────────────────────────────────────────── */

/** A harmless read, for tests of the transport itself. */
const READ = 'query { business(id: "biz-amaru") { id } }';

type Call = {
  url: string;
  init: RequestInit;
  body: { query: string; variables: Record<string, unknown> };
};

/** A fake Wave: records every request and answers with whatever `reply` returns. */
function fakeWave(reply: (call: Call) => Response | Promise<Response>) {
  const calls: Call[] = [];
  const fetchImpl = vi.fn(async (url: string, init: RequestInit) => {
    const call: Call = { url, init, body: JSON.parse(String(init.body)) };
    calls.push(call);
    return reply(call);
  }) as unknown as typeof fetch;
  return { fetchImpl, calls };
}

/** A Wave that never answers. Like a real fetch, it rejects once the request is aborted. */
function silentWave() {
  let signal: AbortSignal | undefined;
  let begin!: () => void;
  const started = new Promise<void>((resolve) => {
    begin = resolve;
  });
  const fetchImpl = vi.fn(
    (_url: string, init: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        signal = init.signal ?? undefined;
        if (signal?.aborted) reject(signal.reason);
        signal?.addEventListener("abort", () => reject(signal?.reason), { once: true });
        begin();
      }),
  ) as unknown as typeof fetch;
  return { fetchImpl, started, signal: () => signal };
}

/**
 * Node's AbortSignal.timeout runs on its own clock, which fake timers cannot move
 * (checked on this Node and Vitest). This stand-in runs on the fake clock instead.
 */
function timeoutOnFakeClock() {
  return vi.spyOn(AbortSignal, "timeout").mockImplementation((ms: number) => {
    const controller = new AbortController();
    setTimeout(
      () => controller.abort(new DOMException("The operation timed out.", "TimeoutError")),
      ms,
    );
    return controller.signal;
  });
}

const ok = (body: unknown) => Response.json(body);

/**
 * A reply with a body that never ends, so cancelling it is the only way it stops, and `closed`
 * shows whether anyone did.
 */
function watchedReply(status: number) {
  const closed = vi.fn();
  const response = new Response(
    new ReadableStream({
      start: (controller) => controller.enqueue(new TextEncoder().encode("{}")),
      cancel: closed,
    }),
    { status },
  );
  return { response, closed };
}

/** Serve page 1, 2, ... of a list, picking by the `page` the client asked for. */
const pages = (list: unknown[]) => (call: Call) => ok(list[Number(call.body.variables.page) - 1]);

/** What a promise ended as: the WaveError kind it rejected with, or "ok". */
async function outcome(
  promise: Promise<unknown>,
): Promise<WaveErrorKind | "ok" | "not a WaveError"> {
  try {
    await promise;
    return "ok";
  } catch (error) {
    return error instanceof WaveError ? error.kind : "not a WaveError";
  }
}

async function caught(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("expected a rejection, but the promise resolved");
}

type Path = Array<string | number>;
/** A copy of a fixture with one value replaced (or removed, when `value` is undefined). */
function edit(base: unknown, path: Path, value: unknown): unknown {
  const copy = structuredClone(base);
  let cursor = copy as Record<string | number, unknown>;
  for (const key of path.slice(0, -1)) cursor = cursor[key] as Record<string | number, unknown>;
  const last = path[path.length - 1];
  if (value === undefined) delete cursor[last];
  else cursor[last] = value;
  return copy;
}

const CUSTOMER: Path = ["data", "business", "customer"];
const FIRST_INVOICE: Path = ["data", "business", "invoices", "edges", 0, "node"];
const INVOICE_PAGE_INFO: Path = ["data", "business", "invoices", "pageInfo"];
/** Page 1 of the invoices with one field of its first invoice changed, and no page 2. */
function oneInvoicePage(field: string | null, value?: unknown): unknown {
  const alone = edit(invoicesPage1, INVOICE_PAGE_INFO, { currentPage: 1, totalPages: 1 });
  return field === null ? alone : edit(alone, [...FIRST_INVOICE, ...field.split(".")], value);
}

/**
 * A Wave that answers the invoice list with `list`, and the question whether the customer
 * exists with `check`.
 */
function listWave(
  list: (call: Call) => Response | Promise<Response>,
  check: (call: Call) => Response | Promise<Response>,
) {
  return fakeWave((call) => (call.body.query.includes("invoices(") ? list(call) : check(call)));
}

let settings: Record<string, string>;
let strayFetch: ReturnType<typeof vi.fn>;
let unhandled: unknown[];
const onUnhandled = (reason: unknown) => unhandled.push(reason);

/** Node reports an unhandled rejection a turn after it happens, so wait a turn, then look. */
async function unhandledRejections(): Promise<unknown[]> {
  await new Promise((resolve) => setImmediate(resolve));
  return unhandled;
}

beforeEach(() => {
  unhandled = [];
  process.on("unhandledRejection", onUnhandled);
  settings = { wave_access_token: "tok", wave_business_id: "" };
  getSetting.mockReset();
  getSetting.mockImplementation(async (key: string, fallback = "") => settings[key] ?? fallback);
  // No test may reach the network. A call that forgets to inject fetchImpl lands here,
  // and afterEach fails the test, even if the client swallowed the error.
  strayFetch = vi.fn(() => {
    throw new Error("a test reached the real fetch");
  });
  vi.stubGlobal("fetch", strayFetch);
});

afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  try {
    // No test may leave a rejection nobody handled, whatever fetch it injected.
    expect(await unhandledRejections()).toEqual([]);
    expect(strayFetch).not.toHaveBeenCalled();
  } finally {
    process.off("unhandledRejection", onUnhandled);
  }
});

/* ─── The read-only guard ─────────────────────────────── */

describe("waveQuery: read-only", () => {
  it.each([
    ["a mutation", "mutation { x }"],
    ["a named mutation with variables", "mutation Pay($id: ID!) { pay(id: $id) { ok } }"],
    ["a mutation after a query", 'query A { business(id: "b") { id } } mutation B { x }'],
    ["a mutation in capitals", "MUTATION { x }"],
    ["a mutation in capitals after a query", "query { x } MUTATION { y }"],
    ["a mutation behind a comment", "# only reading\nmutation { x }"],
    ["a subscription", "subscription { x }"],
    ["a subscription after a query", "query { x } subscription { y }"],
    ["a document that is not a query", "fragment F on Business { id }"],
    ["an empty document", "   "],
    // Deliberately blunt: a plain search for the word cannot be fooled by quoting or comments.
    ["the word mutation even inside a string", 'query { business(id: "mutation") { id } }'],
    ["the word mutation even inside a comment", "query { x } # mutation"],
  ])("refuses %s before sending", async (_label, query) => {
    const { fetchImpl, calls } = fakeWave(() => ok({ data: {} }));
    await expect(waveQuery(query, {}, { token: "tok", fetchImpl })).rejects.toThrow(/read-only/);
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(calls).toEqual([]);
  });

  it("refuses a mutation before it even looks for a saved key", async () => {
    settings.wave_access_token = "";
    const { fetchImpl } = fakeWave(() => ok({ data: {} }));
    await expect(waveQuery("mutation { x }", {}, { fetchImpl })).rejects.toThrow(/read-only/);
    expect(getSetting).not.toHaveBeenCalled();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("sends plain, named and shorthand queries", async () => {
    const { fetchImpl, calls } = fakeWave(() => ok({ data: { x: 1 } }));
    for (const query of ["query { x }", "  query Q($a: Int) { x }", "{ x }"]) {
      await expect(waveQuery(query, {}, { token: "tok", fetchImpl })).resolves.toEqual({ x: 1 });
    }
    expect(calls).toHaveLength(3);
  });

  it("sends only queries to Wave, whichever reader asks", async () => {
    const { fetchImpl, calls } = fakeWave((call) => {
      const query = call.body.query;
      if (query.includes("invoices(")) return pages([invoicesPage1, invoicesPage2])(call);
      if (query.includes("customers(")) return pages([customersPage1, customersPage2])(call);
      return ok(businessesOne);
    });
    await listBusinesses({ fetchImpl });
    await listCustomers("biz-amaru", { fetchImpl });
    await listInvoices(
      "biz-amaru",
      "cust-crestmoor",
      { modifiedAfter: "2026-10-01T00:00:00Z" },
      { fetchImpl },
    );
    expect(calls).toHaveLength(5);
    // A full list that comes back empty makes the client ask whether the customer exists too.
    const empty = listWave(
      () => ok(invoicesEmpty),
      () => ok(customerExists),
    );
    await listInvoices("biz-amaru", "cust-crestmoor", {}, { fetchImpl: empty.fetchImpl });
    expect(empty.calls).toHaveLength(2);
    for (const call of [...calls, ...empty.calls]) {
      expect(call.url).toBe(WAVE_ENDPOINT);
      expect(call.init.method).toBe("POST");
      expect(Object.keys(call.body).sort()).toEqual(["query", "variables"]);
      expect(call.body.query).toMatch(/^\s*query\b/);
      expect(String(call.init.body)).not.toMatch(/mutation|subscription/i);
    }
  });
});

/* ─── Transport: the key, the errors, the clock ──────── */

describe("waveQuery: transport", () => {
  it("sends the bearer token and never echoes it", async () => {
    const { fetchImpl, calls } = fakeWave(() => ok({ data: { business: { id: "biz-amaru" } } }));
    await waveQuery(READ, { a: 1 }, { token: "tok", fetchImpl });

    expect(calls).toHaveLength(1);
    const [{ url, init, body }] = calls;
    expect(url).toBe(WAVE_ENDPOINT);
    expect(init.method).toBe("POST");
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer tok");
    expect(body).toEqual({ query: READ, variables: { a: 1 } });
    // The key travels in the header and nowhere else, and a redirect can't carry it elsewhere.
    expect(String(init.body)).not.toContain("tok");
    expect(init.redirect).toBe("error");

    // However it fails, and even when the failure itself repeats the key, the message stays clean.
    const echoing: Array<[string, () => Response | Promise<Response>]> = [
      ["a forced 500", () => new Response("server error for Bearer tok", { status: 500 })],
      ["a 401 that repeats the key", () => new Response("bad key tok", { status: 401 })],
      [
        "a network error that carries the key",
        () => Promise.reject(new TypeError("fetch failed: Bearer tok")),
      ],
      [
        "a GraphQL error that repeats the key",
        () => ok({ errors: [{ message: "Invalid key tok" }] }),
      ],
      [
        "a NOT_FOUND that repeats the key",
        () => ok({ errors: [{ message: "tok", extensions: { code: "NOT_FOUND" } }] }),
      ],
      ["a reply that is not JSON", () => new Response("tok", { status: 200 })],
      ["a reply with no data", () => ok({ note: "tok" })],
    ];
    for (const [label, reply] of echoing) {
      const wave = fakeWave(reply);
      const error = await caught(waveQuery(READ, {}, { token: "tok", fetchImpl: wave.fetchImpl }));
      expect(error, label).toBeInstanceOf(WaveError);
      const { message, cause } = error as WaveError;
      expect(message, label).not.toContain("tok");
      expect(JSON.stringify(error), label).not.toContain("tok");
      expect(cause, label).toBeUndefined();
    }

    // The same holds for every default wording. (They say "key", never the word "token".)
    const kinds: WaveErrorKind[] = [
      "no_token",
      "rejected",
      "unavailable",
      "not_found",
      "choose_business",
    ];
    for (const kind of kinds) expect(new WaveError(kind).message).not.toContain("tok");
  });

  it("maps 401 and 403 to rejected; 429, 5xx, network errors and timeouts to unavailable", async () => {
    const byStatus: Array<[number, WaveErrorKind]> = [
      [401, "rejected"],
      [403, "rejected"],
      [429, "unavailable"],
      [500, "unavailable"],
      [502, "unavailable"],
      [503, "unavailable"],
      [504, "unavailable"],
      // Anything else that isn't a success is also "Wave did not answer", never a crash.
      [400, "unavailable"],
      [404, "unavailable"],
    ];
    for (const [status, kind] of byStatus) {
      const { fetchImpl } = fakeWave(() => new Response("{}", { status }));
      const error = await caught(waveQuery(READ, {}, { token: "tok", fetchImpl }));
      expect({ status, kind: (error as WaveError).kind }).toEqual({ status, kind });
      // The log line says which status, in fixed wording.
      expect((error as WaveError).message).toContain(`HTTP ${status}`);
    }

    const refused = vi.fn(async () => {
      throw new TypeError("fetch failed");
    }) as unknown as typeof fetch;
    const refusal = await caught(waveQuery(READ, {}, { token: "tok", fetchImpl: refused }));
    expect(refusal).toMatchObject({
      kind: "unavailable",
      message: expect.stringContaining("network error"),
    });

    // A Wave that hangs is cut off at exactly 10 000 ms, on a fake clock.
    vi.useFakeTimers();
    const timeout = timeoutOnFakeClock();
    const hung = silentWave();
    const pending = caught(waveQuery(READ, {}, { token: "tok", fetchImpl: hung.fetchImpl }));
    await hung.started;
    await vi.advanceTimersByTimeAsync(9_999);
    expect(hung.signal()?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(hung.signal()?.aborted).toBe(true);
    expect(await pending).toMatchObject({
      kind: "unavailable",
      message: expect.stringContaining("timed out"),
    });
    expect(timeout).toHaveBeenCalledWith(10_000);
  });

  it("gives up on time even if fetch never delivers the abort", async () => {
    // Seen with a real fetch: once the headers are in, a garbage collection can drop undici's
    // hold on the signal, and a stalled body then hangs past the timeout. These fakes ignore
    // the signal altogether, as that fetch then does.
    vi.useFakeTimers();
    timeoutOnFakeClock();
    const stalled: Array<[string, () => Response | Promise<Response>]> = [
      ["before any reply", () => new Promise<Response>(() => {})],
      [
        "halfway through the body",
        () =>
          new Response(
            new ReadableStream({
              start: (controller) => controller.enqueue(new TextEncoder().encode('{"data": {"x":')),
            }),
          ),
      ],
    ];
    for (const [label, reply] of stalled) {
      const { fetchImpl } = fakeWave(reply);
      let settled = false;
      const pending = caught(waveQuery(READ, {}, { token: "tok", fetchImpl })).finally(() => {
        settled = true;
      });
      await vi.advanceTimersByTimeAsync(9_999);
      expect(settled, label).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(settled, label).toBe(true);
      expect(await pending, label).toMatchObject({
        kind: "unavailable",
        message: expect.stringContaining("timed out"),
      });
    }
  });

  it("gives up when the caller's signal aborts", async () => {
    const controller = new AbortController();
    const hung = silentWave();
    const pending = caught(
      waveQuery(READ, {}, { token: "tok", fetchImpl: hung.fetchImpl, signal: controller.signal }),
    );
    await hung.started;
    expect(hung.signal()?.aborted).toBe(false);
    controller.abort();
    expect(await pending).toMatchObject({
      kind: "unavailable",
      message: expect.stringContaining("cancelled"),
    });
  });

  // The cancel tests below, here and under "invoices", use bare functions as fetch, never vi.fn:
  // vi.fn quietly handles the promise it returns, which would hide the unhandled rejection they
  // are looking for. Where it matters, a fake rejects the way a real fetch does for an aborted
  // signal.

  it("sends nothing for a caller who has already cancelled", async () => {
    const calls: RequestInit[] = [];
    const realistic = ((_url: string, init: RequestInit) => {
      calls.push(init);
      return Promise.reject(init.signal?.reason);
    }) as unknown as typeof fetch;
    const error = await caught(
      waveQuery(READ, {}, { token: "tok", fetchImpl: realistic, signal: AbortSignal.abort() }),
    );
    expect(error).toMatchObject({
      kind: "unavailable",
      message: expect.stringContaining("cancelled"),
    });
    expect(calls).toEqual([]);
    expect(await unhandledRejections()).toEqual([]);
  });

  // A cancel can land while a call is under way. Whatever fetch does about it, the call ends
  // as cancelled and nothing is left unhandled: a fetch that rejects, as a real one does, and a
  // fetch that ignores the abort and never answers.
  const afterAnAbort: Array<[string, (reason: unknown) => Promise<never>]> = [
    ["rejects, as a real fetch does", (reason) => Promise.reject(reason)],
    ["ignores it and never answers", () => new Promise<never>(() => {})],
  ];

  it.each(afterAnAbort)(
    "handles a cancel that lands as the request is made (fetch %s)",
    async (_label, then) => {
      const controller = new AbortController();
      const racing = ((_url: string, init: RequestInit) => {
        controller.abort(); // the caller gives up just as the request starts...
        return then(init.signal?.reason); // ...and fetch carries on its own way
      }) as unknown as typeof fetch;
      const error = await caught(
        waveQuery(READ, {}, { token: "tok", fetchImpl: racing, signal: controller.signal }),
      );
      expect(error).toMatchObject({
        kind: "unavailable",
        message: expect.stringContaining("cancelled"),
      });
      expect(await unhandledRejections()).toEqual([]);
    },
  );

  it.each(afterAnAbort)(
    "handles a cancel that lands as the body is read (read %s)",
    async (_label, then) => {
      const controller = new AbortController();
      const reply = Object.assign(new Response("{}"), {
        json: () => {
          controller.abort(); // the caller gives up just as the body is read...
          return then(controller.signal.reason); // ...and the read carries on its own way
        },
      });
      const fetchImpl = (async () => reply) as unknown as typeof fetch;
      const error = await caught(
        waveQuery(READ, {}, { token: "tok", fetchImpl, signal: controller.signal }),
      );
      expect(error).toMatchObject({
        kind: "unavailable",
        message: expect.stringContaining("cancelled"),
      });
      expect(await unhandledRejections()).toEqual([]);
    },
  );

  // The hourly job can make many calls that fail. A reply nobody reads holds its connection
  // until its body is closed.

  it("closes the body of a reply it won't read, and still reads one it does", async () => {
    const byStatus: Array<[number, WaveErrorKind]> = [
      [401, "rejected"],
      [403, "rejected"],
      [404, "unavailable"],
      [429, "unavailable"],
      [500, "unavailable"],
      [503, "unavailable"],
    ];
    for (const [status, kind] of byStatus) {
      const { response, closed } = watchedReply(status);
      const { fetchImpl } = fakeWave(() => response);
      expect(await outcome(waveQuery(READ, {}, { token: "tok", fetchImpl })), `${status}`).toBe(
        kind,
      );
      expect(closed, `${status}`).toHaveBeenCalledTimes(1);
    }

    // A good reply is read to its end, not cancelled.
    const good = Response.json({ data: { x: 1 } });
    const cancel = vi.spyOn(good.body!, "cancel");
    await expect(
      waveQuery(READ, {}, { token: "tok", fetchImpl: fakeWave(() => good).fetchImpl }),
    ).resolves.toEqual({ x: 1 });
    expect(cancel).not.toHaveBeenCalled();
  });

  it("keeps the error when the body can't be closed, and doesn't wait on it past the limit", async () => {
    // A body that refuses to be cancelled. It is still tried, and the error is the same.
    const refuses: Array<[string, (body: ReadableStream) => void]> = [
      [
        "rejects",
        (body) => {
          vi.spyOn(body, "cancel").mockRejectedValue(new TypeError("cancel failed"));
        },
      ],
      [
        "throws",
        (body) => {
          vi.spyOn(body, "cancel").mockImplementation(() => {
            throw new TypeError("cancel failed");
          });
        },
      ],
    ];
    for (const [label, refuse] of refuses) {
      const response = new Response("{}", { status: 503 });
      refuse(response.body!);
      const { fetchImpl } = fakeWave(() => response);
      const error = await caught(waveQuery(READ, {}, { token: "tok", fetchImpl }));
      expect(error, label).toMatchObject({
        kind: "unavailable",
        message: expect.stringContaining("HTTP 503"),
      });
      expect(response.body!.cancel, label).toHaveBeenCalledTimes(1);
    }

    // A body someone is already reading can't be cancelled either.
    const taken = new Response("{}", { status: 503 });
    taken.body!.getReader();
    const { fetchImpl: lockedFetch } = fakeWave(() => taken);
    const lockedError = await caught(
      waveQuery(READ, {}, { token: "tok", fetchImpl: lockedFetch }),
    );
    expect(lockedError).toMatchObject({
      kind: "unavailable",
      message: expect.stringContaining("HTTP 503"),
    });

    // A cancel that never finishes can't hold the error back past the request's own 10 s limit.
    vi.useFakeTimers();
    timeoutOnFakeClock();
    const stuck = new Response("{}", { status: 503 });
    vi.spyOn(stuck.body!, "cancel").mockImplementation(() => new Promise<void>(() => {}));
    const { fetchImpl } = fakeWave(() => stuck);
    let settled = false;
    const pending = caught(waveQuery(READ, {}, { token: "tok", fetchImpl })).finally(() => {
      settled = true;
    });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(settled).toBe(true);
    expect(await pending).toMatchObject({
      kind: "unavailable",
      message: expect.stringContaining("HTTP 503"),
    });
  });

  it("closes a reply that comes in after the caller gave up", async () => {
    const late = watchedReply(200);
    let begin!: () => void;
    let deliver!: () => void;
    const started = new Promise<void>((resolve) => {
      begin = resolve;
    });
    // Like a fetch that doesn't pass the abort on: it answers whenever it likes.
    const fetchImpl = (() =>
      new Promise<Response>((resolve) => {
        deliver = () => resolve(late.response);
        begin();
      })) as unknown as typeof fetch;
    const controller = new AbortController();
    const pending = caught(
      waveQuery(READ, {}, { token: "tok", fetchImpl, signal: controller.signal }),
    );
    await started;
    controller.abort();
    expect(await pending).toMatchObject({
      kind: "unavailable",
      message: expect.stringContaining("cancelled"),
    });
    expect(late.closed).not.toHaveBeenCalled();

    deliver();
    await vi.waitFor(() => expect(late.closed).toHaveBeenCalledTimes(1));
    expect(await unhandledRejections()).toEqual([]);
  });

  it("maps a GraphQL NOT_FOUND to not_found", async () => {
    const { fetchImpl } = fakeWave(() => ok(notFound));
    const error = await caught(waveQuery(READ, {}, { token: "tok", fetchImpl }));
    expect(error).toMatchObject({ name: "WaveError", kind: "not_found" });

    // Through the readers: a customer or business Wave doesn't know.
    expect(await outcome(listInvoices("biz-amaru", "cust-gone", {}, { fetchImpl }))).toBe(
      "not_found",
    );
    expect(await outcome(listCustomers("biz-gone", { fetchImpl }))).toBe("not_found");
    // A null business, with no error text at all, means the same thing.
    const quiet = fakeWave(() => ok({ data: { business: null } }));
    expect(await outcome(listCustomers("biz-gone", { fetchImpl: quiet.fetchImpl }))).toBe(
      "not_found",
    );
    expect(
      await outcome(listInvoices("biz-gone", "cust-crestmoor", {}, { fetchImpl: quiet.fetchImpl })),
    ).toBe("not_found");
    // NOT_FOUND wins when it comes with other complaints.
    const mixed = fakeWave(() =>
      ok({ errors: [{ message: "x" }, { extensions: { code: "NOT_FOUND" } }] }),
    );
    expect(await outcome(waveQuery(READ, {}, { token: "tok", fetchImpl: mixed.fetchImpl }))).toBe(
      "not_found",
    );
  });

  it("treats any other GraphQL error, or a reply without data, as unavailable", async () => {
    const replies: unknown[] = [
      { errors: [{ message: "Bad input", extensions: { code: "BAD_USER_INPUT" } }] },
      { errors: [{ message: "Boom" }], data: { business: { id: "biz-amaru" } } },
      { errors: "boom" },
      { data: null },
      { data: "nope" },
      {},
      [],
      "text",
      null,
    ];
    for (const reply of replies) {
      const { fetchImpl } = fakeWave(() => ok(reply));
      const got = await outcome(waveQuery(READ, {}, { token: "tok", fetchImpl }));
      expect({ reply, got }).toEqual({ reply, got: "unavailable" });
    }
    // An empty errors list is not an error.
    const clean = fakeWave(() => ok({ data: { x: 1 }, errors: [] }));
    await expect(
      waveQuery(READ, {}, { token: "tok", fetchImpl: clean.fetchImpl }),
    ).resolves.toEqual({ x: 1 });
  });

  it("uses the global fetch when none is injected", async () => {
    const globalFetch = vi.fn(async () => ok({ data: { x: 1 } }));
    vi.stubGlobal("fetch", globalFetch);
    await expect(waveQuery(READ, {}, { token: "tok" })).resolves.toEqual({ x: 1 });
    expect(globalFetch).toHaveBeenCalledWith(
      WAVE_ENDPOINT,
      expect.objectContaining({ method: "POST" }),
    );
  });
});

/* ─── The saved key ───────────────────────────────────── */

describe("the saved key", () => {
  it("trims a pasted key", async () => {
    settings.wave_access_token = " tok\n";
    const fromSettings = fakeWave(() => ok({ data: { x: 1 } }));
    await waveQuery(READ, {}, { fetchImpl: fromSettings.fetchImpl });
    expect(getSetting).toHaveBeenCalledWith("wave_access_token");
    expect((fromSettings.calls[0].init.headers as Record<string, string>).Authorization).toBe(
      "Bearer tok",
    );

    getSetting.mockClear();
    const passedIn = fakeWave(() => ok({ data: { x: 1 } }));
    await waveQuery(READ, {}, { token: "\t tok  \r\n", fetchImpl: passedIn.fetchImpl });
    expect((passedIn.calls[0].init.headers as Record<string, string>).Authorization).toBe(
      "Bearer tok",
    );
    expect(getSetting).not.toHaveBeenCalled();
  });

  it("makes no network call without a key", async () => {
    const { fetchImpl } = fakeWave(() => ok({ data: {} }));
    const everyReader: Array<() => Promise<unknown>> = [
      () => waveQuery(READ, {}, { fetchImpl }),
      () => listBusinesses({ fetchImpl }),
      () => resolveBusinessId({ fetchImpl }),
      () => listCustomers("biz-amaru", { fetchImpl }),
      () => listInvoices("biz-amaru", "cust-crestmoor", {}, { fetchImpl }),
    ];
    for (const saved of ["", "  \n\t"]) {
      settings.wave_access_token = saved;
      for (const read of everyReader) expect(await outcome(read())).toBe("no_token");
    }
    // A key passed in but empty doesn't quietly fall back to the saved one.
    settings.wave_access_token = "tok";
    for (const empty of ["", "  "]) {
      expect(await outcome(waveQuery(READ, {}, { token: empty, fetchImpl }))).toBe("no_token");
    }
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("calls a key that can't be sent as a header rejected, without sending it", async () => {
    const { fetchImpl } = fakeWave(() => ok({ data: {} }));
    const unsendable = ["tok en", "Bearer tok", "tok\u200b", "tok\nen", "tökén"];
    for (const key of unsendable) {
      const error = await caught(waveQuery(READ, {}, { token: key, fetchImpl }));
      expect(error, JSON.stringify(key)).toMatchObject({ kind: "rejected" });
      expect((error as Error).message).not.toContain("tok");
    }
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

/* ─── Businesses ──────────────────────────────────────── */

describe("businesses", () => {
  it("lists the account's businesses", async () => {
    const { fetchImpl, calls } = fakeWave(() => ok(businessesTwo));
    expect(await listBusinesses({ fetchImpl })).toEqual([
      { id: "biz-amaru", name: "Amaru" },
      { id: "biz-side", name: "Side Project LLC" },
    ]);
    expect(calls).toHaveLength(1);
    expect(calls[0].body.variables).toEqual({ page: 1, pageSize: 50 });
  });

  it("asks which business when there are several", async () => {
    const several = fakeWave(() => ok(businessesTwo));
    const error = await caught(resolveBusinessId({ fetchImpl: several.fetchImpl }));
    expect(error).toMatchObject({ name: "WaveError", kind: "choose_business" });
    expect(getSetting).toHaveBeenCalledWith("wave_business_id");

    // Once he has chosen, that choice is used, trimmed, without asking Wave anything.
    settings.wave_business_id = "  biz-side\n";
    const chosen = fakeWave(() => ok(businessesTwo));
    expect(await resolveBusinessId({ fetchImpl: chosen.fetchImpl })).toBe("biz-side");
    expect(chosen.calls).toEqual([]);
  });

  it("uses the only business without being told", async () => {
    const { fetchImpl, calls } = fakeWave(() => ok(businessesOne));
    expect(await resolveBusinessId({ fetchImpl })).toBe("biz-amaru");
    expect(calls).toHaveLength(1);
  });

  it("says not found when the account has no business at all", async () => {
    const none = edit(businessesOne, ["data", "businesses", "edges"], []);
    const { fetchImpl } = fakeWave(() => ok(none));
    expect(await outcome(resolveBusinessId({ fetchImpl }))).toBe("not_found");
  });

  it("reports a missing key before it hands back a chosen business", async () => {
    settings.wave_business_id = "biz-side";
    settings.wave_access_token = "";
    const { fetchImpl } = fakeWave(() => ok(businessesTwo));
    expect(await outcome(resolveBusinessId({ fetchImpl }))).toBe("no_token");
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

/* ─── Customers ───────────────────────────────────────── */

describe("customers", () => {
  it("lists every customer, 100 a page, by name", async () => {
    const { fetchImpl, calls } = fakeWave(pages([customersPage1, customersPage2]));
    expect(await listCustomers("biz-amaru", { fetchImpl })).toEqual([
      { id: "cust-acme", name: "Acme Workforce Board", email: "billing@acme.example" },
      { id: "cust-crestmoor", name: "Crestmoor Medical School", email: "ap@hms.example" },
      { id: "cust-zeta", name: "Zeta Careers", email: null },
    ]);
    expect(calls.map((c) => c.body.variables)).toEqual([
      { businessId: "biz-amaru", page: 1, pageSize: 100 },
      { businessId: "biz-amaru", page: 2, pageSize: 100 },
    ]);
    expect(calls[0].body.query).toContain("sort: [NAME_ASC]");
  });

  it("treats a blank email as none", async () => {
    const blank = edit(
      edit(customersPage2, ["data", "business", "customers", "edges", 0, "node", "email"], "   "),
      ["data", "business", "customers", "pageInfo"],
      { currentPage: 1, totalPages: 1 },
    );
    const { fetchImpl } = fakeWave(() => ok(blank));
    expect(await listCustomers("biz-amaru", { fetchImpl })).toEqual([
      { id: "cust-zeta", name: "Zeta Careers", email: null },
    ]);
  });
});

/* ─── Invoices ────────────────────────────────────────── */

describe("invoices", () => {
  it("reads every page of invoices and converts minor units", async () => {
    const { fetchImpl, calls } = fakeWave(pages([invoicesPage1, invoicesPage2]));
    const invoices = await listInvoices("biz-amaru", "cust-crestmoor", {}, { fetchImpl });

    // Both pages, in the order Wave gave them (newest invoice date first).
    expect(invoices.map((i) => i.id)).toEqual(["inv-1001", "inv-1002", "inv-1003"]);
    // "1999" (a string) is 1999 (a number).
    expect(invoices[0]).toEqual({
      id: "inv-1001",
      invoiceNumber: "1001",
      invoiceDate: "2026-09-30",
      dueDate: "2026-10-30",
      status: "SENT",
      currency: "USD",
      totalCents: 1999,
      paidCents: 0,
      dueCents: 1999,
      viewUrl: "https://example.test/invoices/inv-1001/view",
      modifiedAt: "2026-10-02T14:03:00Z",
      customer: { id: "cust-crestmoor", name: "Crestmoor Medical School" },
      lines: [{ description: "Career coaching workbook", quantity: "1", totalCents: 1999 }],
    });
    // Amounts arrive as strings or numbers; a quantity that arrives as a number is kept as text.
    expect(invoices[1]).toMatchObject({
      status: "PARTIAL",
      totalCents: 45000,
      paidCents: 15000,
      dueCents: 30000,
      lines: [{ description: "Career coaching, 3 hours", quantity: "3", totalCents: 45000 }],
    });
    // Each invoice keeps its own currency; a line without a description has none.
    expect(invoices[2]).toMatchObject({
      status: "PAID",
      currency: "CAD",
      dueCents: 0,
      lines: [
        { description: "Workshop", quantity: "1.00", totalCents: 30000 },
        { description: null, quantity: "0.5", totalCents: 0 },
      ],
    });

    // Page 1 then page 2, 50 a page, for this business and this customer, newest first.
    expect(calls.map((c) => c.body.variables)).toEqual([
      { businessId: "biz-amaru", customerId: "cust-crestmoor", page: 1, pageSize: 50 },
      { businessId: "biz-amaru", customerId: "cust-crestmoor", page: 2, pageSize: 50 },
    ]);
    expect(calls[0].body.query).toContain("sort: [INVOICE_DATE_DESC]");
    expect(calls[0].body.variables).not.toHaveProperty("modifiedAtAfter");
  });

  it("asks only for invoices changed since a time, when given one", async () => {
    const { fetchImpl, calls } = fakeWave(pages([invoicesPage1, invoicesPage2]));
    await listInvoices(
      "biz-amaru",
      "cust-crestmoor",
      { modifiedAfter: "2026-10-01T00:00:00Z" },
      { fetchImpl },
    );
    expect(calls).toHaveLength(2);
    for (const call of calls)
      expect(call.body.variables.modifiedAtAfter).toBe("2026-10-01T00:00:00Z");
    expect(calls[0].body.query).toContain("modifiedAtAfter: $modifiedAtAfter");
  });

  it("returns each invoice once when a page shifts and repeats one", async () => {
    // A deletion on page 1 slid its last invoice down, so page 2 starts with it again.
    const repeated = invoicesPage1.data.business.invoices.edges.slice(1);
    const shifted = edit(
      invoicesPage2,
      ["data", "business", "invoices", "edges"],
      [...repeated, ...invoicesPage2.data.business.invoices.edges],
    );
    const { fetchImpl } = fakeWave(pages([invoicesPage1, shifted]));
    const invoices = await listInvoices("biz-amaru", "cust-crestmoor", {}, { fetchImpl });
    expect(invoices.map((i) => i.id)).toEqual(["inv-1001", "inv-1002", "inv-1003"]);
  });

  it("reads whole cents however Wave writes them", async () => {
    const cases: Array<[unknown, number]> = [
      ["1999", 1999],
      ["1999.00", 1999],
      [1999, 1999],
      ["0", 0],
      ["-500", -500],
      [-500, -500],
    ];
    for (const [raw, cents] of cases) {
      const page = oneInvoicePage("total", { minorUnitValue: raw });
      const { fetchImpl } = fakeWave(() => ok(page));
      const [invoice] = await listInvoices("biz-amaru", "cust-crestmoor", {}, { fetchImpl });
      expect({ raw, cents: invoice.totalCents }).toEqual({ raw, cents });
    }
  });

  it.each([
    ["a fraction of a cent", "19.99"],
    ["a fraction too small to see", "1999.0000000000000000001"],
    ["words", "abc"],
    ["an empty string", ""],
    ["exponent notation", "1e3"],
    ["a hex string", "0x10"],
    ["padding", " 5"],
    ["a number with a fraction", 19.99],
    ["a number too big to be exact", 2 ** 60],
    ["null", null],
    ["a missing value", undefined],
    ["an object", {}],
  ])("won't guess an amount from %s", async (_label, bad) => {
    for (const field of ["total", "amountPaid", "amountDue", "items.0.total"]) {
      const page = oneInvoicePage(field, { minorUnitValue: bad });
      const { fetchImpl } = fakeWave(() => ok(page));
      const got = await outcome(listInvoices("biz-amaru", "cust-crestmoor", {}, { fetchImpl }));
      expect({ field, got }).toEqual({ field, got: "unavailable" });
    }
  });

  it.each([
    ["no id", "id", undefined],
    ["no invoice number", "invoiceNumber", undefined],
    ["a date that isn't YYYY-MM-DD", "invoiceDate", "10/17/2026"],
    ["a due date that isn't YYYY-MM-DD", "dueDate", "next week"],
    ["no status", "status", null],
    ["no currency", "currency", null],
    ["a blank currency code", "currency", { code: "" }],
    ["a modified time that isn't a time", "modifiedAt", "yesterday"],
    ["no customer", "customer", null],
    ["a customer without an id", "customer", { name: "Crestmoor Medical School" }],
    ["no line items list", "items", null],
    ["a line without a quantity", "items.0.quantity", null],
  ])(
    "fails the whole read on an invoice with %s, rather than skipping it",
    async (_label, field, bad) => {
      const page = oneInvoicePage(field, bad);
      const { fetchImpl } = fakeWave(() => ok(page));
      expect(await outcome(listInvoices("biz-amaru", "cust-crestmoor", {}, { fetchImpl }))).toBe(
        "unavailable",
      );
    },
  );

  it("accepts the optional fields being absent", async () => {
    let page = oneInvoicePage("dueDate", null);
    page = edit(page, [...FIRST_INVOICE, "viewUrl"], null);
    page = edit(page, [...FIRST_INVOICE, "items", 0, "description"], undefined);
    const { fetchImpl } = fakeWave(() => ok(page));
    const [invoice] = await listInvoices("biz-amaru", "cust-crestmoor", {}, { fetchImpl });
    expect(invoice).toMatchObject({ dueDate: null, viewUrl: null });
    expect(invoice.lines[0].description).toBeNull();

    // An empty link is no link.
    const blankUrl = edit(oneInvoicePage(null), [...FIRST_INVOICE, "viewUrl"], "");
    const blank = fakeWave(() => ok(blankUrl));
    const [withoutLink] = await listInvoices(
      "biz-amaru",
      "cust-crestmoor",
      {},
      { fetchImpl: blank.fetchImpl },
    );
    expect(withoutLink.viewUrl).toBeNull();
  });

  it("fails rather than hand back another customer's invoice", async () => {
    const { fetchImpl } = fakeWave(pages([invoicesPage1, invoicesPage2]));
    expect(await outcome(listInvoices("biz-amaru", "cust-acme", {}, { fetchImpl }))).toBe(
      "unavailable",
    );
  });

  // An empty full list is believed only for a customer that exists. For one that doesn't (the
  // key now belongs to another Wave account), applying it would wipe their stored invoices.

  it("says not found, not nothing, when a full list is empty and the customer is gone", async () => {
    const gone: Array<[string, () => Response]> = [
      ["a null customer", () => ok(edit(customerExists, CUSTOMER, null))],
      ["a null business", () => ok(edit(customerExists, ["data", "business"], null))],
      ["a NOT_FOUND error", () => ok(notFound)],
    ];
    for (const [label, check] of gone) {
      const { fetchImpl, calls } = listWave(() => ok(invoicesEmpty), check);
      const got = await outcome(listInvoices("biz-amaru", "cust-crestmoor", {}, { fetchImpl }));
      expect(got, label).toBe("not_found");
      expect(calls, label).toHaveLength(2);
    }
  });

  it("returns nothing for a customer that exists but has no invoices", async () => {
    const { fetchImpl, calls } = listWave(
      () => ok(invoicesEmpty),
      () => ok(customerExists),
    );
    expect(await listInvoices("biz-amaru", "cust-crestmoor", {}, { fetchImpl })).toEqual([]);

    // The list first, then a read-only question about this customer in this business.
    expect(calls).toHaveLength(2);
    expect(calls[0].body.query).toContain("invoices(");
    expect(calls[1].body.variables).toEqual({
      businessId: "biz-amaru",
      customerId: "cust-crestmoor",
    });
    expect(calls[1].body.query).toMatch(/^\s*query\b/);
    expect(calls[1].body.query).toContain("customer(id: $customerId)");
    expect(String(calls[1].init.body)).not.toMatch(/mutation|subscription/i);
    // Both requests go out on the one saved key.
    expect(getSetting.mock.calls.filter(([key]) => key === "wave_access_token")).toHaveLength(1);
  });

  it("takes an empty list of changes as normal, and doesn't ask about the customer", async () => {
    // If it did ask, this Wave would say the customer is gone.
    const { fetchImpl, calls } = listWave(
      () => ok(invoicesEmpty),
      () => ok(edit(customerExists, CUSTOMER, null)),
    );
    const changes = { modifiedAfter: "2026-10-17T13:07:09Z" };
    expect(await listInvoices("biz-amaru", "cust-crestmoor", changes, { fetchImpl })).toEqual([]);
    expect(calls).toHaveLength(1);
    expect(calls[0].body.variables.modifiedAtAfter).toBe("2026-10-17T13:07:09Z");
  });

  it("doesn't ask about the customer when a full list has invoices", async () => {
    const { fetchImpl, calls } = listWave(
      pages([invoicesPage1, invoicesPage2]),
      () => ok(edit(customerExists, CUSTOMER, null)),
    );
    const invoices = await listInvoices("biz-amaru", "cust-crestmoor", {}, { fetchImpl });
    expect(invoices).toHaveLength(3);
    expect(calls.map((c) => c.body.variables.page)).toEqual([1, 2]);
  });

  it("won't take an answer about the customer it can't read for a yes", async () => {
    const unreadable: Array<[string, () => Response]> = [
      ["no customer field", () => ok(edit(customerExists, CUSTOMER, undefined))],
      ["a customer that isn't an object", () => ok(edit(customerExists, CUSTOMER, "cust-crestmoor"))],
      ["a customer without an id", () => ok(edit(customerExists, CUSTOMER, {}))],
      ["a different customer", () => ok(edit(customerExists, CUSTOMER, { id: "cust-acme" }))],
      ["no business field", () => ok(edit(customerExists, ["data", "business"], undefined))],
      ["a GraphQL error", () => ok({ errors: [{ message: "Boom" }] })],
      ["an outage", () => new Response("{}", { status: 503 })],
    ];
    for (const [label, check] of unreadable) {
      const { fetchImpl } = listWave(() => ok(invoicesEmpty), check);
      const got = await outcome(listInvoices("biz-amaru", "cust-crestmoor", {}, { fetchImpl }));
      expect(got, label).toBe("unavailable");
    }
  });

  it("asks about the customer only if the caller is still waiting", async () => {
    // The empty list is read whole, but the caller's time runs out as its page info is read
    // (totalPages is a getter that cancels), so the check must not go out.
    const controller = new AbortController();
    const cancelling = edit(invoicesEmpty, INVOICE_PAGE_INFO, {
      currentPage: 1,
      get totalPages() {
        controller.abort();
        return 0;
      },
    });
    const asked: string[] = [];
    const fetchImpl = ((_url: string, init: RequestInit) => {
      const { query } = JSON.parse(String(init.body));
      asked.push(query.includes("invoices(") ? "invoices" : "customer");
      if (init.signal?.aborted) return Promise.reject(init.signal.reason);
      return Promise.resolve(Object.assign(new Response("{}"), { json: async () => cancelling }));
    }) as unknown as typeof fetch;

    const error = await caught(
      listInvoices("biz-amaru", "cust-crestmoor", {}, { fetchImpl, signal: controller.signal }),
    );
    expect(error).toMatchObject({
      kind: "unavailable",
      message: expect.stringContaining("cancelled"),
    });
    expect(asked).toEqual(["invoices"]);
    expect(await unhandledRejections()).toEqual([]);
  });

  it("keeps going while Wave leaves the page count out, and stops on an empty page", async () => {
    const withoutTotal = (doc: unknown, currentPage: number) =>
      edit(doc, INVOICE_PAGE_INFO, { currentPage, totalPages: null });
    const { fetchImpl, calls } = fakeWave(
      pages([
        withoutTotal(invoicesPage1, 1),
        withoutTotal(invoicesPage2, 2),
        withoutTotal(invoicesEmpty, 3),
      ]),
    );
    const invoices = await listInvoices("biz-amaru", "cust-crestmoor", {}, { fetchImpl });
    expect(invoices.map((i) => i.id)).toEqual(["inv-1001", "inv-1002", "inv-1003"]);
    expect(calls).toHaveLength(3);
  });

  it("won't take an empty page for the end of a list that says it goes on", async () => {
    // Treated as an empty list, this would tell the store the customer has no invoices at all.
    const liar = edit(invoicesEmpty, INVOICE_PAGE_INFO, { currentPage: 1, totalPages: 3 });
    const { fetchImpl, calls } = fakeWave(() => ok(liar));
    expect(await outcome(listInvoices("biz-amaru", "cust-crestmoor", {}, { fetchImpl }))).toBe(
      "unavailable",
    );
    expect(calls).toHaveLength(1);

    const late = fakeWave(
      pages([
        invoicesPage1,
        edit(invoicesEmpty, INVOICE_PAGE_INFO, { currentPage: 2, totalPages: 3 }),
      ]),
    );
    expect(
      await outcome(listInvoices("biz-amaru", "cust-crestmoor", {}, { fetchImpl: late.fetchImpl })),
    ).toBe("unavailable");
  });

  it("fails on page info it can't read", async () => {
    const bad: unknown[] = [
      { currentPage: "1", totalPages: 1 },
      { currentPage: 1.5, totalPages: 1 },
      { currentPage: 1, totalPages: "2" },
      { currentPage: 1, totalPages: 1.5 },
      { totalPages: 1 },
      null,
    ];
    for (const info of bad) {
      const { fetchImpl, calls } = fakeWave(() => ok(edit(invoicesPage1, INVOICE_PAGE_INFO, info)));
      const got = await outcome(listInvoices("biz-amaru", "cust-crestmoor", {}, { fetchImpl }));
      // Straight away, not after paging on to the cap.
      expect({ info, got, requests: calls.length }).toEqual({
        info,
        got: "unavailable",
        requests: 1,
      });
    }
  });

  it("fails, instead of looping, when Wave never says where the list ends", async () => {
    const endless = edit(invoicesPage1, INVOICE_PAGE_INFO, { currentPage: 1, totalPages: null });
    // This Wave breaks after 1 000 requests, so a client with no cap overruns the count below
    // instead of looping for ever.
    const wave = fakeWave(() =>
      wave.calls.length > 1000 ? new Response("{}", { status: 500 }) : ok(endless),
    );
    expect(
      await outcome(listInvoices("biz-amaru", "cust-crestmoor", {}, { fetchImpl: wave.fetchImpl })),
    ).toBe("unavailable");
    expect(wave.calls.length).toBeGreaterThan(1);
    expect(wave.calls.length).toBeLessThanOrEqual(1000);
  });

  it("stops reading pages once the caller has cancelled", async () => {
    // Page 1 comes back whole, but the caller's deadline passes while it is being read: the
    // first invoice's id is a getter that cancels, so the abort lands between pages 1 and 2.
    const controller = new AbortController();
    const first = invoicesPage1.data.business.invoices.edges[0].node;
    const cancelling = Object.defineProperty({ ...first }, "id", {
      enumerable: true,
      get() {
        controller.abort();
        return first.id;
      },
    });
    const page1 = edit(invoicesPage1, FIRST_INVOICE, cancelling);
    const asked: unknown[] = [];
    // A bare function, as above, that rejects like a real fetch for an aborted signal.
    const fetchImpl = ((_url: string, init: RequestInit) => {
      asked.push(JSON.parse(String(init.body)).variables.page);
      if (init.signal?.aborted) return Promise.reject(init.signal.reason);
      return Promise.resolve(Object.assign(new Response("{}"), { json: async () => page1 }));
    }) as unknown as typeof fetch;

    const error = await caught(
      listInvoices("biz-amaru", "cust-crestmoor", {}, { fetchImpl, signal: controller.signal }),
    );
    expect(error).toMatchObject({
      kind: "unavailable",
      message: expect.stringContaining("cancelled"),
    });
    expect(asked).toEqual([1]); // page 2 is never asked for
    expect(await unhandledRejections()).toEqual([]);
  });

  it("reads the key once for all the pages", async () => {
    const { fetchImpl } = fakeWave(pages([invoicesPage1, invoicesPage2]));
    await listInvoices("biz-amaru", "cust-crestmoor", {}, { fetchImpl });
    expect(getSetting.mock.calls.filter(([key]) => key === "wave_access_token")).toHaveLength(1);
  });
});
