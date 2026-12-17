import type { PoolClient } from "pg";
import { dateInputTimestamp, dateToInputValue } from "@/lib/date-utils";

export type ProjectTemplateId =
  | "blank"
  | "conference"
  | "3-phase"
  | "5-phase"
  | "event";

export interface ProjectTemplateMeta {
  id: ProjectTemplateId;
  label: string;
  description: string;
}

export type ProjectComponentId =
  | "conference-outreach"
  | "conference-execution"
  | "conference-logistics";

export interface ProjectComponentMeta {
  id: ProjectComponentId;
  label: string;
  description: string;
}

export const DEFAULT_PROJECT_TEMPLATE_ID: ProjectTemplateId = "blank";

export const PROJECT_TEMPLATES: ProjectTemplateMeta[] = [
  {
    id: "conference",
    label: "Conference",
    description: "Conference-style launch flow",
  },
  {
    id: "blank",
    label: "Blank",
    description: "Start empty",
  },
  {
    id: "3-phase",
    label: "3-Phase",
    description: "Planning, Execution, Review",
  },
  {
    id: "5-phase",
    label: "5-Phase",
    description: "Research, Plan, Build, Launch, Review",
  },
  {
    id: "event",
    label: "Event",
    description: "Outreach, Logistics, Execution, Follow-up",
  },
];

const TEMPLATE_IDS = new Set(PROJECT_TEMPLATES.map((template) => template.id));

const PHASE_ONLY_TEMPLATES: Record<
  Exclude<ProjectTemplateId, "blank" | "conference">,
  string[]
> = {
  "3-phase": ["Planning", "Execution", "Review"],
  "5-phase": ["Research", "Planning", "Build", "Launch", "Review"],
  event: ["Outreach", "Logistics", "Execution", "Follow-up"],
};

interface ConferenceSubtaskSeed {
  key: string;
  title: string;
  priority: 1 | 2 | 3 | 4;
  sortOrder: number;
  estimatedMinutes: number | null;
  deadlineRatio?: number;
}

interface ConferencePhaseSeed {
  key: string;
  title: string;
  priority: 1 | 2 | 3 | 4;
  sortOrder: number;
  startRatio: number;
  endRatio: number;
  subtasks: ConferenceSubtaskSeed[];
}

const CONFERENCE_TEMPLATE: {
  phases: ConferencePhaseSeed[];
  dependencies: Array<{ taskKey: string; dependsOnKey: string }>;
} = {
  phases: [
    {
      key: "outreach",
      title: "Outreach",
      priority: 1,
      sortOrder: 0,
      startRatio: 0,
      endRatio: 0.36,
      subtasks: [
        {
          key: "contact-startup-boston",
          title: "Contact Startup Boston",
          priority: 1,
          sortOrder: 0,
          estimatedMinutes: 60,
          deadlineRatio: 0.22,
        },
        {
          key: "confirm-el-planeta",
          title: "Confirm La Gaceta",
          priority: 2,
          sortOrder: 1,
          estimatedMinutes: 45,
          deadlineRatio: 0.26,
        },
      ],
    },
    {
      key: "execution",
      title: "Execution",
      priority: 2,
      sortOrder: 1,
      startRatio: 0.21,
      endRatio: 0.71,
      subtasks: [
        {
          key: "draft-speaker-brief",
          title: "Draft speaker brief",
          priority: 1,
          sortOrder: 0,
          estimatedMinutes: 90,
          deadlineRatio: 0.55,
        },
        {
          key: "finalize-run-of-show",
          title: "Finalize run of show",
          priority: 2,
          sortOrder: 1,
          estimatedMinutes: 60,
          deadlineRatio: 0.68,
        },
      ],
    },
    {
      key: "logistics",
      title: "Logistics",
      priority: 3,
      sortOrder: 2,
      startRatio: 0.5,
      endRatio: 0.93,
      subtasks: [
        {
          key: "confirm-av-support",
          title: "Confirm AV support",
          priority: 2,
          sortOrder: 0,
          estimatedMinutes: 45,
          deadlineRatio: 0.8,
        },
        {
          key: "lock-venue-walkthrough",
          title: "Lock venue walkthrough",
          priority: 2,
          sortOrder: 1,
          estimatedMinutes: 30,
          deadlineRatio: 0.9,
        },
      ],
    },
  ],
  dependencies: [
    {
      taskKey: "contact-startup-boston",
      dependsOnKey: "confirm-el-planeta",
    },
    {
      taskKey: "confirm-av-support",
      dependsOnKey: "finalize-run-of-show",
    },
  ],
};

const CONFERENCE_COMPONENTS: Array<
  ProjectComponentMeta & { phaseKey: ConferencePhaseSeed["key"] }
> = [
  {
    id: "conference-outreach",
    label: "Outreach",
    description: "Partner outreach and early confirmations.",
    phaseKey: "outreach",
  },
  {
    id: "conference-execution",
    label: "Execution",
    description: "Speaker prep and run-of-show work.",
    phaseKey: "execution",
  },
  {
    id: "conference-logistics",
    label: "Logistics",
    description: "Venue, AV, and operational coordination.",
    phaseKey: "logistics",
  },
];

export const PROJECT_COMPONENTS: ProjectComponentMeta[] =
  CONFERENCE_COMPONENTS.map(({ id, label, description }) => ({
    id,
    label,
    description,
  }));

const COMPONENT_IDS = new Set(
  PROJECT_COMPONENTS.map((component) => component.id)
);

const CONFERENCE_PHASE_BY_KEY = new Map(
  CONFERENCE_TEMPLATE.phases.map((phase) => [phase.key, phase])
);

function toDateInput(date: Date): string {
  return dateToInputValue(date);
}

function computePhaseDates(
  startStr: string,
  deadlineStr: string,
  phaseCount: number
): Array<{ planned_start: string; planned_end: string }> {
  const start = dateInputTimestamp(startStr);
  const end = dateInputTimestamp(deadlineStr);
  const overlapMs = 24 * 60 * 60 * 1000;
  const phaseMs = (end - start) / phaseCount;

  return Array.from({ length: phaseCount }, (_, index) => {
    const phaseStart = new Date(start + phaseMs * index);
    const phaseEnd = new Date(
      Math.min(start + phaseMs * (index + 1) + overlapMs, end)
    );

    return {
      planned_start: toDateInput(phaseStart),
      planned_end: toDateInput(phaseEnd),
    };
  });
}

function interpolateDate(
  startMs: number,
  endMs: number,
  ratio: number
): string {
  const bounded = Math.max(0, Math.min(1, ratio));
  return toDateInput(new Date(startMs + (endMs - startMs) * bounded));
}

async function insertTask(
  client: PoolClient,
  {
    title,
    description,
    priority,
    estimatedMinutes,
    deadline,
    parentId,
    projectId,
    plannedStart,
    plannedEnd,
    sortOrder,
  }: {
    title: string;
    description?: string | null;
    priority: 1 | 2 | 3 | 4;
    estimatedMinutes?: number | null;
    deadline?: string | null;
    parentId?: string | null;
    projectId: string;
    plannedStart?: string | null;
    plannedEnd?: string | null;
    sortOrder: number;
  }
): Promise<string> {
  const result = await client.query<{ id: string }>(
    `INSERT INTO tasks (
       title,
       description,
       priority,
       estimated_minutes,
       deadline,
       parent_id,
       project_id,
       planned_start,
       planned_end,
       sort_order,
       source
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'manual')
     RETURNING id`,
    [
      title,
      description ?? null,
      priority,
      estimatedMinutes ?? null,
      deadline ?? null,
      parentId ?? null,
      projectId,
      plannedStart ?? null,
      plannedEnd ?? null,
      sortOrder,
    ]
  );

  return result.rows[0].id;
}

async function seedPhaseOnlyTemplate(
  client: PoolClient,
  {
    projectId,
    phases,
    startDate,
    deadline,
  }: {
    projectId: string;
    phases: string[];
    startDate: string;
    deadline: string;
  }
): Promise<void> {
  const phaseDates = computePhaseDates(startDate, deadline, phases.length);

  for (const [index, phaseName] of phases.entries()) {
    await insertTask(client, {
      title: phaseName,
      priority: 3,
      projectId,
      plannedStart: phaseDates[index].planned_start,
      plannedEnd: phaseDates[index].planned_end,
      sortOrder: index,
    });
  }
}

async function seedConferenceTemplate(
  client: PoolClient,
  {
    projectId,
    startDate,
    deadline,
  }: {
    projectId: string;
    startDate: string;
    deadline: string;
  }
): Promise<void> {
  await insertConferencePhases(client, {
    projectId,
    startDate,
    deadline,
    phases: CONFERENCE_TEMPLATE.phases.map((phase) => ({
      ...phase,
      sortOrder: phase.sortOrder,
    })),
  });
}

async function insertConferencePhases(
  client: PoolClient,
  {
    projectId,
    startDate,
    deadline,
    phases,
  }: {
    projectId: string;
    startDate: string;
    deadline: string;
    phases: ConferencePhaseSeed[];
  }
): Promise<void> {
  const startMs = dateInputTimestamp(startDate);
  const endMs = dateInputTimestamp(deadline);
  const taskIds = new Map<string, string>();

  for (const phase of phases) {
    const phaseId = await insertTask(client, {
      title: phase.title,
      priority: phase.priority,
      projectId,
      plannedStart: interpolateDate(startMs, endMs, phase.startRatio),
      plannedEnd: interpolateDate(startMs, endMs, phase.endRatio),
      sortOrder: phase.sortOrder,
    });
    taskIds.set(phase.key, phaseId);

    for (const subtask of phase.subtasks) {
      const subtaskId = await insertTask(client, {
        title: subtask.title,
        priority: subtask.priority,
        estimatedMinutes: subtask.estimatedMinutes,
        deadline:
          subtask.deadlineRatio === undefined
            ? null
            : interpolateDate(startMs, endMs, subtask.deadlineRatio),
        parentId: phaseId,
        projectId,
        sortOrder: subtask.sortOrder,
      });
      taskIds.set(subtask.key, subtaskId);
    }
  }

  for (const dependency of CONFERENCE_TEMPLATE.dependencies) {
    const taskId = taskIds.get(dependency.taskKey);
    const dependsOnId = taskIds.get(dependency.dependsOnKey);

    if (!taskId || !dependsOnId) continue;

    await client.query(
      `INSERT INTO task_dependencies (task_id, depends_on_id)
       VALUES ($1, $2)
       ON CONFLICT (task_id, depends_on_id) DO NOTHING`,
      [taskId, dependsOnId]
    );
  }
}

async function nextMainTaskSortOrder(
  client: PoolClient,
  projectId: string
): Promise<number> {
  const result = await client.query<{ next_sort_order: number }>(
    `SELECT COALESCE(MAX(sort_order), -1) + 1 AS next_sort_order
     FROM tasks
     WHERE project_id = $1 AND parent_id IS NULL`,
    [projectId]
  );

  return result.rows[0]?.next_sort_order ?? 0;
}

export function isProjectTemplateId(value: unknown): value is ProjectTemplateId {
  return typeof value === "string" && TEMPLATE_IDS.has(value as ProjectTemplateId);
}

export function isProjectComponentId(
  value: unknown
): value is ProjectComponentId {
  return (
    typeof value === "string" && COMPONENT_IDS.has(value as ProjectComponentId)
  );
}

export function getProjectComponentMeta(
  componentId: ProjectComponentId
): ProjectComponentMeta | undefined {
  const component = CONFERENCE_COMPONENTS.find((entry) => entry.id === componentId);
  if (!component) return undefined;

  return {
    id: component.id,
    label: component.label,
    description: component.description,
  };
}

export async function seedProjectTemplate(
  client: PoolClient,
  {
    projectId,
    templateId,
    startDate,
    deadline,
  }: {
    projectId: string;
    templateId: ProjectTemplateId;
    startDate: string;
    deadline: string;
  }
): Promise<void> {
  if (templateId === "blank") return;

  if (templateId === "conference") {
    await seedConferenceTemplate(client, {
      projectId,
      startDate,
      deadline,
    });
    return;
  }

  await seedPhaseOnlyTemplate(client, {
    projectId,
    phases: PHASE_ONLY_TEMPLATES[templateId],
    startDate,
    deadline,
  });
}

export async function seedProjectComponent(
  client: PoolClient,
  {
    projectId,
    componentId,
    startDate,
    deadline,
  }: {
    projectId: string;
    componentId: ProjectComponentId;
    startDate: string;
    deadline: string;
  }
): Promise<void> {
  const component = CONFERENCE_COMPONENTS.find((entry) => entry.id === componentId);
  if (!component) {
    throw new Error("Unknown project component");
  }

  const phase = CONFERENCE_PHASE_BY_KEY.get(component.phaseKey);
  if (!phase) {
    throw new Error("Missing conference phase seed");
  }

  const sortOrder = await nextMainTaskSortOrder(client, projectId);

  await insertConferencePhases(client, {
    projectId,
    startDate,
    deadline,
    phases: [
      {
        ...phase,
        sortOrder,
      },
    ],
  });
}
