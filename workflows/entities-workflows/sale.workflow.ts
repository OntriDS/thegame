// @ts-nocheck
// workflows/entities-workflows/sale.workflow.ts
// Sale-specific workflow with CHARGED, CANCELLED, COLLECTED events

import { EntityType, LogEventType, SaleStatus, SaleType, WorkflowStatus } from '@/types/enums';
import type { ItemSaleLine, Sale, WorkflowExecutionV1 } from '@/types/entities';
import {
  appendEntityLog,
  ensureItemSoldLogsFromSale,
  updateEntityLeanFields,
  removeLogEntriesAcrossMonths
} from '../entities-logging';
import { ensureFinancialDoneLog } from './financial.workflow';
import { acquireEffectClaim, resolveEffectClaim, deleteEffectClaim, deleteEffectClaimsByPrefix } from '@/lib/domain/effects/effect-claim-store';
import { EffectClaimStatus } from '@/types/enums';
import { EffectKeys } from '@/data-store/keys';
import { getLinksFor, removeLink } from '@/links/link-registry';
import {
  getPlayerById,
  getSaleById,
  getItemById,
  getItemsBySourceRecordId,
  getFinancialsBySourceSaleId,
  removeFinancial,
  removeItem,
  upsertSale,
} from '@/data-store/datastore';
import { stagePointsForPlayer, removePointsFromPlayer, rewardPointsToPlayer, resolveToPlayerIdMaybeCharacter } from '../points-rewards-utils';
import { processSaleLines, ensureSoldItemEntities } from '../sale-line-utils';
import { executeWorkflow } from '../coordinator';
import { updateFinancialRecordsFromSale, updateItemsFromSale, hasRevenueChanged, hasCostChanged, hasLinesChanged } from '../update-propagation-utils';
import { createCharacterFromSale } from '../character-creation-utils';
// UTC STANDARDIZATION: Using new UTC utilities
import { getUTCNow, endOfMonthUTC, toUTCISOString, formatArchiveMonthKeyUTC } from '@/lib/utils/utc-utils';
import { buildMonthIndexKey, buildArchiveMonthsKey } from '@/data-store/keys';
import { getSaleLogDetails } from '@/lib/utils/sale-log-details';
import { entityHasLogEvent } from '@/lib/utils/entity-log-scan';
import { getSaleCharacterId } from '@/lib/sale-character-id';
import { resolveSaleCharacterId, resolveSaleOwnerId } from '@/lib/sale-relationship-selectors';
import { extractMoneyValue, toMoney } from '@/lib/utils/financial-utils';

function saleHasRewardPoints(sale: Sale): boolean {
  // Booth sales do not participate in the Player reward system.
  if (sale.type === SaleType.BOOTH) return false;
  const p = sale.context?.rewardIntent?.points;
  if (!p) return false;
  return (p.xp || 0) > 0 || (p.rp || 0) > 0 || (p.fp || 0) > 0 || (p.hp || 0) > 0;
}

function saleHasChargedLog(saleId: string): Promise<boolean> {
  return entityHasLogEvent(EntityType.SALE, saleId, 'charged');
}

/**
 * Backfill missing CHARGED/COLLECTED rows from current sale state (idempotent).
 */
export async function ensureSaleLifecycleLogsForState(sale: Sale): Promise<void> {
  if (sale.status === SaleStatus.CANCELLED) return;

  const chargedOk =
    sale.status === SaleStatus.CHARGED && (sale.status === SaleStatus.CHARGED || sale.status === SaleStatus.CHARGED || sale.status === SaleStatus.COLLECTED);
  const isCollectedState = sale.status === SaleStatus.COLLECTED ;
  const needsCharged = chargedOk || isCollectedState;

  if (needsCharged && !(await saleHasChargedLog(sale.id))) {
    const chargedAt = sale.lifecycle?.chargedAt ? new Date(sale.lifecycle.chargedAt) : undefined;
    const ts = sale.lifecycle?.doneAt || chargedAt || sale.createdAt || sale.saleDate || sale.updatedAt || getUTCNow();
    await appendEntityLog(EntityType.SALE, sale.id, LogEventType.CHARGED, getSaleLogDetails(sale), ts);
  }

  if (isCollectedState && !(await entityHasLogEvent(EntityType.SALE, sale.id, 'collected'))) {
    let defaultCollectedAt: Date;
    if (sale.createdAt) {
      defaultCollectedAt = endOfMonthUTC(sale.createdAt);
    } else if (sale.saleDate) {
      defaultCollectedAt = endOfMonthUTC(sale.saleDate);
    } else {
      defaultCollectedAt = endOfMonthUTC(getUTCNow());
    }
    const collectedAt = sale.lifecycle?.collectedAt ? new Date(sale.lifecycle?.collectedAt) : defaultCollectedAt;
    await appendEntityLog(
      EntityType.SALE,
      sale.id,
      LogEventType.COLLECTED,
      {
        ...getSaleLogDetails(sale),
        collectedAt: toUTCISOString(collectedAt),
      },
      collectedAt
    );
  }
}

/** Precision repair: append CHARGED log when sale is charged/collected but row is missing. */
export async function ensureSaleChargedLog(saleId: string): Promise<{
  success: boolean;
  noop?: boolean;
  error?: string;
}> {
  const sale = await getSaleById(saleId);
  if (!sale) return { success: false, error: `Sale not found: ${saleId}` };
  if (sale.status === SaleStatus.CANCELLED) {
    return { success: false, error: 'Sale is cancelled.' };
  }
  const chargedOk =
    sale.status === SaleStatus.CHARGED && (sale.status === SaleStatus.CHARGED || sale.status === SaleStatus.CHARGED || sale.status === SaleStatus.COLLECTED);
  const isCollectedState = sale.status === SaleStatus.COLLECTED ;
  const needsCharged = chargedOk || isCollectedState;
  if (!needsCharged) {
    return {
      success: false,
      error: 'Sale is not charged (paid) or collected; CHARGED log not implied.',
    };
  }
  if (await saleHasChargedLog(saleId)) {
    return { success: true, noop: true };
  }
  const chargedAt = sale.lifecycle?.chargedAt ? new Date(sale.lifecycle.chargedAt) : undefined;
  const ts = sale.lifecycle?.doneAt || chargedAt || sale.createdAt || sale.saleDate || sale.updatedAt || getUTCNow();
  await appendEntityLog(EntityType.SALE, sale.id, LogEventType.CHARGED, getSaleLogDetails(sale), ts);
  return { success: true };
}

/** Precision repair: append COLLECTED log if sale is collected and row is missing. */
export async function ensureSaleCollectedLog(saleId: string): Promise<{
  success: boolean;
  noop?: boolean;
  error?: string;
}> {
  const sale = await getSaleById(saleId);
  if (!sale) return { success: false, error: `Sale not found: ${saleId}` };
  const isCollectedState = sale.status === SaleStatus.COLLECTED ;
  if (!isCollectedState) {
    return { success: false, error: 'Sale is not in collected state (status/isCollected).' };
  }
  if (await entityHasLogEvent(EntityType.SALE, saleId, 'collected')) {
    return { success: true, noop: true };
  }
  let defaultCollectedAt: Date;
  if (sale.createdAt) {
    defaultCollectedAt = endOfMonthUTC(sale.createdAt);
  } else if (sale.saleDate) {
    defaultCollectedAt = endOfMonthUTC(sale.saleDate);
  } else {
    defaultCollectedAt = endOfMonthUTC(getUTCNow());
  }
  const collectedAt = sale.lifecycle?.collectedAt ? new Date(sale.lifecycle?.collectedAt) : defaultCollectedAt;
  await appendEntityLog(
    EntityType.SALE,
    sale.id,
    LogEventType.COLLECTED,
    {
      ...getSaleLogDetails(sale),
      collectedAt: toUTCISOString(collectedAt),
    },
    collectedAt
  );
  return { success: true };
}

/** @deprecated Use ensureSaleCollectedLog */
export const ensureSaleCollectedLifecycleLog = ensureSaleCollectedLog;

export async function onSaleUpsert(sale: Sale, previousSale?: Sale): Promise<void> {
  let effectiveSale = sale;
  const isNewSale = !previousSale;
  const saleCharacterId = await resolveSaleCharacterId(sale);
  const previousSaleCharacterId = previousSale ? await resolveSaleCharacterId(previousSale) : null;

  // A charged/collected sale moving back to pending must reverse its charged
  // side effects (sold clones, links, logs, and rewards). Keep this derived
  // entirely from the canonical status field.
  const chargeStateWasRolledBack = Boolean(
    previousSale &&
      (previousSale.status === SaleStatus.CHARGED || previousSale.status === SaleStatus.COLLECTED) &&
      sale.status === SaleStatus.PENDING
  );

  // Run settlement when payment enters a settled state. Re-saving an already
  // charged/collected Sale must not create another diagnostic execution.
  const wasCharged = previousSale?.status === SaleStatus.CHARGED || previousSale?.status === SaleStatus.COLLECTED;
  const enteredSettlement = (
    sale.status === SaleStatus.CHARGED && !wasCharged
  ) || (
    sale.status === SaleStatus.COLLECTED && previousSale?.status !== SaleStatus.COLLECTED
  );
  const needsCharacterCreation = Boolean(
    effectiveSale.context?.newCustomerName && !saleCharacterId
  );
  let handledByCoordinator = false;

  if (enteredSettlement || needsCharacterCreation) {
    const execution: WorkflowExecutionV1 = {
      workflowId: `sale-settlement-${sale.id}-${Date.now()}`,
      workflowType: 'sale-settlement',
      rootCommandId: `cmd-settle-${sale.id}`,
      state: WorkflowStatus.RUNNING,
      revision: 0,
      currentStep: 'init',
      completedSteps: [],
      stepOutcomes: {},
      attempts: 0,
      createdAt: getUTCNow(),
      updatedAt: getUTCNow()
    };

    executeWorkflow(execution).catch(err => {
      console.error(`[COORDINATOR] Error starting sale settlement coordinator for ${sale.id}`, err);
    });
    handledByCoordinator = true;
  }

  // New sale creation
  if (isNewSale) {
    const effectKey = EffectKeys.created('sale', sale.id);
    const claim = await acquireEffectClaim({ idempotencyKey: effectKey, ownerId: 'workflow', commandId: 'cmd', leaseSeconds: 60 });
    if (!claim) return;

    await resolveEffectClaim({ idempotencyKey: effectKey, leaseToken: claim.leaseToken, status: EffectClaimStatus.COMPLETED });
  }

  // Character creation is now handled by SaleSettlementProcessManager

  // =========================================================================
  // HEALING & SYNC LOGIC (Runs for BOTH new and existing sales)
  // This ensures that resaving a sale (e.g. from UI) fills in any gaps.
  // =========================================================================

  // FINANCIAL RECORD SYNC is now handled by SaleSettlementProcessManager

  // 1.5 BOOTH COST CALCULATION (Must happen BEFORE log creation)
  // For booth sales, calculate cost before creating logs to ensure logs include correct profit
  if (sale.type === SaleType.BOOTH) {
    const { calculateBoothFinancials, calculatePartnerPayout } = await import('@/workflows/financial-record-utils');
    const split = await calculateBoothFinancials(sale);
    const payout = await calculatePartnerPayout(sale);
    const totalCalculatedCost = split.myBoothCost + payout;

    // If calculated cost differs from current cost, update it before log creation
    if (totalCalculatedCost >= 0 && Math.abs(extractMoneyValue(sale.totals.totalCost) - totalCalculatedCost) > 0.01) {
      sale = {
        ...sale,
        totals: {
          ...sale.totals,
          totalCost: toMoney(totalCalculatedCost, 'USD')
        }
      };
      // Skip workflow interactions to prevent infinite loops, but allow simple persistence
      const { upsertSale } = await import('@/data-store/datastore');
      await upsertSale(sale, { skipWorkflowEffects: true, skipLinkEffects: true });
    }
  }

  // 2. MILESTONE LOGGING (CHARGED & COLLECTED)
  const isCollected = sale.status === SaleStatus.COLLECTED ;

  // MILESTONE LOGGING (CHARGED & COLLECTED) and Points are now handled by SaleSettlementProcessManager

  // CANCELLED status change (only for existing sales)
  if (previousSale) {
    if (chargeStateWasRolledBack) {
      await rollbackChargedSaleToPending(sale, previousSale);
      if (!(await entityHasLogEvent(EntityType.SALE, sale.id, 'pending'))) {
        await appendEntityLog(EntityType.SALE, sale.id, LogEventType.PENDING, getSaleLogDetails(sale), sale.saleDate || sale.createdAt || getUTCNow());
      }
    } else if (previousSale.status !== sale.status && sale.status === SaleStatus.CANCELLED) {
      await appendEntityLog(
        EntityType.SALE,
        sale.id,
        LogEventType.CANCELLED,
        getSaleLogDetails(sale),
        sale.lifecycle?.cancelledAt || sale.createdAt || getUTCNow()
      );
    } else if ((previousSale.status === SaleStatus.CHARGED || previousSale.status === SaleStatus.CHARGED || previousSale.status === SaleStatus.COLLECTED) && ((sale.status === SaleStatus.PENDING))) {
      // Reverted to Pending
      await appendEntityLog(EntityType.SALE, sale.id, LogEventType.PENDING, getSaleLogDetails(sale), sale.saleDate || sale.createdAt || getUTCNow());
    }
  }

  // COMPREHENSIVE UPDATE PROPAGATION - when sale properties change
  if (previousSale) {
    const saleFinrecTimeKey = (v: unknown): string => {
      if (v == null || v === '') return '';
      const t = v instanceof Date ? v.getTime() : new Date(v as string).getTime();
      return Number.isFinite(t) ? String(t) : '';
    };

    const linesChanged = hasLinesChanged(sale, previousSale);
    const boothCostForComparison = (candidate: Sale): number => {
      return extractMoneyValue(candidate.context?.boothCost);
    };
    // Check if relevant financial drivers changed (Revenue, Fee, Counterparty, identity, period, etc)
    const hasFinancialDriversChanged =
      linesChanged ||
      hasRevenueChanged(sale, previousSale) ||
      hasCostChanged(sale, previousSale) ||
      boothCostForComparison(sale) !== boothCostForComparison(previousSale) ||
      sale.partnerId !== previousSale.partnerId ||
      saleCharacterId !== previousSaleCharacterId ||
      sale.context?.contractId !== previousSale.context?.contractId ||
      sale.name !== previousSale.name ||
      sale.siteId !== previousSale.siteId ||
      saleFinrecTimeKey(sale.lifecycle?.doneAt) !== saleFinrecTimeKey(previousSale.doneAt) ||
      saleFinrecTimeKey(sale.createdAt) !== saleFinrecTimeKey(previousSale.createdAt) ||
      saleFinrecTimeKey(sale.lifecycle?.collectedAt) !== saleFinrecTimeKey(previousSale.collectedAt) ||
      !(sale.status === SaleStatus.PENDING) !== !(previousSale.status === SaleStatus.PENDING) ||
      sale.status !== previousSale.status;

    // Propagate to Financial Records
    if (hasFinancialDriversChanged) {
      await updateFinancialRecordsFromSale(sale, previousSale);

      // [FIX] Update Sale Cost with Payout Amount (for Booth-Sales)
      // This ensures "Sale Log" shows correct Profit (Revenue - Cost)
      if (sale.type === SaleType.BOOTH) {
        const { calculateBoothFinancials, calculatePartnerPayout } = await import('@/workflows/financial-record-utils');
        const split = await calculateBoothFinancials(sale);
        const payout = await calculatePartnerPayout(sale);
        const totalCalculatedCost = split.myBoothCost + payout;

        // If calculated cost differs from current cost, update it
        if (totalCalculatedCost >= 0 && Math.abs(extractMoneyValue(sale.totals.totalCost) - totalCalculatedCost) > 0.01) {
          const updatedSaleWithCost = {
            ...sale,
            totals: {
              ...sale.totals,
            totalCost: toMoney(totalCalculatedCost, 'USD')
            }
          };
          // Update sale with cost - allow workflow to run normally
          const { upsertSale } = await import('@/data-store/datastore');
          await upsertSale(updatedSaleWithCost);
        }
      }
    }

    // Propagate to Items (stock updates)
    if (linesChanged) {
      await updateItemsFromSale(sale, previousSale);
    }

    // Sale player points: staged/rewarded only via explicit sale.rewards + effects (task parity). No revenue deltas.
  }

  // Lean identity fields changed — cascade patch ALL log entries across ALL months and events
  if (previousSale) {
    const oldDetails = getSaleLogDetails(previousSale);
    const newDetails = getSaleLogDetails(sale);

    const leanFieldsChanged =
      oldDetails.name !== newDetails.name ||
      oldDetails.type !== newDetails.type ||
      oldDetails.station !== newDetails.station ||
      oldDetails.cost !== newDetails.cost ||
      oldDetails.revenue !== newDetails.revenue ||
      oldDetails.siteId !== newDetails.siteId;

    if (leanFieldsChanged) {
      await updateEntityLeanFields(EntityType.SALE, sale.id, newDetails);
    }
  }

  // ---------------------------------------------------------------------------
  // Reactive Archive Indexing & Ghost Cleanup
  // Ensure the entity is correctly placed in the right month's sorted set.
  // We sweep all available months to completely eradicate Snapshot-era ghost duplicates.
  // ---------------------------------------------------------------------------
  const isNowArchived = sale.status === SaleStatus.COLLECTED ;
  const wasArchived = previousSale && previousSale.status === SaleStatus.COLLECTED;

  const getArchiveMonth = (s: Sale) => {
    if (s.collectedAt) {
      const c = s.collectedAt instanceof Date ? s.collectedAt : new Date(s.collectedAt as string);
      if (Number.isFinite(c.getTime())) {
        const k = formatArchiveMonthKeyUTC(c);
        return k || null;
      }
    }
    const sDate = s.createdAt ? new Date(s.createdAt) : getUTCNow();
    if (!Number.isFinite(sDate.getTime())) return null;
    const k = formatArchiveMonthKeyUTC(endOfMonthUTC(sDate));
    return k || null;
  };

  const newMonth = isNowArchived ? getArchiveMonth(sale) : null;
  const oldMonth = wasArchived ? getArchiveMonth(previousSale!) : null;

  if (newMonth !== oldMonth || (!newMonth && oldMonth)) {
    const { kvSAdd, kvSRem } = await import('@/lib/utils/kv');
    const { getAvailableArchiveMonths } = await import('@/data-store/datastore');
    const { buildArchiveMonthsKey, buildMonthIndexKey } = await import('@/data-store/keys');

    // Remove this sale from every archive month except the computed target month
    const allMonths = await getAvailableArchiveMonths();
    for (const m of allMonths) {
        if (m !== newMonth) {
        await kvSRem(buildMonthIndexKey(EntityType.SALE, m), sale.id);
      }
    }

    if (newMonth) {
      await kvSAdd(buildMonthIndexKey(EntityType.SALE, newMonth), sale.id);
      await kvSAdd(buildArchiveMonthsKey(), newMonth);

      // ── Log Sync ──────────────────────────────────────────────────────────
      // When an archived sale is re-saved for data correction (no status change),
      // no COLLECTED log event fires above. We must ensure the correct
      // entry exists in the target month's log and carries updated fields.
      const { getEntityLogs, removeLogEntriesAcrossMonths } = await import('../entities-logging');
      await removeLogEntriesAcrossMonths(EntityType.SALE, (entry: any) => {
        if (entry.entityId !== sale.id) return false;
        const ev = String(entry.event ?? entry.status ?? '').toLowerCase();
        return ev === 'collected' || ev === 'charged';
      });

      const collectedAt = sale.lifecycle?.collectedAt || endOfMonthUTC(sale.createdAt || getUTCNow());

      const chargedOk =
        sale.status !== SaleStatus.CANCELLED && (sale.status === SaleStatus.CHARGED || sale.status === SaleStatus.CHARGED || sale.status === SaleStatus.COLLECTED);
      if (chargedOk) {
        const ts = sale.lifecycle?.doneAt || sale.lifecycle?.chargedAt || sale.createdAt || getUTCNow();
        const chargedLoggedKey = EffectKeys.sideEffect('sale', sale.id, 'saleDoneLogged');
        if (!(await hasEffect(chargedLoggedKey))) {
          await appendEntityLog(
            EntityType.SALE,
            sale.id,
            LogEventType.CHARGED,
            getSaleLogDetails(sale),
            ts
          );
          await resolveEffectClaim({ idempotencyKey: chargedLoggedKey, leaseToken: claim.leaseToken, status: EffectClaimStatus.COMPLETED });
        }
      }

      const saleCollectedLoggedKey = EffectKeys.sideEffect('sale', sale.id, 'saleCollectedLogged');
      if (!(await hasEffect(saleCollectedLoggedKey))) {
        await appendEntityLog(EntityType.SALE, sale.id, LogEventType.COLLECTED, getSaleLogDetails(sale), collectedAt);
        await resolveEffectClaim({ idempotencyKey: saleCollectedLoggedKey, leaseToken: claim.leaseToken, status: EffectClaimStatus.COMPLETED });
      }
    }
  }

  // =========================================================================
  // ENSURE SOLD ITEM ENTITIES (same bar as "charged" pipeline above)
  // Runs when sale is CHARGED or COLLECTED, not CANCELLED, and flags are not pending
  // (!isNotPaid && !isNotCharged). Reuses `isCharged` so this never drifts from
  // processChargedSaleLines / milestone logging.
  // =========================================================================
  const isCharged = sale.status !== SaleStatus.CANCELLED &&
    (sale.status === SaleStatus.CHARGED || sale.status === SaleStatus.COLLECTED);
  const hasItemLines = sale.lines?.some(l => l.kind === 'item');
  // Online M2M fulfillment is coordinated by SaleSettlementProcessManager.
  // Do not run the legacy synchronous inventory path as well: both paths can
  // decrement the same inventory row during payment callbacks.
  if (isCharged && hasItemLines && !(handledByCoordinator && sale.type === SaleType.ONLINE)) {
    // Legacy Sales may have no effect claims. A metadata-only save must not
    // replay inventory/service effects for a Sale that was already charged.
    // Run those effects for first charge (or when the persisted line payload
    // actually changed); sold-item reconciliation below remains idempotent on
    // every save.
    const wasAlreadyCharged = previousSale &&
      previousSale.status !== SaleStatus.CANCELLED &&
      (previousSale.status === SaleStatus.CHARGED || previousSale.status === SaleStatus.COLLECTED);
    const linesChanged = !previousSale || hasLinesChanged(sale, previousSale);
    if (!wasAlreadyCharged || linesChanged) {
      // Create the sold-item rows and their SALE_ITEM Links before inventory
      // processing can delete a depleted base Item. The inventory step still
      // receives the original Sale snapshot so it decrements the base IDs.
      await ensureSoldItemEntities(sale, previousSale);
      await processChargedSaleLines(sale);
    } else {
      // Metadata-only saves must not replay inventory, but they can still
      // reconcile missing or stale sold-item rows and Links.
      await ensureSoldItemEntities(sale, previousSale);
    }
    // Lines may now point at sold-item rows in KV; use reloaded sale so SOLD logs attach to those ids, not the first-persist snapshot.
    const saleForItemLogs = await getSaleById(sale.id);
    const saleAfterClones = saleForItemLogs ?? sale;
    await ensureItemSoldLogsFromSale(saleAfterClones);
  }

  if (previousSale) {
    await ensureSaleLifecycleLogsForState(sale);
  }
}

async function processChargedSaleLines(sale: Sale): Promise<void> {
  const linesProcessedKey = EffectKeys.sideEffect('sale', sale.id, 'linesProcessed');
  const claim = await acquireEffectClaim({ idempotencyKey: linesProcessedKey, ownerId: 'workflow', commandId: 'cmd', leaseSeconds: 60 });
    if (!claim) {
    return;
  }

  await processSaleLines(sale);
  await resolveEffectClaim({ idempotencyKey: linesProcessedKey, leaseToken: claim.leaseToken, status: EffectClaimStatus.COMPLETED });
}

/**
 * Remove sale effects when sale is deleted
 * Sales can have entries in multiple logs: sales, financials, character, items
 *
 * @param saleSnapshot — When the sale row is already gone from KV, pass the last loaded snapshot so sold-item rows and line ids can still be resolved.
 */
export async function removeSaleEffectsOnDelete(saleId: string, saleSnapshot?: Sale | null): Promise<void> {
  try {
    const sale = saleSnapshot ?? (await getSaleById(saleId));

    // 0. Remove sold-item entity rows for this sale (do not touch live inventory SKUs)
    await removeSoldItemRowsForDeletedSale(saleId, sale ?? null);

    // 1. Remove player points that were awarded by this sale (if points were badly given)
    await removePlayerPointsFromSale(saleId, sale ?? undefined);

    // 2. Remove counterparty Financial Records first (while Links still exist!)
    const financialRecords = await getFinancialsBySourceSaleId(saleId);

    for (const record of financialRecords) {
      try {
        await removeFinancial(record.id);
      } catch (error) {
        console.error(`[removeSaleEffectsOnDelete] ❌ Failed to remove financial record ${record.id}:`, error);
      }
    }

    // 3. Remove all Links related to this sale
    const saleLinks = await getLinksFor({ type: EntityType.SALE, id: saleId });

    for (const link of saleLinks) {
      try {
        await removeLink(link.id);
      } catch (error) {
        console.error(`[removeSaleEffectsOnDelete] ❌ Failed to remove link ${link.id}:`, error);
      }
    }

    // 4. Clear effects registry
    await deleteEffectClaimsByPrefix(EntityType.SALE, saleId, 'sale:');
    await deleteEffectClaimsByPrefix(EntityType.SALE, saleId, 'pointsAwarded:');

    // Clear specific effects
    const { deleteEffectClaim } = await import('@/lib/domain/effects/effect-claim-store');
    await deleteEffectClaim(EffectKeys.created('sale', saleId));
    await deleteEffectClaim(EffectKeys.sideEffect('sale', saleId, 'characterCreated'));
    await deleteEffectClaim(EffectKeys.sideEffect('sale', saleId, 'pointsAwarded'));
    await deleteEffectClaim(EffectKeys.sideEffect('sale', saleId, 'saleCollectedLogged'));
    await deleteEffectClaim(EffectKeys.sideEffect('sale', saleId, 'saleDoneLogged'));
    await deleteEffectClaim(EffectKeys.sideEffect('sale', saleId, 'pointsRewarded'));
    await deleteEffectClaim(EffectKeys.sideEffect('sale', saleId, 'pointsStaged'));

    // 4. Remove log entries from all relevant monthly lists

    // Remove from sales log
    await removeLogEntriesAcrossMonths(EntityType.SALE, entry => entry.entityId === saleId);

    // Also check and remove from player log if this sale awarded points
    if (sale && saleHasRewardPoints(sale)) {
      await removeLogEntriesAcrossMonths(EntityType.PLAYER, entry => entry.sourceId === saleId || entry.sourceSaleId === saleId);
    }

    // Check and remove from character log if this sale was purchased by a character
    await removeLogEntriesAcrossMonths(EntityType.CHARACTER, entry => entry.saleId === saleId || entry.sourceSaleId === saleId);

    // Remove from ITEM Logs (Lifecycle events)
    await removeLogEntriesAcrossMonths(EntityType.ITEM, entry => entry.sourceSaleId === saleId || entry.saleId === saleId);

  } catch (error) {
    console.error('Error removing sale effects:', error);
  }
}

/**
 * Remove player points that were awarded by a specific sale
 * This is used when rolling back a sale that incorrectly awarded points
 */
async function removePlayerPointsFromSale(saleId: string, sale?: Sale | null): Promise<void> {
  try {
    const resolved = sale ?? (await getSaleById(saleId));

    if (!resolved || !saleHasRewardPoints(resolved)) {
      return;
    }

    const ownerCharacterId = await resolveSaleOwnerId(resolved);
    const playerId = ownerCharacterId ? await resolveToPlayerIdMaybeCharacter(ownerCharacterId) : null;
    if (!playerId) {
      console.warn(`[removePlayerPointsFromSale] Sale ${saleId} owner has no Player; skipping point rollback.`);
      return;
    }
    const player = await getPlayerById(playerId);

    if (!player) {
      return;
    }

    const pointsToRemove = resolved.context?.rewardIntent?.points;
    if (!pointsToRemove) return;

    const hasPoints =
      (pointsToRemove.xp || 0) > 0 ||
      (pointsToRemove.rp || 0) > 0 ||
      (pointsToRemove.fp || 0) > 0 ||
      (pointsToRemove.hp || 0) > 0;

    if (!hasPoints) {
      return;
    }

    await removePointsFromPlayer(playerId, pointsToRemove);
  } catch (error) {
    console.error(`[removePlayerPointsFromSale] ❌ Failed to remove player points for sale ${saleId}:`, error);
  }
}

/**
 * Roll back charged/collected sale side effects when a charged-like sale returns to pending.
 * This removes sale-level milestones, sold-item clones, and charged-side effect flags so side effects can replay safely.
 */
async function rollbackChargedSaleToPending(sale: Sale, previousSale: Sale): Promise<void> {
  try {
    // Remove charged/collected sale milestones and keep non-lifecycle log history intact.
    await removeLogEntriesAcrossMonths(EntityType.SALE, entry =>
      entry.entityId === sale.id &&
      (() => {
        const event = String(entry.event || entry.status || '').toLowerCase();
        return event === 'charged' || event === 'collected';
      })()
    );

    // Remove sold-item clones created while charged (and their links/logs)
    const soldCloneIds = new Set<string>();
    const soldItemsBySource = await getItemsBySourceRecordId(sale.id);
    for (const item of soldItemsBySource) {
      if (item.id.includes('-sold-')) {
        soldCloneIds.add(item.id);
      }
    }

    for (const line of previousSale.lines ?? []) {
      if (line.kind !== 'item' || !line.itemId) continue;
      if (String(line.itemId).includes('-sold-')) {
        soldCloneIds.add(String(line.itemId));
      }
    }

    for (const itemId of soldCloneIds) {
      await removeLogEntriesAcrossMonths(EntityType.ITEM, entry => entry.entityId === itemId);
      await removeItem(itemId);
    }

    // Remove sold-item links for this sale so only canonical inventory links remain.
    const saleLinks = await getLinksFor({ type: EntityType.SALE, id: sale.id });
    for (const link of saleLinks) {
      const isSoldItemLink = link.source.type === EntityType.ITEM
        ? String(link.source.id).includes('-sold-')
        : link.target.type === EntityType.ITEM
          ? String(link.target.id).includes('-sold-')
          : false;
      if (!isSoldItemLink) continue;

      try {
        await removeLink(link.id);
      } catch (error) {
        console.error(`[rollbackChargedSaleToPending] ❌ Failed to remove sold clone link ${link.id}:`, error);
      }
    }

    // Remove charged-state effect flags so side effects can run again later if needed.
    await deleteEffectClaim(EffectKeys.sideEffect('sale', sale.id, 'linesProcessed'));
    await deleteEffectClaim(EffectKeys.sideEffect('sale', sale.id, 'saleDoneLogged'));
    await deleteEffectClaim(EffectKeys.sideEffect('sale', sale.id, 'saleCollectedLogged'));
    await deleteEffectClaim(EffectKeys.sideEffect('sale', sale.id, 'pointsStaged'));
    await deleteEffectClaim(EffectKeys.sideEffect('sale', sale.id, 'pointsRewarded'));
    await deleteEffectClaim(EffectKeys.sideEffect('sale', sale.id, 'financialCreated'));

    const previousItemLines = previousSale.lines?.filter((line): line is ItemSaleLine => line.kind === 'item') ?? [];
    for (const line of previousItemLines) {
      const lineId = line.lineId || line.itemId;
      if (!lineId) continue;
      await deleteEffectClaim(EffectKeys.sideEffect('sale', sale.id, `stockDecremented:${lineId}`));
      await deleteEffectClaim(EffectKeys.sideEffect('sale', sale.id, `soldItemEntity:${lineId}`));
      await deleteEffectClaim(EffectKeys.sideEffect('sale', sale.id, `soldItemEntity:bundle:${lineId}`));
    }

    // Remove points that were granted by this charged state, if any.
    await removePlayerPointsFromSale(sale.id, sale);
  } catch (error) {
    console.error(`[rollbackChargedSaleToPending] ❌ Failed for sale ${sale.id}:`, error);
  }
}

/**
 * Delete per-sale sold-item rows (KV clones). Live inventory rows are not adjusted here — stock was already reduced on charge.
 */
async function removeSoldItemRowsForDeletedSale(saleId: string, sale: Sale | null): Promise<void> {
  try {
    const cloneIds = new Set<string>();

    const fromSource = await getItemsBySourceRecordId(saleId);
    for (const it of fromSource) {
      if (it.sourceRecordId === saleId) {
        cloneIds.add(it.id);
      }
    }

    if (sale?.lines) {
      for (const line of sale.lines) {
        if (line.kind !== 'item') continue;
        const itemId = 'itemId' in line ? line.itemId : undefined;
        if (itemId && String(itemId).includes('-sold-')) {
          cloneIds.add(String(itemId));
        }
      }
    }

    for (const itemId of cloneIds) {
      try {
        const existing = await getItemById(itemId);
        if (!existing) continue;
        await removeItem(itemId);
      } catch (error) {
        console.error(`[removeSoldItemRowsForDeletedSale] ❌ Failed to remove sold row ${itemId}:`, error);
      }
    }
  } catch (error) {
    console.error(`[removeSoldItemRowsForDeletedSale] ❌ Failed for sale ${saleId}:`, error);
  }
}
