"use client";

import type { ReactNode } from "react";
import { ProjectDetail } from "@/components/project-detail";

/**
 * The project's working area: the timeline it is given, then the full task
 * list. ProjectView owns the shared refresh token, so a change in either one
 * reloads both, and the header with them.
 */
export function ProjectWorkspace({
  projectId,
  refreshToken,
  onDataChanged,
  children,
}: {
  projectId: string;
  refreshToken: number;
  onDataChanged: () => void;
  /** The timeline. */
  children: ReactNode;
}) {
  return (
    <div className="space-y-5 lg:space-y-6">
      {children}
      <ProjectDetail
        projectId={projectId}
        refreshToken={refreshToken}
        onDataChanged={onDataChanged}
      />
    </div>
  );
}
