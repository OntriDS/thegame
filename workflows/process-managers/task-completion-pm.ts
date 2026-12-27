// This process manager now uses the atomic effect claim lifecycle:
// - acquireEffectClaim() returns a claim with lease token
// - resolveEffectClaim() requires the lease token
// - Step outcomes are recorded in the workflow execution

import type { WorkflowExecutionV1, Task, StepOutcomeV1 } from '@/types/entities';
import { WorkflowStatus, EffectClaimStatus, EntityType, LinkType, TaskType } from '@/types/enums';
import { saveWorkflowExecution } from '@/data-store/workflow-store';
import {
  getTaskById,
  getItemById,
  getFinancialsBySourceTaskId,
  getItemsBySourceTaskId,
} from '@/data-store/datastore';
import { getLinksFor } from '@/links/link-registry';
import { getUTCNow } from '@/lib/utils/utc-utils';
import {
  acquireEffectClaim,
  getEffectClaim,
  getLegacyEffectClaim,
  reopenCompletedClaimWithoutResult,
  resolveEffectClaim,
} from '@/lib/domain/effects/effect-claim-store';

// Business logic imports
import { createFinancialRecordFromTask } from '../financial-record-utils';
import { createItemFromTask } from '../item-creation-utils';
import { ensureTaskPointsLink, stagePointsForPlayer } from '../points-rewards-utils';
import { EffectKeys } from '@/data-store/keys';

import { resolveTaskOwnerPlayerId } from '../task-player-resolution';

export class TaskCompletionProcessManager {
  static async process(execution: WorkflowExecutionV1): Promise<void> {
    console.log(`[TaskCompletionPM] Processing workflow ${execution.workflowId}`);
    
    try {
      // The rootCommandId is typically `cmd-done-${taskId}`
      const taskId = execution.rootCommandId.replace('cmd-done-', '');
      const task = await getTaskById(taskId);

      if (!task) {
        throw new Error(`Task ${taskId} not found`);
      }
      if (task.type === TaskType.MISSION_GROUP || task.type === TaskType.RECURRENT_GROUP) {
        throw new Error(`Structural Task group ${task.id} cannot run completion effects; complete a concrete Task occurrence instead.`);
      }

      // Initialize step outcomes if not present
      if (!execution.stepOutcomes) {
        execution.stepOutcomes = {};
      }

      // These effects are independent. A missing owner link must not prevent
      // an otherwise valid financial or production intent from being applied.
      // Each step records its own failure and can be retried/reconciled.
      const stepErrors: string[] = [];
      for (const [stepName, step] of [
        ['stagePoints', () => this.processPoints(execution, task)],
        ['createFinancialRecord', () => this.processFinancial(execution, task)],
        ['createItem', () => this.processItems(execution, task)],
      ] as const) {
        try {
          await step();
        } catch (error: any) {
          const message = error?.message || `${stepName} failed`;
          stepErrors.push(`${stepName}: ${message}`);
          console.error(`[TaskCompletionPM] ${stepName} failed for ${task.id}; continuing independent steps`, error);
        }
      }

      execution.state = stepErrors.length > 0
        ? WorkflowStatus.FAILED_RETRYABLE
        : WorkflowStatus.COMPLETED;
      execution.currentStep = stepErrors.length > 0 ? 'reconcile' : 'completed';
      if (stepErrors.length > 0) execution.lastErrorCode = stepErrors.join(' | ');
      execution.updatedAt = getUTCNow();
      await saveWorkflowExecution(execution);

      console.log(`[TaskCompletionPM] Workflow ${execution.workflowId} completed successfully`);
    } catch (error: any) {
      console.error(`[TaskCompletionPM] Error in workflow ${execution.workflowId}:`, error);
      
      if (error.name === 'VersionConflictError') {
        execution.state = WorkflowStatus.FAILED_RETRYABLE;
      } else {
        execution.state = WorkflowStatus.FAILED_TERMINAL;
      }
      execution.lastErrorCode = error.message;
      execution.updatedAt = getUTCNow();
      await saveWorkflowExecution(execution);
    }
  }

  private static async processPoints(execution: WorkflowExecutionV1, task: Task) {
    const stepName = 'stagePoints';
    
    if (!task.context?.rewardIntent?.points) {
      // Skip step: no points to stage
      execution.stepOutcomes[stepName] = {
        step: stepName,
        state: 'skipped',
        completedAt: getUTCNow(),
      };
      return;
    }

    const points = task.context.rewardIntent.points;
    if (![points.hp, points.fp, points.rp, points.xp].some(value => Number(value || 0) !== 0)) {
      execution.stepOutcomes[stepName] = {
        step: stepName,
        state: 'skipped',
        completedAt: getUTCNow(),
      };
      return;
    }

    const effectKey = EffectKeys.sideEffect('task', task.id, 'pointsStaged');

    const ownerPlayerId = await resolveTaskOwnerPlayerId(task);
    if (!ownerPlayerId) throw new Error(`Cannot stage Task points: owner has no Player (${task.id})`);

    const existingPointLink = (await getLinksFor({ type: EntityType.TASK, id: task.id }))
      .find(link =>
        link.linkType === 'TASK_PLAYER' &&
        link.relationship === 'points-earned' &&
        link.target.type === EntityType.PLAYER &&
        link.target.id === ownerPlayerId
      );
    if (existingPointLink) {
      execution.stepOutcomes[stepName] = {
        step: stepName,
        state: 'completed',
        effectClaimKey: effectKey,
        completedAt: getUTCNow(),
      };
      return;
    }

    const previousClaim = await getEffectClaim(effectKey);
    if (
      previousClaim?.status === EffectClaimStatus.COMPLETED &&
      previousClaim.resultRef?.type === EntityType.PLAYER &&
      previousClaim.resultRef.id === ownerPlayerId
    ) {
      await ensureTaskPointsLink(ownerPlayerId, task.id);
      execution.stepOutcomes[stepName] = {
        step: stepName,
        state: 'completed',
        effectClaimKey: effectKey,
        completedAt: getUTCNow(),
      };
      return;
    }
    if (previousClaim?.status === EffectClaimStatus.COMPLETED) {
      throw new Error(`Task points staging needs reconciliation because its completed claim has no Player receipt (${task.id})`);
    }

    const legacyStageClaim = await getLegacyEffectClaim(effectKey);
    if (legacyStageClaim) {
      throw new Error(`Task points staging needs reconciliation because only legacy stage evidence exists (${task.id})`);
    }
    
    // Acquire effect claim with lease token
    const claim = await acquireEffectClaim({
      idempotencyKey: effectKey,
      ownerId: execution.workflowId,
      commandId: execution.rootCommandId,
      workflowId: execution.workflowId,
    });

    if (!claim) {
      // Claim already held by another workflow
      console.log(`[TaskCompletionPM] Effect ${effectKey} already claimed by another workflow`);
      return;
    }

    try {
      console.log(`[TaskCompletionPM] Staging points for task ${task.id}`);
      const staged = await stagePointsForPlayer(ownerPlayerId, points, task.id, EntityType.TASK, undefined, {
        idempotencyKey: effectKey,
        leaseToken: claim.leaseToken,
      });
      if (!staged) throw new Error(`Cannot stage Task points: recipient Player or points are invalid (${task.id})`);
      execution.stepOutcomes[stepName] = {
        step: stepName,
        state: 'completed',
        effectClaimKey: effectKey,
        completedAt: getUTCNow(),
      };
    } catch (error: any) {
      // Resolve as failed-retryable
      await resolveEffectClaim({
        idempotencyKey: effectKey,
        leaseToken: claim.leaseToken,
        status: EffectClaimStatus.FAILED_RETRYABLE,
        errorCode: error.message,
      });

      execution.stepOutcomes[stepName] = {
        step: stepName,
        state: 'failed-retryable',
        effectClaimKey: effectKey,
        errorCode: error.message,
        completedAt: getUTCNow(),
      };

      throw error;
    }
  }

  private static async processFinancial(execution: WorkflowExecutionV1, task: Task) {
    const stepName = 'createFinancialRecord';
    
    // Check if task has financial intent
    const fi = task.context?.financialIntent;
    const hasFinancialIntent = fi
      ? ((fi.costIntent && Number(fi.costIntent.minorUnits) > 0) || (fi.revenueIntent && Number(fi.revenueIntent.minorUnits) > 0))
      : (Number((task as any).cost || 0) > 0 || Number((task as any).revenue || 0) > 0);
    if (!hasFinancialIntent) {
      execution.stepOutcomes[stepName] = {
        step: stepName,
        state: 'skipped',
        completedAt: getUTCNow(),
      };
      return;
    }

    const effectKey = EffectKeys.sideEffect('task', task.id, 'financialCreated');

    const existingFinancials = await getFinancialsBySourceTaskId(task.id);
    if (existingFinancials.length > 0) {
      execution.stepOutcomes[stepName] = {
        step: stepName,
        state: 'completed',
        effectClaimKey: effectKey,
        completedAt: getUTCNow(),
      };
      return;
    }
    await reopenCompletedClaimWithoutResult(effectKey);
    
    const claim = await acquireEffectClaim({
      idempotencyKey: effectKey,
      ownerId: execution.workflowId,
      commandId: execution.rootCommandId,
      workflowId: execution.workflowId,
    });

    if (!claim) {
      console.log(`[TaskCompletionPM] Effect ${effectKey} already claimed by another workflow`);
      return;
    }

    try {
      console.log(`[TaskCompletionPM] Creating financial record for task ${task.id}`);
      const createdFinancial = await createFinancialRecordFromTask(task);
      if (!createdFinancial) {
        throw new Error(`Financial creation returned no FinancialRecord for task ${task.id}`);
      }
      
      const resolved = await resolveEffectClaim({
        idempotencyKey: effectKey,
        leaseToken: claim.leaseToken,
        status: EffectClaimStatus.COMPLETED,
        resultRef: { type: EntityType.FINANCIAL, id: createdFinancial.id },
      });

      if (resolved) {
        execution.stepOutcomes[stepName] = {
          step: stepName,
          state: 'completed',
          effectClaimKey: effectKey,
          completedAt: getUTCNow(),
        };
      } else {
        execution.stepOutcomes[stepName] = {
          step: stepName,
          state: 'failed-retryable',
          effectClaimKey: effectKey,
          errorCode: 'LEASE_TOKEN_MISMATCH',
          completedAt: getUTCNow(),
        };
      }
    } catch (error: any) {
      await resolveEffectClaim({
        idempotencyKey: effectKey,
        leaseToken: claim.leaseToken,
        status: EffectClaimStatus.FAILED_RETRYABLE,
        errorCode: error.message,
      });

      execution.stepOutcomes[stepName] = {
        step: stepName,
        state: 'failed-retryable',
        effectClaimKey: effectKey,
        errorCode: error.message,
        completedAt: getUTCNow(),
      };

      throw error;
    }
  }

  private static async processItems(execution: WorkflowExecutionV1, task: Task) {
    const stepName = 'createItem';
    
    // Check if task has production plan
    const isNewItem = task.context?.productionPlan?.isNewItem ?? (task as any).isNewItem;
    if (!isNewItem) {
      execution.stepOutcomes[stepName] = {
        step: stepName,
        state: 'skipped',
        completedAt: getUTCNow(),
      };
      return;
    }

    const effectKey = EffectKeys.sideEffect('task', task.id, 'itemCreated');

    // Evidence wins over the claim registry. This also repairs old claims
    // that were marked completed even though their Item write returned null.
    const existingItems = await getItemsBySourceTaskId(task.id);
    if (existingItems.length > 0) {
      execution.stepOutcomes[stepName] = {
        step: stepName,
        state: 'completed',
        effectClaimKey: effectKey,
        completedAt: getUTCNow(),
      };
      return;
    }

    // Older completed Tasks can already have a canonical TASK_ITEM Link even
    // when their Item predates sourceTaskId. Treat that persisted relationship
    // as creation evidence so a metadata-only Task edit cannot create a second
    // Item for the same production output.
    const existingTaskItemLinks = (await getLinksFor({ type: EntityType.TASK, id: task.id }))
      .filter(link =>
        link.linkType === LinkType.TASK_ITEM &&
        link.source.type === EntityType.TASK &&
        link.source.id === task.id &&
        link.target.type === EntityType.ITEM
      );
    const existingLinkedItems = await Promise.all(
      existingTaskItemLinks.map(link => getItemById(link.target.id))
    );
    if (existingLinkedItems.some(item => item !== null)) {
      execution.stepOutcomes[stepName] = {
        step: stepName,
        state: 'completed',
        effectClaimKey: effectKey,
        completedAt: getUTCNow(),
      };
      return;
    }

    await reopenCompletedClaimWithoutResult(effectKey);
    
    const claim = await acquireEffectClaim({
      idempotencyKey: effectKey,
      ownerId: execution.workflowId,
      commandId: execution.rootCommandId,
      workflowId: execution.workflowId,
    });

    if (!claim) {
      console.log(`[TaskCompletionPM] Effect ${effectKey} already claimed by another workflow`);
      return;
    }

    try {
      console.log(`[TaskCompletionPM] Creating items for task ${task.id}`);
      const createdItem = await createItemFromTask(task);
      if (!createdItem) {
        throw new Error(`Item creation returned no Item for task ${task.id}`);
      }
      
      const resolved = await resolveEffectClaim({
        idempotencyKey: effectKey,
        leaseToken: claim.leaseToken,
        status: EffectClaimStatus.COMPLETED,
        resultRef: { type: EntityType.ITEM, id: createdItem.id },
      });

      if (resolved) {
        execution.stepOutcomes[stepName] = {
          step: stepName,
          state: 'completed',
          effectClaimKey: effectKey,
          completedAt: getUTCNow(),
        };
      } else {
        execution.stepOutcomes[stepName] = {
          step: stepName,
          state: 'failed-retryable',
          effectClaimKey: effectKey,
          errorCode: 'LEASE_TOKEN_MISMATCH',
          completedAt: getUTCNow(),
        };
      }
    } catch (error: any) {
      await resolveEffectClaim({
        idempotencyKey: effectKey,
        leaseToken: claim.leaseToken,
        status: EffectClaimStatus.FAILED_RETRYABLE,
        errorCode: error.message,
      });

      execution.stepOutcomes[stepName] = {
        step: stepName,
        state: 'failed-retryable',
        effectClaimKey: effectKey,
        errorCode: error.message,
        completedAt: getUTCNow(),
      };

      throw error;
    }
  }
}
