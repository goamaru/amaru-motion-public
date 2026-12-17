"use client";

import Image from "next/image";
import { useSession } from "next-auth/react";
import { Moon, Sun } from "lucide-react";
import { useTheme } from "@/components/theme-provider";

export type WorkbenchTab = "briefing" | "command" | "email" | "crm" | "projects" | "chat" | "holds" | "onboarding" | "settings";

import { WorkspaceNav } from "./workspace-nav";

export function TopBar({ activeTab, onTabChange }: {
  activeTab: WorkbenchTab;
  onTabChange: (tab: WorkbenchTab) => void;
}) {
  const { data: session } = useSession();
  const { theme, toggle } = useTheme();
  const user = session?.user;
  const initials = user?.name?.split(" ").map((n) => n[0]).join("").slice(0, 2).toUpperCase() || "A";

  return (
    <header className="motion-topbar">
      <button type="button" className="motion-brand" aria-label="Amaru Motion home" onClick={() => onTabChange("briefing")}>
        <Image src="/amaru-logo.svg" alt="Amaru" width={37} height={40} style={{ width: 37, height: 40 }} priority />
        <span className="motion-brand-divider" aria-hidden="true" />
        <span>Motion</span>
      </button>
      <WorkspaceNav activeTab={activeTab} onTabChange={onTabChange} />
      <div className="motion-top-actions">
        <button type="button" className="motion-theme-button" onClick={toggle} aria-label={`Switch to ${theme === "light" ? "dark" : "light"} mode`}>
          {theme === "light" ? <Moon aria-hidden="true" /> : <Sun aria-hidden="true" />}
        </button>
        <button type="button" className="motion-account" onClick={() => onTabChange("settings")} aria-label="Open account settings">
          <span className="motion-account-name">{user?.name || "Your workspace"}</span>
          {user?.image ? (
            // Account images come from the signed-in user's provider.
            // eslint-disable-next-line @next/next/no-img-element
            <img src={user.image} alt="" className="avatar" />
          ) : <span className="avatar" aria-hidden="true">{initials}</span>}
        </button>
      </div>
    </header>
  );
}
