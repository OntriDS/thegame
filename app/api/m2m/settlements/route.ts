import { NextRequest, NextResponse } from 'next/server';
import { getAllSettlements, getSettlementById, upsertSettlement } from '@/data-store/datastore';
import { requireM2MAppAuth } from '@/lib/api-auth';
import { pageById, parseApiReadPage } from '@/lib/utils/api-read-page';
import { isKebabEntityName } from '@/lib/utils/entity-name';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  if (!(await requireM2MAppAuth(request, 'pixelbrain'))) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    const params = request.nextUrl.searchParams;
    const page = parseApiReadPage(params);
    if (!page) return NextResponse.json({ error: 'limit must be positive and offset non-negative integers.' }, { status: 400 });
    const id = params.get('id')?.trim();
    const name = params.get('name')?.trim().toLowerCase();
    const regionId = params.get('regionId')?.trim();
    const isActiveParam = params.get('isActive');
    if (isActiveParam !== null && !['true', 'false'].includes(isActiveParam)) {
      return NextResponse.json({ error: 'isActive must be true or false.' }, { status: 400 });
    }

    const settlements = (await getAllSettlements()).filter((settlement) => {
      if (id && settlement.id !== id) return false;
      if (name && settlement.name.trim().toLowerCase() !== name) return false;
      if (regionId && settlement.regionId !== regionId) return false;
      if (isActiveParam !== null && settlement.isActive !== (isActiveParam === 'true')) return false;
      return true;
    });
    return NextResponse.json({ settlements: pageById(settlements, page) });
  } catch (error) {
    console.error('[M2M Settlements GET] Failed to read settlements:', error);
    return NextResponse.json({ error: 'Failed to read settlements.' }, { status: 500 });
  }
}

/** Compare-and-set repair for Settlement names and createdAt only. */
export async function PATCH(request: NextRequest) {
  if (!(await requireM2MAppAuth(request, 'pixelbrain'))) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    const body = await request.json() as unknown;
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return NextResponse.json({ error: 'Request body must be an object.' }, { status: 400 });
    }
    const input = body as Record<string, unknown>;
    if (Object.keys(input).some((key) => key !== 'updates')) {
      return NextResponse.json({ error: 'Only updates are accepted.' }, { status: 400 });
    }
    if (!Array.isArray(input.updates) || input.updates.length < 1 || input.updates.length > 100) {
      return NextResponse.json({ error: 'updates must contain between 1 and 100 records.' }, { status: 400 });
    }

    const requested = input.updates.map((value) => {
      if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
      const record = value as Record<string, unknown>;
      if (Object.keys(record).some((key) => !['id', 'expectedName', 'name', 'expectedCreatedAt', 'createdAt'].includes(key))) return null;
      if (typeof record.id !== 'string' || !record.id.trim()) return null;
      const hasName = record.expectedName !== undefined || record.name !== undefined;
      const hasCreatedAt = record.expectedCreatedAt !== undefined || record.createdAt !== undefined;
      if (!hasName && !hasCreatedAt) return null;
      if (hasName && (typeof record.expectedName !== 'string' || typeof record.name !== 'string' || !isKebabEntityName(record.name))) return null;
      if (hasCreatedAt && (typeof record.expectedCreatedAt !== 'string' || !Number.isFinite(Date.parse(record.expectedCreatedAt)) || typeof record.createdAt !== 'string' || !Number.isFinite(Date.parse(record.createdAt)))) return null;
      return {
        id: record.id.trim(),
        ...(hasName ? { expectedName: record.expectedName as string, name: record.name as string } : {}),
        ...(hasCreatedAt ? { expectedCreatedAt: record.expectedCreatedAt as string, createdAt: record.createdAt as string } : {}),
      };
    });
    if (requested.some((record) => record === null)) {
      return NextResponse.json({ error: 'Each update requires id and a complete name pair, createdAt pair, or both.' }, { status: 400 });
    }
    const records = requested as Array<{ id: string; expectedName?: string; name?: string; expectedCreatedAt?: string; createdAt?: string }>;
    if (new Set(records.map((record) => record.id)).size !== records.length) {
      return NextResponse.json({ error: 'Settlement IDs must be unique.' }, { status: 400 });
    }

    const currentRecords = await Promise.all(records.map((record) => getSettlementById(record.id)));
    const conflictIds = records.flatMap((record, index) => {
      const current = currentRecords[index];
      const nameConflict = record.expectedName !== undefined && current?.name !== record.expectedName;
      const createdAtConflict = record.expectedCreatedAt !== undefined
        && (!current || new Date(current.createdAt).toISOString() !== new Date(record.expectedCreatedAt).toISOString());
      if (!current || nameConflict || createdAtConflict) {
        return [record.id];
      }
      return [];
    });
    if (conflictIds.length) {
      return NextResponse.json({ error: 'Settlement data changed or is missing; reread before retrying.', conflictIds }, { status: 409 });
    }

    const updatedAt = new Date();
    const updated = [];
    for (let index = 0; index < records.length; index++) {
      const record = records[index];
      const current = currentRecords[index]!;
      const saved = await upsertSettlement({
        ...current,
        ...(record.name !== undefined ? { name: record.name } : {}),
        ...(record.createdAt !== undefined ? { createdAt: new Date(record.createdAt) } : {}),
        updatedAt,
      });
      updated.push({ id: saved.id, ...(record.name !== undefined ? { name: saved.name } : {}), ...(record.createdAt !== undefined ? { createdAt: new Date(record.createdAt).toISOString() } : {}) });
    }
    return NextResponse.json({ updated });
  } catch (error) {
    console.error('[M2M Settlements PATCH] Failed to update settlements:', error);
    return NextResponse.json({ error: 'Failed to update settlements.' }, { status: 500 });
  }
}
