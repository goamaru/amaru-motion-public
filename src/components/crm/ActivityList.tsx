"use client";
import { useState } from "react";
import type { RecordKind } from "@/lib/crm/store/records";
import type { Page } from "@/lib/crm/types";
import type { TimelineItem } from "@/lib/crm/store/activity";
import {
  useCrm,
  useCrmResource,
  ResourceError,
  RecordLink,
} from "./CrmProvider";
import { crmApi, openCrmEmail } from "./api";
import { buttonClass, inputClass } from "./ui/Field";
import { dateLabel } from "./ui/Badges";
export function ActivityList({ kind, id }: { kind?: RecordKind; id?: string }) {
  const [period, setPeriod] = useState<"history" | "upcoming">("history"),
    [channel, setChannel] = useState(""),
    [cursor, setCursor] = useState<string | null>(null),
    [busy, setBusy] = useState(false),
    [actionError, setActionError] = useState("");
  const crm = useCrm();
  const upcoming = period === "upcoming";
  const title = upcoming ? "Upcoming meetings" : "Recent activity";
  const params = new URLSearchParams();
  params.set("period", period);
  if (kind && id) {
    params.set("kind", kind);
    params.set("id", id);
  }
  if (channel && !upcoming) params.set("channel", channel);
  if (cursor) params.set("cursor", cursor);
  const { data, error, loading } = useCrmResource<Page<TimelineItem>>(
    `activity?${params}`,
  );
  /** Remind me again: the way back for a conversation closed for good (No
   * action needed, or deleted while their word was last) once the notice's
   * Undo is gone. The usual rules then decide whether a card comes back. */
  async function remindAgain(conversationId: string) {
    setBusy(true);
    setActionError("");
    try {
      const { undo_id } = await crmApi<{ undo_id?: string }>("followups", {
        kind: "conversation",
        id: conversationId,
        action: "reopen",
      });
      crm.invalidate();
      crm.notify(
        "Reminders are back on for this email.",
        undo_id
          ? {
              label: "Undo",
              run: async () => {
                await crmApi(`followups/${undo_id}/undo`, {});
                crm.invalidate();
              },
            }
          : undefined,
      );
    } catch (e) {
      setActionError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="crm-timeline">
      <div
        className="crm-timeline-period"
        role="group"
        aria-label="Activity time period"
      >
        {(["history", "upcoming"] as const).map((value) => (
          <button
            key={value}
            type="button"
            aria-pressed={period === value}
            onClick={() => {
              setPeriod(value);
              setCursor(null);
            }}
          >
            {value === "history" ? "Recent activity" : "Upcoming meetings"}
          </button>
        ))}
      </div>
      <div className="crm-section-heading">
        <h2>
          {title} {data && <small>({data.total})</small>}
        </h2>
        {!upcoming && (
          <select
            aria-label="Filter activity channel"
            className={inputClass}
            value={channel}
            onChange={(e) => {
              setChannel(e.target.value);
              setCursor(null);
            }}
          >
            <option value="">All channels</option>
            {[
              "email",
              "linkedin",
              "text",
              "meeting",
              "note",
              "call",
              "fireflies",
              "stage",
            ].map((k) => (
              <option key={k}>{k}</option>
            ))}
          </select>
        )}
      </div>
      <p className="crm-timeline-description">
        {upcoming
          ? "Scheduled meetings, soonest first."
          : "Conversations, past meetings, and notes, newest first."}
      </p>
      <ResourceError message={error} />
      <ResourceError message={actionError} />
      {loading && !data && <p>Loading activity…</p>}
      {data?.items.length === 0 && (
        <p className="crm-empty">
          {upcoming
            ? "No upcoming meetings."
            : channel
              ? "No past activity in this channel yet."
              : "No past activity here yet."}
        </p>
      )}
      <ol>
        {data?.items.map((item) => (
          <li key={item.id}>
            <span className={`crm-channel crm-channel-${item.kind}`}>
              {item.kind}
            </span>
            <div>
              <div className="crm-timeline-title">
                <strong>
                  {item.kind === "stage" && item.deal_id ? (
                    <RecordLink kind="deals" id={item.deal_id}>
                      {item.title}
                    </RecordLink>
                  ) : (
                    item.title
                  )}
                </strong>
                <time dateTime={item.at}>
                  {dateLabel(item.at)}
                  {item.kind === "meeting" &&
                    ` · ${new Date(item.at).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZoneName: "short" })}`}
                </time>
              </div>
              <p className="crm-timeline-people">
                {item.people.map((p, i) => (
                  <span key={p.id}>
                    {i > 0 ? " · " : ""}
                    <RecordLink kind="people" id={p.id}>
                      {p.name}
                    </RecordLink>
                  </span>
                ))}
              </p>
              {item.body && <p className="crm-source-text">{item.body}</p>}
              {item.kind === "email" && item.external_id && (
                <button
                  className={buttonClass("link")}
                  onClick={() => openCrmEmail({ messageId: item.external_id! })}
                >
                  Open email & reply
                </button>
              )}
              {item.kind === "email" &&
                item.no_reminders &&
                item.conversation_id && (
                  <>
                    {" "}
                    <span className="crm-chip">No reminders</span>{" "}
                    <button
                      className={buttonClass("link")}
                      disabled={busy}
                      onClick={() => void remindAgain(item.conversation_id!)}
                    >
                      Remind me again
                    </button>
                  </>
                )}
              {item.kind === "linkedin" && (
                <a
                  className={buttonClass("link")}
                  href="https://www.linkedin.com/messaging/"
                  target="_blank"
                  rel="noreferrer"
                >
                  Open LinkedIn
                </a>
              )}
            </div>
          </li>
        ))}
      </ol>
      <div className="crm-pagination">
        {cursor && (
          <button className={buttonClass()} onClick={() => setCursor(null)}>
            {upcoming ? "Next meetings" : "Newest activity"}
          </button>
        )}
        {data?.nextCursor && (
          <button
            className={buttonClass()}
            onClick={() => setCursor(data.nextCursor)}
          >
            {upcoming ? "Later meetings" : "Older activity"}
          </button>
        )}
      </div>
    </section>
  );
}
