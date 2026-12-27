// @ts-nocheck
// app/api/tasks/route.ts
import { NextResponse, NextRequest } from 'next/server';
import { v4 as uuid } from 'uuid';
import type { Task, TaskCommandInputV1 } from '@/types/entities';
import { TaskType, TaskStatus, TaskPriority, LinkType, EntityType } from '@/types/enums';
import { getAllTasks, getActiveTasks, upsertTask, getTasksForMonth, getTaskById } from '@/data-store/datastore';
import { requireAdminAuth, requireAdminOrM2MAuth } from '@/lib/api-auth';
// UTC STANDARDIZATION: Using new UTC utilities
import { getUTCNow, endOfMonthUTC } from '@/lib/utils/utc-utils';
import { parseDateToUTC } from '@/lib/utils/date-parsers';
import { hasNonZeroTaskPoints, validateTaskRewardStatus } from '@/lib/task-reward-validation';
import { getAutomationTaskId, getRegisteredAutomation } from '@/workflows/automation/automation-registry';
import { entityNameValidationError } from '@/lib/utils/entity-name';
import { normalizeTaskCounterpartyCommand } from '@/lib/utils/task-counterparty-command';
import { getLinksFor } from '@/links/link-registry';

/** Automation is a persistent runnable definition. Its implementation is selected by the server registry. */
function validateAutomationDefinition(taskBody: Record<string, any>): { error: string } | null {
  if (taskBody.type !== TaskType.AUTOMATION) return null;

  if (typeof taskBody.description !== 'string' || taskBody.description.trim() === '') {
    return { error: 'Automation tasks require an exact execution description.' };
  }

  const automation = taskBody.context?.automation;
  if (!automation || typeof automation !== 'object' || Array.isArray(automation)) {
    return { error: 'Automation tasks require context.automation.' };
  }

  const allowed = new Set(['automationType', 'automationName']);
  const unknown = Object.keys(automation).filter((key) => !allowed.has(key));
  if (unknown.length > 0) {
    return { error: `Unknown automation field(s): ${unknown.join(', ')}` };
  }

  if (!getRegisteredAutomation(automation.automationType, automation.automationName)) {
    return { error: 'Unknown registered automation type/name pair.' };
  }

  const allowedStatuses = new Set([
    TaskStatus.CREATED,
    TaskStatus.ON_HOLD,
    TaskStatus.IN_PROGRESS,
    TaskStatus.FINISHING,
    TaskStatus.DONE,
    TaskStatus.FAILED,
  ]);
  if (taskBody.status !== undefined && !allowedStatuses.has(taskBody.status)) {
    return { error: 'Automation tasks cannot use status none or collected.' };
  }
  return null;
}

// Force dynamic rendering - this route accesses cookies
export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  if (!(await requireAdminAuth(req))) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const params = req.nextUrl.searchParams;
  const monthParam = params.get('month');
  const yearParam = params.get('year');

  const normalizeYear = (y: string | null): number | null => {
    if (!y) return null;
    const n = parseInt(y, 10);
    if (isNaN(n)) return null;
    // Accept YY or YYYY
    if (n < 100) return 2000 + n;
    return n;
  };

  const parseMonth = (m: string | null): number | null => {
    if (!m) return null;
    const n = parseInt(m, 10);
    if (isNaN(n) || n < 1 || n > 12) return null;
    return n;
  };

  const month = parseMonth(monthParam);
  const year = normalizeYear(yearParam);

  try {
    let data: Task[];
    if (month && year) {
      data = await getTasksForMonth(year, month);
    } else {
      // Default: Return ALL active tasks (not collected)
      // This supports the "Active Task Tree" view which is not time-bound
      data = await getActiveTasks();
    }
    return NextResponse.json(data);
  } catch (error) {
    return NextResponse.json({ error: 'Failed to fetch tasks' }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  if (!(await requireAdminOrM2MAuth(req))) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  try {
    const body = await req.json();
    const legacyTimestampFields = ['doneAt', 'collectedAt'].filter((field) =>
      Object.prototype.hasOwnProperty.call(body, field)
    );
    if (legacyTimestampFields.length > 0) {
      return NextResponse.json({
        error: 'Task timestamps must use the canonical lifecycle.doneAt and lifecycle.collectedAt fields.',
        legacyFields: legacyTimestampFields,
      }, { status: 400 });
    }
    const retiredCounterpartyFields = ['characterId', 'counterpartyCharacterId', 'counterpartyRole', 'customerCharacterRole'];
    const suppliedRetiredFields = retiredCounterpartyFields.filter((field) =>
      Object.prototype.hasOwnProperty.call(body, field)
    );
    const hasRetiredCounterpartyContext = Object.prototype.hasOwnProperty.call(body.context || {}, 'counterparty');
    if (suppliedRetiredFields.length > 0 || hasRetiredCounterpartyContext) {
      return NextResponse.json({
        error: 'Task counterparty data must use the canonical __counterparty command input.',
        retiredFields: [
          ...suppliedRetiredFields,
          ...(hasRetiredCounterpartyContext ? ['context.counterparty'] : []),
        ],
      }, { status: 400 });
    }
    let normalizedCounterparty;
    try {
      normalizedCounterparty = normalizeTaskCounterpartyCommand(body.__counterparty);
    } catch (error) {
      return NextResponse.json({ error: error instanceof Error ? error.message : 'TASK_COUNTERPARTY_INVALID' }, { status: 400 });
    }
    const { skipDuplicateCheck, ...taskData } = body as { skipDuplicateCheck?: boolean } & Record<string, unknown>;
    const taskBody = taskData as unknown as TaskCommandInputV1;
    const isStructuralGroup = taskBody.type === TaskType.MISSION_GROUP || taskBody.type === TaskType.RECURRENT_GROUP;
    const automationValidation = validateAutomationDefinition(taskBody as any);
    if (automationValidation) return NextResponse.json(automationValidation, { status: 400 });
    const automationDefinition = taskBody.type === TaskType.AUTOMATION
      ? getRegisteredAutomation(taskBody.context?.automation?.automationType, taskBody.context?.automation?.automationName)
      : null;
    const cleanTaskBody = { ...(taskBody as unknown as Record<string, unknown>) } as Record<string, unknown>;
    if (Object.prototype.hasOwnProperty.call(body, '__counterparty')) {
      cleanTaskBody.__counterparty = normalizedCounterparty;
    }
    if (isStructuralGroup) {
      // TaskGroupV1 is a logical container: no executable progress, schedule,
      // or lifecycle. Normalize legacy/UI writes at the canonical API boundary.
      cleanTaskBody.status = TaskStatus.NONE;
      delete cleanTaskBody.progress;
      delete cleanTaskBody.schedule;
      delete cleanTaskBody.dueDate;
      delete cleanTaskBody.scheduledStart;
      delete cleanTaskBody.scheduledEnd;
      delete cleanTaskBody.lifecycle;
    }
    const requestedOwnerIds = Array.isArray(taskBody.ownerIds) ? taskBody.ownerIds : undefined;

    // These fields are compatibility inputs only. New Task writes use the
    // canonical schedule/context facets and canonical Links.
    delete cleanTaskBody.links;
    delete cleanTaskBody.dueDate;
    delete cleanTaskBody.frequencyConfig;
    delete cleanTaskBody.isCollected;
    delete cleanTaskBody.ownerIds;
    // Relationship identity is persisted only through TASK_CHARACTER.

    if (cleanTaskBody.description === '') delete cleanTaskBody.description;
    // Preserve explicit null relationship inputs. The canonical task workflow
    // uses null to remove an existing parent/site/target-site Link; deleting
    // these keys here would make an edit silently preserve the old Link.
    if (cleanTaskBody.parentId === undefined) delete cleanTaskBody.parentId;
    if (cleanTaskBody.siteId === undefined) delete cleanTaskBody.siteId;
    if (cleanTaskBody.targetSiteId === undefined) delete cleanTaskBody.targetSiteId;

    const rawContext = (taskBody.context || {}) as Record<string, any>;
    const rawProductionPlan = rawContext.productionPlan;
    const hasProductionIntent = Boolean(
      rawProductionPlan && (
        rawProductionPlan.outputItemType ||
        rawProductionPlan.outputItemName ||
        (taskBody as any).outputItemId
      )
    );
    const rewardPoints = (rawContext.rewardIntent?.points || null) as Record<string, unknown> | null;
    const hasRewardIntent = Boolean(
      rewardPoints && hasNonZeroTaskPoints(rewardPoints)
    );
    const normalizedContext = { ...rawContext };
    delete normalizedContext.schemaVersion;
    if (!hasProductionIntent) delete normalizedContext.productionPlan;
    if (!hasRewardIntent) delete normalizedContext.rewardIntent;
    else if (normalizedContext.rewardIntent) {
      // Task points belong to the owner's Player relationship. These fields
      // belonged to retired reward-recipient experiments. The
      const {
        ...canonicalRewardIntent
      } = normalizedContext.rewardIntent;
      normalizedContext.rewardIntent = canonicalRewardIntent;
    }
    if (normalizedContext.financialIntent) {
      const financialIntent = normalizedContext.financialIntent as Record<string, any>;
      const normalizedFinancialIntent: Record<string, any> = {};
      for (const key of ['costIntent', 'revenueIntent']) {
        const money = financialIntent[key];
        if (money && String(money.minorUnits) !== '0') {
          normalizedFinancialIntent[key] = money;
        }
      }
      if (Object.keys(normalizedFinancialIntent).length > 0) {
        normalizedContext.financialIntent = normalizedFinancialIntent;
      } else {
        delete normalizedContext.financialIntent;
      }
    }

    // Normalize frequencyConfig.customDays to parsed UTC instants (preserve client civil day)
    let normalizedFrequencyConfig = taskBody.frequencyConfig;
    if (normalizedFrequencyConfig?.customDays && Array.isArray(normalizedFrequencyConfig.customDays)) {
      normalizedFrequencyConfig = {
        ...normalizedFrequencyConfig,
        customDays: normalizedFrequencyConfig.customDays.map((day: any) => {
          if (day instanceof Date) {
            return new Date(day.getTime());
          }
          if (typeof day === 'string') {
            try {
              return parseDateToUTC(day);
            } catch {
              return null;
            }
          }
          return day;
        }).filter((day: any) => day instanceof Date && !isNaN(day.getTime())) as Date[]
      };
    }

    if (normalizedFrequencyConfig?.stopsAfter?.type === 'date' && normalizedFrequencyConfig.stopsAfter.value) {
      try {
        const dateValue = typeof normalizedFrequencyConfig.stopsAfter.value === 'string'
          ? parseDateToUTC(normalizedFrequencyConfig.stopsAfter.value)
          : normalizedFrequencyConfig.stopsAfter.value;

        if (dateValue && !isNaN(dateValue.getTime())) {
          normalizedFrequencyConfig.stopsAfter.value = new Date(dateValue.getTime());
        }
      } catch {
        // Invalid date, leave as is
      }
    }

    const requestedId = typeof taskBody.id === 'string' && taskBody.id.trim() ? taskBody.id.trim() : undefined;
    const id = automationDefinition
      ? getAutomationTaskId(automationDefinition.automationName)
      : requestedId || uuid();
    if (automationDefinition && requestedId && requestedId !== id) {
      const requestedTask = await getTaskById(requestedId);
      if (requestedTask) {
        return NextResponse.json({
          error: 'Automation Task IDs are fixed by their registered automation name.',
          expectedTaskId: id,
        }, { status: 409 });
      }
    }
    const existingTask = await getTaskById(id);
    const nameError = entityNameValidationError(taskBody.name, existingTask?.name, !existingTask);
    if (nameError) return NextResponse.json({ error: nameError }, { status: 400 });
    if (automationDefinition && existingTask && requestedId !== id) {
      return NextResponse.json({
        error: 'This registered Automation Task already exists. Edit the existing task instead of creating another.',
        taskId: id,
      }, { status: 409 });
    }
    // A structural group cannot silently replace an existing occurrence.
    // The normalization below clears completion state, which the task
    // workflow treats as uncompletion and uses to reverse completion effects.
    if (isStructuralGroup) {
      const hasNonZeroFinancialIntent = (context: Task['context'] | undefined) =>
        ['costIntent', 'revenueIntent'].some((key) => {
          const amount = context?.financialIntent?.[key as 'costIntent' | 'revenueIntent'];
          return amount != null && Number(amount.minorUnits) !== 0;
        });
      const requestedFinancialIntent = hasNonZeroFinancialIntent(taskBody.context);
      const existingFinancialIntent = hasNonZeroFinancialIntent(existingTask?.context);
      const existingLinks = existingTask
        ? await getLinksFor({ type: EntityType.TASK, id })
        : [];
      const hasFinancialLink = existingLinks.some((link) =>
        link.linkType === LinkType.TASK_FINREC || link.linkType === LinkType.FINREC_TASK
      );
      const hasOccurrenceState = Boolean(existingTask) && (
        existingTask!.status !== TaskStatus.NONE ||
        Boolean(existingTask!.lifecycle?.doneAt || existingTask!.lifecycle?.collectedAt) ||
        Boolean(existingTask!.schedule?.dueDate || existingTask!.schedule?.scheduledStart || existingTask!.schedule?.scheduledEnd) ||
        existingFinancialIntent ||
        hasFinancialLink
      );
      if (requestedFinancialIntent || hasOccurrenceState) {
        return NextResponse.json({
          error: 'Structural Task groups cannot carry financial intent or replace an existing Task occurrence. Keep occurrence financials on an executable Task or perform an explicit domain repair first.',
          code: 'TASK_GROUP_CONVERSION_REQUIRES_DOMAIN_REPAIR',
          taskId: id,
        }, { status: 409 });
      }
    }
    let parentId = taskBody.parentId;

    // Explicitly block self-referential parent assignment (circular reference)
    if (parentId === id) {
      console.warn(`[API] Task ${id} attempted to become its own parent. Nullifying parentId.`);
      parentId = null;
    }

    const requestedStatus = isStructuralGroup ? TaskStatus.NONE : taskBody.status as TaskStatus | undefined;
    const taskPointKeys = ['xp', 'rp', 'fp', 'hp'] as const;
    const preservesExistingFailedReward =
      existingTask?.status === TaskStatus.FAILED &&
      requestedStatus === TaskStatus.FAILED &&
      taskPointKeys.every((key) =>
        Number(existingTask.context?.rewardIntent?.points?.[key] ?? 0) ===
        Number(rewardPoints?.[key] ?? 0)
      );
    const rewardValidation = preservesExistingFailedReward
      ? null
      : validateTaskRewardStatus(requestedStatus, rewardPoints);
    if (rewardValidation) return NextResponse.json(rewardValidation, { status: 400 });
    const isTerminalStatus = (status?: TaskStatus) =>
      status === TaskStatus.DONE ||
      status === TaskStatus.COLLECTED ||
      status === TaskStatus.FAILED;
    const isRevertingFromTerminal =
      Boolean(existingTask?.status) &&
      isTerminalStatus(existingTask?.status as TaskStatus) &&
      Boolean(requestedStatus) &&
      !isTerminalStatus(requestedStatus);
    const hasLifecycleDoneAt = Object.prototype.hasOwnProperty.call(taskBody.lifecycle || {}, 'doneAt');
    const hasLifecycleCollectedAt = Object.prototype.hasOwnProperty.call(taskBody.lifecycle || {}, 'collectedAt');
    const hasRequestedDoneAt = hasLifecycleDoneAt;
    const hasRequestedCollectedAt = hasLifecycleCollectedAt;
    const requestedDoneAtValue = taskBody.lifecycle?.doneAt;
    const requestedCollectedAtValue = taskBody.lifecycle?.collectedAt;
    const requestedDoneAt = !isStructuralGroup && requestedDoneAtValue
      ? parseDateToUTC(requestedDoneAtValue)
      : undefined;
    const requestedCollectedAt = !isStructuralGroup && requestedCollectedAtValue
      ? parseDateToUTC(requestedCollectedAtValue)
      : undefined;
    const shouldSetDoneAt = Boolean(requestedStatus) &&
      (requestedStatus === TaskStatus.DONE ||
        requestedStatus === TaskStatus.COLLECTED ||
        requestedStatus === TaskStatus.FAILED);
    const nextDoneAt =
      hasRequestedDoneAt
        ? requestedDoneAt
        : isRevertingFromTerminal
          ? undefined
          : shouldSetDoneAt
          ? (existingTask?.lifecycle?.doneAt || getUTCNow())
            : existingTask?.lifecycle?.doneAt;
    const nextCollectedAt =
      hasRequestedCollectedAt
        ? requestedCollectedAt
        : isRevertingFromTerminal
          ? undefined
          : requestedStatus === TaskStatus.COLLECTED
          ? endOfMonthUTC(nextDoneAt || getUTCNow())
            : existingTask?.lifecycle?.collectedAt;
    const existingProgress = typeof existingTask?.progress === 'object'
      ? Number((existingTask.progress as { percentage?: unknown }).percentage ?? 0)
      : Number(existingTask?.progress ?? 0);
    const nextProgress = isStructuralGroup ? undefined :
      taskBody.progress !== undefined
        ? (typeof taskBody.progress === 'object'
          ? Number((taskBody.progress as { percentage?: unknown }).percentage ?? 0)
          : Number(taskBody.progress))
        : isRevertingFromTerminal
          ? 0
          : existingProgress;

    const task = {
      ...cleanTaskBody,
      id,
      status: requestedStatus,
      ...(Object.prototype.hasOwnProperty.call(taskBody, 'parentId') ? { parentId } : {}),
      ...(taskBody.outputItemId ? { outputItemId: taskBody.outputItemId } : {}),
      ...(requestedOwnerIds !== undefined ? { ownerIds: requestedOwnerIds } : {}),
      createdAt: taskBody.createdAt ? parseDateToUTC(taskBody.createdAt as Date | string | number | null | undefined) : getUTCNow(),
      updatedAt: getUTCNow(),
      ...(!isStructuralGroup ? {
        schedule: taskBody.schedule || (taskBody.dueDate
          ? { dueDate: parseDateToUTC(taskBody.dueDate) }
          : undefined),
        lifecycle: {
          ...(taskBody.lifecycle || existingTask?.lifecycle || {}),
          ...(hasRequestedDoneAt || requestedStatus ? { doneAt: nextDoneAt ?? null } : {}),
          ...(hasRequestedCollectedAt || requestedStatus ? { collectedAt: nextCollectedAt ?? null } : {}),
        },
        progress: { percentage: Number.isFinite(nextProgress) ? nextProgress : 0 },
      } : {}),
      context: Object.keys({
        ...normalizedContext,
        ...(normalizedFrequencyConfig && (taskBody.type === TaskType.RECURRENT_GROUP || taskBody.type === TaskType.RECURRENT_TEMPLATE)
          ? {
              recurrence: {
                ...(normalizedContext.recurrence || {}),
                frequencyConfig: normalizedFrequencyConfig,
              },
            }
          : {}),
      }).length > 0 ? {
        ...normalizedContext,
        ...(normalizedFrequencyConfig && (taskBody.type === TaskType.RECURRENT_GROUP || taskBody.type === TaskType.RECURRENT_TEMPLATE)
          ? {
              recurrence: {
                ...(normalizedContext.recurrence || {}),
                frequencyConfig: normalizedFrequencyConfig,
              },
            }
          : {}),
      } : undefined,
    } as unknown as Task;
    const saved = await upsertTask(task, { skipDuplicateCheck });
    return NextResponse.json(saved);
  } catch (error) {
    console.error('[API] Error saving task:', error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Failed to save task' },
      { status: 500 }
    );
  }
}
