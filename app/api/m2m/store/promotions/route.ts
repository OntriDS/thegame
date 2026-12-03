import { NextRequest, NextResponse } from 'next/server';
import { v4 as uuid } from 'uuid';
import { iamService } from '@/lib/iam-service';
import { getItemById } from '@/data-store/repositories/item.repo';
import {
  getStorePromotions,
  hasOverlappingStorePromotion,
  saveStorePromotion,
} from '@/data-store/repositories/store-promotion.repo';
import { ItemStatus } from '@/types/enums';
import type { Money } from '@/types/entities';
import type { StorePromotionV1 } from '@/types/store-promotion';
import { getUTCNow } from '@/lib/utils/utc-utils';

async function authorize(request: NextRequest) {
  const header = request.headers.get('authorization');
  if (!header?.startsWith('Bearer ')) return false;
  const result = await iamService.verifyM2MToken(header.slice(7));
  // The store frontend reads and applies Drops; Pixelbrain's interactive
  // Workbench action creates/cancels them after explicit Creator approval.
  return result.valid && result.appId !== undefined &&
    ['akiles-ecosystem', 'pixelbrain'].includes(result.appId);
}

export async function GET(request: NextRequest) {
  if (!(await authorize(request))) {
    return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });
  }
  const itemId = request.nextUrl.searchParams.get('itemId');
  const now = getUTCNow().toISOString();
  const offers = await getStorePromotions();
  return NextResponse.json({
    success: true,
    promotions: offers.filter((offer) =>
      offer.status === 'approved' && offer.startsAt <= now && now < offer.endsAt &&
      (!itemId || offer.itemId === itemId)
    ),
  });
}

export async function POST(request: NextRequest) {
  if (!(await authorize(request))) {
    return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });
  }
  try {
    const body = await request.json() as Record<string, unknown>;
    const itemId = typeof body.itemId === 'string' ? body.itemId.trim() : '';
    const approvalRef = typeof body.approvalRef === 'string' ? body.approvalRef.trim() : '';
    const percentOff = body.percentOff === undefined ? 20 : body.percentOff;
    const startsAt = typeof body.startsAt === 'string' ? body.startsAt : '';
    const endsAt = typeof body.endsAt === 'string' ? body.endsAt : '';
    const start = Date.parse(startsAt);
    const end = Date.parse(endsAt);
    const startIso = Number.isFinite(start) ? new Date(start).toISOString() : '';
    const endIso = Number.isFinite(end) ? new Date(end).toISOString() : '';
    if (!itemId || !approvalRef || typeof percentOff !== 'number' ||
      !Number.isInteger(percentOff) || percentOff < 1 || percentOff > 99 ||
      !Number.isFinite(start) || !Number.isFinite(end) || start >= end ||
      !startsAt.endsWith('Z') || !endsAt.endsWith('Z')) {
      return NextResponse.json({ success: false, error: 'Provide itemId, integer percentOff (1-99), UTC startsAt/endsAt, and approvalRef.' }, { status: 400 });
    }
    const now = getUTCNow().toISOString();
    if (startIso <= now) {
      return NextResponse.json({ success: false, error: 'New Drop windows must start in the future.' }, { status: 400 });
    }
    const item = await getItemById(itemId);
    if (!item || item.status !== ItemStatus.FOR_SALE) {
      return NextResponse.json({ success: false, error: 'Item is not available for sale.' }, { status: 404 });
    }
    if (item.pricing.targetPrice.currency !== 'USD') {
      return NextResponse.json({ success: false, error: 'Drop offers currently support the online checkout currency (USD) only.' }, { status: 409 });
    }
    if (await hasOverlappingStorePromotion(itemId, startIso, endIso)) {
      return NextResponse.json({ success: false, error: 'An approved Drop already overlaps this Item window.' }, { status: 409 });
    }
    const regularPrice = item.pricing.targetPrice as Money;
    if (!/^\d+$/.test(regularPrice.minorUnits) || BigInt(regularPrice.minorUnits) <= BigInt(0)) {
      return NextResponse.json({ success: false, error: 'Item must have a valid positive fixed price.' }, { status: 409 });
    }
    const regularMinor = BigInt(regularPrice.minorUnits);
    const dropMinor = (regularMinor * BigInt(100 - percentOff) + BigInt(50)) / BigInt(100);
    const offer: StorePromotionV1 = {
      schemaVersion: 1,
      id: uuid(),
      itemId,
      percentOff,
      startsAt: startIso,
      endsAt: endIso,
      approvalRef,
      status: 'approved',
      regularPrice,
      dropPrice: { minorUnits: dropMinor.toString(), currency: regularPrice.currency },
      createdAt: now,
      updatedAt: now,
    };
    await saveStorePromotion(offer);
    return NextResponse.json({ success: true, promotion: offer }, { status: 201 });
  } catch (error) {
    console.error('[M2M Store Promotions] Error:', error);
    return NextResponse.json({ success: false, error: 'Failed to create Drop offer.' }, { status: 500 });
  }
}

export async function PATCH(request: NextRequest) {
  if (!(await authorize(request))) {
    return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });
  }
  const body = await request.json().catch(() => null) as { id?: unknown } | null;
  const id = typeof body?.id === 'string' ? body.id.trim() : '';
  const { getStorePromotionById } = await import('@/data-store/repositories/store-promotion.repo');
  const existing = id ? await getStorePromotionById(id) : null;
  if (!existing || existing.status !== 'approved') {
    return NextResponse.json({ success: false, error: 'Approved Drop offer not found.' }, { status: 404 });
  }
  const now = getUTCNow().toISOString();
  const cancelled: StorePromotionV1 = { ...existing, status: 'cancelled', cancelledAt: now, updatedAt: now };
  await saveStorePromotion(cancelled);
  return NextResponse.json({ success: true, promotion: cancelled });
}
