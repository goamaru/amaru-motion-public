"use client";

import { FirefliesActionDialog } from "@/components/workbench/fireflies-action-dialog";
import type { ReactNode } from "react";
import { ChevronDown, PanelLeftClose, PanelLeftOpen, PenSquare } from "lucide-react";

export function EmailWorkspaceHeader(props: {
  textSizeControl?: ReactNode;
  folderLabel: string;
  onCompose: () => void;
  folderMenu: ReactNode;
  folderMenuOpen: boolean;
  onToggleFolderMenu: () => void;
  registerFolderTrigger: (node: HTMLButtonElement | null) => void;
  listHidden: boolean;
  onToggleList: () => void;
  canToggleList: boolean;
}) {
  return (
    <header className="email-workspace-heading">
      <div className="email-heading-location">
        <h1>Email</h1>
        <div className="email-folder-more">
          <button type="button" className="email-folder-tab"
            ref={(node) => props.registerFolderTrigger(node)}
            aria-haspopup="menu" aria-expanded={props.folderMenuOpen}
            aria-label={`More folders and mail options: ${props.folderLabel}`}
            onClick={props.onToggleFolderMenu}>
            <span>{props.folderLabel}</span><ChevronDown size={14} aria-hidden />
          </button>
          {props.folderMenu}
        </div>
      </div>
      <div className="email-workspace-actions">
        {props.canToggleList && <button type="button" className="email-focus-button"
          aria-label={props.listHidden ? "Show inbox list" : "Expand email"}
          title={props.listHidden ? "Show inbox list" : "Expand email"}
          aria-pressed={props.listHidden} onClick={props.onToggleList}>
          {props.listHidden ? <PanelLeftOpen size={17} aria-hidden /> : <PanelLeftClose size={17} aria-hidden />}
          <span>{props.listHidden ? "Show inbox" : "Expand email"}</span>
        </button>}
        {props.textSizeControl}
        <FirefliesActionDialog trigger="icon" />
        <button type="button" className="email-compose-button" onClick={props.onCompose}>
          <PenSquare size={16} aria-hidden /> <span>Compose</span>
        </button>
      </div>
    </header>
  );
}
