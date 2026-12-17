"use client";

import {useEffect,useState} from "react";
import { Check, Users, ChevronDown, CalendarDays, FolderKanban, Home, Mail, MessageCircle, Settings, Timer, UserPlus } from "lucide-react";
import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem } from "@/components/ui/dropdown-menu";
import type { WorkbenchTab } from "./top-bar";

const NAV_ITEMS = [
  { id: "briefing", label: "Home", Icon: Home },
  { id: "command", label: "Calendar", Icon: CalendarDays },
  { id: "email", label: "Email", Icon: Mail },
  { id: "crm", label: "CRM", Icon: Users },
  { id: "holds", label: "Holds", Icon: Timer },
  { id: "projects", label: "Projects", Icon: FolderKanban },
  { id: "chat", label: "KITT", Icon: MessageCircle },
  { id: "onboarding", label: "Onboarding", Icon: UserPlus },
  { id: "settings", label: "Settings", Icon: Settings },
] as const;

export function WorkspaceNav({ activeTab, onTabChange }: {
  activeTab: WorkbenchTab;
  onTabChange: (tab: WorkbenchTab) => void;
}) {
  const [crmCount,setCrmCount]=useState(0);
  // Only the open menu shows the CRM count, so it asks then, for the counts
  // alone; the Today screen shares the counts it loads. Polling the whole
  // Today build every minute kept the database busy for a hidden number.
  useEffect(()=>{const take=(event:Event)=>{const counts=(event as CustomEvent<Record<string,number>|null>).detail;if(counts)setCrmCount((counts.your_move??0)+(counts.follow_up??0));};window.addEventListener("motion:crm-counts",take);return()=>window.removeEventListener("motion:crm-counts",take);},[]);
  const askCrmCount=()=>void fetch("/api/crm/today?view=counts",{cache:"no-store"}).then(r=>r.ok?r.json():null).then(data=>{if(data?.counts)window.dispatchEvent(new CustomEvent("motion:crm-counts",{detail:data.counts}));}).catch(()=>{});
  const current = NAV_ITEMS.find((item) => item.id === activeTab)!;
  return (
    <nav aria-label="Motion navigation" className="motion-workspace-nav">
      <DropdownMenu onOpenChange={(open)=>{if(open)askCrmCount();}}>
        <DropdownMenuTrigger className="motion-workspace-trigger" aria-label={`Workspace: ${current.label}`}>
          <current.Icon size={17} aria-hidden="true" />
          <span className="motion-workspace-caption">Workspace</span>
          <strong>{current.label}</strong>
          <ChevronDown size={14} aria-hidden="true" />
        </DropdownMenuTrigger>
        <DropdownMenuContent className="motion-workspace-menu" sideOffset={10}>
          {NAV_ITEMS.map(({ id, label, Icon }) => (
            <DropdownMenuItem key={id} onClick={() => onTabChange(id)} aria-current={activeTab === id ? "page" : undefined}>
              <Icon aria-hidden="true" /><span>{label}</span>{id==="crm"&&crmCount>0&&<span className="crm-nav-count">{crmCount}</span>}
              {activeTab === id && <Check className="ml-auto" aria-hidden="true" />}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </nav>
  );
}
