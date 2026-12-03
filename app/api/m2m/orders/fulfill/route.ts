// @ts-nocheck
import { NextRequest, NextResponse } from 'next/server';
import { iamService } from '@/lib/iam-service';
import { CharacterRole, PaymentMethod, SaleStatus } from '@/types/enums';
import { getSaleById, upsertSale } from '@/data-store/datastore';
import { getUTCNow } from '@/lib/utils/utc-utils';
import { ensureCounterpartyRoleDatastore } from '@/lib/utils/character-role-sync-server';
import { getSaleCharacterId } from '@/lib/sale-character-id';
import { extractMoneyValue, toMoney } from '@/lib/utils/financial-utils';

type FulfillOrderRequest = {
  orderId?: string;
  ern?: string;
  tokenTrans?: string;
  reference?: string;
  saleStatus?: string;
  commission?: number;
  paymentAmount?: number;
  paymentCurrency?: string;
  paymentMethod?: string;
};

function normalizeString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function normalizeStatus(value: unknown): SaleStatus {
  const candidate = normalizeString(value)?.toLowerCase();
  return candidate === SaleStatus.COLLECTED ? SaleStatus.COLLECTED : SaleStatus.CHARGED;
}

function normalizePaymentMethod(value: unknown): PaymentMethod {
  return value === PaymentMethod.BTC ? PaymentMethod.BTC : PaymentMethod.CARD;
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
      console.error(`[M2M Orders Fulfill] Invalid token: ${verification.error || 'Unknown error'}`);
      return NextResponse.json(
        { success: false, error: 'Invalid or expired M2M token' },
        { status: 401 },
      );
    }

    if (verification.appId !== 'akiles-ecosystem') {
      console.error(`[M2M Orders Fulfill] Forbidden appId: ${verification.appId}`);
      return NextResponse.json(
        { success: false, error: 'Forbidden: Only akiles-ecosystem can access sale fulfillment' },
        { status: 403 },
      );
    }

    const body = (await request.json()) as FulfillOrderRequest;
    const orderId = normalizeString(body.orderId) || normalizeString(body.ern);

    if (!orderId) {
      return NextResponse.json(
        { success: false, error: 'Invalid request: orderId (or ern) is required' },
        { status: 400 },
      );
    }

    const sale = await getSaleById(orderId);
    if (!sale) {
      return NextResponse.json(
        { success: false, error: `Sale not found for orderId=${orderId}` },
        { status: 404 },
      );
    }

    if (sale.status === SaleStatus.CHARGED || sale.status === SaleStatus.COLLECTED) {
      console.log(`[M2M Fulfill] Order ${orderId} already fulfilled. Skipping write.`);
      return NextResponse.json({
        success: true,
        orderId: sale.id,
        status: sale.status,
        note: 'Already fulfilled',
      });
    }

    const requestedStatus = normalizeStatus(body.saleStatus);
    const commission = typeof body.commission === 'number' ? body.commission : 0;
    const paymentAmount = typeof body.paymentAmount === 'number' && Number.isFinite(body.paymentAmount)
      ? body.paymentAmount
      : extractMoneyValue(sale.totals?.totalRevenue);
    if (sale.context?.onlineSaleContext?.promotionId) {
      const expectedAmount = extractMoneyValue(sale.totals?.totalRevenue);
      const expectedCurrency = sale.totals?.totalRevenue?.currency;
      if (Math.abs(paymentAmount - expectedAmount) > 0.01 || body.paymentCurrency !== expectedCurrency) {
        return NextResponse.json({ success: false, error: 'Drop payment amount or currency does not match the saved Sale.' }, { status: 409 });
      }
    }
    const chargedAt = sale.lifecycle?.chargedAt || getUTCNow();
    const existingPayment = sale.payments?.[0];

    const nextSale = {
      ...sale,
      status: requestedStatus,
      payments: existingPayment
        ? sale.payments
        : [{
            method: normalizePaymentMethod(body.paymentMethod),
            amount: toMoney(paymentAmount),
            notes: 'Recorded from Akiles Ecosystem payment fulfillment',
          }],
      lifecycle: {
        ...(sale.lifecycle || {}),
        chargedAt,
        doneAt: sale.lifecycle?.doneAt || chargedAt,
      },
      totals: {
        ...(sale.totals || {}),
        totalCost: toMoney(extractMoneyValue(sale.totals?.totalCost) + commission),
      },
      context: {
        ...(sale.context || {}),
        m2m: {
          ...(sale.context?.m2m || {}),
          tokenTrans: normalizeString(body.tokenTrans) || null,
          reference: normalizeString(body.reference) || null,
        },
      },
    };

    console.log(`[M2M Fulfill] Saving sale ${orderId} as ${requestedStatus}. Commission: ${commission}`);
    
    const saved = await upsertSale(nextSale);

    const saleCounterparty = getSaleCharacterId(saved);
    if (saleCounterparty) {
      await ensureCounterpartyRoleDatastore(saleCounterparty, CharacterRole.CUSTOMER);
    }

    return NextResponse.json({ success: true, orderId: saved.id, status: saved.status });
  } catch (error) {
    console.error('[M2M Orders Fulfill] Error:', error);
    return NextResponse.json(
      { success: false, error: 'Failed to fulfill order' },
      { status: 500 },
    );
  }
}

