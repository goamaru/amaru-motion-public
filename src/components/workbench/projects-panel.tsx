"use client";

import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import { AlertCircle, ChevronRight, FolderOpen, Search, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { Skeleton } from "@/components/ui/skeleton";
import type { Project } from "@/lib/types";
import type { KittContext } from "@/lib/kitt-handoff";
import type { ProjectOpenRequest } from "@/lib/project-plan";
import {
  PROJECT_STATUS_META,
  buildProjectSubline,
  computeProjectProgress,
  deriveProjectStatusPill,
  humanizeProjectDeadline,
} from "@/lib/projects-helpers";
import { CreateProjectDialog } from "@/components/create-project-dialog";
import { ProjectView } from "@/components/project-view";

type FilterValue = "all" | "active" | "done" | "archived";

const FILTERS: { id: FilterValue; label: string }[] = [
  { id: "all", label: "All" },
  { id: "active", label: "Active" },
  { id: "done", label: "Completed" },
  { id: "archived", label: "Archived" },
];

/* ─── Display helpers local to this component (the math that has a
   boundary to get wrong — progress %, status→colour, deadline humanising —
   lives in @/lib/projects-helpers with its own tests) ─────────────────── */

function extractErrorMessage(payload: unknown, fallback: string): string {
  if (
    payload &&
    typeof payload === "object" &&
    "error" in payload &&
    typeof (payload as { error?: unknown }).error === "string"
  ) {
    return (payload as { error: string }).error;
  }
  return fallback;
}

async function readErrorMessage(res: Response, fallback: string): Promise<string> {
  const body = await res.json().catch(() => null);
  return extractErrorMessage(body, fallback);
}

function emptyFilterCopy(filter: FilterValue): string {
  if (filter === "active") return "No active projects.";
  if (filter === "done") return "No completed projects.";
  if (filter === "archived") return "No archived projects.";
  return "No projects.";
}

/* ─── Component ──────────────────────────────────────────────────────── */

export function ProjectsPanel({
  openRequest = null,
  onAskKitt,
}: {
  /** Home asking for a project, at a phase or in Focus. */
  openRequest?: ProjectOpenRequest | null;
  onAskKitt?: (context: KittContext) => void;
} = {}) {
  const [projects, setProjects] = useState<Project[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<FilterValue>("all");
  const [selectedProject, setSelectedProject] = useState<Project | null>(null);
  const [search, setSearch] = useState("");

  const fetchProjects = useCallback(async () => {
    try {
      const res = await fetch("/api/projects");
      if (!res.ok) {
        setError(await readErrorMessage(res, "Failed to load projects"));
        return;
      }
      setProjects(await res.json());
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load projects");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchProjects();
  }, [fetchProjects]);

  // A project Home asked for opens over whatever was showing. It may not be in the list yet, so it is fetched.
  // Each ask opens once: this screen stays mounted while hidden, and its effects run again when it shows,
  // which must not reopen a project Arturo has since left.
  const requestId = openRequest?.requestId;
  const requestedProjectId = openRequest?.projectId;
  const openedRequest = useRef<string | null>(null);
  useEffect(() => {
    if (!requestId || !requestedProjectId || openedRequest.current === requestId) return;
    // Taken as handled now: if this fetch fails, a later return to this screen mustn't try again and
    // replace whatever Arturo has opened since. Its answer lands even if the screen was hidden meanwhile,
    // unless a newer ask has come in.
    openedRequest.current = requestId;
    fetch(`/api/projects/${requestedProjectId}`)
      .then(async (res) => (res.ok ? ((await res.json()) as Project) : null))
      .then((project) => {
        if (project && openedRequest.current === requestId) setSelectedProject(project);
      })
      .catch(() => {
        // The list stays; opening it from there still works.
      });
  }, [requestId, requestedProjectId]);

  const handleProjectChanged = useCallback(
    (project: Project) => {
      setSelectedProject(project);
      void fetchProjects();
    },
    [fetchProjects]
  );

  // The open project saved or refreshed. A refresh can land after Arturo has gone back to the list:
  // it updates the project that is open, and never opens one again.
  const handleOpenProjectChanged = useCallback(
    (project: Project) => {
      setSelectedProject((current) => (current?.id === project.id ? project : current));
      void fetchProjects();
    },
    [fetchProjects]
  );

  // Home's request is used once: leaving the project and opening it again from the list starts afresh.
  const [usedRequestId, setUsedRequestId] = useState<string | null>(null);
  const liveRequest = openRequest && openRequest.requestId !== usedRequestId ? openRequest : null;

  const handleProjectExit = useCallback(() => {
    setSelectedProject(null);
    setUsedRequestId(openRequest?.requestId ?? null);
    void fetchProjects();
  }, [fetchProjects, openRequest?.requestId]);

  // Independent of the selected filter tab — mirrors Holds' pendingCount
  // and Command rail's activeProjects.length, both of which always count
  // against the real status rather than whatever's currently visible.
  const activeCount = projects ? projects.filter((p) => p.status === "active").length : 0;

  const visibleProjects = (projects ?? []).filter((project) =>
    (filter === "all" || project.status === (filter === "done" ? "completed" : filter)) &&
    `${project.name} ${project.description ?? ""}`.toLowerCase().includes(search.trim().toLowerCase())
  );

  if (selectedProject) {
    return (
      <div className="proj-scroll scroll pp-page">
        <div className="proj-workspace">
          <ProjectView
            key={selectedProject.id}
            initialProject={selectedProject}
            backLabel="All projects"
            onBack={handleProjectExit}
            onProjectChanged={handleOpenProjectChanged}
            onProjectRemoved={handleProjectExit}
            openRequest={liveRequest?.projectId === selectedProject.id ? liveRequest : null}
            onAskKitt={onAskKitt}
          />
        </div>
      </div>
    );
  }

  return (
    <div className="proj-scroll scroll projects-workspace">
      <header className="hub-workspace-heading">
        <div><h1>Projects</h1><p>Keep the work, deadlines, and next steps together.</p></div>
        <CreateProjectDialog triggerLabel="New project" triggerVariant="default" triggerSize="sm" triggerClassName="proj-new" onCreated={handleProjectChanged} />
      </header>
      <div className="hub-workspace-card projects-card">
        <div className="hub-workspace-toolbar">
          <div className="hub-view-filters" role="group" aria-label="Filter projects">
            {FILTERS.map((item) => <button key={item.id} type="button" aria-pressed={filter === item.id} onClick={() => setFilter(item.id)}>{item.label}</button>)}
          </div>
          <label className="hub-search"><Search size={15} /><input aria-label="Search projects" placeholder="Find a project" value={search} onChange={(event) => setSearch(event.target.value)} />{search && <button type="button" aria-label="Clear project search" onClick={() => setSearch("")}><X size={14} /></button>}</label>
        </div>
        {loading ? <div className="hub-loading" aria-busy="true" aria-label="Loading projects"><Skeleton className="proj-skel-row" /><Skeleton className="proj-skel-row" /></div>
          : error ? <div className="hub-workspace-error" role="alert"><AlertCircle size={16} /><span>{error}</span><button type="button" onClick={() => void fetchProjects()}>Try again</button></div>
          : visibleProjects.length === 0 ? <div className="hub-empty"><FolderOpen size={28} /><h2>{search ? "No matching projects" : emptyFilterCopy(filter)}</h2><p>{search ? "Try another name or description." : projects?.length ? "Choose another view to see the rest of your work." : "No projects yet. Create one to start planning the work."}</p>{(search || filter !== "all") && <button type="button" onClick={() => { setSearch(""); setFilter("all"); }}>Show all projects</button>}</div>
          : <div className="proj-list">{visibleProjects.map((project) => <ProjectRow key={project.id} project={project} onOpen={() => setSelectedProject(project)} />)}</div>}
        <footer className="hub-workspace-footer">{loading ? "Loading projects…" : `${visibleProjects.length} shown · ${activeCount} active`}</footer>
      </div>
    </div>
  );
}

function ProjectRow({ project, onOpen }: { project: Project; onOpen: () => void }) {
  const pill = project.status === "archived" ? "archived" : deriveProjectStatusPill(project);
  // The same words as the project's own header ("No tasks yet", "All tasks done"…) once the API has sent them.
  const meta =
    pill === "archived"
      ? { label: "Archived", color: "var(--t3)" }
      : { ...PROJECT_STATUS_META[pill], label: project.status === "completed" ? "Done" : project.plan_label ?? PROJECT_STATUS_META[pill].label };
  const done = Math.max(0, project.done_tasks ?? 0);
  const total = Math.max(0, project.total_tasks ?? 0);
  const percent = computeProjectProgress(done, total);
  const sub = buildProjectSubline(project, done, total);
  const due = humanizeProjectDeadline(project.deadline);

  return (
    <button
      type="button"
      className="proj-row"
      style={{ "--proj-c": meta.color } as CSSProperties}
      onClick={onOpen}
      aria-label={`Open ${project.name}`}
    >
      <div className="proj-row-main">
        <div className="proj-row-top">
          <span className="proj-name">{project.name}</span>
          <span className={cn("proj-pill", `is-${pill}`)}>
            <span className="proj-pill-dot" />
            {meta.label}
          </span>
        </div>
        <div className="proj-sub">{sub}</div>
      </div>

      <div className="proj-meta">
        <div className="proj-meta-top">
          <span className="proj-due">{due}</span>
          <span className="proj-pct">{percent}%</span>
        </div>
        <div className="proj-bar">
          <i style={{ width: `${percent}%` }} />
        </div>
      </div>

      <ChevronRight className="proj-chevron" aria-hidden="true" />
    </button>
  );
}
