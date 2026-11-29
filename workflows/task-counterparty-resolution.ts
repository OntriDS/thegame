// @ts-nocheck
// workflows/task-counterparty-resolution.ts
// Shared helpers to resolve a task's effective counterparty identity for financial propagation.

import type { Task, CustomerCounterpartyRole } from '@/types/entities';
import { CharacterRole, EntityType, LinkType } from '@/types/enums';
import { getSaleById } from '@/data-store/datastore';
import { getLinksFor } from '@/links/link-registry';
import { getSaleCharacterId } from '@/lib/sale-character-id';
import { resolveSaleCharacterId } from '@/lib/sale-relationship-selectors';

export type CounterpartyResolutionSource = 'task-command' | 'task-character-link' | 'sale-fallback' | 'none';

export interface ResolvedTaskCounterparty {
  characterId: string | null;
  characterRole: CustomerCounterpartyRole | null;
  source: CounterpartyResolutionSource;
}

const normalizeRole = (role: unknown): CustomerCounterpartyRole | null => {
  if (typeof role === 'string') {
    const normalized = role.trim().toLowerCase();
    if (normalized === CharacterRole.CUSTOMER || normalized === CharacterRole.BENEFICIARY) {
      return normalized;
    }
  }
  return null;
};

const normalizeId = (value: unknown): string | null => {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
};

async function resolveByTaskFields(task: Task): Promise<ResolvedTaskCounterparty | null> {
  const commandCounterparty = (task as any).__counterparty;
  const characterId = normalizeId(commandCounterparty?.id);
  if (characterId) {
    return {
      characterId,
      characterRole: normalizeRole(commandCounterparty.role) || CharacterRole.CUSTOMER,
      source: 'task-command',
    };
  }
  return null;
}

async function resolveByTaskCharacterLink(taskId: string): Promise<ResolvedTaskCounterparty | null> {
  const links = await getLinksFor({ type: EntityType.TASK, id: taskId });
  const taskCharacterLink = links.find(
    (link) =>
      link.linkType === LinkType.TASK_CHARACTER &&
      link.target.type === EntityType.CHARACTER &&
      !!link.target.id &&
      (link.relationship === CharacterRole.CUSTOMER || link.relationship === CharacterRole.BENEFICIARY)
  );

  if (!taskCharacterLink) return null;

  return {
    characterId: taskCharacterLink.target.id,
    characterRole: normalizeRole(taskCharacterLink.relationship) || CharacterRole.CUSTOMER,
    source: 'task-character-link'
  };
}

async function resolveBySaleFallback(sourceSaleId: string | null | undefined): Promise<ResolvedTaskCounterparty | null> {
  if (!sourceSaleId) return null;

  const sale = await getSaleById(sourceSaleId);
  const saleCustomerId = await resolveSaleCharacterId(sale);
  if (!saleCustomerId) return null;

  return {
    characterId: saleCustomerId,
    characterRole: CharacterRole.CUSTOMER,
    source: 'sale-fallback'
  };
}

export async function resolveCounterpartyForTask(task: Task): Promise<ResolvedTaskCounterparty> {
  const byTaskFields = await resolveByTaskFields(task);
  if (byTaskFields) return byTaskFields;

  const byLink = await resolveByTaskCharacterLink(task.id);
  if (byLink) return byLink;

  const bySale = await resolveBySaleFallback(task.sourceSaleId);
  if (bySale) return bySale;

  return { characterId: null, characterRole: null, source: 'none' };
}

export const getTaskCounterpartyId = (task?: Task | null): string | null => {
  if (!task) return null;
  return normalizeId((task as any).__counterparty?.id);
};

export const getTaskCounterpartyRole = (task?: Task | null): CustomerCounterpartyRole | null => {
  if (!task) return null;
  return normalizeRole((task as any).__counterparty?.role);
};

export function withResolvedTaskCounterparty(task: Task, resolution: ResolvedTaskCounterparty): Task {
  const currentCharacterId = getTaskCounterpartyId(task);
  if (
    currentCharacterId === resolution.characterId &&
    getTaskCounterpartyRole(task) === resolution.characterRole
  ) {
    return task;
  }

  return {
    ...task,
    __counterparty: resolution.characterId
      ? { id: resolution.characterId, role: resolution.characterRole || CharacterRole.CUSTOMER }
      : null,
  };
}

