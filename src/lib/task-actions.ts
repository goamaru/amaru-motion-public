// Shared task mutation helpers reused by TaskPanel and ProjectDetail

import type { UpdateTaskInput } from './types';

export async function toggleTaskStatus(
  taskId: string,
  done: boolean
): Promise<boolean> {
  const res = await fetch(`/api/tasks/${taskId}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ status: done ? 'done' : 'pending' } satisfies UpdateTaskInput),
  });
  return res.ok;
}

export async function updateTask(
  taskId: string,
  body: UpdateTaskInput
): Promise<boolean> {
  const res = await fetch(`/api/tasks/${taskId}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return res.ok;
}

export async function addDependency(
  taskId: string,
  dependsOnId: string
): Promise<{ ok: boolean; error?: string }> {
  const res = await fetch(`/api/tasks/${taskId}/dependencies`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ depends_on_id: dependsOnId }),
  });
  if (!res.ok) {
    const err = await res.json();
    return { ok: false, error: err.error ?? 'Failed to add dependency' };
  }
  return { ok: true };
}

export async function removeDependency(
  taskId: string,
  dependsOnId: string
): Promise<boolean> {
  const res = await fetch(`/api/tasks/${taskId}/dependencies`, {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ depends_on_id: dependsOnId }),
  });
  return res.ok;
}
