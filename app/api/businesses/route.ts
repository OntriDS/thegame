// @ts-nocheck
// app/api/businesses/route.ts
import { NextResponse, NextRequest } from 'next/server';
import { v4 as uuid } from 'uuid';
import type { Business } from '@/types/entities';
import { requireAdminAuth, requireAdminOrM2MAuth } from '@/lib/api-auth';
import { getAllBusinesses, getBusinessById, upsertBusiness } from '@/data-store/datastore';
import { onBusinessUpsert } from '@/workflows/entities-workflows/business.workflow';
import { entityNameValidationError } from '@/lib/utils/entity-name';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  if (!(await requireAdminAuth(req))) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  try {
    const entities = await getAllBusinesses();
    return NextResponse.json(entities);
  } catch (error) {
    console.error('[Businesses API] Failed to fetch:', error);
    return NextResponse.json({ error: 'Failed to fetch businesses' }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  if (!(await requireAdminOrM2MAuth(req))) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  try {
    const body = (await req.json()) as Business;
    const existingBusiness = body.id ? await getBusinessById(body.id) : null;
    const nameError = entityNameValidationError(body.name, existingBusiness?.name, !existingBusiness);
    if (nameError) return NextResponse.json({ error: nameError }, { status: 400 });
    const { links: _dropEmbeddedLinks, ...bodyRest } = body;
    const entity: Business = {
      ...bodyRest,
      id: body.id || uuid(),
      createdAt: body.createdAt ? new Date(body.createdAt) : new Date(),
      updatedAt: new Date(),
    };
    const saved = await upsertBusiness(entity);

    // Trigger workflow for logging
    await onBusinessUpsert(saved);

    return NextResponse.json(saved);
  } catch (error) {
    console.error('[Businesses API] Failed to save:', error);
    return NextResponse.json({ error: 'Failed to save business' }, { status: 500 });
  }
}

