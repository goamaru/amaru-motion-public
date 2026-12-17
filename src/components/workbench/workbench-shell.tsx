"use client";

import {CrmProvider} from "@/components/crm/CrmProvider";
import {CrmApp} from "@/components/crm/CrmApp";
import type {CrmEmailRequest} from "@/components/crm/api";
import { Activity, useCallback, useEffect, useState } from "react";
import { PHONE_QUERY, useMediaQuery } from "@/lib/use-media-query";
import { useNavigationHistory } from "@/lib/use-navigation-history";
import type { KittContext } from "@/lib/kitt-handoff";
import type { ProjectOpenRequest } from "@/lib/project-plan";
import { TopBar, type WorkbenchTab } from "./top-bar";
import { UpdateNotice, useUpdateReady } from "./update-notice";
import { KittVoiceProvider } from "./kitt-voice-provider";
import { LeftSidebar } from "./left-sidebar";
import { RightPanel } from "./right-panel";
import { BottomBar } from "./bottom-bar";
import { PhoneNav } from "./phone-nav";
import { CommandView } from "./command-view";
import { EmailInbox } from "@/components/email-inbox";
import { HoldsPanel } from "./holds-panel";
import { OnboardingPanel } from "./onboarding-panel";
import { HomeView, type HomeViewProps } from "@/components/home/home-view";
import { SettingsPanel } from "./settings-panel";
import { ProjectsPanel } from "./projects-panel";
import { ChatScreen } from "./chat-screen";
import { ViewTransition } from "@/components/motion/view-transition";

// Home owns its own scroll column (.motion-home, see home.css) with no extra chrome above it, matching EmailView
// below. This flex column is what gives that column a definite height to scroll in.
function BriefingView(props: HomeViewProps) {
  return (
    <div className="flex h-full flex-col overflow-hidden">
      <HomeView {...props} />
    </div>
  );
}

function EmailView({ compact,crmRequest,onNavigate,onAskKitt }: { compact: boolean;crmRequest:CrmEmailRequest|null;onNavigate:(tab:WorkbenchTab)=>void;onAskKitt:(context:KittContext|null)=>void }) {
  return (
    <div className="flex h-full flex-col overflow-hidden">
      <div className="flex-1 overflow-hidden">
        <EmailInbox compact={compact} crmRequest={crmRequest} onNavigate={onNavigate} onAskKitt={onAskKitt} />
      </div>
    </div>
  );
}

// Calendar and Tasks take turns at compact widths. Email has its own smaller
// breakpoint now that workspace navigation lives in the top bar.
const useIsNarrow = () => useMediaQuery("(max-width: 1180px)");
const useIsCompact = () => useMediaQuery("(max-width: 1250px)");

const RETAINED_WORKSPACES: WorkbenchTab[] = ["email", "projects", "onboarding", "settings", "chat", "crm"];
const WORKSPACES: WorkbenchTab[] = ["briefing", "command", ...RETAINED_WORKSPACES, "holds"];

export function WorkbenchShell() {
  return <KittVoiceProvider><CrmProvider><WorkbenchContent /></CrmProvider></KittVoiceProvider>;
}

function WorkbenchContent() {
  const [activeTab, setActiveTab] = useState<WorkbenchTab>("briefing");
  const updateReady = useUpdateReady();
  const isNarrow = useIsNarrow();
  const isCompact = useIsCompact();
  const isEmailCompact = useMediaQuery("(max-width: 900px)");
  const isPhone = useMediaQuery(PHONE_QUERY);
  const showKittSidebar = useMediaQuery("(min-width: 1600px)");
  const [collapseOverride, setCollapseOverride] = useState<{ atNarrow: boolean; value: boolean } | null>(null);

  // "Summon, don't park": on Command the rail is closed until asked for, so the
  // day gets the whole width. Holds/Onboarding keep their existing default.
  const railDefaultCollapsed = activeTab === "command" ? true : isNarrow;
  const rightCollapsed =
    collapseOverride && collapseOverride.atNarrow === isNarrow
      ? collapseOverride.value
      : railDefaultCollapsed;
  const toggleRight = () =>
    setCollapseOverride({ atNarrow: isNarrow, value: !rightCollapsed });

  const handlePasteCapture = useCallback((event: React.ClipboardEvent<HTMLDivElement>) => {
    const target = event.target;
    if (!(target instanceof HTMLElement)) return;

    const editable = target.closest(
      'input, textarea, [contenteditable=""], [contenteditable="true"], [contenteditable="plaintext-only"]'
    );
    if (editable) return;

    event.preventDefault();
    window.getSelection()?.removeAllRanges();
  }, []);

  useEffect(() => {
    document.body.style.userSelect = "";
    return () => {
      document.body.style.userSelect = "";
    };
  }, [activeTab]);

  const [openedWorkspaces, setOpenedWorkspaces] = useState<WorkbenchTab[]>([]);
  const [crmEmailRequest,setCrmEmailRequest]=useState<CrmEmailRequest|null>(null);
  useEffect(()=>{const open=(event:Event)=>{const request=(event as CustomEvent<CrmEmailRequest>).detail;if(!request?.requestId)return;setCrmEmailRequest(request);setOpenedWorkspaces(current=>current.includes("email")?current:[...current,"email"]);setActiveTab("email");};window.addEventListener("motion:crm-email",open);return()=>window.removeEventListener("motion:crm-email",open);},[]);
  function handleTabChange(tab: WorkbenchTab) {
    if (RETAINED_WORKSPACES.includes(tab)) setOpenedWorkspaces((current) => current.includes(tab) ? current : [...current, tab]);
    setActiveTab(tab);
  }

  useNavigationHistory<WorkbenchTab>("workspace", activeTab, (tab) => {
    if (!WORKSPACES.includes(tab)) return false;
    handleTabChange(tab);
  }, { initialValue: "briefing" });

  // Email's KITT buttons open the KITT screen on the same session, carrying
  // what they were pressed on. Email stays mounted, so a draft waits there.
  const [kittHandoff, setKittHandoff] = useState<KittContext | null>(null);
  function askKittAbout(context: KittContext | null) {
    setKittHandoff(context);
    handleTabChange("chat");
  }

  function openTasksFromBriefing() {
    setActiveTab("command");
    setCollapseOverride({ atNarrow: isNarrow, value: false });
  }

  // Home's All tasks leaves the task rail open for Command to remember, and on a phone the rail then owns the whole
  // screen. The calendar links want the schedule, so they put the rail back to Command's own default: closed.
  function openCalendarFromBriefing() {
    setActiveTab("command");
    setCollapseOverride({ atNarrow: isNarrow, value: true });
  }

  // A project Home asked for: Projects opens it at the phase, in Focus when the ask was for a step.
  const [projectRequest, setProjectRequest] = useState<ProjectOpenRequest | null>(null);
  function openProject(open: Omit<ProjectOpenRequest, "requestId">) {
    setProjectRequest({ ...open, requestId: crypto.randomUUID() });
    handleTabChange("projects");
  }

  // What Arturo typed into Home's KITT box, waiting for the KITT tab to take it. The chat hook has room for one text,
  // so a second ask before the first is taken goes below it with a blank line; replacing it would lose the first.
  const [kittAsk, setKittAsk] = useState<string | null>(null);
  function askKitt(text: string) {
    setKittAsk((pending) => (pending ? `${pending}\n\n${text}` : text));
    handleTabChange("chat");
  }

  const emailWorkspace = activeTab === "email";
  const briefingStandalone = activeTab === "briefing";
  // Holds is a standalone centred column too (see .hold-* / .wb.holds-standalone
  // in globals.css) — same no-KITT-rail, no-right-rail treatment as Briefing,
  // added as its own flag so Briefing/Command/Email's wiring is untouched.
  const holdsStandalone = activeTab === "holds";
  // Settings is the same standalone treatment (see .set-* / .wb.settings-standalone
  // in globals.css). It used to hard-navigate to the separate /settings raw
  // editor (see handleTabChange above, now removed) instead of mounting in
  // the SPA — that page still exists (linked from Fireflies/Zoom "not
  // configured" prompts and this screen's own footnote) but is no longer
  // where the top-nav SETTINGS item goes.
  const settingsStandalone = activeTab === "settings";
  // Onboarding is the same standalone treatment (see .onb-* / .wb.onboarding-
  // -standalone in globals.css) — the generator + Recent Clients column
  // needs the full center width, same as Briefing/Holds/Settings.
  const onboardingStandalone = activeTab === "onboarding";
  // Projects is the same standalone treatment (see .proj-* / .wb.projects-
  // -standalone in globals.css) — a centred column of rows, no KITT rail,
  // no right rail, same as Briefing/Holds/Settings/Onboarding.
  const projectsStandalone = activeTab === "projects";
  // Chat is the same standalone treatment (see .chat-* / .wb.chat-standalone
  // in globals.css) — KITT's full conversation gets the whole centred
  // column, no KITT rail (it IS the KITT rail's own thread, just full-width),
  // no right rail, same as Briefing/Holds/Settings/Onboarding/Projects.
  const chatStandalone = activeTab === "chat";
  const crmStandalone=activeTab==="crm";
  const commandView = activeTab === "command";

  // On Command a closed rail leaves no stub: it is summoned from the schedule
  // header's "show tasks" button instead, so the day runs to the edge.
  const commandRailHidden = commandView && rightCollapsed;

  // Every other screen is a standalone centred column (0 1fr 0), so Command is
  // the only three-column layout in the shell — and the only one whose side
  // tracks can outgrow the viewport.
  const threeColumn =
    !emailWorkspace &&
    !briefingStandalone &&
    !holdsStandalone &&
    !settingsStandalone &&
    !onboardingStandalone &&
    !projectsStandalone &&
    !chatStandalone && !crmStandalone;

  // Compact Command alternates between the schedule and the task rail. The
  // KITT sidebar is still available as the full Chat screen, but it cannot stay
  // parked beside either usable surface at this width.
  const compactCommand = threeColumn && isCompact;
  const railOwnsViewport = compactCommand && !rightCollapsed;
  const compactMainOwnsViewport = compactCommand && rightCollapsed;

  function renderActiveView(tab: WorkbenchTab = activeTab) {
    switch (tab) {
      case "briefing":
        return (
          <BriefingView
            onOpenTasks={openTasksFromBriefing}
            onOpenCalendar={openCalendarFromBriefing}
            onOpenHolds={() => setActiveTab("holds")}
            onOpenCrm={()=>handleTabChange("crm")}
            onOpenKitt={() => handleTabChange("chat")}
            onAskKitt={askKitt}
            onOpenProject={openProject}
            onOpenProjects={() => handleTabChange("projects")}
          />
        );
      case "command":
        return <CommandView railCollapsed={rightCollapsed} onToggleRail={toggleRight} />;
      case "email": return <EmailView compact={isEmailCompact} crmRequest={crmEmailRequest} onNavigate={handleTabChange} onAskKitt={askKittAbout} />;
      case "crm": return <CrmApp/>;
      case "projects": return <ProjectsPanel openRequest={projectRequest} onAskKitt={askKittAbout} />;
      case "chat": return <ChatScreen pendingMessage={kittAsk} onPendingConsumed={() => setKittAsk(null)} handoff={kittHandoff} />;
      case "holds": return <HoldsPanel />;
      case "onboarding": return <OnboardingPanel />;
      case "settings": return <SettingsPanel />;
      default: return null;
    }
  }

  return (
    <div className={`motion-app${isPhone ? " is-phone" : ""}${isPhone && emailWorkspace ? " phone-email" : ""}${updateReady ? " has-update" : ""}`}>
      <TopBar activeTab={activeTab} onTabChange={handleTabChange} />
      {/* A newer version is live than the one this window loaded. A row of the shell's own, so it covers nothing. */}
      {updateReady && <UpdateNotice />}
      <div
        onPasteCapture={handlePasteCapture}
        className={`wb ${crmStandalone?"crm-standalone":""} ${!showKittSidebar ? "motion-kitt-hidden" : ""} ${
          rightCollapsed ? "right-collapsed" : ""
        } ${
          emailWorkspace ? "email-kitt-hidden" : commandView ? "calendar-workspace" : ""
        } ${briefingStandalone ? "briefing-standalone" : ""} ${
          holdsStandalone ? "holds-standalone" : ""
        } ${
          settingsStandalone ? "settings-standalone" : ""
        } ${
          onboardingStandalone ? "onboarding-standalone" : ""
        } ${
          projectsStandalone ? "projects-standalone" : ""
        } ${
          chatStandalone ? "chat-standalone" : ""
        } ${
          commandRailHidden ? "cmd-rail-hidden" : ""
        } ${
          railOwnsViewport ? "wb-rail-full" : ""
        } ${
          compactMainOwnsViewport ? "wb-compact-main" : ""
        }`}
      >
        {threeColumn && !compactCommand && showKittSidebar && <LeftSidebar />}

        <main className="wb-center relative z-[2] h-full min-h-0 min-w-0 overflow-hidden">
          {openedWorkspaces.map((tab) => <Activity key={tab} mode={activeTab === tab ? "visible" : "hidden"}>
            <div className="h-full min-h-0">{renderActiveView(tab)}</div>
          </Activity>)}
          {!RETAINED_WORKSPACES.includes(activeTab) && <ViewTransition k={activeTab}>{renderActiveView()}</ViewTransition>}
        </main>

        {threeColumn && !commandRailHidden && (
          <RightPanel collapsed={rightCollapsed} onToggle={toggleRight} />
        )}
      </div>
      {/* A phone's bottom bar takes the footer's place. Elsewhere Home shows the next meeting in its own
          schedule, so the footer's line is for the other screens. */}
      {isPhone ? <PhoneNav activeTab={activeTab} onTabChange={handleTabChange} /> : <BottomBar hideNextMeeting={activeTab === "briefing"} />}
    </div>
  );
}
