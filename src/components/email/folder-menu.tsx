"use client";

import { useEffect, useRef, type KeyboardEvent, type ReactNode } from "react";
import { Inbox, Star, Send, FileText, Flag, Mail, Trash2, Signature, RefreshCw } from "lucide-react";

export const SYSTEM_FOLDERS = [
  { id: "inbox", label: "Inbox", Icon: Inbox },
  { id: "starred", label: "Starred", Icon: Star },
  { id: "sent", label: "Sent", Icon: Send },
  { id: "drafts", label: "Drafts", Icon: FileText },
  { id: "important", label: "Important", Icon: Flag },
  { id: "all", label: "All mail", Icon: Mail },
  { id: "trash", label: "Trash", Icon: Trash2 },
] as const;

export const CATEGORIES = [
  { id: "all", label: "All" },
  { id: "primary", label: "Primary" },
  { id: "social", label: "Social" },
  { id: "promotions", label: "Promotions" },
  { id: "updates", label: "Updates" },
] as const;

// "Show" subsection: filters the current folder's message list (All/Unread/Flagged).
// Filtering itself stays owned by the parent (email-inbox.tsx's filteredMessages) —
// this menu only surfaces the control.
const LIST_FILTERS = [
  { id: "all", label: "All" },
  { id: "unread", label: "Unread" },
  { id: "flagged", label: "Flagged" },
] as const;

export interface FolderMenuProps {
  open: boolean;
  activeFolder: string;
  activeLabelId: string | null;
  activeCategory: string;
  counts: { inbox?: number; drafts?: number };
  labels: Array<{ id: string; name: string; color: string }>;
  onSelectFolder: (folder: string) => void;
  onSelectLabel: (labelId: string) => void;
  onSelectCategory: (category: string) => void;
  onClose: () => void;

  /** "Show" subsection (All/Unread/Flagged). Omit both to hide the subsection entirely. */
  activeListFilter?: "all" | "unread" | "flagged";
  onSelectListFilter?: (filter: "all" | "unread" | "flagged") => void;

  /** Footer action. Omit to hide the "Edit signature" item entirely. */
  onEditSignature?: () => void;

  /** Footer action. The source's list header carries only compose on the right,
   * so refresh lives here rather than as a fourth header control. */
  onRefresh?: () => void;
  refreshing?: boolean;
}

// Enter/Space activate a menu item, mirroring native <button> keyboard behavior.
function activateOnKey(handler: () => void) {
  return (event: KeyboardEvent) => {
    if (event.key === "Enter") {
      handler();
    } else if (event.key === " ") {
      event.preventDefault(); // avoid scrolling the page on Space
      handler();
    }
  };
}

function MenuItem({
  active,
  onSelect,
  children,
}: {
  active: boolean;
  onSelect: () => void;
  children: ReactNode;
}) {
  return (
    <div
      role="menuitemradio"
      aria-checked={active}
      tabIndex={0}
      className={`folder-menu-item${active ? " active" : ""}`}
      onClick={onSelect}
      onKeyDown={activateOnKey(onSelect)}
    >
      {children}
    </div>
  );
}

// Plain action (no persistent checked state), e.g. "Edit signature". Same look as
// MenuItem, but role="menuitem" instead of "menuitemradio" since nothing toggles.
function ActionItem({ onSelect, children }: { onSelect: () => void; children: ReactNode }) {
  return (
    <div
      role="menuitem"
      tabIndex={0}
      className="folder-menu-item"
      onClick={onSelect}
      onKeyDown={activateOnKey(onSelect)}
    >
      {children}
    </div>
  );
}

export function FolderMenu(props: FolderMenuProps) {
  const { open, activeFolder, activeLabelId, activeCategory, counts, labels } = props;
  const menuRef = useRef<HTMLDivElement>(null);

  // Move focus into the menu when it opens, so keyboard users land on a menu item.
  useEffect(() => {
    if (!open) return;
    const container = menuRef.current;
    if (!container) return;
    const firstItem = container.querySelector<HTMLElement>('[tabindex="0"]');
    (firstItem ?? container).focus();
  }, [open]);

  if (!open) return null;

  return (
    <>
      {/* click-catcher to close on outside click */}
      <div
        style={{ position: "fixed", inset: 0, zIndex: 59 }}
        onClick={props.onClose}
        aria-hidden
      />
      <div
        className="folder-menu"
        role="menu"
        ref={menuRef}
        tabIndex={-1}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            props.onClose();
          }
        }}
      >
        {SYSTEM_FOLDERS.map(({ id, label, Icon }) => (
          <MenuItem
            key={id}
            active={activeFolder === id && !activeLabelId}
            onSelect={() => { props.onSelectFolder(id); props.onClose(); }}
          >
            <Icon />
            <span>{label}</span>
            {id === "inbox" && counts.inbox ? <span className="ct">{counts.inbox}</span> : null}
            {id === "drafts" && counts.drafts ? <span className="ct">{counts.drafts}</span> : null}
          </MenuItem>
        ))}

        {props.onSelectListFilter && (
          <>
            <div className="folder-menu-label">Show</div>
            {LIST_FILTERS.map((f) => (
              <MenuItem
                key={f.id}
                active={props.activeListFilter === f.id}
                onSelect={() => { props.onSelectListFilter?.(f.id); props.onClose(); }}
              >
                <span>{f.label}</span>
              </MenuItem>
            ))}
          </>
        )}

        <div className="folder-menu-label">Categories</div>
        {CATEGORIES.map((c) => (
          <MenuItem
            key={c.id}
            active={activeFolder === "inbox" && !activeLabelId && activeCategory === c.id}
            onSelect={() => { props.onSelectCategory(c.id); props.onClose(); }}
          >
            <span>{c.label}</span>
          </MenuItem>
        ))}

        {labels.length > 0 && <div className="folder-menu-label">Labels</div>}
        {labels.map((l) => (
          <MenuItem
            key={l.id}
            active={activeLabelId === l.id}
            onSelect={() => { props.onSelectLabel(l.id); props.onClose(); }}
          >
            <span className="dot" style={{ background: l.color }} />
            <span>{l.name}</span>
          </MenuItem>
        ))}

        {(props.onRefresh || props.onEditSignature) && (
          <div style={{ borderTop: "0.5px solid var(--line)", margin: "6px 2px 2px" }} />
        )}

        {props.onRefresh && (
          <ActionItem
            onSelect={() => {
              if (props.refreshing) return;
              props.onRefresh?.();
              props.onClose();
            }}
          >
            <RefreshCw className={props.refreshing ? "animate-spin" : undefined} />
            <span>{props.refreshing ? "Refreshing…" : "Refresh"}</span>
          </ActionItem>
        )}

        {props.onEditSignature && (
          <ActionItem onSelect={() => { props.onEditSignature?.(); props.onClose(); }}>
            <Signature />
            <span>Edit signature</span>
          </ActionItem>
        )}
      </div>
    </>
  );
}
