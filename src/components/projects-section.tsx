"use client";

import { useState, useEffect, useCallback } from "react";
import { AlertCircle, Archive, ChevronDown, ChevronRight, FolderKanban } from "lucide-react";
import { Skeleton } from "@/components/ui/skeleton";
import type { Project } from "@/lib/types";
import { ProjectCard } from "@/components/project-card";
import { CreateProjectDialog } from "@/components/create-project-dialog";

export function ProjectsSection() {
  const [projects, setProjects] = useState<Project[]>([]);
  const [archivedProjects, setArchivedProjects] = useState<Project[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showArchived, setShowArchived] = useState(false);

  const fetchProjects = useCallback(async () => {
    setLoading(true);
    try {
      const [activeRes, archivedRes] = await Promise.all([
        fetch("/api/projects"),
        fetch("/api/projects?status=archived"),
      ]);
      if (!activeRes.ok || !archivedRes.ok) {
        setError("Failed to load projects");
        return;
      }
      const [activeData, archivedData] = await Promise.all([
        activeRes.json(),
        archivedRes.json(),
      ]);
      setProjects(activeData);
      setArchivedProjects(archivedData);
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

  return (
    <section className="overflow-hidden rounded-[26px] border border-border bg-card">
      {/* Section header */}
      <div className="flex items-center justify-between gap-3 border-b border-border px-5 py-4">
        <div className="flex items-center gap-2">
          <FolderKanban className="h-4 w-4 text-muted-foreground" />
          <span className="text-[10px] font-[800] uppercase tracking-[0.16em] text-muted-foreground">
            Projects
          </span>
          <span className="rounded-full border border-border bg-secondary px-2.5 py-0.5 text-[10px] text-card-foreground">
            {projects.length}
          </span>
          {archivedProjects.length > 0 && (
            <button
              onClick={() => setShowArchived((current) => !current)}
              className="inline-flex items-center gap-1 rounded-full border border-border bg-secondary px-2.5 py-0.5 text-[10px] text-muted-foreground transition-colors hover:text-foreground"
            >
              <Archive className="h-3 w-3" />
              Archived {archivedProjects.length}
              {showArchived ? (
                <ChevronDown className="h-3 w-3" />
              ) : (
                <ChevronRight className="h-3 w-3" />
              )}
            </button>
          )}
        </div>
        <CreateProjectDialog />
      </div>

      {/* Card grid */}
      <div className="p-4">
        {loading ? (
          <div className="grid gap-4">
            {Array.from({ length: 2 }).map((_, i) => (
              <div key={i} className="rounded-[24px] border border-border bg-card p-[18px] pb-5">
                <Skeleton className="mb-4 h-[3px] w-full rounded-full bg-muted" />
                <Skeleton className="mb-4 h-6 w-20 rounded-full bg-muted" />
                <Skeleton className="mb-2 h-5 w-40 rounded bg-muted" />
                <div className="mb-2 flex items-baseline justify-between">
                  <Skeleton className="h-3 w-24 rounded bg-muted" />
                  <Skeleton className="h-7 w-16 rounded bg-muted" />
                </div>
                <div className="border-t border-border pt-3">
                  <Skeleton className="h-3 w-32 rounded bg-muted" />
                </div>
              </div>
            ))}
          </div>
        ) : error ? (
          <div className="flex items-center gap-2 rounded-2xl border border-red-400/20 bg-red-400/[0.08] px-4 py-3 text-sm text-red-200">
            <AlertCircle className="h-4 w-4 shrink-0" />
            {error}
          </div>
        ) : (
          <>
            {projects.length === 0 ? (
              <div className="flex flex-col items-center justify-center py-6 text-center">
                <FolderKanban className="mb-2 h-8 w-8 text-muted-foreground" />
                <p className="text-xs text-muted-foreground">No active projects</p>
              </div>
            ) : (
              <div className="grid gap-4">
                {projects.map((project) => (
                  <ProjectCard key={project.id} project={project} />
                ))}
              </div>
            )}
            {showArchived && archivedProjects.length > 0 && (
              <div className="mt-4 border-t border-border pt-4">
                <div className="mb-3 flex items-center gap-2 text-[10px] font-[800] uppercase tracking-[0.12em] text-muted-foreground">
                  <Archive className="h-3.5 w-3.5" />
                  Archived Projects
                </div>
                <div className="grid gap-4">
                  {archivedProjects.map((project) => (
                    <ProjectCard key={project.id} project={project} />
                  ))}
                </div>
              </div>
            )}
          </>
        )}
      </div>
    </section>
  );
}
