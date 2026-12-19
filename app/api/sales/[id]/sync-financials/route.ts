import { NextResponse, NextRequest } from 'next/server';
import { getFinancialsBySourceSaleId, getSaleById } from '@/data-store/datastore';
import { requireAdminOrM2MAuth } from '@/lib/api-auth';
import { EntityType, SaleStatus } from '@/types/enums';
import { getLinksFor } from '@/links/link-registry';
import { updateFinancialRecordsFromSale } from '@/workflows/update-propagation-utils';

export const dynamic = 'force-dynamic';

type SaleFinrecLink = { id: string; financialId: string };
type FinancialReadback = {
  id: string;
  name: string;
  year: number;
  month: number;
  status: string;
  cost: unknown;
  revenue: unknown;
  netCashflow: unknown;
  doneAt: unknown;
};

function saleFinrecLinks(links: any[]): SaleFinrecLink[] {
  return links
    .filter(link =>
      link?.linkType === 'SALE_FINREC' &&
      link?.source?.type === EntityType.SALE &&
      link?.target?.type === EntityType.FINANCIAL
    )
    .map(link => ({ id: link.id, financialId: link.target.id }))
    .sort((a, b) => a.id.localeCompare(b.id));
}

function financialReadbacks(records: any[]): FinancialReadback[] {
  return records
    .map(record => ({
      id: record.id,
      name: record.name,
      year: record.year,
      month: record.month,
      status: record.status,
      cost: record.cost,
      revenue: record.revenue,
      netCashflow: record.netCashflow,
      doneAt: record.lifecycle?.doneAt ?? null,
    }))
    .sort((a, b) => a.id.localeCompare(b.id));
}

export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  if (!(await requireAdminOrM2MAuth(req))) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    const sale = await getSaleById(params.id);
    if (!sale) return NextResponse.json({ error: `Sale not found: ${params.id}` }, { status: 404 });
    if (sale.status !== SaleStatus.CHARGED && sale.status !== SaleStatus.COLLECTED) {
      return NextResponse.json({ error: 'Only charged or collected Sales can resync linked Financial records.' }, { status: 409 });
    }

    const linksBefore = saleFinrecLinks(await getLinksFor({ type: EntityType.SALE, id: sale.id }));
    const recordsBefore = await getFinancialsBySourceSaleId(sale.id);
    if (!linksBefore.length || !recordsBefore.length) {
      return NextResponse.json({ error: 'No linked Financial records exist for this Sale to resync.' }, { status: 409 });
    }

    // Use the existing idempotent Sale → Financial upsert directly. Passing the
    // same Sale as previousSale selects the existing-record update path without
    // writing or altering the Sale itself.
    await updateFinancialRecordsFromSale(sale, sale, { throwOnError: true });

    const [recordsAfter, rawLinksAfter] = await Promise.all([
      getFinancialsBySourceSaleId(sale.id),
      getLinksFor({ type: EntityType.SALE, id: sale.id }),
    ]);
    if (!recordsAfter.length) {
      return NextResponse.json({ error: 'Financial resync completed without readable linked records.' }, { status: 500 });
    }

    return NextResponse.json({
      status: 'synced',
      saleId: sale.id,
      saleUpdated: false,
      financialRecordsBefore: financialReadbacks(recordsBefore),
      financialRecordsAfter: financialReadbacks(recordsAfter),
      saleFinrecLinksBefore: linksBefore,
      saleFinrecLinksAfter: saleFinrecLinks(rawLinksAfter),
      financialRecordIdsBefore: recordsBefore.map(record => record.id).sort(),
      financialRecordIdsAfter: recordsAfter.map(record => record.id).sort(),
    });
  } catch (error) {
    console.error('[API] Error resyncing Sale financial records:', error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Failed to resync Sale financial records.' },
      { status: 500 }
    );
  }
}
