import { NextRequest, NextResponse } from 'next/server';
import { getBusinessById } from '@/data-store/datastore';
import { getLinksFor } from '@/links/link-registry';
import { requireAdminOrM2MAuth } from '@/lib/api-auth';
import { CanonicalLinkType, EntityType } from '@/types/enums';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  if (!(await requireAdminOrM2MAuth(request))) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const params = request.nextUrl.searchParams;
  const id = params.get('id')?.trim();
  const characterId = params.get('characterId')?.trim();
  if (id && characterId) {
    return NextResponse.json({ error: 'Supply id or characterId, not both.' }, { status: 400 });
  }
  if (!id && !characterId) {
    return NextResponse.json({ error: 'Supply id or characterId.' }, { status: 400 });
  }

  try {
    let businessIds: string[];
    if (id) {
      businessIds = [id];
    } else {
      const links = await getLinksFor({ type: EntityType.CHARACTER, id: characterId! });
      businessIds = [...new Set(links
        .filter((link) => link.linkType === CanonicalLinkType.CHARACTER_BUSINESS
          && link.target.type === EntityType.BUSINESS)
        .map((link) => link.target.id))];
    }

    const records = await Promise.all(businessIds.map(async (businessId) => {
      const business = await getBusinessById(businessId);
      if (!business) return null;
      const links = await getLinksFor({ type: EntityType.BUSINESS, id: businessId });
      return { ...business, links };
    }));
    return NextResponse.json({ businesses: records.filter(Boolean) });
  } catch (error) {
    console.error('[M2M Businesses GET] Failed to read businesses:', error);
    return NextResponse.json({ error: 'Failed to read businesses.' }, { status: 500 });
  }
}
