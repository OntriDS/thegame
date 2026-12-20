import { NextRequest, NextResponse } from 'next/server';
import { getContractById } from '@/data-store/datastore';
import { getLinksFor } from '@/links/link-registry';
import { requireAdminOrM2MAuth } from '@/lib/api-auth';
import { CanonicalLinkType, EntityType } from '@/types/enums';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  if (!(await requireAdminOrM2MAuth(request))) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const params = request.nextUrl.searchParams;
  const id = params.get('id')?.trim();
  const ownerId = params.get('ownerCharacterId')?.trim();
  const counterpartyId = params.get('counterpartyCharacterId')?.trim();
  if (id && (ownerId || counterpartyId)) {
    return NextResponse.json({ error: 'Supply id or both Character IDs, not both.' }, { status: 400 });
  }
  if (!id && (!ownerId || !counterpartyId)) {
    return NextResponse.json({ error: 'Supply id or both ownerCharacterId and counterpartyCharacterId.' }, { status: 400 });
  }

  try {
    let contractIds: string[];
    if (id) {
      contractIds = [id];
    } else {
      const [ownerLinks, counterpartyLinks] = await Promise.all([
        getLinksFor({ type: EntityType.CHARACTER, id: ownerId! }),
        getLinksFor({ type: EntityType.CHARACTER, id: counterpartyId! }),
      ]);
      const ownerContracts = new Set(ownerLinks
        .filter((link) => link.linkType === CanonicalLinkType.CHARACTER_CONTRACT
          && link.relationship === 'owner' && link.target.type === EntityType.CONTRACT)
        .map((link) => link.target.id));
      const counterpartContracts = new Set(counterpartyLinks
        .filter((link) => link.linkType === CanonicalLinkType.CHARACTER_CONTRACT
          && link.relationship === 'counterparty' && link.target.type === EntityType.CONTRACT)
        .map((link) => link.target.id));
      contractIds = [...ownerContracts].filter((contractId) => counterpartContracts.has(contractId));
    }

    const records = await Promise.all(contractIds.map(async (contractId) => {
      const contract = await getContractById(contractId);
      if (!contract) return null;
      const links = await getLinksFor({ type: EntityType.CONTRACT, id: contractId });
      return { ...contract, links };
    }));
    return NextResponse.json({ contracts: records.filter(Boolean) });
  } catch (error) {
    console.error('[M2M Contracts GET] Failed to read contracts:', error);
    return NextResponse.json({ error: 'Failed to read contracts.' }, { status: 500 });
  }
}
