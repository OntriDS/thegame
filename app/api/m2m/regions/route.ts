import { NextRequest, NextResponse } from 'next/server';
import { getAllRegions, getRegionById, upsertRegion } from '@/data-store/datastore';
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
    const isActiveParam = params.get('isActive');
    if (isActiveParam !== null && !['true', 'false'].includes(isActiveParam)) {
      return NextResponse.json({ error: 'isActive must be true or false.' }, { status: 400 });
    }

    const regions = (await getAllRegions()).filter((region) => {
      if (id && region.id !== id) return false;
      if (name && region.name.trim().toLowerCase() !== name) return false;
      if (isActiveParam !== null && region.isActive !== (isActiveParam === 'true')) return false;
      return true;
    });
    return NextResponse.json({ regions: pageById(regions, page) });
  } catch (error) {
    console.error('[M2M Regions GET] Failed to read regions:', error);
    return NextResponse.json({ error: 'Failed to read regions.' }, { status: 500 });
  }
}

/** Compare-and-set repair for Region name only. */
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
      if (Object.keys(record).some((key) => !['id', 'expectedName', 'name'].includes(key))) return null;
      if (typeof record.id !== 'string' || !record.id.trim()) return null;
      if (typeof record.expectedName !== 'string' || typeof record.name !== 'string' || !isKebabEntityName(record.name)) return null;
      return { id: record.id.trim(), expectedName: record.expectedName, name: record.name };
    });
    if (requested.some((record) => record === null)) {
      return NextResponse.json({ error: 'Each update requires id, expectedName, and a lowercase kebab-case name.' }, { status: 400 });
    }
    const records = requested as Array<{ id: string; expectedName: string; name: string }>;
    if (new Set(records.map((record) => record.id)).size !== records.length) {
      return NextResponse.json({ error: 'Region IDs must be unique.' }, { status: 400 });
    }

    const currentRecords = await Promise.all(records.map((record) => getRegionById(record.id)));
    const conflictIds = records.flatMap((record, index) => {
      const current = currentRecords[index];
      return !current || current.name !== record.expectedName ? [record.id] : [];
    });
    if (conflictIds.length) {
      return NextResponse.json({ error: 'Region data changed or is missing; reread before retrying.', conflictIds }, { status: 409 });
    }

    const updatedAt = new Date();
    const updated = [];
    for (let index = 0; index < records.length; index++) {
      const current = currentRecords[index]!;
      const update = records[index];
      const saved = await upsertRegion({ ...current, name: update.name, updatedAt });
      updated.push({ id: saved.id, name: saved.name });
    }
    return NextResponse.json({ updated });
  } catch (error) {
    console.error('[M2M Regions PATCH] Failed to update names:', error);
    return NextResponse.json({ error: 'Failed to update region names.' }, { status: 500 });
  }
}
