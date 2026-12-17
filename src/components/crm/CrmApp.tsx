"use client";
import { useEffect, useState } from "react";
import { RefreshNotice, useCrm } from "./CrmProvider";
import { takeCrmTodayRequest } from "./api";
import {
  Sun,
  Users,
  Building2,
  Kanban,
  Network,
  Activity,
  Settings,
} from "lucide-react";
import { TodayView } from "./TodayView";
import { RecordsView } from "./RecordsView";
import { DealsView } from "./DealsView";
import { MapView } from "./map/MapView";
import { ActivityList } from "./ActivityList";
import { SyncSettings } from "./SyncSettings";
import { TidyUp } from "./TidyUp";
import { ImportsPanel } from "./ImportsPanel";
import {
  TemplatesPanel,
  MergePanel,
  MeetingsPanel,
  JobsPanel,
  FirefliesPanel,
} from "./ToolsPanel";
const tabs = [
  { id: "today", label: "Today", Icon: Sun },
  { id: "people", label: "People", Icon: Users },
  { id: "companies", label: "Companies", Icon: Building2 },
  { id: "deals", label: "Deals", Icon: Kanban },
  { id: "map", label: "Map", Icon: Network },
  { id: "activity", label: "Activity", Icon: Activity },
  { id: "settings", label: "Settings", Icon: Settings },
] as const;
export function CrmApp() {
  const [tab, setTab] = useState<string>("today");
  const { refresh } = useCrm();
  useEffect(() => {
    // Time alone can make a follow-up due, and background sync/KITT can update
    // records while this workspace is retained. React Activity pauses this
    // effect when the workspace is hidden.
    const timer = window.setInterval(refresh, 60000);
    window.addEventListener("focus", refresh);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", refresh);
    };
  }, [refresh]);
  // Home's All emails lands on Today, whichever tab the CRM was left on. The
  // effect reruns each time the workspace shows, so a request made while it
  // was hidden is taken then.
  useEffect(() => {
    const showToday = () => {
      if (takeCrmTodayRequest()) setTab("today");
    };
    showToday();
    // Today's note about sync opens the sync details.
    const showSettings = () => setTab("settings");
    window.addEventListener("motion:crm-today", showToday);
    window.addEventListener("motion:crm-settings", showSettings);
    return () => {
      window.removeEventListener("motion:crm-today", showToday);
      window.removeEventListener("motion:crm-settings", showSettings);
    };
  }, []);
  return (
    <div className="crm-workspace">
      <nav className="crm-tabs" aria-label="CRM sections">
        <span className="crm-tabs-title">CRM</span>
        {tabs.map(({ id, label, Icon }) => (
          <button
            key={id}
            type="button"
            aria-current={tab === id ? "page" : undefined}
            onClick={() => setTab(id)}
          >
            <Icon size={16} />
            {label}
          </button>
        ))}
      </nav>
      <div className="crm-content" id="crm-app">
        <RefreshNotice />
        {tab === "today" && <TodayView />}
        {(tab === "people" || tab === "companies") && (
          <RecordsView key={tab} kind={tab} />
        )}{" "}
        {tab === "deals" && <DealsView />}
        {tab === "map" && <MapView />}
        {tab === "activity" && (
          <div className="crm-view">
            <header className="crm-page-heading">
              <div>
                <h1>Activity</h1>
                <p>Your conversations, meetings, and notes in one place.</p>
              </div>
            </header>
            <ActivityList />
            <MeetingsPanel />
          </div>
        )}
        {tab === "settings" && (
          <div className="crm-view crm-settings">
            <header className="crm-page-heading">
              <div>
                <h1>CRM settings</h1>
                <p>Control sync, imports, spending, and the way you work.</p>
              </div>
            </header>
            {/* Tidy up under Sync: Today's note about sync opens on Sync. */}
            <SyncSettings>
              <TidyUp />
            </SyncSettings>
            <ImportsPanel />
            <TemplatesPanel />
            <MergePanel />
            <MeetingsPanel />
            <FirefliesPanel />
            <JobsPanel />
          </div>
        )}
      </div>
    </div>
  );
}
