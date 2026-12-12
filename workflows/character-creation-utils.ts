// @ts-nocheck
// workflows/character-creation-utils.ts
// Character Creation System - DNA/RNA Molecular Pattern Implementation
// Creates characters from Tasks, Sales, Financial Records, and Items using emissary fields

import type { Task, Sale, FinancialRecordRuntime, Item, Character } from '@/types/entities';
import { getUTCNow } from '@/lib/utils/utc-utils';
import { CharacterRole } from '@/types/enums';
import { upsertCharacter } from '@/data-store/datastore';
import { acquireEffectClaim, resolveEffectClaim, deleteEffectClaim, deleteEffectClaimsByPrefix } from '@/lib/domain/effects/effect-claim-store';
import { EffectClaimStatus } from '@/types/enums';
import { EffectKeys } from '@/data-store/keys';
import { toKebabEntityName } from '@/lib/utils/entity-name';
import { getTaskCounterpartyRole } from '@/workflows/task-counterparty-resolution';
import { getFinancialCounterpartyRole } from '@/lib/financial-record-counterparty-id';

/**
 * Creates a Character entity from emissary fields
 * IDEMPOTENT: Relies on Effects Registry to prevent duplicate creation
 * This function is only called when Effects Registry confirms no character exists yet
 * 
 * @param entityType - Type of entity creating the character (task, sale, financial, item)
 * @param entityId - ID of the entity creating the character
 * @param entityName - Name of the entity creating the character
 * @param newCustomerName - Name for the new character (from emissary field)
 * @returns Created Character or null if creation failed
 */
export async function createCharacterFromEntity(
  entityType: 'task' | 'sale' | 'financial' | 'item',
  entityId: string,
  entityName: string,
  newCustomerName: string,
  customerRole: CharacterRole = CharacterRole.CUSTOMER
): Promise<Character | null> {
  try {
    console.log(`[createCharacterFromEntity] Starting character creation from ${entityType}: ${entityName} (${entityId})`);
    console.log(`[createCharacterFromEntity] newCustomerName: ${newCustomerName}`);
    
    if (!newCustomerName || !newCustomerName.trim()) {
      console.error(`Cannot create character: newCustomerName is required`);
      return null;
    }
    
    // OPTIMIZED: No need to check for existing characters - Effects Registry already did!
    // The workflow only calls this when hasEffect('{entityType}:{id}:characterCreated') === false
    console.log(`[createCharacterFromEntity] Creating new character (Effect Registry confirmed no existing character)`);
    
    const newCharacter: Character = {
      id: `character-${getUTCNow().getTime()}-${Math.random().toString(36).substr(2, 9)}`,
      name: toKebabEntityName(newCustomerName),
      description: `${customerRole} character created from ${entityType}: ${entityName}`,
      roles: [customerRole],
      qualifications: [],
      lastActiveAt: getUTCNow(),
      isActive: true,
      createdAt: getUTCNow(),
      updatedAt: getUTCNow(),
    };
    
    // Store the character in DataStore
    console.log(`[createCharacterFromEntity] Creating new character:`, newCharacter);
    const createdCharacter = await upsertCharacter(newCharacter);
    console.log(`[createCharacterFromEntity] ✅ Character created successfully: ${createdCharacter.name}`);
    
    return createdCharacter;
  } catch (error) {
    console.error(`[createCharacterFromEntity] ❌ Error creating character from ${entityType} ${entityId}:`, error);
    return null;
  }
}

/**
 * Convenience functions for specific entity types
 * These follow the same pattern as item-creation-utils.ts and financial-record-utils.ts
 */

export async function createCharacterFromTask(task: Task): Promise<Character | null> {
  const newCustomerName = task.context?.newCustomerName || task.newCustomerName;
  if (!newCustomerName) {
    return null;
  }
  return createCharacterFromEntity(
    'task',
    task.id,
    task.name,
    newCustomerName,
    getTaskCounterpartyRole(task) || CharacterRole.CUSTOMER
  );
}

export async function createCharacterFromSale(sale: Sale): Promise<Character | null> {
  if (!sale.context?.newCustomerName) {
    return null;
  }
  return createCharacterFromEntity('sale', sale.id, sale.counterpartyName || sale.name, sale.context?.newCustomerName);
}

export async function createCharacterFromFinancial(record: FinancialRecordRuntime): Promise<Character | null> {
  const newCustomerName = record.context?.newCustomerName;
  if (!newCustomerName) {
    return null;
  }
  return createCharacterFromEntity(
    'financial',
    record.id,
    record.name,
    newCustomerName,
    getFinancialCounterpartyRole(record) || CharacterRole.CUSTOMER
  );
}

export async function createCharacterFromItem(item: Item): Promise<Character | null> {
  const newOwnerName = (item as Item & { context?: Item['context'] & { newOwnerName?: string } }).context?.newOwnerName;
  if (!newOwnerName) {
    return null;
  }
  return createCharacterFromEntity('item', item.id, item.name, newOwnerName);
}


