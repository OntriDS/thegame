import { NextRequest, NextResponse } from 'next/server';
import { getContractById, upsertContract } from '@/data-store/datastore';
import { getLinksFor } from '@/links/link-registry';
import { requireAdminOrM2MAuth } from '@/lib/api-auth';
import { entityNameValidationError } from '@/lib/utils/entity-name';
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

/** Narrow name-only update for the authorized Pixelbrain Contract adapter. */
export async function PATCH(request: NextRequest) {
  if (!(await requireAdminOrM2MAuth(request))) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    const body = await request.json() as unknown;
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return NextResponse.json({ error: 'Request body must be an object.' }, { status: 400 });
    }

    const input = body as Record<string, unknown>;
    const unsupportedFields = Object.keys(input).filter((key) => !['id', 'expectedName', 'name'].includes(key));
    if (unsupportedFields.length) {
      return NextResponse.json({ error: 'Only id, expectedName, and name are accepted.' }, { status: 400 });
    }
    if (typeof input.id !== 'string' || !input.id.trim()) {
      return NextResponse.json({ error: 'id is required.' }, { status: 400 });
    }
    if (typeof input.expectedName !== 'string' || typeof input.name !== 'string') {
      return NextResponse.json({ error: 'expectedName and name are required strings.' }, { status: 400 });
    }

    const id = input.id.trim();
    const current = await getContractById(id);
    if (!current) return NextResponse.json({ error: 'Contract not found.' }, { status: 404 });
    if (current.name !== input.expectedName) {
      return NextResponse.json({ error: 'Contract name changed since it was read; reread before retrying.' }, { status: 409 });
    }

    const nameError = entityNameValidationError(input.name, current.name, true);
    if (nameError) return NextResponse.json({ error: nameError }, { status: 400 });

    const updated = {
      ...current,
      name: input.name,
      updatedAt: new Date(),
    };
    const saved = await upsertContract(updated);
    return NextResponse.json(saved);
  } catch (error) {
    console.error('[M2M Contracts PATCH] Failed to rename Contract:', error);
    return NextResponse.json({ error: 'Failed to rename Contract.' }, { status: 500 });
  }
}
