"use client";

import { FolderInput, Mail, MailOpen, Menu, Search, Sparkle, Trash2, X } from "lucide-react";
import { getInitials } from "@/lib/email-inbox-helpers";
import type { EmailMailboxControlsProps } from "./email-mailbox-controls";

export interface EmailPhoneHeaderProps {
  controls: EmailMailboxControlsProps;
  /** Some ticked conversation is unread, so the bulk action marks them read. */
  selectionHasUnread: boolean;
  foldersOpen: boolean;
  onOpenFolders: () => void;
  onAskKitt: () => void;
  account: { name: string; image?: string | null };
  onOpenAccount: () => void;
}

/** The phone inbox's one header: folders, search with KITT beside it, and the
 * account. While conversations are ticked it becomes their action bar. */
export function EmailPhoneHeader({ controls, selectionHasUnread, foldersOpen, onOpenFolders, onAskKitt, account, onOpenAccount }: EmailPhoneHeaderProps) {
  const ticked = controls.selectedIds.length;
  if (ticked > 0) {
    const busy = controls.bulkActionLoading;
    return (
      <header className="email-phone-head is-selecting" aria-label="Selected conversations">
        <button type="button" className="email-phone-icon" aria-label="Cancel selection" onClick={controls.onClearSelection} disabled={busy}>
          <X aria-hidden />
        </button>
        <strong role="status">{busy ? "Working…" : `${ticked} selected`}</strong>
        <button type="button" className="email-phone-icon" aria-label="Move selected conversations to folder" onClick={controls.onBulkMove} disabled={busy}>
          <FolderInput aria-hidden />
        </button>
        <button type="button" className="email-phone-icon" aria-label={`Move ${ticked} selected to Trash`} onClick={controls.onBulkTrash} disabled={busy}>
          <Trash2 aria-hidden />
        </button>
        <button type="button" className="email-phone-icon"
          aria-label={selectionHasUnread ? "Mark selected as read" : "Mark selected as unread"}
          onClick={() => controls.onBulkAction(selectionHasUnread ? "read" : "unread")} disabled={busy}>
          {selectionHasUnread ? <MailOpen aria-hidden /> : <Mail aria-hidden />}
        </button>
      </header>
    );
  }

  const typed = controls.searchInput.trim().length > 0;
  return (
    <header className="email-phone-head">
      <button type="button" className="email-phone-icon" aria-label="Open mail folders" aria-expanded={foldersOpen} onClick={onOpenFolders}>
        <Menu aria-hidden />
      </button>
      <form role="search" className="email-phone-search" onSubmit={controls.onSearchSubmit}>
        <Search aria-hidden />
        <input
          type="text"
          enterKeyHint="search"
          autoComplete="off"
          value={controls.searchInput}
          onChange={(event) => controls.onSearchChange(event.target.value)}
          onFocus={controls.onSearchFocus}
          onBlur={controls.onSearchBlur}
          onKeyDown={controls.onSearchKeyDown}
          aria-label="Search email"
          placeholder="Search email"
        />
        {typed || controls.searchActive ? (
          <button type="button" className="email-phone-search-action" aria-label="Clear search"
            onClick={() => (controls.searchActive ? controls.onClearSearch() : controls.onSearchChange(""))}>
            <X aria-hidden />
          </button>
        ) : (
          <button type="button" className="email-phone-search-action is-kitt" aria-label="Ask KITT about your email" onClick={onAskKitt}>
            <Sparkle aria-hidden />
          </button>
        )}
        {controls.searchFocused && controls.searchSuggestions.length > 0 && (
          <div className="folder-menu email-phone-suggestions" role="listbox" aria-label="Search suggestions">
            {controls.searchSuggestions.map((suggestion, index) => (
              <button
                key={`${suggestion.kind}-${suggestion.label}-${index}`}
                type="button"
                role="option"
                aria-selected={index === controls.highlightedSuggestionIdx}
                className={`folder-menu-item${index === controls.highlightedSuggestionIdx ? " active" : ""}`}
                onMouseDown={(event) => {
                  event.preventDefault();
                  controls.onSuggestionSelect(index);
                }}
              >
                <span className="email-phone-suggestion-kind">{suggestion.kind === "operator" ? "filter" : suggestion.kind}</span>
                <span>{suggestion.label}</span>
              </button>
            ))}
          </div>
        )}
      </form>
      <button type="button" className="email-phone-account" aria-label={`${account.name || "Account"}: settings`} onClick={onOpenAccount}>
        {account.image ? (
          // Account images come from the signed-in user's provider.
          // eslint-disable-next-line @next/next/no-img-element
          <img src={account.image} alt="" />
        ) : (
          <span aria-hidden>{getInitials(account.name) || "A"}</span>
        )}
      </button>
    </header>
  );
}
