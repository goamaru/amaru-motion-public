import { NextResponse } from "next/server";
import { requireAuth } from "@/lib/auth-guard";
import { pool, queryOne } from "@/lib/db";
import type { Project } from "@/lib/types";
import {
  getProjectComponentMeta,
  isProjectComponentId,
  seedProjectComponent,
} from "@/lib/project-templates";

export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const authError = await requireAuth();
  if (authError) return authError;
  const { id } = await params;
  const body = await req.json();
  const componentId = body.componentId;

  if (!isProjectComponentId(componentId)) {
    return NextResponse.json(
      { error: "Invalid project component" },
      { status: 400 }
    );
  }

  const project = await queryOne<
    Pick<Project, "id" | "start_date" | "deadline" | "status">
  >(
    `SELECT id, start_date, deadline, status
     FROM projects
     WHERE id = $1`,
    [id]
  );

  if (!project) {
    return NextResponse.json({ error: "Project not found" }, { status: 404 });
  }

  if (project.status === "archived") {
    return NextResponse.json(
      { error: "Archived projects cannot be changed" },
      { status: 400 }
    );
  }

  const component = getProjectComponentMeta(componentId);
  if (!component) {
    return NextResponse.json(
      { error: "Invalid project component" },
      { status: 400 }
    );
  }

  const existing = await queryOne<{ id: string }>(
    `SELECT id
     FROM tasks
     WHERE project_id = $1
       AND parent_id IS NULL
       AND lower(title) = lower($2)
     LIMIT 1`,
    [id, component.label]
  );

  if (existing) {
    return NextResponse.json(
      { error: `${component.label} is already in this project` },
      { status: 409 }
    );
  }

  const client = await pool.connect();

  try {
    await client.query("BEGIN");
    await seedProjectComponent(client, {
      projectId: id,
      componentId,
      startDate: project.start_date,
      deadline: project.deadline,
    });
    await client.query("COMMIT");

    return NextResponse.json({
      created: true,
      component,
    });
  } catch (error) {
    await client.query("ROLLBACK");
    const message =
      error instanceof Error ? error.message : "Failed to add project component";
    console.error("[projects] Add component failed:", message);
    return NextResponse.json({ error: message }, { status: 500 });
  } finally {
    client.release();
  }
}
