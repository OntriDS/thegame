import { createHash, randomUUID } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { getSaleById, upsertSale } from '@/data-store/datastore';
import { requireAdminOrM2MAuth } from '@/lib/api-auth';
import { acquireEffectClaim, resolveEffectClaim } from '@/lib/domain/effects/effect-claim-store';
import { EffectClaimStatus, EntitySchemaVersion, EntityType } from '@/types/enums';
import { BoothInputError, prepareNativeBoothSale } from '@/workflows/prepare-native-booth-sale';

export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  if (!(await requireAdminOrM2MAuth(req))) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  try {
    const body = await req.json();
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new BoothInputError('Send a booth request object.');
    const { booth, approvedPreviewId } = body;
    const preview = await prepareNativeBoothSale(booth);
    if (approvedPreviewId === undefined) return NextResponse.json({ status: 'preview', ...preview });
    if (approvedPreviewId !== preview.previewId) {
      return NextResponse.json({ error: 'Booth preview changed. Review the new preview before submitting.' }, { status: 409 });
    }

    const { command } = preview;
    const eventKey = JSON.stringify([command.__saleRelations.siteId, command.saleDate.slice(0, 10)]);
    const saleId = 'booth-' + createHash('sha256').update(eventKey).digest('hex').slice(0, 32);
    const idempotencyKey = `sale:${saleId}:native-booth-create`;
    const existing = await getSaleById(saleId);
    if (existing) return NextResponse.json({ error: 'This booth Sale already exists. Reconcile by Sale ID.', saleId }, { status: 409 });
    const claim = await acquireEffectClaim({
      idempotencyKey, ownerId: randomUUID(), commandId: approvedPreviewId, leaseSeconds: 300,
    });
    if (!claim) return NextResponse.json({ error: 'Booth submission is already claimed. Reconcile by Sale ID.', saleId }, { status: 409 });
    try {
      const now = new Date();
      const chargedAt = now.toISOString();
      const sale = await upsertSale({
        ...command, id: saleId, schemaVersion: EntitySchemaVersion.V1, version: 0, createdAt: now, updatedAt: now,
        lifecycle: { chargedAt, doneAt: chargedAt },
      });
      await resolveEffectClaim({
        idempotencyKey, leaseToken: claim.leaseToken, status: EffectClaimStatus.COMPLETED,
        resultRef: { type: EntityType.SALE, id: saleId },
      });
      return NextResponse.json({ status: 'saved', sale, rate: preview.rate, previewId: preview.previewId });
    } catch (error) {
      await resolveEffectClaim({
        idempotencyKey, leaseToken: claim.leaseToken, status: EffectClaimStatus.AWAITING_RECONCILIATION,
        resultRef: { type: EntityType.SALE, id: saleId },
      });
      console.error('[Native booth sale] Save requires reconciliation:', error);
      return NextResponse.json({ error: 'Booth save requires reconciliation before any retry.', saleId }, { status: 500 });
    }
  } catch (error) {
    if (error instanceof BoothInputError || error instanceof SyntaxError) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    console.error('[Native booth sale] Preparation failed:', error);
    return NextResponse.json({ error: 'Booth preparation failed.' }, { status: 500 });
  }
}
