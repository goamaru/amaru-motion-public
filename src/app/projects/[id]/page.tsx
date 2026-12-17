import { queryOne } from "@/lib/db";
import type { Project } from "@/lib/types";
import { withPlanStatus } from "@/lib/project-plan-data";
import { ProjectView } from "@/components/project-view";

export default async function ProjectPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;

  const project = await queryOne<Project>(
    `SELECT * FROM projects WHERE id = $1`,
    [id]
  );

  if (!project) {
    return (
      <div className="flex min-h-[50vh] items-center justify-center">
        <p className="text-muted-foreground">Project not found</p>
      </div>
    );
  }

  // Status and counts server-side, from the same plan the timeline reads
  await withPlanStatus([project]);

  return (
    <div className="mx-auto max-w-[1320px] px-4 pb-10 pt-6 md:px-7 lg:pb-12 lg:pt-8">
      <ProjectView initialProject={project} />
    </div>
  );
}
