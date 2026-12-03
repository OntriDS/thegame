import 'server-only';

import type { CustomerCounterpartyRole, FinancialRecord } from '@/types/entities';
import { CharacterRole, EntityType, LinkType } from '@/types/enums';
import { getLinksFor } from '@/links/link-registry';

const normalizeId = (value: unknown): string | null => {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
};

export async function resolveFinancialCounterpartyFromLinks(record: Pick<FinancialRecord, 'id'>): Promise<{
  characterId: string | null;
  role: CustomerCounterpartyRole | null;
}> {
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
