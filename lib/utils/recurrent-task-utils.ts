// @ts-nocheck
// lib/utils/recurrent-task-utils.ts
// Recurrent task management utilities

import { Task } from '@/types/entities';
import { TaskType, RecurrentFrequency, TaskStatus, TaskPriority, EntityType, LogEventType, LinkType } from '@/types/enums';
import { getAllTasks, upsertTask, getTasksByParentId, getTaskById } from '@/data-store/datastore';
import { appendEntityLog } from '@/workflows/entities-logging';
import { FrequencyConfig } from '@/components/ui/frequency-calendar';
import { v4 as uuid } from 'uuid';
import { formatDayMonth, formatDayMonthYear } from '@/lib/utils/date-display-utils';;
import { toKebabEntityName } from '@/lib/utils/entity-name';
import { ORDER_INCREMENT } from '@/lib/constants/app-constants';
import { isTaskHistoryTerminal } from '@/lib/utils/task-active-utils';
import { toRecurrentUTC, fromRecurrentUTC, getNextWeekdayFromDate, addDaysUTC, addWeeksUTC, addMonthsUTC, getUTCCivilDayStartMs, utcCalendarDayKey } from '@/lib/utils/utc-utils';;
import { getSafetyLimitDate, SpawnErrorCode, validateFrequencyConfig, type ValidationResult } from './recurrent-validation';
import { clampToValidUTC, toUTC } from './utc-utils';
const getTaskDueDate = (task: Task) => task.type !== TaskType.RECURRENT_GROUP ? (task as any).schedule?.dueDate : undefined;
const getTaskScheduledStart = (task: Task) => task.type !== TaskType.RECURRENT_GROUP ? (task as any).schedule?.scheduledStart : undefined;
const getTaskScheduledEnd = (task: Task) => task.type !== TaskType.RECURRENT_GROUP ? (task as any).schedule?.scheduledEnd : undefined;
const getTaskFrequencyConfig = (task: Task) => task.context?.recurrence?.frequencyConfig;
const ENGLISH_MONTH_ABBREVIATIONS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'] as const;
const formatRecurrentInstanceDateTag = (date: Date, frequencyConfig?: FrequencyConfig) => {
  if (frequencyConfig?.type === RecurrentFrequency.MONTHLY) {
    return `${ENGLISH_MONTH_ABBREVIATIONS[date.getUTCMonth()]}-${String(date.getUTCFullYear()).slice(-2)}`;
  }
  return formatDayMonthYear(date);
};
const getTaskLastSpawnedDate = (task: Task) => task.context?.recurrence?.lastSpawnedDate;
const getTaskRecurrenceStart = (task: Task) => task.context?.recurrence?.recurrenceStart;
const getTaskRecurrenceEnd = (task: Task) => task.context?.recurrence?.recurrenceEnd;
const getTaskIsTemplate = (task: Task) => task.type === TaskType.RECURRENT_TEMPLATE;
import { getLinksFor } from '@/links/link-registry';
import { acquireEffectClaim, resolveEffectClaim, deleteEffectClaim, deleteEffectClaimsByPrefix } from '@/lib/domain/effects/effect-claim-store';
import { EffectClaimStatus } from '@/types/enums';

export interface SpawnNextResult {
  instance: Task | null;
  errorCode?: SpawnErrorCode;
  errorMessage?: string;
}

const getTaskStatusLifecycleEvent = (status: string): LogEventType | null => {
  const normalizeStatusKey = (value: string): string =>
    value.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_');

  const statusEventMap: Partial<Record<string, LogEventType>> = {
    created: LogEventType.CREATED,
    on_hold: LogEventType.ON_HOLD,
    in_progress: LogEventType.IN_PROGRESS,
    finishing: LogEventType.FINISHING,
    done: LogEventType.DONE,
    collected: LogEventType.COLLECTED,
    failed: LogEventType.FAILED,
  };

  return statusEventMap[normalizeStatusKey(status)] || null;
};

// ============================================================================
// SECTION: JIT MODEL - Just-In-Time Instance Spawning
// ============================================================================

/**
 * Spawns the next single recurrent instance from a template.
 * Implements the JIT model: creates exactly one instance when manually triggered.
 *
 * @param template - The Recurrent Template to spawn from
 * @param forceDate - Optional explicit UTC occurrence date. When omitted, recurrence determines the date.
 * @param scheduledStartOverride - Optional explicit UTC scheduled start.
 * @returns {SpawnNextResult} with the instance or an error code/message when unavailable.
 */
export async function spawnNextRecurrentInstance(
  template: Task,
  forceDate?: Date,
  scheduledStartOverride?: Date,
): Promise<SpawnNextResult> {
  // 1. Validate template using unified validation
  const validation = await validateSpawnOperation(template);
  if (!validation.isValid) {
    console.warn('[spawnNextRecurrentInstance] Validation failed:', validation.errorCode, validation.errorMessage);
    return {
      instance: null,
      errorCode: validation.errorCode,
      errorMessage: validation.errorMessage || 'Validation failed',
    };
  }

  // 2. Get reference date
  // Priority: 1. lastSpawnedDate, 2. recurrenceStart, 3. fallback to dueDate or now
  const frequencyConfig = getTaskFrequencyConfig(template);
  const lastSpawnedDate = getTaskLastSpawnedDate(template);
  const recurrenceStart = getTaskRecurrenceStart(template);
  const dueDate = getTaskDueDate(template);
  let referenceDate = lastSpawnedDate
    ? fromRecurrentUTC(lastSpawnedDate)
    : (recurrenceStart
        ? fromRecurrentUTC(recurrenceStart)
        : fromRecurrentUTC(dueDate || new Date()));
  let hasReferenceLastSpawn = Boolean(lastSpawnedDate);

  // 3. Prepare frequency helpers
  const config = frequencyConfig!;
  const customDates = config.type === RecurrentFrequency.CUSTOM
    ? (config.customDays || [])
      .map((d: any) => (d instanceof Date ? d : new Date(d)))
      .filter((d: Date) => !isNaN(d.getTime()))
      .sort((a: Date, b: Date) => getUTCCivilDayStartMs(a) - getUTCCivilDayStartMs(b))
    : [];
  const getNextCandidate = (): Date | null => {
    if (forceDate) return toRecurrentUTC(forceDate);

    switch (config.type) {
      case RecurrentFrequency.DAILY:
        return addDaysUTC(referenceDate, config.interval);

      case RecurrentFrequency.WEEKLY: {
        const effectiveDaysOfWeek =
          config.daysOfWeek && config.daysOfWeek.length > 0
            ? config.daysOfWeek
            : (config.customDays?.[0]
                ? [toUTC(config.customDays[0]).getUTCDay()]
                : []);

        if (effectiveDaysOfWeek.length > 0) {
          if (!hasReferenceLastSpawn) {
            const startDay = referenceDate.getUTCDay();
            if (effectiveDaysOfWeek.includes(startDay)) {
              return new Date(referenceDate);
            }
            return getNextWeekdayFromDate(referenceDate, effectiveDaysOfWeek[0]);
          }
          return getNextWeekdayFromDate(referenceDate, effectiveDaysOfWeek[0]);
        }
        return addWeeksUTC(referenceDate, config.interval);
      }

      case RecurrentFrequency.MONTHLY: {
        const nextDate = addMonthsUTC(referenceDate, config.interval);
        if (config.dayOfMonth) {
          nextDate.setUTCDate(config.dayOfMonth);
          return clampToValidUTC(nextDate);
        }
        return nextDate;
      }

      case RecurrentFrequency.CUSTOM: {
        const refDayMs = getUTCCivilDayStartMs(referenceDate);
        const candidate = customDates.find((d: Date) => {
          const dayMs = getUTCCivilDayStartMs(d);
          return hasReferenceLastSpawn ? dayMs > refDayMs : dayMs >= refDayMs;
        });
        return candidate ? toRecurrentUTC(candidate) : null;
      }

      case RecurrentFrequency.ALWAYS:
        return addDaysUTC(referenceDate, config.interval);

      case RecurrentFrequency.ONCE: {
        const todayLocal = fromRecurrentUTC(new Date());
        if (hasReferenceLastSpawn) {
          const nextDay = addDaysUTC(referenceDate, 1);
          return nextDay.getTime() > todayLocal.getTime() ? nextDay : toRecurrentUTC(todayLocal);
        }
        if (dueDate) {
          return fromRecurrentUTC(dueDate);
        }
        const start = recurrenceStart ? fromRecurrentUTC(recurrenceStart) : todayLocal;
        return start.getTime() > todayLocal.getTime() ? toRecurrentUTC(start) : toRecurrentUTC(todayLocal);
      }

      default:
        return null;
    }
  };

  // 4. Final safety limit check (double validation; inclusive end day)
  const safetyLimit = getSafetyLimitDate(template);
  let nextDate: Date | null = null;
  const existingInstances = await getTasksByParentId(template.id);
  const isDuplicateDate = (candidate: Date): boolean => existingInstances.some(t => {
    if (t.type !== TaskType.RECURRENT_INSTANCE || !t.dueDate) return false;
    return utcCalendarDayKey(t.dueDate) === utcCalendarDayKey(candidate);
  });

  const maxAttempts = config.type === RecurrentFrequency.CUSTOM
    ? Math.max(customDates.length + 24, 24)
    : 100;

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const candidate = getNextCandidate();

    if (!candidate) {
      const isCustomNoMoreDates = config.type === RecurrentFrequency.CUSTOM;
      return {
        instance: null,
        errorCode: isCustomNoMoreDates ? SpawnErrorCode.NO_MORE_CUSTOM_DATES : SpawnErrorCode.INVALID_FREQUENCY_CONFIG,
        errorMessage: isCustomNoMoreDates
          ? 'No more custom dates available.'
          : 'No valid next occurrence for this frequency pattern.'
      };
    }

    if (
      safetyLimit &&
      getUTCCivilDayStartMs(candidate) > getUTCCivilDayStartMs(safetyLimit)
    ) {
      return {
        instance: null,
        errorCode: SpawnErrorCode.SAFETY_LIMIT_EXCEEDED,
        errorMessage: 'Beyond safety limit date.'
      };
    }

    if (isDuplicateDate(candidate)) {
      referenceDate = fromRecurrentUTC(candidate);
      hasReferenceLastSpawn = true;
      continue;
    }

    nextDate = candidate;
    break;
  }

  if (!nextDate) {
    return {
      instance: null,
      errorCode: SpawnErrorCode.INSTANCE_ALREADY_EXISTS,
      errorMessage: 'No valid next occurrence. Next dates may already be used.'
    };
  }

  const nextDateLocal = forceDate
    ? new Date(Date.UTC(nextDate.getUTCFullYear(), nextDate.getUTCMonth(), nextDate.getUTCDate()))
    : fromRecurrentUTC(nextDate);
  const useUtcScheduleClock = Boolean(forceDate || scheduledStartOverride);
  // 6. Derive scheduled times aligned to nextDate
  const templateStartValue = getTaskScheduledStart(template);
  const templateEndValue = getTaskScheduledEnd(template);
  const templateStart = templateStartValue ? new Date(templateStartValue) : null;
  const templateEnd = templateEndValue ? new Date(templateEndValue) : null;
  let scheduledStart: Date | undefined;
  let scheduledEnd: Date | undefined;

  if (templateStart) {
    scheduledStart = new Date(nextDateLocal);
    if (useUtcScheduleClock) {
      scheduledStart.setUTCHours(templateStart.getUTCHours(), templateStart.getUTCMinutes(), templateStart.getUTCSeconds(), 0);
    } else {
      scheduledStart.setHours(templateStart.getHours(), templateStart.getMinutes(), templateStart.getSeconds(), 0);
    }
    const durationMs = templateEnd && templateStart ? templateEnd.getTime() - templateStart.getTime() : 0;
    if (durationMs > 0) {
      scheduledEnd = new Date(scheduledStart.getTime() + durationMs);
    }
  } else if (templateEnd) {
    scheduledEnd = new Date(nextDateLocal);
    if (useUtcScheduleClock) {
      scheduledEnd.setUTCHours(templateEnd.getUTCHours(), templateEnd.getUTCMinutes(), templateEnd.getUTCSeconds(), 0);
    } else {
      scheduledEnd.setHours(templateEnd.getHours(), templateEnd.getMinutes(), templateEnd.getSeconds(), 0);
    }
  }

  if (scheduledStartOverride) {
    const derivedStart = scheduledStart ?? nextDateLocal;
    const shiftMs = scheduledStartOverride.getTime() - derivedStart.getTime();
    if (scheduledEnd) scheduledEnd = new Date(scheduledEnd.getTime() + shiftMs);
    scheduledStart = new Date(scheduledStartOverride);
  }

  // 7. Spawn the instance
  const formattedDate = formatRecurrentInstanceDateTag(nextDateLocal, frequencyConfig);
  const refs = await getTemplateLinkReferences(template);
  const instance: Task = {
    ...getCanonicalSpawnBase(template),
    id: uuid(),
    name: toKebabEntityName(`${template.name}-${formattedDate}`),
    type: TaskType.RECURRENT_INSTANCE,
    schedule: {
      dueDate: toRecurrentUTC(nextDateLocal),
      ...(scheduledStart ? { scheduledStart: toRecurrentUTC(scheduledStart) } : {}),
      ...(scheduledEnd ? { scheduledEnd: toRecurrentUTC(scheduledEnd) } : {}),
    },
    parentId: template.id,
    ownerIds: refs.owners.length > 0 ? refs.owners : (template.ownerIds || []),
    ...(refs.siteId ? { siteId: refs.siteId } : {}),
    ...(refs.targetSiteId ? { targetSiteId: refs.targetSiteId } : {}),
    ...(refs.counterparty ? { __counterparty: refs.counterparty } : {}),
    context: buildCanonicalInstanceContext(template, template.id),
    createdAt: new Date(),
    updatedAt: new Date(),
    order: nextDateLocal.getTime(),
    // Never inherit terminal / completion DNA from the template (breaks DONE logs, finrecs, archive).
    status: TaskStatus.CREATED,
    progress: { percentage: 0 },
    lifecycle: {},
  };

  return {
    instance,
    errorCode: undefined,
    errorMessage: undefined,
  };
}

/**
 * Updates a template's lastSpawnedDate field.
 */
export async function updateTemplateLastSpawnedDate(
  templateId: string,
  spawnDate: Date
): Promise<void> {
  const template = await getTaskById(templateId);
  if (!template) return;

  await upsertTask({
    ...template,
    context: {
      ...(template.context || {}),
      recurrence: {
        ...(template.context?.recurrence || {}),
        lastSpawnedDate: toRecurrentUTC(spawnDate),
      },
    },
    updatedAt: new Date()
  }, { skipWorkflowEffects: true });
}

/**
 * Resets a template's spawn state.
 */
export async function resetTemplateSpawnState(templateId: string): Promise<void> {
  const template = await getTaskById(templateId);
  if (!template) return;

  await upsertTask({
    ...template,
    context: {
      ...(template.context || {}),
      recurrence: {
        ...(template.context?.recurrence || {}),
        lastSpawnedDate: undefined,
      },
    },
    updatedAt: new Date()
  }, { skipWorkflowEffects: true });
}

/**
 * Checks if a template is eligible for spawning.
 */
export async function canSpawnMoreInstances(template: Task): Promise<boolean> {
  const result = await validateSpawnOperation(template);
  return result.isValid;
}

// ============================================================================
// Legacy bulk recurrence helpers (kept for potential future use)
// NOTE: These are not used by the current JIT spawn path and should not be
// called from new code without a clear migration strategy.
// ============================================================================

export interface RecurrentTaskConfig {
  type: RecurrentFrequency;
  interval: number;
  daysOfWeek?: number[];
  dayOfMonth?: number;
  customDays?: Date[];
  stopsAfter?: {
    type: 'times' | 'date';
    value: number | Date;
  };
  repeatMode: 'after_done' | 'periodically';
}

/**
 * Creates a Recurrent Group (folder/container)
 */
export function createRecurrentGroup(
  name: string,
  description: string,
  station: string,
  parentId?: string | null
): Task {
  return {
    id: uuid(),
    name,
    description,
    type: TaskType.RECURRENT_GROUP,
    status: TaskStatus.NONE,
    priority: TaskPriority.NORMAL,
    station: station as any,
    order: 0,
    parentId: parentId || null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ownerIds: [],
  };
}

/**
 * Creates a Recurrent Template (sets frequency pattern)
 */
export function createRecurrentTemplate(
  name: string,
  description: string,
  station: string,
  parentId: string | null,
  frequencyConfig: FrequencyConfig
): Task {
  return {
    id: uuid(),
    name,
    description,
    type: TaskType.RECURRENT_TEMPLATE,
    status: TaskStatus.CREATED,
    priority: TaskPriority.NORMAL,
    station: station as any,
    progress: 0,
    order: 0,
    parentId,
    context: {
      recurrence: {
        frequencyConfig,
      },
    },
    cost: 0,
    revenue: 0,
    rewards: { points: { xp: 0, rp: 0, fp: 0, hp: 0 } },
    createdAt: new Date(),
    updatedAt: new Date(),
    ownerIds: [],
  };
}

/**
 * Spawns a Recurrent Instance from a template
 */
export function spawnRecurrentInstance(
  template: Task,
  dueDate: Date
): Task {
  const formattedDate = formatRecurrentInstanceDateTag(dueDate, getTaskFrequencyConfig(template));
  const instanceOrder = dueDate.getTime();
  return {
    ...getCanonicalSpawnBase(template),
    id: uuid(),
    name: toKebabEntityName(`${template.name}-${formattedDate}`),
    type: TaskType.RECURRENT_INSTANCE,
    schedule: { dueDate: toRecurrentUTC(dueDate) },
    parentId: template.id, // Instance points to its template
    ownerIds: template.ownerIds || [],
    context: buildCanonicalInstanceContext(template, template.id),
    createdAt: new Date(),
    updatedAt: new Date(),
    order: instanceOrder,
    status: TaskStatus.CREATED,
    progress: { percentage: 0 },
    lifecycle: {},
  };
}



/**
 * Gets all tasks in a recurrent hierarchy
 */
export async function getRecurrentHierarchy(parentId: string): Promise<{
  parent: Task | null;
  templates: Task[];
  instances: Task[];
}> {
  const [parent, children] = await Promise.all([
    getTaskById(parentId),
    getTasksByParentId(parentId)
  ]);

  const templates = children.filter(t => getTaskIsTemplate(t));
  const instances = children.filter(t => t.type === TaskType.RECURRENT_INSTANCE);

  return { parent, templates, instances };
}

/**
 * Archives completed instances (for monthly close)
 */
export async function archiveCompletedInstances(parentId: string): Promise<Task[]> {
  const children = await getTasksByParentId(parentId);
  const instances = children.filter((t: Task) =>
    t.type === TaskType.RECURRENT_INSTANCE &&
    (t.status === TaskStatus.DONE || t.status === TaskStatus.COLLECTED)
  );

  // Update instances to collected status (Archived)
  const updatedInstances = instances.map(instance => ({
    ...instance,
    status: TaskStatus.COLLECTED as any,
    updatedAt: new Date()
  } as Task));

  await Promise.all(
    updatedInstances.map(updated => upsertTask(updated, { skipWorkflowEffects: true }))
  );

  return updatedInstances;
}


/** All tasks whose parent chain starts under `rootParentId` (direct and nested children). */
export async function getDescendantTasks(rootParentId: string): Promise<Task[]> {
  const out: Task[] = [];
  const walk = async (parentId: string) => {
    const children = await getTasksByParentId(parentId);
    for (const c of children) {
      out.push(c);
      await walk(c.id);
    }
  };
  await walk(rootParentId);
  return out;
}

/** Delete children before parents when removing an active subtree (only tasks in `active`). */
export function orderTasksForDeletion(active: Task[]): Task[] {
  const remaining = new Set(active.map((t) => t.id));
  const byId = new Map(active.map((t) => [t.id, t] as const));
  const order: Task[] = [];
  while (remaining.size > 0) {
    let picked: string | null = null;
    for (const id of remaining) {
      const hasChildStillInSet = [...remaining].some(
        (cid) => cid !== id && byId.get(cid)?.parentId === id
      );
      if (!hasChildStillInSet) {
        picked = id;
        break;
      }
    }
    if (!picked) {
      console.warn('[orderTasksForDeletion] Could not find leaf; breaking potential cycle');
      picked = [...remaining][0];
    }
    remaining.delete(picked);
    order.push(byId.get(picked)!);
  }
  return order;
}

/**
 * Before removing **any** parent task from storage (mission node, recurrent group, template, etc.):
 * - Done / Collected / isCollected descendants are never deleted; `parentId` is cleared (orphans for reparenting).
 * - If `cascadeDeleteActiveChildren` is false, all other descendants are orphaned the same way.
 * - If true, active descendants are removed via `removeTask` (deepest first); history-terminal rows are only orphaned.
 */
export async function prepareTaskSubtreeBeforeParentRemoval(
  root: Task,
  opts: { cascadeDeleteActiveChildren: boolean }
): Promise<void> {
  const descendants = await getDescendantTasks(root.id);
  if (descendants.length === 0) return;
  const terminal = descendants.filter(isTaskHistoryTerminal);
  const active = descendants.filter((t) => !isTaskHistoryTerminal(t));

  for (const t of terminal) {
    const fresh = await getTaskById(t.id);
    if (!fresh || fresh.parentId == null) continue;
    await upsertTask({ ...fresh, parentId: null }, { skipWorkflowEffects: true });
  }

  if (!opts.cascadeDeleteActiveChildren) {
    for (const t of active) {
      const fresh = await getTaskById(t.id);
      if (!fresh || fresh.parentId == null) continue;
      await upsertTask({ ...fresh, parentId: null }, { skipWorkflowEffects: true });
    }
    return;
  }

  const { removeTask } = await import('@/data-store/datastore');
  const ordered = orderTasksForDeletion(active);
  for (const t of ordered) {
    const still = await getTaskById(t.id);
    if (!still) continue;
    await removeTask(still.id, { cascadeDeleteActiveChildren: true });
  }
}

// ============================================================================
// SOFT DELETE PROTOCOL - Status-based deletion with origin tracking
// ============================================================================

/**
 * Cascades status change from template to its instances
 */
export async function cascadeStatusToInstances(
  templateId: string,
  newStatus: string,
  oldStatus: string
): Promise<{ updated: Task[], count: number }> {
  // Check effects registry to prevent duplicate cascade operations
  const effectKey = `task:${templateId}:cascadeStatus:${newStatus}`;
  const claim = await acquireEffectClaim({ idempotencyKey: effectKey, ownerId: 'workflow', commandId: 'cmd', leaseSeconds: 60 });
    if (!claim) {
    console.log(`[cascadeStatusToInstances] Cascade already applied for template ${templateId} to ${newStatus}`);
    return { updated: [], count: 0 };
  }

  const children = await getTasksByParentId(templateId);
  const instances = children.filter((t: Task) =>
    t.type === TaskType.RECURRENT_INSTANCE &&
    t.status !== newStatus // Only update instances that don't already have the target status
  );

  const updatedInstances = instances.map(instance => ({
    ...instance,
    status: newStatus as any,
    updatedAt: new Date()
  } as Task));

  await Promise.all(
    updatedInstances.map(async (updated) => {
      await upsertTask(updated, { skipWorkflowEffects: true });

      // Log status change for each instance with cascade context
      const oldStatus = instances.find(i => i.id === updated.id)?.status;
      const cascadeStatusEvent = getTaskStatusLifecycleEvent(newStatus);
      if (cascadeStatusEvent) {
        await appendEntityLog(EntityType.TASK, updated.id, cascadeStatusEvent, {
          oldStatus,
          newStatus: newStatus,
          name: updated.name,
          cascadedFrom: templateId,
          transition: `${oldStatus} → ${newStatus}`,
          changedAt: new Date().toISOString()
        });
      }
    })
  );

  // Mark effect to prevent duplicate operations
  await resolveEffectClaim({ idempotencyKey: effectKey, leaseToken: claim.leaseToken, status: EffectClaimStatus.COMPLETED });
  console.log(`[cascadeStatusToInstances] ✅ Cascaded ${updatedInstances.length} instances to ${newStatus}`);

  return { updated: updatedInstances, count: updatedInstances.length };
}

/**
 * Gets count of instances that are not at the target status
 */
export async function getUndoneInstancesCount(templateId: string, targetStatus: string): Promise<number> {
  const children = await getTasksByParentId(templateId);
  return children.filter(t =>
    t.type === TaskType.RECURRENT_INSTANCE &&
    t.status !== targetStatus
  ).length;
}

/**
 * Reverses cascade status change from template to its instances (uncascade)
 */
export async function uncascadeStatusFromInstances(
  templateId: string,
  revertToStatus: string
): Promise<{ reverted: Task[], count: number }> {
  // Check effects registry to prevent duplicate uncascade operations
  const effectKey = `task:${templateId}:uncascadeStatus:${revertToStatus}`;
  const claim = await acquireEffectClaim({ idempotencyKey: effectKey, ownerId: 'workflow', commandId: 'cmd', leaseSeconds: 60 });
    if (!claim) {
    console.log(`[uncascadeStatusFromInstances] Uncascade already applied for template ${templateId} to ${revertToStatus}`);
    return { reverted: [], count: 0 };
  }

  const children = await getTasksByParentId(templateId);
  const instances = children.filter(t =>
    t.type === TaskType.RECURRENT_INSTANCE &&
    t.status !== revertToStatus // Only revert instances that don't already have the target status
  );

  const revertedInstances = instances.map(instance => ({
    ...instance,
    status: revertToStatus as any,
    updatedAt: new Date()
  } as Task));

  await Promise.all(
    revertedInstances.map(async (updated) => {
      await upsertTask(updated, { skipWorkflowEffects: true });

      // Log status reversal for each instance with uncascade context
      const oldStatus = instances.find(i => i.id === updated.id)?.status;
      const uncascadeStatusEvent = getTaskStatusLifecycleEvent(revertToStatus);
      if (uncascadeStatusEvent) {
        await appendEntityLog(EntityType.TASK, updated.id, uncascadeStatusEvent, {
          oldStatus,
          newStatus: revertToStatus,
          name: updated.name,
          uncascadedFrom: templateId,
          transition: `${oldStatus} → ${revertToStatus}`,
          changedAt: new Date().toISOString()
        });
      }
    })
  );

  // Mark effect to prevent duplicate operations
  await resolveEffectClaim({ idempotencyKey: effectKey, leaseToken: claim.leaseToken, status: EffectClaimStatus.COMPLETED });
  console.log(`[uncascadeStatusFromInstances] ✅ Reverted ${revertedInstances.length} instances to ${revertToStatus}`);

  return { reverted: revertedInstances, count: revertedInstances.length };
}

/**
 * Comprehensive validation for recurrent template spawn operations.
 */
export async function validateSpawnOperation(template: Task): Promise<ValidationResult> {
  // 1. Check template type
  if (template.type !== TaskType.RECURRENT_TEMPLATE) {
    return {
      isValid: false,
      errorCode: SpawnErrorCode.INVALID_TYPE,
      errorMessage: 'Not a RECURRENT_TEMPLATE'
    };
  }

  // 1.5. Check template name
  if (!template.name || !template.name.trim()) {
    return {
      isValid: false,
      errorCode: 'NO_NAME' as SpawnErrorCode,
      errorMessage: 'Template must have a name to spawn instances'
    };
  }

  // 2. Check frequency configuration
  const config = getTaskFrequencyConfig(template);
  if (!config) {
    return {
      isValid: false,
      errorCode: SpawnErrorCode.NO_FREQUENCY_CONFIG,
      errorMessage: 'Template has no repeat configuration'
    };
  }

  // 3. Validate frequency config structure
  const freqValidation = validateFrequencyConfig(config);
  if (!freqValidation.isValid) {
    return {
      isValid: false,
      errorCode: SpawnErrorCode.INVALID_FREQUENCY_CONFIG,
      errorMessage: freqValidation.error
    };
  }

  // 4. Check stop conditions
  // (removed ONCE frequency check to allow manual spawning)

  // Check stopsAfter times
  const explicitLimit = config.stopsAfter?.type === 'times' ? (config.stopsAfter.value as number) : Infinity;
  const HARD_SAFETY_LIMIT = 1000;
  const effectiveLimit = Math.min(explicitLimit, HARD_SAFETY_LIMIT);

  if (effectiveLimit !== Infinity) {
    const existingInstances = await getTasksByParentId(template.id);
    const instanceCount = existingInstances.filter(t => t.type === TaskType.RECURRENT_INSTANCE).length;
    if (instanceCount >= effectiveLimit) {
      return {
        isValid: false,
        errorCode: SpawnErrorCode.STOP_TIMES_REACHED,
        errorMessage: instanceCount >= HARD_SAFETY_LIMIT 
          ? `Hard safety limit of ${HARD_SAFETY_LIMIT} instances reached.`
          : `Maximum ${explicitLimit} instances reached.`
      };
    }
  }

  // Check safety limit
  const safetyLimit = getSafetyLimitDate(template);
  if (safetyLimit) {
    const lastSpawnedDate = getTaskLastSpawnedDate(template);
    const lastSpawnedDay = lastSpawnedDate
      ? getUTCCivilDayStartMs(lastSpawnedDate)
      : null;
    const safetyLimitDay = getUTCCivilDayStartMs(safetyLimit);

    if (lastSpawnedDay !== null && lastSpawnedDay > safetyLimitDay) {
      return {
        isValid: false,
        errorCode: SpawnErrorCode.SAFETY_LIMIT_EXCEEDED,
        errorMessage: 'Beyond safety limit date'
      };
    }
  }

  // For CUSTOM, check remaining dates
  if (config.type === RecurrentFrequency.CUSTOM) {
    if (!config.customDays || config.customDays.length === 0) {
      return {
        isValid: false,
        errorCode: SpawnErrorCode.NO_CUSTOM_DAYS,
        errorMessage: 'No custom dates configured'
      };
    }

    const referenceSource =
      getTaskLastSpawnedDate(template) ??
      getTaskRecurrenceStart(template) ??
      getTaskDueDate(template) ??
      new Date();
    const refDayMs = getUTCCivilDayStartMs(
      referenceSource instanceof Date ? referenceSource : new Date(referenceSource)
    );
    const hasLastSpawn = Boolean(getTaskLastSpawnedDate(template));

    const customDates = config.customDays
      .map((d: any) => (d instanceof Date ? d : new Date(d)))
      .filter((d: Date) => !isNaN(d.getTime()))
      .sort((a: Date, b: Date) => getUTCCivilDayStartMs(a) - getUTCCivilDayStartMs(b));

    const nextDate = customDates.find((d: Date) => {
      const dayMs = getUTCCivilDayStartMs(d);
      return hasLastSpawn ? dayMs > refDayMs : dayMs >= refDayMs;
    });
    if (!nextDate) {
      return {
        isValid: false,
        errorCode: SpawnErrorCode.NO_MORE_CUSTOM_DATES,
        errorMessage: 'All custom dates used'
      };
    }

    if (
      safetyLimit &&
      getUTCCivilDayStartMs(nextDate) > getUTCCivilDayStartMs(safetyLimit)
    ) {
      return {
        isValid: false,
        errorCode: SpawnErrorCode.CUSTOM_DATE_BEYOND_LIMIT,
        errorMessage: 'Next custom date exceeds safety limit'
      };
    }
  }

  return { isValid: true };
}

/** Resolve the template's canonical links (counterparty, owners, sites) for spawning. */
async function getTemplateLinkReferences(template: Task) {
  const links = await getLinksFor({ type: EntityType.TASK, id: template.id });
  
  const owners = links
    .filter((l: any) => l.linkType === LinkType.TASK_CHARACTER && l.relationship === 'owner')
    .map((l: any) => l.target.id);
    
  const siteLink = links.find((l: any) => l.linkType === LinkType.TASK_SITE && l.relationship === 'performed-at');
  const targetSiteLink = links.find((l: any) => l.linkType === LinkType.TASK_SITE && l.relationship === 'target-location');
  
  const counterpartyLink = links.find((candidate: any) =>
    candidate.linkType === LinkType.TASK_CHARACTER &&
    String(candidate.target?.type || '').toLowerCase() === String(EntityType.CHARACTER).toLowerCase() &&
    ['customer', 'beneficiary'].includes(String(candidate.relationship || '').toLowerCase()) &&
    Boolean(candidate.target?.id)
  );

  let counterparty = null;
  if (counterpartyLink?.target?.id) {
    counterparty = {
      id: counterpartyLink.target.id,
      role: String(counterpartyLink.relationship).toLowerCase() === 'beneficiary' ? 'beneficiary' : 'customer',
    };
  }

  return {
    owners,
    siteId: siteLink?.target?.id || null,
    targetSiteId: targetSiteLink?.target?.id || null,
    counterparty
  };
}

function buildCanonicalInstanceContext(template: Task, originTemplateId: string) {
  const source: any = template.context || {};
  const context: any = {
    recurrence: {
      ...(source.recurrence || {}),
      frequencyConfig: undefined,
      originTemplateId,
    },
  };
  const productionPlan = source.productionPlan;
  if (productionPlan && (productionPlan.outputItemType || productionPlan.outputItemName || (template as any).outputItemId)) {
    context.productionPlan = productionPlan;
  }
  if (source.newCustomerName) context.newCustomerName = source.newCustomerName;
  if (source.rewardIntent && Object.values(source.rewardIntent.points || {}).some((value: unknown) => Number(value) > 0)) {
    context.rewardIntent = source.rewardIntent;
  }
  if (source.financialIntent?.costIntent || source.financialIntent?.revenueIntent) {
    context.financialIntent = source.financialIntent;
  }
  return context;
}

function getCanonicalSpawnBase(template: Task): Record<string, unknown> {
  const raw = template as any;
  const {
    links, isCollected, frequencyConfig,
    doneAt: _doneAt, collectedAt: _collectedAt, lifecycle: _lifecycle,
    newCustomerName, jungleCoins, rewards,
    outputItemType, outputItemSubType, outputQuantity, outputUnitCost,
    outputItemName, outputItemPrice, outputItemCollection, outputItemStatus,
    isNewItem, isSold, isNotPaid, isNotCharged, playerCharacterId,
    ...base
  } = raw;
  if (base.siteId == null) delete base.siteId;
  if (base.targetSiteId == null) delete base.targetSiteId;
  if (!base.outputItemId) delete base.outputItemId;
  delete base.ownerIds;
  return base;
}

