"use client";
/** The CRM said no. `fields` says where each box it refused was in what was
 * sent: "currency" from a record's form, "deal.currency" from the email's
 * card. */
export class CrmApiError extends Error {
  constructor(
    message: string,
    readonly fields: string[] = [],
  ) {
    super(message);
  }
}
export async function crmApi<T>(
  path: string,
  body?: unknown,
  method?: string,
  signal?: AbortSignal,
): Promise<T> {
  const response = await fetch(`/api/crm/${path}`, {
    method: method ?? (body === undefined ? "GET" : "POST"),
    headers:
      body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
    cache: "no-store",
    signal,
  });
  let data;
  try {
    data = await response.json();
  } catch (error) {
    if ((error as Error).name === "AbortError") throw error;
    // A page instead of the CRM's answer: a gateway that gave up waiting,
    // say. What it says means nothing here.
    throw new CrmApiError("Motion couldn't reach the CRM. Try again.");
  }
  if (!response.ok)
    throw new CrmApiError(
      data?.error ?? "CRM request failed.",
      Array.isArray(data?.fields) ? data.fields : [],
    );
  return data;
}
export interface CrmEmailRequest {
  requestId: string;
  to?: string;
  subject?: string;
  body?: string;
  threadId?: string;
  messageId?: string;
  draftId?: string;
  /** Show this folder and open nothing in it. A thread, message or draft in the same request wins. */
  folder?: "drafts";
}
export function openCrmEmail(input: Omit<CrmEmailRequest, "requestId">) {
  window.dispatchEvent(
    new CustomEvent("motion:crm-email", {
      detail: { ...input, requestId: crypto.randomUUID() },
    }),
  );
}
// Kept until the CRM takes it: a hidden workspace hears no events, so it
// looks when it next shows.
let todayRequested = false;
/** Asks the CRM to show Today, now or the next time it is on screen. */
export function requestCrmToday() {
  todayRequested = true;
  window.dispatchEvent(new Event("motion:crm-today"));
}
/** Whether Today was asked for since the CRM last looked; looking clears it. */
export function takeCrmTodayRequest() {
  const asked = todayRequested;
  todayRequested = false;
  return asked;
}
export function csvCell(value: unknown) {
  const text = String(value ?? "");
  return (
    '"' +
    (/^[=+@\-\t\r]/.test(text) ? "'" : "") +
    text.replaceAll('"', '""') +
    '"'
  );
}
export function downloadCsv(name: string, rows: Record<string, unknown>[]) {
  const fields = [...new Set(rows.flatMap((r) => Object.keys(r)))];
  const lines = [
    fields,
    ...rows.map((row) =>
      fields.map((key) =>
        typeof row[key] === "object" ? JSON.stringify(row[key]) : row[key],
      ),
    ),
  ]
    .map((row) => row.map(csvCell).join(","))
    .join("\r\n");
  const url = URL.createObjectURL(
    new Blob(["\uFEFF", lines], { type: "text/csv;charset=utf-8" }),
  );
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
