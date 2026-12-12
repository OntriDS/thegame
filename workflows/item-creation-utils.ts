// @ts-nocheck
// workflows/item-creation-utils.ts
// Item Creation System - DNA/RNA Molecular Pattern Implementation
// Creates items from Tasks and Financial Records using emissary fields

import type { Task, Item, FinancialRecordRuntime } from '@/types/entities';
import { ItemStatus, ItemType, LinkType, EntityType, TaskStatus, EntitySchemaVersion } from '@/types/enums';
import { upsertItem, removeItem, getItemsBySourceTaskId, getItemsBySourceRecordId, getItemById } from '@/data-store/datastore';
// links are created by processLinkEntity()
import { v4 as uuid } from 'uuid';
import { getUTCNow } from '@/lib/utils/utc-utils';
import { getTaskCounterpartyId } from '@/workflows/task-counterparty-resolution';
import { getItemCharacterId } from '@/lib/item-character-id';
import { getFinancialCounterpartyId } from '@/lib/financial-record-counterparty-id';
import { extractMoneyValue, toMoney } from '@/lib/utils/financial-utils';
import { toKebabEntityName } from '@/lib/utils/entity-name';
import { makeLink } from '@/links/links-workflows';
import { createLink } from '@/links/link-registry';
import { getTaskCollectedAt, getTaskDoneAt } from '@/lib/utils/task-lifecycle-utils';
import { acquireEffectClaim, resolveEffectClaim, deleteEffectClaim, deleteEffectClaimsByPrefix } from '@/lib/domain/effects/effect-claim-store';
import { EffectClaimStatus } from '@/types/enums';

/**
 * Determines the default item status based on item type and sale status
 * If the task is in-progress/finishing, items start as IN_PROGRESS so active inventory
 * can track long-running outputs. Otherwise default to CREATED unless sold/explicitly set.
 */
const isValidItemStatus = (status?: string): status is ItemStatus => {
  return Boolean(status) && Object.values(ItemStatus).includes(status as ItemStatus);
};

export function getDefaultItemStatus(
  itemType: string,
  isSold: boolean = false,
  explicitOutputItemStatus?: ItemStatus,
  taskStatus?: TaskStatus
): ItemStatus {
  if (taskStatus === TaskStatus.IN_PROGRESS || taskStatus === TaskStatus.FINISHING) {
    return ItemStatus.IN_PROGRESS;
  }

  if (isSold) {
    return ItemStatus.SOLD;
  }

  if (explicitOutputItemStatus && isValidItemStatus(explicitOutputItemStatus)) {
    return explicitOutputItemStatus;
  }

  return ItemStatus.CREATED;
}

/**
 * Creates an Item entity from a Task's emissary fields
 * IDEMPOTENT: Relies on Effects Registry to prevent duplicate creation
 * This function is only called when Effects Registry confirms no item exists yet
 */
export async function createItemFromTask(task: Task): Promise<Item | null> {
  try {
    const plan = task.context?.productionPlan;
    const outputItemType = plan?.outputItemType ?? task.outputItemType;
    const outputItemSubType = plan?.outputItemSubType ?? task.outputItemSubType;
    const outputQuantity = Number(plan?.outputQuantity ?? task.outputQuantity ?? 1);
    const outputItemName = plan?.outputItemName ?? task.outputItemName;
    const outputItemPrice = plan?.outputItemPrice
      ? extractMoneyValue(plan.outputItemPrice)
      : Number(task.outputItemPrice ?? 0);
    const outputUnitCost = plan?.outputUnitCost
      ? extractMoneyValue(plan.outputUnitCost)
      : Number(task.outputUnitCost ?? 0);
    const isNewItem = plan?.isNewItem ?? task.isNewItem;
    const isSold = plan?.isSold ?? task.isSold;

    console.log(`[createItemFromTask] Starting item creation for task: ${task.name} (${task.id})`);
    console.log(`[createItemFromTask] outputItemType: ${outputItemType}`);
    console.log(`[createItemFromTask] outputQuantity: ${outputQuantity}`);

    const existingOutputItemId = plan?.outputItemId ?? task.outputItemId;
    if (existingOutputItemId && !isNewItem) {
      console.log(`[createItemFromTask] Existing item detected (outputItemId=${existingOutputItemId}) - updating stock`);
      const existingItem = await getItemById(existingOutputItemId);
      if (existingItem) {
        const destinationSiteId =
          (task.targetSiteId && task.targetSiteId !== 'none' && task.targetSiteId !== 'None' ? task.targetSiteId : null) ||
            (task.siteId && task.siteId !== 'none' && task.siteId !== 'None' ? task.siteId : null) ||
            existingItem.stock?.[0]?.siteId ||
            '';

        const quantityToAdd = outputQuantity;
        const updatedStock = Array.isArray(existingItem.stock)
          ? existingItem.stock.map(stockPoint => ({ ...stockPoint }))
          : [];

        const stockIndex = updatedStock.findIndex(stockPoint => stockPoint.siteId === destinationSiteId);
        if (stockIndex >= 0) {
          updatedStock[stockIndex].quantity += quantityToAdd;
        } else {
          updatedStock.push({
            siteId: destinationSiteId,
            quantity: quantityToAdd
          });
        }

        const updatedItem: Item = {
          ...existingItem,
          stock: updatedStock,
          updatedAt: getUTCNow()
        };

        const savedItem = await upsertItem(updatedItem);
        console.log(`[createItemFromTask] ✅ Incremented existing item stock: ${savedItem.id} (+${quantityToAdd} at ${destinationSiteId})`);
        return savedItem;
      } else {
        console.warn(`[createItemFromTask] outputItemId=${existingOutputItemId} not found. Falling back to new item creation.`);
      }
    }

    if (!outputItemType) {
      console.error('Cannot create item: outputItemType is required');
      return null;
    }

    // OPTIMIZED: No need to check for existing items - Effects Registry already did!
    // The workflow only calls this when hasEffect('task:{id}:itemCreated') === false
    console.log(`[createItemFromTask] Creating new item (Effect Registry confirmed no existing item)`);

    const now = getUTCNow();
    const ownerId = getTaskCounterpartyId(task);
    const newItem: Item = {
      id: `item-${task.id}-${Date.now()}`, // More predictable ID based on task ID
      schemaVersion: EntitySchemaVersion.V1,
      version: 0,
      name: toKebabEntityName(outputItemName || `${outputItemType} from ${task.name}`),
      description: `Created from task: ${task.name}`,
      type: outputItemType as ItemType,
      subItemType: outputItemSubType as any,
      status: getDefaultItemStatus(
        outputItemType || '',
        isSold || false,
        plan?.outputItemStatus ?? task.outputItemStatus,
        task.status
      ),
      pricing: {
        unitCost: toMoney(outputUnitCost),
        targetPrice: toMoney(outputItemPrice),
      },
      sourceTaskId: task.id, // Link item back to the task that created it
      createdAt: now,
      updatedAt: now,
      context: {
        ...(plan?.outputItemCollection ?? task.outputItemCollection
          ? { collection: plan?.outputItemCollection ?? task.outputItemCollection }
          : {}),
        year: new Date(getTaskCollectedAt(task) || getTaskDoneAt(task) || now).getUTCFullYear(),
        sourceFileUrl: undefined,
      },
      stock: [
        {
          siteId: (task.targetSiteId && task.targetSiteId !== 'none' && task.targetSiteId !== 'None' ? task.targetSiteId : null) ||
            (task.siteId && task.siteId !== 'none' && task.siteId !== 'None' ? task.siteId : null) ||
            'none',
          quantity: outputQuantity
        }
      ]
    };

    // Store the item in DataStore
    console.log(`[createItemFromTask] Creating new item:`, newItem);
    const createdItem = await upsertItem(newItem);
    if (ownerId) {
      await createLink(makeLink(
        LinkType.ITEM_CHARACTER,
        { type: EntityType.ITEM, id: createdItem.id },
        { type: EntityType.CHARACTER, id: ownerId },
        'owned-by'
      ));
    }
    console.log(`[createItemFromTask] ✅ Item created successfully`);

    return createdItem;
  } catch (error) {
    console.error('Error creating item from task:', error);
    return null;
  }
}

/**
 * Creates an Item entity from a Financial Record's emissary fields
 * IDEMPOTENT: Relies on Effects Registry to prevent duplicate creation
 * This function is only called when Effects Registry confirms no item exists yet
 */
export async function createItemFromRecord(record: FinancialRecordRuntime): Promise<Item | null> {
  try {
    const plan = record.context?.productionPlan;
    const outputItemType = plan?.outputItemType ?? (record as any).outputItemType;
    const outputItemSubType = plan?.outputItemSubType ?? (record as any).outputItemSubType;
    const outputQuantity = Number(plan?.outputQuantity ?? (record as any).outputQuantity ?? 1);
    const outputItemName = plan?.outputItemName ?? (record as any).outputItemName;
    const outputItemPrice = plan?.outputItemPrice
      ? extractMoneyValue(plan.outputItemPrice)
      : Number((record as any).outputItemPrice ?? 0);
    const outputUnitCost = plan?.outputUnitCost
      ? extractMoneyValue(plan.outputUnitCost)
      : Number((record as any).outputUnitCost ?? 0);
    console.log(`[createItemFromRecord] Starting item creation for record: ${record.name} (${record.id})`);
    console.log(`[createItemFromRecord] outputItemType: ${outputItemType}`);
    console.log(`[createItemFromRecord] outputQuantity: ${outputQuantity}`);

    const isValidSite = (siteId: string | null | undefined) => {
      const normalized = String(siteId || '').trim();
      return Boolean(normalized && normalized !== 'None' && normalized !== 'none');
    };

    const resolvedOwnerCharacterId = getFinancialCounterpartyId(record);

    if (record.outputItemId && !record.isNewItem) {
      console.log(`[createItemFromRecord] Existing item detected (outputItemId=${record.outputItemId}) - updating stock`);
      const existingItem = await getItemById(record.outputItemId);
      if (existingItem) {
        const destinationSiteId =
          (isValidSite(record.targetSiteId) ? record.targetSiteId as string :
            (isValidSite(record.siteId) ? record.siteId as string : null)) ||
          existingItem.stock?.[0]?.siteId ||
          '';

        const quantityToAdd = outputQuantity;
        const updatedStock = Array.isArray(existingItem.stock)
          ? existingItem.stock.map(stockPoint => ({ ...stockPoint }))
          : [];

        const stockIndex = updatedStock.findIndex(stockPoint => stockPoint.siteId === destinationSiteId);
        if (stockIndex >= 0) {
          updatedStock[stockIndex].quantity += quantityToAdd;
        } else {
          updatedStock.push({
            siteId: destinationSiteId,
            quantity: quantityToAdd
          });
        }

        const updatedItem: Item = {
          ...existingItem,
          stock: updatedStock,
          updatedAt: getUTCNow(),
        };

        const savedItem = await upsertItem(updatedItem);
        console.log(`[createItemFromRecord] ✅ Incremented existing item stock: ${savedItem.id} (+${quantityToAdd} at ${destinationSiteId})`);
        return savedItem;
      } else {
        console.warn(`[createItemFromRecord] outputItemId=${record.outputItemId} not found. Falling back to new item creation.`);
      }
    }

    if (!outputItemType) {
      console.error('Cannot create item: outputItemType is required');
      return null;
    }

    // OPTIMIZED: No need to check for existing items - Effects Registry already did!
    // The workflow only calls this when hasEffect('record:{id}:itemCreated') === false
    console.log(`[createItemFromRecord] Creating new item (Effect Registry confirmed no existing item)`);

    const resolvedSiteId =
      (isValidSite(record.targetSiteId) ? record.targetSiteId as string :
        (isValidSite(record.siteId) ? record.siteId as string : null)) ||
      '';

    const now = getUTCNow();
    const newItem: Item = {
      id: `item-${record.id}-${Date.now()}`, // More predictable ID based on record ID
      schemaVersion: EntitySchemaVersion.V1,
      version: 0,
      name: toKebabEntityName(outputItemName || `${outputItemType} from ${record.name}`),
      description: `Created from record: ${record.name}`,
      type: outputItemType as ItemType,
      subItemType: outputItemSubType as any,
      status: getDefaultItemStatus(outputItemType || '', plan?.isSold || (record as any).isSold || false, plan?.outputItemStatus ?? (record as any).outputItemStatus),
      pricing: {
        unitCost: toMoney(outputUnitCost),
        targetPrice: toMoney(outputItemPrice),
      },
      sourceRecordId: record.id, // Link item back to the record that created it
      createdAt: now,
      updatedAt: now,
      context: {
        ...(plan?.outputItemCollection ?? (record as any).outputItemCollection
          ? { collection: plan?.outputItemCollection ?? (record as any).outputItemCollection }
          : {}),
        year: record.year,
      },
      stock: [
        {
          siteId: resolvedSiteId || 'none',
          quantity: outputQuantity
        }
      ]
    };

    // Store the item in DataStore
    console.log(`[createItemFromRecord] Creating new item:`, newItem);
    const createdItem = await upsertItem(newItem);
    if (resolvedOwnerCharacterId) {
      await createLink(makeLink(
        LinkType.ITEM_CHARACTER,
        { type: EntityType.ITEM, id: createdItem.id },
        { type: EntityType.CHARACTER, id: resolvedOwnerCharacterId },
        'owned-by'
      ));
    }
    console.log(`[createItemFromRecord] ✅ Item created successfully`);

    return createdItem;
  } catch (error) {
    console.error('Error creating item from record:', error);
    return null;
  }
}

/**
 * Removes all items created by a specific task
 * Used when task is uncompleted or deleted
 * OPTIMIZED: Uses indexed query instead of loading all items
 */
export async function removeItemsCreatedByTask(taskId: string): Promise<void> {
  try {
    console.log(`[removeItemsCreatedByTask] Removing items created by task: ${taskId}`);

    // OPTIMIZED: Only load items created by this task, not all items
    const itemsToRemove = await getItemsBySourceTaskId(taskId);

    console.log(`[removeItemsCreatedByTask] Found ${itemsToRemove.length} items to remove`);

    // Remove each item created by this task
    for (const item of itemsToRemove) {
      try {
        await removeItem(item.id);
        console.log(`[removeItemsCreatedByTask] ✅ Removed item: ${item.name} (${item.id})`);
      } catch (error) {
        console.error(`[removeItemsCreatedByTask] ❌ Failed to remove item ${item.id}:`, error);
      }
    }

    // Dispatch event to update UI
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('itemsUpdated'));
    }

    console.log(`[removeItemsCreatedByTask] ✅ Completed removal of ${itemsToRemove.length} items`);
  } catch (error) {
    console.error('Error removing items created by task:', error);
  }
}

/**
 * Removes all items created by a specific financial record
 * Used when financial record is deleted
 * OPTIMIZED: Uses indexed query instead of loading all items
 */
export async function removeItemsCreatedByRecord(recordId: string): Promise<void> {
  try {
    console.log(`[removeItemsCreatedByRecord] Removing items created by record: ${recordId}`);

    // OPTIMIZED: Only load items created by this record, not all items
    const itemsToRemove = await getItemsBySourceRecordId(recordId);

    console.log(`[removeItemsCreatedByRecord] Found ${itemsToRemove.length} items to remove`);

    // Remove each item created by this record
    for (const item of itemsToRemove) {
      try {
        await removeItem(item.id);
        console.log(`[removeItemsCreatedByRecord] ✅ Removed item: ${item.name} (${item.id})`);
      } catch (error) {
        console.error(`[removeItemsCreatedByRecord] ❌ Failed to remove item ${item.id}:`, error);
      }
    }

    // Dispatch event to update UI
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('itemsUpdated'));
    }

    console.log(`[removeItemsCreatedByRecord] ✅ Completed removal of ${itemsToRemove.length} items`);
  } catch (error) {
    console.error('Error removing items created by record:', error);
  }
}

/**
 * Enhanced item creation - pure business logic, no link creation
 */
export async function processItemCreationWithLinks(item: Item): Promise<Item> {
  console.log(`[processItemCreationWithLinks] Processing item creation: ${item.name} (${item.id})`);

  return item;
}

