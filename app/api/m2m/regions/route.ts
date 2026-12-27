import { NextRequest, NextResponse } from 'next/server';
import { getAllRegions } from '@/data-store/datastore';
import { requireM2MAppAuth } from '@/lib/api-auth';
import { pageById, parseApiReadPage } from '@/lib/utils/api-read-page';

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
