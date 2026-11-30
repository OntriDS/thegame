import type { CustomerCounterpartyRole, FinancialRecord, FinancialRecordRuntime } from '@/types/entities';
import { CharacterRole, EntityType, LinkType } from '@/types/enums';

const normalizeId = (value: unknown): string | null => {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
};

export function getFinancialCounterpartyId(record?: FinancialRecord | FinancialRecordRuntime | null): string | null {
  if (!record) return null;
  const runtime = record as FinancialRecordRuntime;
  return normalizeId(runtime.__financialRelations?.characterId) ||
    normalizeId(runtime.characterId);
}

/** Persisted records carry this role on FINREC_CHARACTER Links. Workflow
 * commands carry it temporarily in FinancialRecordRuntime. */
export function getFinancialCounterpartyRole(record?: FinancialRecord | FinancialRecordRuntime | null): CustomerCounterpartyRole | null {
  if (!record) return null;
  const runtime = record as FinancialRecordRuntime;
  const runtimeRole = runtime.__financialRelations?.characterRelationship || runtime.characterRelationship;
  if (typeof runtimeRole === 'string') {
    const normalized = runtimeRole.trim().toLowerCase();
    if (normalized === CharacterRole.CUSTOMER || normalized === CharacterRole.BENEFICIARY) return normalized;
  }
  return null;
}

export async function resolveFinancialCounterpartyFromLinks(record: Pick<FinancialRecord, 'id'>): Promise<{
  characterId: string | null;
  role: CustomerCounterpartyRole | null;
}> {
  const { getLinksFor } = await import('@/links/link-registry');
  const links = await getLinksFor({ type: EntityType.FINANCIAL, id: record.id });
  const link = links.find((candidate: any) =>
    candidate.linkType === LinkType.FINREC_CHARACTER &&
    candidate.target?.type === EntityType.CHARACTER
  ) as any;
  const role = String(link?.relationship || '').trim().toLowerCase();
  return {
    characterId: normalizeId(link?.target?.id),
    role: role === CharacterRole.CUSTOMER || role === CharacterRole.BENEFICIARY ? role : null,
  };
}

