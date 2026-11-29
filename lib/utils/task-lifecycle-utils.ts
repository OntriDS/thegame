import type { Task, TaskApiResponseV1, TaskCommandInputV1 } from '@/types/entities';

/**
 * Read Task timestamps from their canonical lifecycle facet.
 */
export const getTaskDoneAt = (task: Task | null | undefined) =>
  (task as any)?.lifecycle?.doneAt;

export const getTaskCollectedAt = (task: Task | null | undefined) =>
  (task as any)?.lifecycle?.collectedAt;

export const withTaskLifecycle = (
  task: Task,
  patch: { doneAt?: unknown; collectedAt?: unknown },
): Task => {
  const lifecycle = { ...((task as any).lifecycle || {}) } as Record<string, unknown>;
  if (Object.prototype.hasOwnProperty.call(patch, 'doneAt')) {
    if (patch.doneAt == null) delete lifecycle.doneAt;
    else lifecycle.doneAt = patch.doneAt;
  }
  if (Object.prototype.hasOwnProperty.call(patch, 'collectedAt')) {
    if (patch.collectedAt == null) delete lifecycle.collectedAt;
    else lifecycle.collectedAt = patch.collectedAt;
  }
  const result: Record<string, unknown> = { ...task, lifecycle };
  return result as unknown as Task;
};

/** Preserve the existing HTTP response shape while keeping internal Tasks canonical. */
export const withTaskTimestampResponseAliases = (task: Task): TaskApiResponseV1 => {
  const { doneAt: _doneAt, collectedAt: _collectedAt, ...canonicalTask } = task as TaskCommandInputV1;
  return {
    ...canonicalTask,
    ...((task as any).lifecycle?.doneAt !== undefined ? { doneAt: (task as any).lifecycle.doneAt } : {}),
    ...((task as any).lifecycle?.collectedAt !== undefined ? { collectedAt: (task as any).lifecycle.collectedAt } : {}),
  } as TaskApiResponseV1;
};
