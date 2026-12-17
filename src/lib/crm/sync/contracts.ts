import type { SourceHeaders } from "../filters";
import { needsGoogleReconnect } from "@/lib/google-reauth";
import type { SyncRunReport } from "../sync-health";
export interface SourceMessage {
  id: string;
  threadId: string;
  version: string;
  labels: string[];
  headers: SourceHeaders;
  sentAt: string;
  text: string;
}
export interface SourceEvent {
  id: string;
  version: string;
  title: string;
  startsAt: string;
  endsAt: string;
  status: string;
  organizer: string;
  organizerSelf: boolean;
  selfResponse: string | null;
  attendees: Array<{
    email: string;
    name: string;
    self: boolean;
    resource: boolean;
    response: string;
  }>;
}
export interface HistoryPage {
  items: Array<{ id: string; version: string }>;
  pageToken: string | null;
  cursor: string;
}
/** Starts the version of a history item for mail Gmail moved to Trash or
 * Spam: the history says it stopped counting, so nothing is downloaded. */
export const TRASHED_VERSION = "trashed:";
/** Starts the version of a history item for mail taken back out of Trash or
 * Spam. It is downloaded as any change is; the mark is for Spam's block, which
 * reads it as his answer and leaves that email where he put it (D36). */
export const RESTORED_VERSION = "restored:";
export interface CrmSourceClient {
  profile(): Promise<{ email: string; historyId: string; aliases: string[] }>;
  listMessages(
    after: string,
    before: string,
    pageToken: string | null,
  ): Promise<{ ids: string[]; pageToken: string | null }>;
  history(cursor: string, pageToken: string | null): Promise<HistoryPage>;
  message(id: string): Promise<SourceMessage>;
  thread(id: string): Promise<SourceMessage[]>;
  calendarPage(input: {
    cursor: string | null;
    pageToken: string | null;
    after: string;
    before: string;
  }): Promise<{
    events: SourceEvent[];
    pageToken: string | null;
    cursor: string | null;
  }>;
  event(id: string): Promise<SourceEvent>;
  draftPage(pageToken: string | null): Promise<{
    items: Array<{ id: string; to: string }>;
    pageToken: string | null;
  }>;
  /** Moves one email to Gmail's Spam and out of the Inbox: a blocked
   * sender's new email (D36). The only change the CRM makes to the mailbox. */
  moveToSpam(id: string): Promise<void>;
}
export interface SyncState {
  revision: number;
  gmail_history_id: string | null;
  gmail_history_page_token: string | null;
  gmail_recovery_history_id: string | null;
  backfill_status: string;
  backfill_page_token: string | null;
  backfill_after: string | null;
  backfill_before: string | null;
  calendar_sync_token: string | null;
  calendar_page_token: string | null;
  calendar_full_sync: boolean;
  calendar_sync_generation: string | null;
  calendar_window_after: string | null;
  calendar_window_before: string | null;
  calendar_window_refreshed_at: string | null;
  last_run_report?: SyncRunReport | null;
}
export function sourceErrorCode(error: unknown): number | string {
  const e = error as {
    code?: number | string;
    status?: number;
    response?: { status?: number; data?: { error?: string } };
    message?: string;
  };
  // Any of the ways Google says its sign-in is gone or too narrow, as the
  // Email screen reads them: only reconnecting Google fixes these.
  if (
    e.response?.data?.error === "invalid_grant" ||
    /invalid_grant|unauthorized_client/i.test(e.message ?? "") ||
    needsGoogleReconnect(error)
  )
    return "reconnect_google";
  return e.response?.status ?? e.status ?? e.code ?? "source_error";
}
