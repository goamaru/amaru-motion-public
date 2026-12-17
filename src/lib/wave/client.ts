import { getSetting } from "@/lib/settings";

/**
 * A read-only client for Wave's GraphQL API, used to bring invoices into ongoing deals.
 *
 * The saved key has full read and write access to all of Arturo's Wave account, so this
 * module is built so that it cannot change anything there:
 * - only GraphQL queries leave it (assertReadOnly), and only as a POST to WAVE_ENDPOINT;
 * - an error message is fixed wording, never text from Wave or from the caller, so the
 *   key can't end up in one (and the key is only ever sent in the Authorization header).
 */

export const WAVE_ENDPOINT = "https://gql.waveapps.com/graphql/public";

/** Each request gives up after this long, so a hung Wave can't eat the CRM cron's time. */
const REQUEST_TIMEOUT_MS = 10_000;
/**
 * A list never runs past this many pages, so a Wave that never says where it ends fails
 * instead of looping for ever.
 */
const MAX_PAGES = 200;
const BUSINESS_PAGE_SIZE = 50;
const CUSTOMER_PAGE_SIZE = 100;
const INVOICE_PAGE_SIZE = 50;

/* ─── Errors ─────────────────────────────────────────── */

export type WaveErrorKind =
  "no_token" | "rejected" | "unavailable" | "not_found" | "choose_business";

// The wording says "key", never "token", so a test with a short key such as "tok" can prove
// that nothing leaks.
const MESSAGES: Record<WaveErrorKind, string> = {
  no_token: "No Wave key is saved.",
  rejected: "Wave turned down the saved key.",
  unavailable: "Wave did not answer.",
  not_found: "Wave could not find it.",
  choose_business: "Choose which Wave business to use.",
};

export class WaveError extends Error {
  readonly kind: WaveErrorKind;

  /**
   * `detail` is only for our own fixed phrases ("HTTP 503", "timed out"), never for text
   * that Wave or a caller sent.
   */
  constructor(kind: WaveErrorKind, detail?: string) {
    super(detail ? `${MESSAGES[kind]} (${detail})` : MESSAGES[kind]);
    this.name = "WaveError";
    this.kind = kind;
  }
}

const unavailable = (detail: string) => new WaveError("unavailable", detail);
const unreadable = (what: string) => unavailable(`unreadable ${what}`);

type Json = Record<string, unknown>;

const isObject = (v: unknown): v is Json =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/* ─── Transport ──────────────────────────────────────── */

export type WaveOptions = {
  /** Use this key instead of the saved one, for checking a pasted key. */
  token?: string;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
};

/**
 * The key to send: the one passed in, else the saved one, trimmed. Throws before any network
 * call when there is none, or when it could never be sent as a header (a pasted "Bearer",
 * a stray space or an invisible character), which Wave would have turned down anyway.
 */
async function withToken(o: WaveOptions): Promise<WaveOptions & { token: string }> {
  const token = (o.token ?? (await getSetting("wave_access_token"))).trim();
  if (!token) throw new WaveError("no_token");
  if (!/^[\x21-\x7e]+$/.test(token)) throw new WaveError("rejected");
  return { ...o, token };
}

/**
 * Only queries go to Wave. This looks at the raw text, so no quoting or comment can hide a
 * mutation from it: any document that mentions one, even inside a string, is refused.
 */
function assertReadOnly(query: string): void {
  if (!/^\s*(?:query\b|\{)/.test(query) || /mutation|subscription/i.test(query)) {
    throw new Error("The Wave client is read-only: it only sends GraphQL queries.");
  }
}

/**
 * Waits for `work`, but rejects the moment `signal` aborts. fetch gets the same signal, yet
 * undici passes an abort on through a WeakRef to the request's own controller, which lives only
 * as long as the Request object. Once fetch() has returned, a garbage collection can free it,
 * and a stalled reply body then hangs past the timeout (seen with a real fetch). Watching the
 * signal here makes the timeout hold whatever fetch does.
 */
function untilAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    // Subscribe to `work` first, always. A real fetch handed an aborted signal rejects at once,
    // and if we had already given up without listening, nobody would handle that rejection.
    void work.then(resolve, reject).finally(() => signal.removeEventListener("abort", onAbort));
    if (signal.aborted) onAbort();
    else signal.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * Closes the body of a reply nobody will read, so its connection is freed. It never throws, and
 * never waits past `signal`: a body that is already read or locked has nothing left to close.
 */
async function discard(response: Response, signal: AbortSignal): Promise<void> {
  try {
    await untilAborted(Promise.resolve(response.body?.cancel()), signal);
  } catch {
    // Nothing to do. The reply is being thrown away.
  }
}

/** Wave's way of saying a business, customer or invoice doesn't exist. */
const isNotFound = (error: unknown): boolean =>
  isObject(error) && isObject(error.extensions) && error.extensions.code === "NOT_FOUND";

/** Sends one GraphQL query and returns its `data`. Failures are WaveErrors; see WaveErrorKind. */
export async function waveQuery<T>(
  query: string,
  variables: Record<string, unknown>,
  o: WaveOptions = {},
): Promise<T> {
  assertReadOnly(query);
  const { token } = await withToken(o);
  // A caller who has already given up (the cron's deadline passed, say) gets no request at all.
  // Every page of a list comes through here, so a list stops at the next page too.
  if (o.signal?.aborted) throw unavailable("cancelled");

  const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  const signal = AbortSignal.any(o.signal ? [timeout, o.signal] : [timeout]);
  const send = o.fetchImpl ?? fetch;
  /** Why a request stopped early, if it was stopped. */
  const stopped = () => (o.signal?.aborted ? "cancelled" : timeout.aborted ? "timed out" : null);

  let response: Response;
  let sending: Promise<Response> | undefined;
  try {
    sending = send(WAVE_ENDPOINT, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({ query, variables }),
      signal,
      // The key is only ever sent to WAVE_ENDPOINT, so a redirect is a failure, not a detour.
      redirect: "error",
    });
    response = await untilAborted(sending, signal);
  } catch {
    // A reply that still comes in after we gave up will never be read, so close it.
    if (sending) void Promise.resolve(sending).then((late) => discard(late, signal), () => {});
    throw unavailable(stopped() ?? "network error");
  }

  if (response.status === 401 || response.status === 403) {
    await discard(response, signal);
    throw new WaveError("rejected", `HTTP ${response.status}`);
  }
  if (!response.ok) {
    await discard(response, signal);
    throw unavailable(`HTTP ${response.status}`);
  }

  let body: unknown;
  try {
    body = await untilAborted(response.json(), signal);
  } catch {
    throw unavailable(stopped() ?? "unreadable reply");
  }
  if (!isObject(body)) throw unreadable("reply");

  const errors = body.errors;
  if (errors != null && !(Array.isArray(errors) && errors.length === 0)) {
    if (Array.isArray(errors) && errors.some(isNotFound)) throw new WaveError("not_found");
    throw unavailable("GraphQL error");
  }
  if (!isObject(body.data)) throw unavailable("no data");
  return body.data as T;
}

/* ─── Reading Wave's replies ─────────────────────────── */
// Wave's replies are untrusted input. Anything that isn't the shape we expect fails the
// whole read (as "unavailable", which keeps the last good invoices), instead of being
// skipped or guessed at: a dropped or mis-read invoice would quietly change the money.

function object(v: unknown, what: string): Json {
  if (!isObject(v)) throw unreadable(what);
  return v;
}

/** A non-empty string, for ids, codes and statuses. */
function nonEmpty(v: unknown, what: string): string {
  if (typeof v !== "string" || v.trim() === "") throw unreadable(what);
  return v;
}

/** Any string, for names and numbers shown as they are. */
function text(v: unknown, what: string): string {
  if (typeof v !== "string") throw unreadable(what);
  return v;
}

/** A calendar day, YYYY-MM-DD, which is what the CRM stores and reads months and years from. */
function day(v: unknown, what: string): string {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) throw unreadable(what);
  return v;
}

function timestamp(v: unknown, what: string): string {
  if (typeof v !== "string" || Number.isNaN(Date.parse(v))) throw unreadable(what);
  return v;
}

/** Whole cents from a Money field: `minorUnitValue` arrives as a string or a number. */
function cents(money: unknown, what: string): number {
  const raw = object(money, what).minorUnitValue;
  const n =
    typeof raw === "number"
      ? raw
      : typeof raw === "string" && /^-?\d+(\.0+)?$/.test(raw)
        ? Number(raw)
        : NaN;
  if (!Number.isSafeInteger(n)) throw unreadable(what);
  return n;
}

/** A Decimal that arrives as a string or a number, kept as text. */
function quantity(v: unknown, what: string): string {
  if (typeof v === "number" && Number.isFinite(v)) return String(v);
  if (typeof v === "string" && v.trim() !== "") return v;
  throw unreadable(what);
}

/** `business(id)` is null when Wave has no such business: "not found", however Wave words it. */
function inBusiness(data: { business?: unknown }, field: string): unknown {
  if (data.business === null) throw new WaveError("not_found");
  return object(data.business, "business")[field];
}

/**
 * Reads a Wave list page by page and returns each row once, in the order Wave gave them.
 * It stops after the page `pageInfo` calls the last (an empty list may report 0 pages), or,
 * when Wave gives no page count, after the first empty page. It fails rather than loop when
 * Wave never says where the list ends.
 */
async function readAllPages<T extends { id: string }>(
  what: string,
  fetchPage: (page: number) => Promise<unknown>,
  parse: (node: Json) => T,
): Promise<T[]> {
  // A map, because a deletion in Wave while we read can slide a row onto the next page too.
  const rows = new Map<string, T>();
  for (let page = 1; page <= MAX_PAGES; page++) {
    const connection = object(await fetchPage(page), what);
    const { edges } = connection;
    if (!Array.isArray(edges)) throw unreadable(`${what} list`);
    for (const edge of edges) {
      const row = parse(object(object(edge, what).node, what));
      rows.set(row.id, row);
    }

    const { currentPage, totalPages } = object(connection.pageInfo, `${what} page info`);
    if (!Number.isInteger(currentPage)) throw unreadable(`${what} page info`);
    if (totalPages != null && !Number.isInteger(totalPages)) throw unreadable(`${what} page info`);

    // Without a page count, the first empty page is the end.
    const last =
      typeof totalPages === "number" ? (currentPage as number) >= totalPages : edges.length === 0;
    if (last) return [...rows.values()];
    // An empty page that says more follow is not an empty list. Taking it for one could
    // wipe a deal's invoices, so it fails.
    if (edges.length === 0) throw unreadable(`${what} list`);
  }
  throw unavailable(`over ${MAX_PAGES} pages of ${what}`);
}

/* ─── Businesses ─────────────────────────────────────── */

export type WaveBusiness = { id: string; name: string };

const BUSINESSES_QUERY = `query Businesses($page: Int!, $pageSize: Int!) {
  businesses(page: $page, pageSize: $pageSize) {
    pageInfo { currentPage totalPages }
    edges { node { id name } }
  }
}`;

export async function listBusinesses(o: WaveOptions = {}): Promise<WaveBusiness[]> {
  const w = await withToken(o);
  return readAllPages(
    "businesses",
    async (page) => {
      const data = await waveQuery<{ businesses?: unknown }>(
        BUSINESSES_QUERY,
        { page, pageSize: BUSINESS_PAGE_SIZE },
        w,
      );
      return data.businesses;
    },
    (node) => ({ id: nonEmpty(node.id, "business id"), name: text(node.name, "business name") }),
  );
}

/**
 * The business to read: the one Arturo chose in Settings, else the account's only one.
 * With several and none chosen it asks (`choose_business`).
 */
export async function resolveBusinessId(o: WaveOptions = {}): Promise<string> {
  // The key comes first, so with none saved the answer is `no_token`, chosen business or not.
  const w = await withToken(o);
  const chosen = (await getSetting("wave_business_id")).trim();
  if (chosen) return chosen;

  const businesses = await listBusinesses(w);
  if (businesses.length === 1) return businesses[0].id;
  throw new WaveError(businesses.length === 0 ? "not_found" : "choose_business");
}

/* ─── Customers ──────────────────────────────────────── */

export type WaveCustomer = { id: string; name: string; email: string | null };

const CUSTOMERS_QUERY = `query Customers($businessId: ID!, $page: Int!, $pageSize: Int!) {
  business(id: $businessId) {
    customers(page: $page, pageSize: $pageSize, sort: [NAME_ASC]) {
      pageInfo { currentPage totalPages }
      edges { node { id name email } }
    }
  }
}`;

export async function listCustomers(
  businessId: string,
  o: WaveOptions = {},
): Promise<WaveCustomer[]> {
  const w = await withToken(o);
  return readAllPages(
    "customers",
    async (page) => {
      const data = await waveQuery<{ business?: unknown }>(
        CUSTOMERS_QUERY,
        { businessId, page, pageSize: CUSTOMER_PAGE_SIZE },
        w,
      );
      return inBusiness(data, "customers");
    },
    (node) => ({
      id: nonEmpty(node.id, "customer id"),
      name: text(node.name, "customer name"),
      email: typeof node.email === "string" && node.email.trim() !== "" ? node.email.trim() : null,
    }),
  );
}

const CUSTOMER_CHECK_QUERY = `query CustomerCheck($businessId: ID!, $customerId: ID!) {
  business(id: $businessId) {
    customer(id: $customerId) { id }
  }
}`;

/**
 * Throws `not_found` unless Wave has this customer. A list that comes back empty can mean the
 * customer has no invoices, or that there is no such customer (the key now belongs to another
 * Wave account, say), and the store would take an empty full list for "every invoice was
 * deleted". Only a customer Wave confirms makes an empty full list believable.
 */
async function requireCustomer(
  businessId: string,
  customerId: string,
  o: WaveOptions,
): Promise<void> {
  const data = await waveQuery<{ business?: unknown }>(
    CUSTOMER_CHECK_QUERY,
    { businessId, customerId },
    o,
  );
  const customer = inBusiness(data, "customer");
  if (customer === null) throw new WaveError("not_found");
  // We asked for one customer. Anyone else's id is no answer, and no proof this one exists.
  if (nonEmpty(object(customer, "customer").id, "customer id") !== customerId)
    throw unavailable("another customer");
}

/* ─── Invoices ───────────────────────────────────────── */

/** An invoice as Wave has it. Amounts are whole cents; dates are YYYY-MM-DD text. */
export type WaveInvoice = {
  id: string;
  invoiceNumber: string;
  invoiceDate: string;
  dueDate: string | null;
  /** Wave's own: DRAFT, SAVED, SENT, VIEWED, PARTIAL, PAID, OVERPAID, OVERDUE or UNPAID. */
  status: string;
  currency: string;
  totalCents: number;
  paidCents: number;
  /** Negative when overpaid. */
  dueCents: number;
  viewUrl: string | null;
  modifiedAt: string;
  customer: { id: string; name: string };
  lines: Array<{ description: string | null; quantity: string; totalCents: number }>;
};

const INVOICES_QUERY = `query Invoices(
  $businessId: ID!, $customerId: ID!, $page: Int!, $pageSize: Int!, $modifiedAtAfter: DateTime
) {
  business(id: $businessId) {
    invoices(
      page: $page, pageSize: $pageSize, sort: [INVOICE_DATE_DESC],
      customerId: $customerId, modifiedAtAfter: $modifiedAtAfter
    ) {
      pageInfo { currentPage totalPages }
      edges {
        node {
          id invoiceNumber invoiceDate dueDate status
          total { minorUnitValue } amountPaid { minorUnitValue } amountDue { minorUnitValue }
          currency { code }
          viewUrl modifiedAt
          customer { id name }
          items { description quantity total { minorUnitValue } }
        }
      }
    }
  }
}`;

function parseInvoice(node: Json, customerId: string): WaveInvoice {
  const customer = object(node.customer, "invoice customer");
  // We asked for one customer's invoices. Another's would land on the wrong deal.
  if (nonEmpty(customer.id, "invoice customer id") !== customerId)
    throw unavailable("invoice of another customer");
  if (!Array.isArray(node.items)) throw unreadable("invoice lines");

  return {
    id: nonEmpty(node.id, "invoice id"),
    invoiceNumber: text(node.invoiceNumber, "invoice number"),
    invoiceDate: day(node.invoiceDate, "invoice date"),
    dueDate: node.dueDate == null ? null : day(node.dueDate, "invoice due date"),
    status: nonEmpty(node.status, "invoice status"),
    currency: nonEmpty(object(node.currency, "invoice currency").code, "invoice currency"),
    totalCents: cents(node.total, "invoice total"),
    paidCents: cents(node.amountPaid, "invoice amount paid"),
    dueCents: cents(node.amountDue, "invoice amount due"),
    viewUrl: typeof node.viewUrl === "string" && node.viewUrl !== "" ? node.viewUrl : null,
    modifiedAt: timestamp(node.modifiedAt, "invoice modified time"),
    customer: { id: customerId, name: text(customer.name, "invoice customer name") },
    lines: node.items.map((item) => {
      const line = object(item, "invoice line");
      return {
        description: typeof line.description === "string" ? line.description : null,
        quantity: quantity(line.quantity, "invoice line quantity"),
        totalCents: cents(line.total, "invoice line total"),
      };
    }),
  };
}

/**
 * Every invoice of one Wave customer, newest invoice date first. `modifiedAfter` (an ISO 8601
 * time, sent as given) limits it to invoices changed since then.
 *
 * A list of changes that comes back empty is normal. A full list (no `modifiedAfter`) that
 * comes back empty is checked first against the customer, and is `not_found` if Wave has no
 * such customer.
 */
export async function listInvoices(
  businessId: string,
  customerId: string,
  opts: { modifiedAfter?: string },
  o: WaveOptions = {},
): Promise<WaveInvoice[]> {
  const w = await withToken(o);
  const invoices = await readAllPages(
    "invoices",
    async (page) => {
      const data = await waveQuery<{ business?: unknown }>(
        INVOICES_QUERY,
        {
          businessId,
          customerId,
          page,
          pageSize: INVOICE_PAGE_SIZE,
          modifiedAtAfter: opts.modifiedAfter,
        },
        w,
      );
      return inBusiness(data, "invoices");
    },
    (node) => parseInvoice(node, customerId),
  );
  if (invoices.length === 0 && opts.modifiedAfter === undefined)
    await requireCustomer(businessId, customerId, w);
  return invoices;
}
