"use client";

import { useId } from "react";
import { CalendarDays, FolderKanban, Moon, RefreshCw, Settings, Signature, Sun, Timer, UserPlus, X } from "lucide-react";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { useTheme } from "@/components/theme-provider";
import type { WorkbenchTab } from "@/components/workbench/top-bar";
import { CATEGORIES, SYSTEM_FOLDERS } from "./folder-menu";
import { useNavigationHistory } from "@/lib/use-navigation-history";

const drawerHistoryMode = (next: boolean, previous: boolean) => previous && !next ? "replace" : "push";

/* The rest of Motion, for the screens the bottom bar leaves out. */
const WORKSPACES = [
  { id: "command", label: "Calendar", Icon: CalendarDays },
  { id: "holds", label: "Holds", Icon: Timer },
  { id: "projects", label: "Projects", Icon: FolderKanban },
  { id: "onboarding", label: "Onboarding", Icon: UserPlus },
  { id: "settings", label: "Settings", Icon: Settings },
] as const;

export interface EmailPhoneDrawerProps {
  open: boolean;
  onClose: () => void;
  activeFolder: string;
  activeLabelId: string | null;
  activeCategory: string;
  inboxUnread?: number;
  labels: Array<{ id: string; name: string; color: string }>;
  onSelectFolder: (folder: string) => void;
  onSelectLabel: (labelId: string) => void;
  onSelectCategory: (category: string) => void;
  onNavigate?: (tab: WorkbenchTab) => void;
  onRefresh: () => void;
  refreshing: boolean;
  onEditSignature: () => void;
}

/** The phone's folder drawer: Gmail's folders, the inbox categories, the
 * account's real labels, and the rest of Motion. */
export function EmailPhoneDrawer(props: EmailPhoneDrawerProps) {
  const { theme, toggle } = useTheme();
  const historyId = useId();
  const navigation = useNavigationHistory(`email-drawer:${historyId}`, props.open, (next) => {
    if (next) return false;
    props.onClose();
  }, { initialValue: false, priority: 20, mode: drawerHistoryMode });
  const close = () => {
    // Selecting a workspace can hide Email's Activity in the same commit, so
    // record this dismissal before its effects are paused.
    navigation.record(false, "replace");
    props.onClose();
  };
  const pick = (action: () => void) => () => {
    close();
    action();
  };
  return (
    <Sheet open={props.open} onOpenChange={(open) => { if (!open) close(); }}>
      <SheetContent side="left" showCloseButton={false} className="email-phone-drawer">
        <div className="email-phone-drawer-brand">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/amaru-logo.svg" alt="Amaru" width={29} height={31} />
          <SheetTitle className="email-phone-drawer-title">Motion</SheetTitle>
          <button type="button" className="email-phone-icon" aria-label="Close folders" onClick={close}>
            <X aria-hidden />
          </button>
        </div>

        <nav aria-label="Mail folders">
          {SYSTEM_FOLDERS.map(({ id, label, Icon }) => {
            const current = props.activeFolder === id && !props.activeLabelId && (id !== "inbox" || props.activeCategory === "all");
            return (
              <button key={id} type="button" className="email-phone-drawer-item" aria-current={current ? "page" : undefined}
                onClick={pick(() => (id === "inbox" ? props.onSelectCategory("all") : props.onSelectFolder(id)))}>
                <Icon aria-hidden />
                <span>{label}</span>
                {id === "inbox" && props.inboxUnread ? <span className="email-phone-drawer-count">{props.inboxUnread}</span> : null}
              </button>
            );
          })}

          <p className="email-phone-drawer-label">Inbox categories</p>
          {CATEGORIES.filter((category) => category.id !== "all").map((category) => (
            <button key={category.id} type="button" className="email-phone-drawer-item is-plain"
              aria-current={props.activeFolder === "inbox" && !props.activeLabelId && props.activeCategory === category.id ? "page" : undefined}
              onClick={pick(() => props.onSelectCategory(category.id))}>
              <span>{category.label}</span>
            </button>
          ))}

          {props.labels.length > 0 && <p className="email-phone-drawer-label">Labels</p>}
          {props.labels.map((label) => (
            <button key={label.id} type="button" className="email-phone-drawer-item"
              aria-current={props.activeLabelId === label.id ? "page" : undefined}
              onClick={pick(() => props.onSelectLabel(label.id))}>
              <span className="email-phone-drawer-dot" style={{ background: label.color }} aria-hidden />
              <span>{label.name}</span>
            </button>
          ))}
        </nav>

        {props.onNavigate && (
          <nav aria-label="Motion workspaces">
            <p className="email-phone-drawer-label">Motion</p>
            {WORKSPACES.map(({ id, label, Icon }) => (
              <button key={id} type="button" className="email-phone-drawer-item" onClick={pick(() => props.onNavigate?.(id))}>
                <Icon aria-hidden />
                <span>{label}</span>
              </button>
            ))}
          </nav>
        )}

        <div className="email-phone-drawer-foot">
          <button type="button" className="email-phone-drawer-item" onClick={pick(props.onRefresh)} disabled={props.refreshing}>
            <RefreshCw aria-hidden className={props.refreshing ? "animate-spin" : undefined} />
            <span>{props.refreshing ? "Refreshing…" : "Refresh"}</span>
          </button>
          <button type="button" className="email-phone-drawer-item" onClick={pick(props.onEditSignature)}>
            <Signature aria-hidden />
            <span>Edit signature</span>
          </button>
          <button type="button" className="email-phone-drawer-item" onClick={toggle}>
            {theme === "dark" ? <Sun aria-hidden /> : <Moon aria-hidden />}
            <span>{theme === "dark" ? "Light mode" : "Dark mode"}</span>
          </button>
        </div>
      </SheetContent>
    </Sheet>
  );
}
