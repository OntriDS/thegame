// @ts-nocheck
import { NextRequest, NextResponse } from 'next/server';
import { v4 as uuid } from 'uuid';
import { getUTCNow } from '@/lib/utils/utc-utils';
import { iamService } from '@/lib/iam-service';
import { SaleStatus, SaleType, type Station } from '@/types/enums';
import { SalesStation } from '@/lib/storage/taxonomy';
import type { Sale, SaleLine, ItemSaleLine } from '@/types/entities';
import { getSaleById, upsertSale } from '@/data-store/datastore';
import { toMoney } from '@/lib/utils/financial-utils';
import { getItemById } from '@/data-store/repositories/item.repo';
import { getStorePromotionById, getStorePromotions } from '@/data-store/repositories/store-promotion.repo';
import { ItemStatus } from '@/types/enums';
import { toKebabEntityName } from '@/lib/utils/entity-name';

type CreateOrderRequest = {
  orderId?: string;
  items?: {
    productId?: string;
    name?: string;
    price?: number;
    quantity?: number;
  }[];
  total?: number;
  status?: string;
  siteId?: string;
  characterId?: string | null;
  counterpartyName?: string;
  checkoutCharges?: {
    shipping?: number;
    transactionFee?: number;
    processingFee?: number;
  };
  promotionId?: string;
};

function normalizeNumber(value: unknown, fallback = 0): number {
  if (typeof value !== 'number' || Number.isNaN(value) || !Number.isFinite(value)) {
    return fallback;
  }
  return value;
}

function normalizeString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function normalizeLines(items: CreateOrderRequest['items'] = []): ItemSaleLine[] {
  if (!Array.isArray(items)) return [];

  return items
    .map((item): ItemSaleLine | null => {
      const itemId = normalizeString(item?.productId);
      if (!itemId) return null;

      const qty = Math.max(1, Math.floor(normalizeNumber(item?.quantity, 1)));
      const unitPrice = Math.max(0, normalizeNumber(item?.price, 0));
      const quantity = Number.isFinite(qty) ? qty : 1;

      return {
        lineId: uuid(),
        kind: 'item',
        itemId,
        description: normalizeString(item?.name),
        quantity,
        unitPrice,
      };
    })
    .filter((line): line is ItemSaleLine => line !== null);
}

function buildTotals(lines: ItemSaleLine[], fallbackTotal?: number): Sale['totals'] {
  const subtotal = lines.reduce((sum, line) => sum + line.unitPrice * line.quantity, 0);
  const totalRevenue = normalizeNumber(fallbackTotal, subtotal);

  return {
    subtotal,
    discountTotal: 0,
    taxTotal: 0,
    totalRevenue: Number.isFinite(totalRevenue) ? totalRevenue : subtotal,
  };
}

function normalizeCheckoutCharges(input: CreateOrderRequest['checkoutCharges']) {
  const charges = {
    shipping: Math.max(0, normalizeNumber(input?.shipping)),
    transactionFee: Math.max(0, normalizeNumber(input?.transactionFee)),
    processingFee: Math.max(0, normalizeNumber(input?.processingFee)),
  };
  const hasCharges = Object.values(charges).some((amount) => amount > 0);
  return hasCharges
    ? {
        checkoutCharges: Object.fromEntries(
          Object.entries(charges)
            .filter(([, amount]) => amount > 0)
            .map(([key, amount]) => [key, toMoney(amount)]),
        ),
      }
    : undefined;
}

export async function POST(request: NextRequest) {
  try {
    const authHeader = request.headers.get('authorization');
    if (!authHeader?.startsWith('Bearer ')) {
      return NextResponse.json(
        { success: false, error: 'Unauthorized: Missing Bearer token' },
        { status: 401 },
      );
    }

    const token = authHeader.substring(7);
    const verification = await iamService.verifyM2MToken(token);
    if (!verification.valid) {
      return NextResponse.json(
        { success: false, error: 'Invalid or expired M2M token' },
        { status: 401 },
      );
    }

    if (verification.appId !== 'akiles-ecosystem') {
      return NextResponse.json(
        { success: false, error: 'Forbidden: Only akiles-ecosystem can access M2M order creation' },
        { status: 403 },
      );
    }

    const body = (await request.json()) as CreateOrderRequest;
    let lines = normalizeLines(body.items);
    if (!lines.length) {
      return NextResponse.json(
        { success: false, error: 'Invalid request: missing sale items' },
        { status: 400 },
      );
    }

    let discountTotal = 0;
    let subtotal = 0;
    let totalRevenue: number;
    if (body.promotionId) {
      const offer = await getStorePromotionById(body.promotionId);
      const nowIso = getUTCNow().toISOString();
      if (!offer || offer.status !== 'approved' || offer.startsAt > nowIso || nowIso >= offer.endsAt) {
        return NextResponse.json({ success: false, error: 'The Drop offer is unavailable or expired.' }, { status: 409 });
      }
      const canonicalLines: ItemSaleLine[] = [];
      let subtotalMinor = BigInt(0);
      let discountMinorTotal = BigInt(0);
      for (const submittedLine of lines) {
        const item = await getItemById(submittedLine.itemId);
        if (!item || item.status !== ItemStatus.FOR_SALE) {
          return NextResponse.json({ success: false, error: 'An Item in this order is unavailable.' }, { status: 409 });
        }
        const regular = item.pricing.targetPrice;
        if (regular.currency !== 'USD' || regular.currency !== offer.regularPrice.currency || (item.id === offer.itemId &&
          (regular.minorUnits !== offer.regularPrice.minorUnits || regular.currency !== offer.regularPrice.currency))) {
          return NextResponse.json({ success: false, error: 'Item pricing changed after this Drop was approved.' }, { status: 409 });
        }
        const discountMinor = item.id === offer.itemId
          ? (BigInt(regular.minorUnits) * BigInt(offer.percentOff) + BigInt(50)) / BigInt(100)
          : BigInt(0);
        subtotalMinor += BigInt(regular.minorUnits) * BigInt(submittedLine.quantity);
        discountMinorTotal += discountMinor * BigInt(submittedLine.quantity);
        canonicalLines.push({
          ...submittedLine,
          description: item.name,
          unitPrice: regular,
          ...(item.id === offer.itemId ? { discount: { percent: offer.percentOff } } : {}),
        });
      }
      if (!canonicalLines.some((line) => line.itemId === offer.itemId)) {
        return NextResponse.json({ success: false, error: 'The order does not contain the Item in this Drop.' }, { status: 400 });
      }
      lines = canonicalLines;
      subtotal = Number(subtotalMinor) / 100;
      discountTotal = Number(discountMinorTotal) / 100;
      const charges = normalizeCheckoutCharges(body.checkoutCharges)?.checkoutCharges ?? {};
      const chargeMinor = Object.values(charges).reduce((sum, amount) => sum + BigInt((amount as { minorUnits: string }).minorUnits), BigInt(0));
      totalRevenue = Number((subtotalMinor - discountMinorTotal + chargeMinor)) / 100;
    } else {
      const lineItemIds = new Set(lines.map((line) => line.itemId));
      const currentOffers = await getStorePromotions();
      const checkoutNow = getUTCNow().toISOString();
      const activeDrop = currentOffers.find((offer) => offer.status === 'approved' &&
        lineItemIds.has(offer.itemId) && offer.startsAt <= checkoutNow && checkoutNow < offer.endsAt);
      if (activeDrop) {
        return NextResponse.json({ success: false, error: 'A Drop is active for an Item in this cart. Refresh the Item and start checkout again.' }, { status: 409 });
      }
      const totals = buildTotals(lines, body.total);
      subtotal = Number(totals.subtotal);
      totalRevenue = Number(totals.totalRevenue);
    }

    const now = getUTCNow();
    const orderId = normalizeString(body.orderId) || uuid();
    const existing = await getSaleById(orderId);
    if (existing) {
      if (existing.status === SaleStatus.PENDING || existing.status === SaleStatus.ON_HOLD) {
        return NextResponse.json({
          success: true,
          orderId: existing.id,
          sale: existing,
          note: 'Order already exists; returning the existing pending order',
        });
      }
      return NextResponse.json(
        { success: false, error: `Order ${orderId} already exists in terminal status: ${existing.status}` },
        { status: 409 },
      );
    }
    const total = {
      subtotal: toMoney(subtotal),
      discountTotal: discountTotal ? toMoney(discountTotal) : toMoney(0),
      taxTotal: toMoney(0),
      totalRevenue: toMoney(totalRevenue),
    };
    const siteId = normalizeString(body.siteId) || 'site-akiles-ecosystem';
    const characterId = normalizeString(body.characterId);
    const onlineSaleContext = normalizeCheckoutCharges(body.checkoutCharges);
    const sale: Sale = {
      id: orderId,
      name: toKebabEntityName(`ecosystem-order-${orderId}`),
      createdAt: now,
      updatedAt: now,
      description: `Order created by M2M from Akiles Ecosystem`,
      context: {
        source: 'akiles-ecosystem',
        ...(onlineSaleContext || body.promotionId ? {
          onlineSaleContext: {
            ...(onlineSaleContext?.checkoutCharges ? { checkoutCharges: onlineSaleContext.checkoutCharges } : {}),
            ...(body.promotionId ? { promotionId: body.promotionId } : {}),
          },
        } : {}),
      },
      type: SaleType.ONLINE,
      status: SaleStatus.PENDING,
      lifecycle: {},
      siteId,
      counterpartyName: normalizeString(body.counterpartyName) || 'akiles-ecosystem',
      characterId: characterId ?? null,
      lines: lines as SaleLine[],
      totals: total,
    };

    const saved = await upsertSale(sale);

    return NextResponse.json({
      success: true,
      orderId: saved.id,
      sale: saved,
    });
  } catch (error) {
    console.error('[M2M Orders Create] Error:', error);
    return NextResponse.json(
      { success: false, error: 'Failed to create pending order' },
      { status: 500 },
    );
  }
}

