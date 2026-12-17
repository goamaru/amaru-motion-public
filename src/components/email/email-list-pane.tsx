"use client";

import {CrmAddress} from "@/components/crm/CrmProvider";
import { useRef, useState } from "react";
import { EmailMailboxControls, type EmailMailboxControlsProps } from "./email-mailbox-controls";
import { EmailPhonePull } from "./email-phone-pull";
import { EmailPhoneRow } from "./email-phone-row";
import {
  CheckCircle2,
  CheckSquare,
  Inbox,
  ListPlus,
  RefreshCw,
  Square,
  Star,
  X,
} from "lucide-react";

/** "Also searched mail with Ana Ruiz", "…Ana Ruiz and Ben Cho", "…Ana Ruiz and
 * 2 others". "Searched", since their mail may not be among the results. */
export function alsoSearchedMailWith(people: string[]): string {
  const [first, ...others] = people;
  if (others.length === 0) return `Also searched mail with ${first}`;
  if (others.length === 1) return `Also searched mail with ${first} and ${others[0]}`;
  return `Also searched mail with ${first} and ${others.length} others`;
}

/* ─── Row / sub-shape types ─────────────────────────────
   Kept string-only (no GmailFolder/GmailTab imports) so this
   component stays fully decoupled from email-inbox.tsx's types. */

export interface EmailListPaneRow {
  id: string;
  name: string;
  crmEmail?:string;
  time: string;
  subject: string;
  snippet: string;
  unread: boolean;
  starred?: boolean;
  /** Visually and behaviorally distinguishes editable Gmail drafts from sent mail. */
  draft?: boolean;
  /** Custom Gmail label names already resolved for display (max ~2, per getRowLabelBadges). */
  labelBadges: string[];
  /** Present only when the message is a due snooze; doubles as the "Snoozed" pill + revisit line. */
  snoozeRevisitLabel?: string;
  /** taskCreationState[msg.id]: "pending" | "done" | an error string | undefined. */
  taskState?: string;
}

export interface EmailListPaneSuggestion {
  kind: "folder" | "label" | "operator";
  label: string;
}

export interface EmailListPaneProps extends Omit<EmailMailboxControlsProps, "hasMessages"> {
  controlsExternal?: boolean;
  newMailAvailable?: boolean;
  onShowNewMail?: () => void;
  folderLabel: string;
  unreadCount: number;
  messages: EmailListPaneRow[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  onToggleSelected: (id: string) => void;
  onRowHover: (id: string) => void;
  registerRowRef: (id: string, node: HTMLDivElement | null) => void;
  registerScrollContainer: (node: HTMLDivElement | null) => void;
  /** The pointer came over the rows (true) or left them (false). */
  onPointerPresenceChange?: (inside: boolean) => void;

  onCreateTask: (id: string) => void;

  loading: boolean;
  error: string | null;
  requiresGoogleReconnect: boolean;
  reconnectingGoogle: boolean;
  onReconnectGoogle: () => void;
  emptyStateMessage: string;
  /** People whose mail this search also covered, because their names start
   * with the words searched (see /api/email). */
  searchPeople?: string[];

  hasMore: boolean;
  loadingMore: boolean;
  onLoadMore: () => void;
  registerLoadMoreSentinel: (node: HTMLDivElement | null) => void;

  undoState: { label: string } | null;
  undoLoading: boolean;
  onUndo: () => void;
  onDismissUndo: () => void;

  /** Phone layout: avatar rows that swipe, a star of their own, and Undo as a
   * bar above the bottom navigation. The heading lives in the phone header. */
  phone?: boolean;
  onToggleStar?: (id: string) => void;
  onSwipeTrash?: (id: string) => Promise<boolean>;
  onSwipeMove?: (id: string) => void;
}

export function EmailListPane(props: EmailListPaneProps) {
  const [hoveredRowId, setHoveredRowId] = useState<string | null>(null);
  if (props.phone) return <PhoneListPane {...props} />;

  return (
    <div className="mail-list">
      <div className="email-list-heading">
        <div><h2>{props.searchActive ? "Search results" : props.folderLabel}</h2>
          <span>{props.searchActive ? (props.searchesAllMail ? "Across all mail" : props.folderLabel) : "Conversations"}</span>
          {props.searchActive && props.searchPeople?.length ? (
            <span title={props.searchPeople.join(", ")}>{alsoSearchedMailWith(props.searchPeople)}</span>
          ) : null}
        </div>

      </div>
      {props.newMailAvailable && <button type="button" className="email-new-mail" aria-label="Show new mail" onClick={props.onShowNewMail} disabled={props.refreshing}>
        <span role="status">New mail available</span><span>Show new mail</span>
      </button>}

      {props.undoState && (
        <div
          style={{
            display: "flex",
            flexWrap: "wrap",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 10,
            margin: "0 var(--pad) 10px",
            padding: "8px 12px",
            borderRadius: "var(--rad-sm)",
            border: "0.5px solid var(--wb-accent-20)",
            background: "var(--wb-accent-12)",
            fontSize: 12,
            color: "var(--t2)",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
            <CheckCircle2 size={14} style={{ color: "var(--wb-accent)", flexShrink: 0 }} />
            <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
              {props.undoState.label}
            </span>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 8, flexShrink: 0 }}>
            <button type="button" className="act-btn" onClick={props.onUndo} disabled={props.undoLoading}>
              {props.undoLoading ? "Undoing…" : "Undo"}
            </button>
            <button
              type="button"
              aria-label="Dismiss undo"
              onClick={props.onDismissUndo}
              style={{ background: "transparent", border: 0, color: "var(--t3)", cursor: "pointer", padding: 4, display: "flex" }}
            >
              <X size={14} />
            </button>
          </div>
        </div>
      )}

      {!props.controlsExternal && <EmailMailboxControls {...props} hasMessages={props.messages.length > 0} />}

      <div
        className="mail-items scroll"
        ref={(node) => props.registerScrollContainer(node)}
        onPointerEnter={() => props.onPointerPresenceChange?.(true)}
        onPointerLeave={() => props.onPointerPresenceChange?.(false)}
        data-email-scroll-root="true"
      >
        {props.loading ? (
          <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
            {Array.from({ length: 5 }).map((_, i) => (
              <div key={i} style={{ display: "flex", alignItems: "flex-start", gap: 10, padding: "11px 12px" }}>
                <span
                  className="animate-pulse"
                  style={{ marginTop: 6, width: 7, height: 7, borderRadius: "50%", background: "var(--fill-3)", flexShrink: 0 }}
                />
                <div style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", gap: 6 }}>
                  <div style={{ display: "flex", justifyContent: "space-between" }}>
                    <span className="animate-pulse" style={{ height: 12, width: 110, borderRadius: 4, background: "var(--fill-3)" }} />
                    <span className="animate-pulse" style={{ height: 10, width: 46, borderRadius: 4, background: "var(--fill-3)" }} />
                  </div>
                  <span className="animate-pulse" style={{ height: 10, width: 180, borderRadius: 4, background: "var(--fill-2)" }} />
                  <span className="animate-pulse" style={{ height: 9, width: 220, borderRadius: 4, background: "var(--fill-2)" }} />
                </div>
              </div>
            ))}
          </div>
        ) : props.error && (props.messages.length === 0 || props.requiresGoogleReconnect) ? (
          <div style={{ padding: "18px var(--pad)" }}>
            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: 8,
                borderRadius: "var(--rad-sm)",
                border: "0.5px solid var(--red)",
                background: "color-mix(in srgb, var(--red) 10%, transparent)",
                padding: "10px 14px",
                fontSize: 13,
                color: "var(--red)",
              }}
            >
              {props.error}
            </div>
            {props.requiresGoogleReconnect ? (
              <div style={{ marginTop: 10, display: "flex", flexWrap: "wrap", alignItems: "center", gap: 10 }}>
                <p style={{ margin: 0, fontSize: 11, color: "var(--t4)" }}>
                  Your current Google grant is missing Gmail write access.
                </p>
                <button
                  type="button"
                  className="act-btn ai"
                  onClick={props.onReconnectGoogle}
                  disabled={props.reconnectingGoogle}
                >
                  {props.reconnectingGoogle ? "Reconnecting…" : "Reconnect Google"}
                </button>
              </div>
            ) : null}
          </div>
        ) : props.messages.length === 0 ? (
          <div
            style={{
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              justifyContent: "center",
              padding: "40px 0",
              textAlign: "center",
            }}
          >
            <Inbox style={{ marginBottom: 8, width: 28, height: 28, color: "var(--t4)" }} />
            <p style={{ margin: 0, fontSize: 13, color: "var(--t3)" }}>{props.emptyStateMessage}</p>
            {props.listFilter !== "all" && <button type="button" className="email-empty-action" onClick={() => props.onListFilterChange("all")}>Show all conversations</button>}
            {props.searchActive && <button type="button" className="email-empty-action" onClick={props.onClearSearch}>Clear search</button>}
          </div>
        ) : (
          <>
            {props.messages.map((m) => {
              const isOpen = props.selectedId === m.id;
              const isBulkSelected = props.selectedIds.includes(m.id);
              const isPending = m.taskState === "pending";
              const isDone = m.taskState === "done";
              const isTaskError = m.taskState !== undefined && !isPending && !isDone;
              const isRowActive = isPending || isDone || isTaskError || hoveredRowId === m.id;

              return (
                <div
                  key={m.id}
                  ref={(node) => props.registerRowRef(m.id, node)}
                  role="button"
                  tabIndex={0}
                  className={`mail-item${isOpen ? " sel" : ""}${m.unread ? " unread" : ""}`}
                  aria-label={`${isBulkSelected ? "Selected. " : ""}${m.subject}`}
                  aria-current={isOpen ? "true" : undefined}
                  onClick={() => props.onSelect(m.id)}
                  onMouseEnter={() => {
                    props.onRowHover(m.id);
                    setHoveredRowId(m.id);
                  }}
                  onMouseLeave={() => setHoveredRowId((current) => (current === m.id ? null : current))}
                  onFocus={() => {
                    props.onRowHover(m.id);
                    setHoveredRowId(m.id);
                  }}
                  onTouchStart={() => props.onRowHover(m.id)}
                  onKeyDown={(e) => {
                    if (e.target !== e.currentTarget) return;
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      props.onSelect(m.id);
                    }
                  }}
                >
                  {props.selectionEnabled && (
                    <button
                      type="button"
                      aria-label={`${isBulkSelected ? "Deselect" : "Select"} email: ${m.subject}`}
                      aria-pressed={isBulkSelected}
                      title={`${isBulkSelected ? "Deselect" : "Select"} this email`}
                      onClick={(event) => {
                        event.stopPropagation();
                        props.onToggleSelected(m.id);
                      }}
                      disabled={props.bulkActionLoading}
                      style={{
                        display: "inline-flex",
                        alignItems: "center",
                        justifyContent: "center",
                        width: 22,
                        height: 22,
                        marginTop: -1,
                        flexShrink: 0,
                        border: 0,
                        borderRadius: "var(--rad-sm)",
                        background: isBulkSelected ? "var(--wb-accent-12)" : "transparent",
                        color: isBulkSelected ? "var(--wb-accent)" : "var(--t4)",
                        cursor: props.bulkActionLoading ? "default" : "pointer",
                      }}
                    >
                      {isBulkSelected ? <CheckSquare size={14} /> : <Square size={14} />}
                    </button>
                  )}
                  <span className={`mail-dot${m.unread ? "" : " read"}`} />
                  <div className="mail-main">
                    <div className="mail-row1">
                      <span className="mail-sender">
                        {m.draft && (
                          <span
                            style={{
                              marginRight: 7,
                              fontFamily: "var(--font-mono)",
                              fontSize: 9,
                              fontWeight: 700,
                              letterSpacing: "0.08em",
                              textTransform: "uppercase",
                              color: "var(--wb-accent)",
                            }}
                          >
                            Draft
                          </span>
                        )}
                        {m.crmEmail?<CrmAddress email={m.crmEmail} name={m.name}/>:m.name}
                      </span>
                      <div style={{ display: "flex", alignItems: "center", gap: 6, flexShrink: 0, alignSelf: "center" }}>
                        {m.snoozeRevisitLabel && (
                          <span
                            style={{
                              fontFamily: "var(--font-mono)",
                              fontSize: 9,
                              textTransform: "uppercase",
                              letterSpacing: "0.08em",
                              color: "var(--wb-accent)",
                              background: "var(--wb-accent-12)",
                              border: "0.5px solid var(--wb-accent-20)",
                              borderRadius: "var(--rad-pill)",
                              padding: "2px 7px",
                              whiteSpace: "nowrap",
                            }}
                          >
                            Snoozed
                          </span>
                        )}
                        {!m.draft && <button
                          type="button"
                          aria-label={isDone ? "Task created" : isPending ? "Creating task" : "Create task from email"}
                          title={isTaskError ? m.taskState : isDone ? "Task created" : "Create task from this email"}
                          onClick={(event) => {
                            event.stopPropagation();
                            props.onCreateTask(m.id);
                          }}
                          disabled={isPending}
                          style={{
                            display: "inline-flex",
                            border: 0,
                            borderRadius: "var(--rad-sm)",
                            padding: 4,
                            cursor: isPending ? "default" : "pointer",
                            transition: "opacity .15s",
                            opacity: isRowActive ? 1 : 0,
                            background: isDone
                              ? "color-mix(in srgb, var(--green) 15%, transparent)"
                              : isTaskError
                                ? "color-mix(in srgb, var(--red) 15%, transparent)"
                                : "transparent",
                            color: isDone ? "var(--green)" : isTaskError ? "var(--red)" : "var(--t3)",
                          }}
                        >
                          {isDone ? (
                            <CheckSquare size={13} />
                          ) : (
                            <ListPlus size={13} className={isPending ? "animate-pulse" : undefined} />
                          )}
                        </button>}
                        <span className="mail-time">{m.time}</span>
                      </div>
                    </div>
                    <div className="mail-subj">{m.subject}</div>
                    {m.labelBadges.length > 0 && (
                      <div style={{ display: "flex", flexWrap: "wrap", gap: 4, marginTop: 2 }}>
                        {m.labelBadges.map((badge) => (
                          <span
                            key={badge}
                            title={badge}
                            style={{
                              maxWidth: 140,
                              overflow: "hidden",
                              textOverflow: "ellipsis",
                              whiteSpace: "nowrap",
                              borderRadius: "var(--rad-pill)",
                              border: "0.5px solid var(--line-strong)",
                              background: "var(--fill-2)",
                              padding: "1px 7px",
                              fontFamily: "var(--font-mono)",
                              fontSize: 9,
                              letterSpacing: "0.06em",
                              textTransform: "uppercase",
                              color: "var(--t3)",
                            }}
                          >
                            {badge}
                          </span>
                        ))}
                      </div>
                    )}
                    {m.snoozeRevisitLabel && (
                      <div
                        style={{
                          marginTop: 2,
                          fontFamily: "var(--font-mono)",
                          fontSize: 10,
                          letterSpacing: "0.06em",
                          textTransform: "uppercase",
                          color: "var(--wb-accent)",
                        }}
                      >
                        Revisit {m.snoozeRevisitLabel}
                      </div>
                    )}
                    <div className="mail-snip">{m.snippet}</div>
                  </div>
                  {m.starred && (
                    <span className="mail-star">
                      <Star size={12} />
                    </span>
                  )}
                </div>
              );
            })}
            {props.hasMore && (
              <div ref={(node) => props.registerLoadMoreSentinel(node)} aria-hidden style={{ height: 1, width: "100%" }} />
            )}
            {props.hasMore && (
              <div style={{ display: "flex", justifyContent: "center", borderTop: "0.5px solid var(--line)", padding: "12px 0" }}>
                <button type="button" className="act-btn" onClick={props.onLoadMore} disabled={props.loadingMore}>
                  {props.loadingMore ? (
                    <>
                      <RefreshCw size={12} className="animate-spin" /> Loading…
                    </>
                  ) : (
                    "Load older emails"
                  )}
                </button>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}

/** The same list on a phone: the states and paging above, drawn as rows that
 * fill the screen, and pulled down from the top to ask Gmail again. */
function PhoneListPane(props: EmailListPaneProps) {
  const selecting = props.selectedIds.length > 0;
  const itemsRef = useRef<HTMLDivElement | null>(null);
  return (
    <div className="mail-list email-phone-list">
      {props.newMailAvailable && <button type="button" className="email-new-mail" aria-label="Show new mail" onClick={props.onShowNewMail} disabled={props.refreshing}>
        <span role="status">New mail available</span><span>Show new mail</span>
      </button>}

      <EmailPhonePull
        list={itemsRef}
        refreshing={props.refreshing}
        disabled={props.loading || props.bulkActionLoading}
        onRefresh={props.onRefresh}
      />
      <div
        className="mail-items email-phone-items"
        ref={(node) => {
          itemsRef.current = node;
          props.registerScrollContainer(node);
        }}
        data-email-scroll-root="true"
      >
        {props.loading ? (
          <div className="email-phone-skeleton" aria-busy="true" aria-label="Loading email">
            {Array.from({ length: 6 }).map((_, i) => (
              <div key={i} className="email-phone-skeleton-row">
                <span className="animate-pulse" />
                <div><span className="animate-pulse" /><span className="animate-pulse" /><span className="animate-pulse" /></div>
              </div>
            ))}
          </div>
        ) : props.error && (props.messages.length === 0 || props.requiresGoogleReconnect) ? (
          <div className="email-phone-problem" role="alert">
            <p>{props.error}</p>
            {props.requiresGoogleReconnect ? (
              <>
                <p className="email-phone-problem-note">Your current Google grant is missing Gmail write access.</p>
                <button type="button" className="email-phone-primary" onClick={props.onReconnectGoogle} disabled={props.reconnectingGoogle}>
                  {props.reconnectingGoogle ? "Reconnecting…" : "Reconnect Google"}
                </button>
              </>
            ) : null}
          </div>
        ) : props.messages.length === 0 ? (
          <div className="email-phone-empty">
            <Inbox aria-hidden />
            <p>{props.emptyStateMessage}</p>
            {props.listFilter !== "all" && <button type="button" className="email-empty-action" onClick={() => props.onListFilterChange("all")}>Show all conversations</button>}
            {props.searchActive && <button type="button" className="email-empty-action" onClick={props.onClearSearch}>Clear search</button>}
          </div>
        ) : (
          <>
            <div className="email-phone-rows">
              {props.messages.map((row) => (
                <EmailPhoneRow
                  key={row.id}
                  row={row}
                  selected={props.selectedIds.includes(row.id)}
                  selecting={selecting}
                  selectable={props.selectionEnabled}
                  busy={props.bulkActionLoading}
                  onOpen={props.onSelect}
                  onToggleSelected={props.onToggleSelected}
                  onToggleStar={props.onToggleStar}
                  onSwipeTrash={props.onSwipeTrash}
                  onSwipeMove={props.onSwipeMove}
                  onWarm={props.onRowHover}
                  registerRowRef={props.registerRowRef}
                />
              ))}
            </div>
            {props.hasMore && (
              <div ref={(node) => props.registerLoadMoreSentinel(node)} aria-hidden style={{ height: 1, width: "100%" }} />
            )}
            {props.hasMore && (
              <div className="email-phone-more">
                <button type="button" className="act-btn" onClick={props.onLoadMore} disabled={props.loadingMore}>
                  {props.loadingMore ? <><RefreshCw size={12} className="animate-spin" /> Loading…</> : "Load older emails"}
                </button>
              </div>
            )}
          </>
        )}
      </div>

      {props.undoState && (
        <div className="email-phone-toast" role="status">
          <span>{props.undoState.label}</span>
          <button type="button" onClick={props.onUndo} disabled={props.undoLoading}>
            {props.undoLoading ? "Undoing…" : "Undo"}
          </button>
          <button type="button" className="email-phone-toast-close" aria-label="Dismiss undo" onClick={props.onDismissUndo}>
            <X aria-hidden />
          </button>
        </div>
      )}
    </div>
  );
}
