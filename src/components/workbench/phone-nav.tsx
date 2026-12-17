"use client";

import { House, Mail, Sparkle, Users } from "lucide-react";
import { useEmailUnreadCount } from "@/lib/email-unread-count";
import type { WorkbenchTab } from "./top-bar";

const ITEMS = [
  { id: "briefing", label: "Home", Icon: House },
  { id: "email", label: "Email", Icon: Mail },
  { id: "crm", label: "CRM", Icon: Users },
  { id: "chat", label: "KITT", Icon: Sparkle },
] as const;

/** The phone's bottom bar: the four places used most, in thumb reach. The rest
 * of Motion stays in the top bar's workspace menu and the email drawer. */
export function PhoneNav({ activeTab, onTabChange }: {
  activeTab: WorkbenchTab;
  onTabChange: (tab: WorkbenchTab) => void;
}) {
  const unread = useEmailUnreadCount();
  return (
    <nav className="phone-nav" aria-label="Motion">
      {ITEMS.map(({ id, label, Icon }) => {
        const count = id === "email" && unread ? unread : 0;
        return (
          <button key={id} type="button" className="phone-nav-item"
            aria-current={activeTab === id ? "page" : undefined}
            aria-label={count ? `${label}, ${count} unread` : label}
            onClick={() => onTabChange(id)}>
            <span className="phone-nav-icon">
              <Icon aria-hidden />
              {count > 0 && <span className="phone-nav-count" aria-hidden>{count > 99 ? "99+" : count}</span>}
            </span>
            <span aria-hidden>{label}</span>
          </button>
        );
      })}
    </nav>
  );
}
