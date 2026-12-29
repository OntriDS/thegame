// @ts-nocheck
// workflows/sale-line-utils.ts
// Sale line processing utilities

import type { Sale, Item, ItemSaleLine, ServiceLine, Task } from '@/types/entities';
import { LinkType, EntityType, LogEventType, ItemStatus, SaleStatus } from '@/types/enums';
import { getItemById, upsertItem, deleteItem } from '@/data-store/datastore';
import { upsertTask } from '@/data-store/datastore';
import { makeLink } from '@/links/links-workflows';
import { createLink, ensureLink, getLinksFor, removeLink } from '@/links/link-registry';
import { deleteEffectClaim, isEffectCompleted, acquireEffectClaim, resolveEffectClaim } from '@/lib/domain/effects/effect-claim-store';
import { EffectClaimStatus } from '@/types/enums';
import { EffectKeys, buildArchiveMonthsKey, buildMonthIndexKey } from '@/data-store/keys';
import { formatForDisplay } from '@/lib/utils/date-display-utils';
import { getUTCNow, formatArchiveMonthKeyUTC } from '@/lib/utils/utc-utils';
import { appendEntityLog, getMonthKeyFromTimestamp } from './entities-logging';
import { ORDER_INCREMENT } from '@/lib/constants/app-constants';
import { getItemCharacterId } from '@/lib/item-character-id';
import { getSaleCharacterId } from '@/lib/sale-character-id';
import { extractMoneyValue, toMoney } from '@/lib/utils/financial-utils';

/**
 * Process all sale lines in a sale
 * Main dispatcher that processes each line based on its kind
 */
export async function processSaleLines(sale: Sale): Promise<void> {
  try {
    console.log(`[processSaleLines] Processing ${sale.lines.length} lines for sale: ${sale.counterpartyName}`);

    // Process each line based on its kind
    for (const line of sale.lines) {
      console.log(`[processSaleLines] Processing line: ${line.kind}, lineId: ${line.lineId}`);

      switch (line.kind) {
        case 'item':
          await processItemSaleLine(line as ItemSaleLine, sale);
          break;
        case 'service':
          await processServiceLine(line as ServiceLine, sale);
          break;
        default:
          console.warn(`[processSaleLines] Unknown line kind: ${(line as any).kind}`);
      }
    }

    // Financial records from sales are created/updated only in onSaleUpsert → updateFinancialRecordsFromSale
    // (creating them here duplicated finrecs on every charged resave).

    console.log(`[processSaleLines] ✅ Processed all lines for sale: ${sale.counterpartyName}`);

  } catch (error) {
    console.error(`[processSaleLines] ❌ Failed to process sale lines for sale ${sale.id}:`, error);
    throw error;
  }
}

/**
 * Process item sale line - reduce item stock at specific site
 */
export async function processItemSaleLine(line: ItemSaleLine, sale: Sale): Promise<void> {
  try {
    const baseItemId = stripToInventoryBaseForLine(line.itemId, line.lineId || line.itemId, sale.id);
    console.log(`[processItemSaleLine] Processing item sale: ${baseItemId} (from ${line.itemId}), quantity: ${line.quantity}`);

    // Idempotency check
    const stockDecrementedKey = EffectKeys.sideEffect('sale', sale.id, `stockDecremented:${line.lineId || line.itemId}`);
    const claim = await acquireEffectClaim({ idempotencyKey: stockDecrementedKey, ownerId: `sale-line-${sale.id}`, commandId: `stock-${line.lineId || line.itemId}`, leaseSeconds: 60 });

    if (!claim) {
      console.log(`[processItemSaleLine] Stock already decremented (or in progress) for line ${line.lineId || line.itemId}, skipping`);
      return;
    }

    // Get the item
    const item = await getItemById(baseItemId);

    if (!item) {
      console.error(`[processItemSaleLine] Item not found: ${baseItemId}`);
      return;
    }

    // A verified repair can add an already-sold Item back to its owning Sale.
    // ensureSoldItemEntities has already preserved that row and its SALE_ITEM
    // Link; processing it as live inventory would otherwise delete it at zero
    // stock. Complete this line's effect without applying inventory effects.
    if (item.status === ItemStatus.SOLD && item.sourceRecordId === sale.id) {
      await resolveEffectClaim({ idempotencyKey: stockDecrementedKey, leaseToken: claim.leaseToken, status: EffectClaimStatus.COMPLETED });
      return;
    }

    // Check if we have enough stock at the sale site
    // Calculate total available quantity from stock array
    const currentStock = item.stock.reduce((sum, stockPoint) => sum + stockPoint.quantity, 0);
    const requiredTotal = line.quantity;

    // [OVERSELL WARNING] If insufficient stock, warn user but allow sale to proceed
    // User confirmation should happen in UI layer (Sales Modal) before calling this workflow
    if (requiredTotal > currentStock) {
      const shortage = requiredTotal - currentStock;
      console.warn(`[processItemSaleLine] ⚠️ Overselling item ${item.name}. Required: ${requiredTotal}, Available: ${currentStock}, Shortage: ${shortage}`);
      console.warn(`[processItemSaleLine] ⚠️ This should have been validated in UI layer with user confirmation`);

      // For now, we'll auto-adjust stock to allow the sale to proceed
      // TODO: UI validation should handle this with user confirmation
      const targetSiteId = (sale.siteId && sale.siteId !== 'none' && sale.siteId !== 'None' ? sale.siteId : null) || (item.stock[0]?.siteId) || 'none';

      let siteStockPoint = item.stock.find(sp => sp.siteId === targetSiteId);

      if (siteStockPoint) {
        siteStockPoint.quantity += shortage;
      } else {
        // Create new stock point if needed
        item.stock.push({
          siteId: targetSiteId,
          quantity: shortage
        });
      }

      // We don't save yet, we let the logic below deduct correctly and then save the final state.
      // This ensures we end up with 0 (or valid) stock after deduction.
    }

    // Live inventory: only adjust site stock — do not bump quantitySold or soldAt (sold row holds that).
    let updatedItem = {
      ...item,
      updatedAt: getUTCNow(),
      stock: item.stock ? item.stock.map(stockPoint => ({ ...stockPoint })) : []
    };

    let remainingToDeduct = line.quantity;

    const deductFromStockIndex = (index: number) => {
      if (index < 0 || index >= updatedItem.stock.length || remainingToDeduct <= 0) return;
      const stockPoint = updatedItem.stock[index];
      const available = stockPoint.quantity;
      const deduction = Math.min(available, remainingToDeduct);
      if (deduction <= 0) return;
      updatedItem.stock[index] = { ...stockPoint, quantity: available - deduction };
      remainingToDeduct -= deduction;
    };

    // Prefer deducting stock from the sale site, if available
    if (sale.siteId) {
      const saleSiteIndex = updatedItem.stock.findIndex(stockPoint => stockPoint.siteId === sale.siteId);
      deductFromStockIndex(saleSiteIndex);
    }

    // Deduct remaining quantities from other stock points
    for (let i = 0; i < updatedItem.stock.length && remainingToDeduct > 0; i++) {
      if (sale.siteId && updatedItem.stock[i].siteId === sale.siteId) continue;
      deductFromStockIndex(i);
    }

    if (remainingToDeduct > 0) {
      console.warn(
        `[processItemSaleLine] Remaining quantity could not be deducted for item ${item.id}. Remaining: ${remainingToDeduct}`
      );
    }

    // Remove empty stock points
    updatedItem.stock = updatedItem.stock.filter(stockPoint => stockPoint.quantity > 0);

    // Calculate remaining stock after sale
    const remainingStock = updatedItem.stock.reduce((sum, stockPoint) => sum + stockPoint.quantity, 0);

    // Handle keepInInventoryAfterSold logic
    const shouldKeepInInventory = item.context?.keepInInventoryAfterSold ?? false;

    // Handle restockToTarget logic (mainly for Network Sales)
    const shouldRestockToTarget = item.context?.restockToTarget ?? false;
    const targetAmount = item.context?.targetAmount || 0;

    if (shouldRestockToTarget && targetAmount > 0) {
      // Restock to target quantity (consignment behavior)
      updatedItem = {
        ...updatedItem,
        status: ItemStatus.FOR_SALE,
        stock: [{ siteId: sale.siteId || updatedItem.stock[0]?.siteId || 'none', quantity: targetAmount }],
        updatedAt: getUTCNow()
      };
      await upsertItem(updatedItem, { skipWorkflowEffects: true });
      console.log(`[processItemSaleLine] 🔄 Restocked ${item.name} to target quantity ${targetAmount}`);
    } else if (shouldKeepInInventory || remainingStock > 0) {
      // Keep item in inventory - either because toggle is ON or there's still stock
      updatedItem = {
        ...updatedItem,
        status: ItemStatus.FOR_SALE, // Keep item active
        updatedAt: getUTCNow()
      };

      // Save the updated item (Skip generic workflow to avoid duplicate logs)
      await upsertItem(updatedItem, { skipWorkflowEffects: true });
    } else {
      // Not keeping in inventory AND no stock remaining - delete the item
      await deleteItem(item.id);
      console.log(`[processItemSaleLine] 🗑️ Deleted inventory item ${item.id} (${item.name}) - quantity reached 0`);
    }

    // Mark effect as complete
    await resolveEffectClaim({ idempotencyKey: stockDecrementedKey, leaseToken: claim.leaseToken, status: EffectClaimStatus.COMPLETED });

    // SOLD item logs: only on the sold-item row (see ensureItemSoldLogsFromSale after ensureSoldItemEntities), not the live inventory id.

    console.log(`[processItemSaleLine] ✅ Processed item sale: ${item.name} x${line.quantity}`);

  } catch (error) {
    console.error(`[processItemSaleLine] ❌ Failed to process item sale line ${line.lineId}:`, error);
    throw error;
  }
}

/**
 * Process service sale line - create task from service
 */
export async function processServiceLine(line: ServiceLine, sale: Sale): Promise<void> {
  try {
    console.log(`[processServiceLine] Processing service sale: ${line.description}`);

    const serviceContext = line.context;
    const taskDescription = serviceContext?.taskDescription || line.description;
    const taskStation = serviceContext?.taskStation || line.station;

    // Idempotency check
    if (!serviceContext?.createTask) {
      return;
    }
    const taskCreatedKey = EffectKeys.sideEffect('sale', sale.id, `taskCreated:${line.lineId}`);
    const claim = await acquireEffectClaim({ idempotencyKey: taskCreatedKey, ownerId: `sale-line-${sale.id}`, commandId: `task-${line.lineId}`, leaseSeconds: 60 });

    if (!claim) {
      console.log(`[processServiceLine] Task already created (or in progress) for line ${line.lineId}, skipping`);
      return;
    }

    // Create task from the canonical service-line context.
    const productionPlan = serviceContext?.productionPlan;
    const taskPoints = serviceContext?.taskRewards?.points || { xp: 0, rp: 0, fp: 0, hp: 0 };
    const taskCost = extractMoneyValue(serviceContext?.taskCost);
    const existingOutputItemId = serviceContext?.outputItemId || productionPlan?.outputItemId;

    const taskContext: Task['context'] = {
      newCustomerName: sale.context?.newCustomerName || undefined,
      financialIntent: taskCost > 0 ? { costIntent: toMoney(taskCost) } : undefined,
      rewardIntent: Object.values(taskPoints).some((value) => Number(value) > 0)
        ? {
            points: taskPoints,
          }
        : undefined,
      productionPlan: productionPlan
        ? {
            ...productionPlan,
            outputItemId: existingOutputItemId,
          }
        : undefined,
    };

    const serviceTask: Task = {
      id: serviceContext?.taskId || `task-${sale.id}-${line.lineId}`,
      name: taskDescription || 'Service Task',
      description: taskDescription || `Service from sale: ${sale.counterpartyName || sale.name}`,
      type: serviceContext?.taskType || 'TASK' as any,
      status: 'Created' as any,
      priority: 'Normal' as any,
      station: taskStation || 'strategy' as any,
      progress: { percentage: 0 },
      order: ORDER_INCREMENT,
      createdAt: getUTCNow(),
      updatedAt: getUTCNow(),
      siteId: sale.siteId,
      parentId: serviceContext?.taskParentId || undefined,
      schedule: serviceContext?.taskDueDate ? { dueDate: serviceContext.taskDueDate } : undefined,
      context: taskContext,
    };

    // Save the task
    await upsertTask(serviceTask);

    const link = makeLink(
      LinkType.SALE_TASK,
      { type: EntityType.SALE, id: sale.id },
      { type: EntityType.TASK, id: serviceTask.id },
      'sold-service'
    );
    await createLink(link);

    // Mark effect as complete
    await resolveEffectClaim({ idempotencyKey: taskCreatedKey, leaseToken: claim.leaseToken, status: EffectClaimStatus.COMPLETED });

    // Log the task creation
    await appendEntityLog(EntityType.TASK, serviceTask.id, LogEventType.CREATED, {
      name: serviceTask.name,
      createdFrom: 'service_sale',
      saleId: sale.id,
      serviceDescription: taskDescription,
      station: taskStation
    }, sale.saleDate || serviceTask.createdAt);

    console.log(`[processServiceLine] ✅ Created task from service: ${serviceTask.name}`);

  } catch (error) {
    console.error(`[processServiceLine] ❌ Failed to process service sale line ${line.lineId}:`, error);
    throw error;
  }
}

export function stripToInventoryBaseForLine(itemId: string, lineId: string, saleId?: string): string {
  if (!itemId.includes('-sold-')) return itemId;

  if (saleId) {
    const saleBundleSuf = `-sold-bundle-${saleId}-${lineId}`;
    if (itemId.endsWith(saleBundleSuf)) return itemId.slice(0, -saleBundleSuf.length);

    const saleSuf = `-sold-${saleId}-${lineId}`;
    if (itemId.endsWith(saleSuf)) return itemId.slice(0, -saleSuf.length);
  }
  
  const suf = `-sold-${lineId}`;
  if (itemId.endsWith(suf)) return itemId.slice(0, -suf.length);
  
  const bundleSuf = `-sold-bundle-${lineId}`;
  if (itemId.endsWith(bundleSuf)) return itemId.slice(0, -bundleSuf.length);
  
  // Robust fallback: if lineId doesn't perfectly match (e.g. legacy sales or mutated lineIds),
  // we can safely assume the base item ID is everything before the first '-sold-'.
  return itemId.split('-sold-')[0];
}

async function ensureSaleItemLink(saleId: string, soldItemId: string): Promise<void> {
  const soldItemLink = makeLink(
    LinkType.SALE_ITEM,
    { type: EntityType.SALE, id: saleId },
    { type: EntityType.ITEM, id: soldItemId },
    'sold-item'
  );
  const ensured = await ensureLink(soldItemLink);
  await Promise.all(ensured.duplicateLinkIds.map((linkId) => removeLink(linkId)));
}

async function syncSaleItemLinks(saleId: string, lines: Sale['lines']): Promise<void> {
  const desiredItemIds = new Set(
    (lines || [])
      .filter((line): line is ItemSaleLine => line.kind === 'item' && Boolean(line.itemId))
      .map((line) => line.itemId),
  );
  const existingLinks = await getLinksFor({ type: EntityType.SALE, id: saleId });
  const saleItemLinks = existingLinks.filter((link) => link.linkType === LinkType.SALE_ITEM);
  const retainedTargets = new Set<string>();

  const byTarget = new Map<string, typeof saleItemLinks>();
  for (const link of saleItemLinks) {
    const targetId = link.target?.type === EntityType.ITEM ? link.target.id : '';
    if (!desiredItemIds.has(targetId)) {
      await removeLink(link.id);
      continue;
    }
    const matches = byTarget.get(targetId) || [];
    matches.push(link);
    byTarget.set(targetId, matches);
  }

  for (const [targetId, matches] of byTarget) {
    matches.sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')) || a.id.localeCompare(b.id));
    const [keep, ...duplicates] = matches;
    if (keep) retainedTargets.add(targetId);
    for (const duplicate of duplicates) await removeLink(duplicate.id);
  }

  for (const itemId of desiredItemIds) {
    if (!retainedTargets.has(itemId)) await ensureSaleItemLink(saleId, itemId);
  }
}

async function syncSoldItemSaleFields(item: Item, line: ItemSaleLine): Promise<Item> {
  const quantitySold = line.quantity || 0;
  const actualSaleValue = toMoney(
    extractMoneyValue(line.unitPrice) * quantitySold,
    line.unitPrice?.currency || item.pricing?.targetPrice?.currency || 'USD',
  );
  const existingSaleValue = item.pricing?.actualSaleValue;
  if (
    item.quantitySold === quantitySold &&
    existingSaleValue?.minorUnits === actualSaleValue.minorUnits &&
    existingSaleValue?.currency === actualSaleValue.currency
  ) {
    return item;
  }

  return upsertItem({
    ...item,
    quantitySold,
    pricing: {
      ...item.pricing,
      actualSaleValue,
    },
    updatedAt: getUTCNow(),
  }, { skipWorkflowEffects: true });
}

/**
 * Ensure Sold Item entities exist for all item lines in a sale.
 * This runs INDEPENDENTLY of stock processing or line-change detection.
 * Each line gets its own idempotency key so it's safe to call on every save.
 * This is the single function that guarantees items appear in Sold Items tab + Archive.
 *
 * Heals: deleted KV clone while effect flag still set (recreates row + SALE_ITEM);
 * ghost composite line.itemId (strips to inventory base then materializes);
 * line left on inventory id after clone delete (clears stale effect, recreates clone).
 */
export async function ensureSoldItemEntities(sale: Sale, previousSale?: Sale): Promise<void> {
    const itemLines = (sale.lines || []).filter(
      (l): l is ItemSaleLine => l.kind === 'item' && 'itemId' in l && !!l.itemId
    );

    if (itemLines.length === 0) {
      await syncSaleItemLinks(sale.id, sale.lines || []);
      return;
    }

    console.log(`[ensureSoldItemEntities] Ensuring ${itemLines.length} item sold entities for sale: ${sale.id}`);

    const { kvSAdd } = await import('@/lib/utils/kv');

    let changedLines = false;
    const newLines = [...(sale.lines || [])];

    for (let i = 0; i < newLines.length; i++) {
      const line = newLines[i];
      if (line.kind !== 'item' || !line.itemId?.trim()) continue;

      const lineId = (line as ItemSaleLine).lineId?.trim() || line.itemId;
      let working = newLines[i] as ItemSaleLine;

      const rowAtLineId = await getItemById(working.itemId);
      if (
        rowAtLineId &&
        rowAtLineId.status === ItemStatus.SOLD &&
        rowAtLineId.sourceRecordId === sale.id
      ) {
        await syncSoldItemSaleFields(rowAtLineId, working);
        await ensureSaleItemLink(sale.id, working.itemId);
        continue;
      }

      let inventoryBaseId = working.itemId;
      if (working.itemId.includes('-sold-')) {
        const stripped = stripToInventoryBaseForLine(working.itemId, lineId, sale.id);
        if (stripped !== working.itemId) {
          inventoryBaseId = stripped;
          working = { ...working, itemId: stripped };
          newLines[i] = working;
          changedLines = true;
        } else {
          console.warn(
            `[ensureSoldItemEntities] Cannot strip inventory base from ${working.itemId} (lineId=${lineId}, sale ${sale.id})`
          );
          continue;
        }
      }

      const primaryCloneId = `${inventoryBaseId}-sold-${sale.id}-${lineId}`;
      const legacyCloneId = `${inventoryBaseId}-sold-bundle-${sale.id}-${lineId}`;
      const effectKey = EffectKeys.sideEffect('sale', sale.id, `soldItemEntity:${lineId}`);
      const legacyBundleEffectKey = EffectKeys.sideEffect('sale', sale.id, `soldItemEntity:bundle:${lineId}`);

      if (previousSale?.lines?.length) {
        const prevLine = previousSale.lines.find(
          (l): l is ItemSaleLine =>
            l.kind === 'item' &&
            !!l.itemId?.trim() &&
            (l.lineId?.trim() || l.itemId) === lineId
        );
        if (prevLine?.itemId) {
          const prevBase = stripToInventoryBaseForLine(prevLine.itemId, lineId, sale.id);
          if (prevBase !== inventoryBaseId) {
            await deleteEffectClaim(effectKey);
            await deleteEffectClaim(legacyBundleEffectKey);
            console.warn(
              `[ensureSoldItemEntities] Inventory base changed for line ${lineId} (${prevBase} → ${inventoryBaseId}); cleared sold-item effects for sale ${sale.id}`
            );
          }
        }
      }

      let hasPrimaryEffect = await isEffectCompleted(effectKey);
      let hasLegacyEffect = await isEffectCompleted(legacyBundleEffectKey);

      let primaryRow = await getItemById(primaryCloneId);
      let legacyRow = await getItemById(legacyCloneId);

      // Self-healing: if a clone exists but was corrupted by the previous bug (status is not SOLD),
      // we treat it as missing so it gets cleanly recreated.
      const isPrimaryCorrupted = primaryRow && primaryRow.status !== ItemStatus.SOLD;
      const isLegacyCorrupted = legacyRow && legacyRow.status !== ItemStatus.SOLD;

      if ((hasPrimaryEffect || hasLegacyEffect) && (!primaryRow && !legacyRow || isPrimaryCorrupted || isLegacyCorrupted)) {
        await deleteEffectClaim(effectKey);
        await deleteEffectClaim(legacyBundleEffectKey);
        hasPrimaryEffect = false;
        hasLegacyEffect = false;
        console.warn(
          `[ensureSoldItemEntities] Stale/corrupted sold-item effect cleared. Recreating for line ${lineId}, sale ${sale.id}`
        );
      }

      if (!hasPrimaryEffect && !hasLegacyEffect) {
        const item = await getItemById(inventoryBaseId);
        if (!item) {
          console.warn(`[ensureSoldItemEntities] Inventory item not found: ${inventoryBaseId}, skipping`);
          continue;
        }

        const refDate = (() => {
          // Inlined saleReferenceDateForItemSoldAndLog — uses top-level SaleStatus import
          const isCollected = sale.status === SaleStatus.COLLECTED ;
          const toValid = (v: unknown): Date | null => {
            if (v == null || v === '') return null;
            const d = v instanceof Date ? v : new Date(v as string);
            return Number.isFinite(d.getTime()) ? d : null;
          };
          const charged = toValid(sale.lifecycle?.chargedAt); if (charged) return charged;
          if (isCollected) { const c = toValid(sale.lifecycle?.collectedAt); if (c) return c; }
          const done = toValid(sale.lifecycle?.doneAt); if (done) return done;
          const sd = toValid(sale.saleDate); if (sd) return sd;
          return getUTCNow();
        })();
        const soldItemEntity: Item = {
          ...item,
          id: primaryCloneId,
          name: item.name,
          status: ItemStatus.SOLD,
          stock: [{ siteId: sale.siteId || item.stock?.[0]?.siteId || 'none', quantity: 0 }],
          quantitySold: working.quantity || 0,
          context: {
            ...item.context,
            soldAt: refDate,
          },
          pricing: {
            ...item.pricing,
            actualSaleValue: toMoney(
              extractMoneyValue(working.unitPrice) * (working.quantity || 0),
              working.unitPrice?.currency || item.pricing?.targetPrice?.currency || 'USD',
            ),
          },
          sourceRecordId: sale.id,
          updatedAt: getUTCNow(),
          description: `Sold in ${sale.counterpartyName || 'Sale'} (${formatForDisplay(refDate)})`
        };

        await upsertItem(soldItemEntity, { skipWorkflowEffects: true });

        const monthKey = formatArchiveMonthKeyUTC(
          soldItemEntity.context?.soldAt ? new Date(soldItemEntity.context.soldAt) : getUTCNow()
        );
        await kvSAdd(buildMonthIndexKey(EntityType.ITEM, monthKey), soldItemEntity.id);
        await kvSAdd(buildArchiveMonthsKey(), monthKey);

        await ensureSaleItemLink(sale.id, soldItemEntity.id);

        const claim = await acquireEffectClaim({ idempotencyKey: effectKey, ownerId: `sale-line-${sale.id}`, commandId: `ensure-${lineId}`, leaseSeconds: 60 });
        if (claim) await resolveEffectClaim({ idempotencyKey: effectKey, leaseToken: claim.leaseToken, status: EffectClaimStatus.COMPLETED });
        console.log(
          `[ensureSoldItemEntities] ✅ Created: ${soldItemEntity.id} (${item.name} x${working.quantity} @ $${working.unitPrice}) → ${monthKey}`
        );
      } else if (!hasPrimaryEffect && hasLegacyEffect && legacyRow) {
        const claim = await acquireEffectClaim({ idempotencyKey: effectKey, ownerId: `sale-line-${sale.id}`, commandId: `ensure-legacy-${lineId}`, leaseSeconds: 60 });
        if (claim) await resolveEffectClaim({ idempotencyKey: effectKey, leaseToken: claim.leaseToken, status: EffectClaimStatus.COMPLETED });
      }

      primaryRow = await getItemById(primaryCloneId);
      legacyRow = await getItemById(legacyCloneId);
      const resolvedCloneId = primaryRow ? primaryCloneId : legacyRow ? legacyCloneId : null;
      if (!resolvedCloneId) {
        console.warn(
          `[ensureSoldItemEntities] No sold row after ensure (line ${lineId}, sale ${sale.id}, base ${inventoryBaseId})`
        );
        continue;
      }

      const soldClone = await getItemById(resolvedCloneId);
      if (!soldClone) {
        console.warn(
          `[ensureSoldItemEntities] Sold clone not found while logging (line ${lineId}, sale ${sale.id}, clone ${resolvedCloneId})`
        );
        continue;
      }
      const soldCloneForLog = await syncSoldItemSaleFields(soldClone, working);

      const parsedSoldTimestamp = soldCloneForLog.context?.soldAt
        ? new Date(soldCloneForLog.context.soldAt)
        : null;
      const logTimestamp =
        parsedSoldTimestamp && Number.isFinite(parsedSoldTimestamp.getTime())
          ? parsedSoldTimestamp
          : getUTCNow();

      // Ensure the Sold clone has an explicit SOLD lifecycle log for the sold-items tab.
      // We append by idempotent event dedupe (same entity + event in month) to avoid duplicates.
      await appendEntityLog(EntityType.ITEM, resolvedCloneId, LogEventType.SOLD, {
        name: soldCloneForLog.name || 'Unknown Item',
        itemType: soldCloneForLog.type,
        subItemType: soldCloneForLog.subItemType,
        soldQuantity: working.quantity || 0,
      }, logTimestamp);

      if (working.itemId !== resolvedCloneId) {
        newLines[i] = { ...working, itemId: resolvedCloneId };
        changedLines = true;
      }
      await ensureSaleItemLink(sale.id, resolvedCloneId);
    }

    if (changedLines) {
      console.log(`[ensureSoldItemEntities] Updating sale ${sale.id} to explicitly point to sold item entities.`);
      const { getSaleById, upsertSale } = await import('@/data-store/datastore');
      // Another workflow step may have persisted calculated totals (for
      // example Booth totalCost) after this process received its snapshot.
      // Merge the latest Sale before replacing line itemIds so that this
      // bookkeeping write cannot erase canonical totals.
      const latestSale = await getSaleById(sale.id);
      await upsertSale(
        { ...(latestSale || sale), lines: newLines },
        { skipWorkflowEffects: true, skipLinkEffects: true },
      );
    }

    await syncSaleItemLinks(sale.id, newLines);
}


