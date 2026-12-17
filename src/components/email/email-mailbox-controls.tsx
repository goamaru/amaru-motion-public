"use client";

import type React from "react";
import { CheckSquare, FolderInput, Mail, MailOpen, RefreshCw, Search, Square, Trash2, X } from "lucide-react";
import type { EmailListPaneSuggestion } from "./email-list-pane";

export interface EmailMailboxControlsProps {
  hasMessages: boolean;
  selectionEnabled: boolean;
  selectedIds: string[];
  allVisibleSelected: boolean;
  onToggleSelectAll: () => void;
  onClearSelection: () => void;
  onBulkTrash: () => void;
  onBulkMove: () => void;
  onBulkAction: (action: "read" | "unread") => void;
  bulkActionLoading: boolean;
  searchInput: string;
  onSearchChange: (v: string) => void;
  onSearchKeyDown: (e: React.KeyboardEvent<HTMLInputElement>) => void;
  onSearchSubmit: (e: React.FormEvent) => void;
  onSearchFocus: () => void;
  onSearchBlur: () => void;
  searchActive: boolean;
  searchesAllMail: boolean;
  onClearSearch: () => void;
  searchFocused: boolean;
  searchSuggestions: EmailListPaneSuggestion[];
  highlightedSuggestionIdx: number;
  onSuggestionSelect: (index: number) => void;
  onSuggestionHover: (index: number) => void;
  refreshing: boolean;
  onRefresh: () => void;
  listFilter: "all" | "unread" | "flagged";
  onListFilterChange: (filter: "all" | "unread" | "flagged") => void;
}

export function EmailMailboxControls(props: EmailMailboxControlsProps) {
  return <>
      <form
        onSubmit={props.onSearchSubmit}
        className="email-search"
      >
        <Search />
        <input
          type="text"
          value={props.searchInput}
          onChange={(e) => props.onSearchChange(e.target.value)}
          onFocus={props.onSearchFocus}
          onBlur={props.onSearchBlur}
          onKeyDown={props.onSearchKeyDown}
          aria-label="Search mail"
          placeholder="Search mail"
        />
        {props.searchInput.trim() && <button type="submit" className="email-search-submit" aria-label="Search emails">Search</button>}
        {props.searchActive && (
          <button
            type="button"
            onClick={props.onClearSearch}
            aria-label="Clear search"
            style={{ background: "transparent", border: 0, color: "var(--t4)", cursor: "pointer", display: "flex" }}
          >
            <X size={13} />
          </button>
        )}
        {props.searchFocused && props.searchSuggestions.length > 0 && (
          <div
            className="folder-menu"
            style={{ position: "absolute", top: "calc(100% + 6px)", left: 0, right: 0, width: "auto" }}
          >
            {props.searchSuggestions.map((s, i) => (
              <button
                key={`${s.kind}-${s.label}-${i}`}
                type="button"
                className={`folder-menu-item${i === props.highlightedSuggestionIdx ? " active" : ""}`}
                onMouseDown={(e) => {
                  e.preventDefault();
                  props.onSuggestionSelect(i);
                }}
                onMouseEnter={() => props.onSuggestionHover(i)}
                style={{ background: "transparent", border: 0, width: "100%", textAlign: "left" }}
              >
                <span
                  style={{
                    fontFamily: "var(--font-mono)",
                    fontSize: 9,
                    textTransform: "uppercase",
                    letterSpacing: "0.08em",
                    color: "var(--t4)",
                    background: "var(--fill-2)",
                    borderRadius: 4,
                    padding: "2px 6px",
                    flexShrink: 0,
                  }}
                >
                  {s.kind === "operator" ? "filter" : s.kind}
                </span>
                <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{s.label}</span>
                {i === props.highlightedSuggestionIdx && (
                  <span
                    style={{
                      marginLeft: "auto",
                      fontSize: 9,
                      color: "var(--t4)",
                      border: "0.5px solid var(--line-strong)",
                      borderRadius: 4,
                      padding: "2px 6px",
                      flexShrink: 0,
                    }}
                  >
                    Tab
                  </span>
                )}
              </button>
            ))}
          </div>
        )}
      </form>

      <div className="email-list-filters" role="group" aria-label="Filter conversations">
        {(["all", "unread", "flagged"] as const).map((filter) => (
          <button key={filter} type="button" aria-pressed={props.listFilter === filter}
            onClick={() => props.onListFilterChange(filter)}>
            {filter === "flagged" ? "Starred" : filter === "all" ? "All" : "Unread"}
          </button>
        ))}
      </div>

      {props.selectionEnabled && props.hasMessages && (
        <div className="email-selection-controls">
          <button
            type="button"
            className="act-btn"
            aria-label={props.allVisibleSelected ? "Deselect all visible emails" : "Select all visible emails"}
            title={props.allVisibleSelected ? "Deselect all visible emails" : "Select all visible emails"}
            onClick={props.onToggleSelectAll}
            disabled={props.bulkActionLoading}
          >
            {props.allVisibleSelected ? <CheckSquare size={13} /> : <Square size={13} />}
            {props.selectedIds.length > 0 ? `${props.selectedIds.length} selected` : "Select all"}
          </button>
          {props.selectedIds.length > 0 && (
            <>
              <button
                type="button"
                className="act-btn"
                onClick={props.onBulkTrash}
                disabled={props.bulkActionLoading}
                aria-label={`Move ${props.selectedIds.length} selected email${props.selectedIds.length === 1 ? "" : "s"} to Trash`}
                title="Move selected conversations to Trash"
                style={{ color: "var(--red)" }}
              >
                {props.bulkActionLoading ? (
                  <RefreshCw size={13} className="animate-spin" />
                ) : (
                  <Trash2 size={13} />
                )}
                {props.bulkActionLoading ? "Moving…" : "Trash"}
              </button>
              <button type="button" className="act-btn" onClick={props.onBulkMove} disabled={props.bulkActionLoading} aria-label="Move selected conversations to folder" title="Move selected conversations to folder">
                <FolderInput size={13} /> Move
              </button>
              <button type="button" className="act-btn" onClick={() => props.onBulkAction("read")} disabled={props.bulkActionLoading} aria-label="Mark selected conversations as read" title="Mark selected conversations as read">
                <MailOpen size={13} /> Read
              </button>
              <button type="button" className="act-btn" onClick={() => props.onBulkAction("unread")} disabled={props.bulkActionLoading} aria-label="Mark selected conversations as unread" title="Mark selected conversations as unread">
                <Mail size={13} /> Unread
              </button>
              <button
                type="button"
                className="rt-ico"
                onClick={props.onClearSelection}
                disabled={props.bulkActionLoading}
                aria-label="Clear email selection"
                title="Clear selection"
                style={{ width: 28, height: 28 }}
              >
                <X size={13} />
              </button>
            </>
          )}
        </div>
      )}

      <button type="button" className="rt-ico" aria-label="Refresh mail" title="Refresh mail" onClick={props.onRefresh} disabled={props.refreshing}>
        <RefreshCw size={16} className={props.refreshing ? "animate-spin" : undefined} />
      </button>
  </>;
}
