// @ts-nocheck
// app/api/sales/route.ts
import { NextResponse, NextRequest } from 'next/server';
import { v4 as uuid } from 'uuid';
import type { Sale } from '@/types/entities';
import { getAllSales, getSaleById, upsertSale, getSalesForMonth } from '@/data-store/datastore';
import { requireAdminOrM2MAuth, requireAdminAuth } from '@/lib/api-auth';
// UTC STANDARDIZATION: Using new UTC utilities
import { getUTCNow, startOfDayUTC } from '@/lib/utils/utc-utils';
import { parseDateToUTC } from '@/lib/utils/date-parsers';
import { entityNameValidationError } from '@/lib/utils/entity-name';

// Force dynamic rendering - this route accesses cookies
export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  if (!(await requireAdminAuth(req))) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const params = req.nextUrl.searchParams;
  const monthParam = params.get('month');
  const yearParam = params.get('year');

  const normalizeYear = (y: string | null): number | null => {
    if (!y) return null;
    const n = parseInt(y, 10);
    if (isNaN(n)) return null;
    return n < 100 ? 2000 + n : n;
  };
  const parseMonth = (m: string | null): number | null => {
    if (!m) return null;
    const n = parseInt(m, 10);
    if (isNaN(n) || n < 1 || n > 12) return null;
    return n;
  };

  const month = parseMonth(monthParam);
  const year = normalizeYear(yearParam);

  try {
    let data: Sale[];
    if (month && year) {
      data = await getSalesForMonth(year, month);
    } else {
      // Use UTC now for default query
      const now = getUTCNow();
      data = await getSalesForMonth(now.getUTCFullYear(), now.getUTCMonth() + 1);
    }
    return NextResponse.json(data);
  } catch (error) {
    return NextResponse.json({ error: 'Failed to fetch sales' }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  if (!(await requireAdminOrM2MAuth(req))) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  try {
    const body = (await req.json()) as Sale & { customerId?: unknown; __saleRelations?: any };
    const existingSale = body.id ? await getSaleById(body.id) : undefined;
    const nameError = entityNameValidationError(body.name, existingSale?.name, !existingSale);
    if (nameError) return NextResponse.json({ error: nameError }, { status: 400 });
    
    // Strict schema enforcement: new records must not persist legacy link fields directly on the root entity.
    const legacyKeys = ['ownerId', 'characterId', 'siteId', 'targetSiteId', 'partnerId'];
    const legacyKey = legacyKeys.find((key) => Object.prototype.hasOwnProperty.call(body, key) && (body as any)[key] !== undefined);
    if (legacyKey) {
      throw new Error(`SALE_CANONICAL_WRITE_REJECTED: ${legacyKey} must be represented by canonical Links via __saleRelations.`);
    }

    const { customerId: _dropLegacySaleCustomerId, links: _dropEmbeddedLinks, __saleRelations, ...bodyRest } = body;
    const sale = {
      ...bodyRest,
      __saleRelations,
      id: body.id || uuid(),
      createdAt: body.createdAt ? parseDateToUTC(body.createdAt) : getUTCNow(),
      updatedAt: getUTCNow(),
      saleDate: body.saleDate ? parseDateToUTC(body.saleDate) : startOfDayUTC(getUTCNow()),
      doneAt: body.doneAt ? parseDateToUTC(body.doneAt) : undefined,
      cancelledAt: body.cancelledAt ? parseDateToUTC(body.cancelledAt) : undefined
    };
    const forceSave = req.nextUrl.searchParams.get('force') === 'true';
    const saved = await upsertSale(sale, { forceSave });
    return NextResponse.json(saved);
  } catch (error) {
    console.error('[API] Error saving sale:', error);

    if (error instanceof Error && error.message.includes('DUPLICATE_SALE_DETECTED')) {
      return NextResponse.json(
        { error: error.message, isDuplicate: true },
        { status: 409 }
      );
    }

    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Failed to save sale' },
      { status: 500 }
    );
  }
}
