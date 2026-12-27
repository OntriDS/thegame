import { NextRequest, NextResponse } from 'next/server';
import { iamService } from '@/lib/iam-service';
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
    const isVerifiedParam = params.get('isVerified');
    if (isActiveParam !== null && !['true', 'false'].includes(isActiveParam)) {
      return NextResponse.json({ error: 'isActive must be true or false.' }, { status: 400 });
    }
    if (isVerifiedParam !== null && !['true', 'false'].includes(isVerifiedParam)) {
      return NextResponse.json({ error: 'isVerified must be true or false.' }, { status: 400 });
    }

    const [iamAccounts, m2mApps] = await Promise.all([
      iamService.listAccounts(),
      iamService.listM2MApps(),
    ]);

    // Explicit safe projection: never serialize IAM credential or recovery fields.
    const accounts = iamAccounts.map((account) => ({
      id: account.id,
      name: account.name,
      email: account.email,
      phone: account.phone,
      isActive: account.isActive,
      isVerified: account.isVerified,
      createdAt: account.createdAt,
      updatedAt: account.updatedAt,
    }));
    const applications = m2mApps.map((app) => ({
      id: app.appId,
      name: app.appId,
      isActive: true,
      isVerified: true,
      createdAt: app.createdAt,
      updatedAt: app.createdAt,
      type: 'm2m',
    }));

    const filtered = [...accounts, ...applications].filter((account) => {
      if (id && account.id !== id) return false;
      if (name && account.name.trim().toLowerCase() !== name) return false;
      if (isActiveParam !== null && account.isActive !== (isActiveParam === 'true')) return false;
      if (isVerifiedParam !== null && account.isVerified !== (isVerifiedParam === 'true')) return false;
      return true;
    });
    return NextResponse.json({ accounts: pageById(filtered, page) });
  } catch (error) {
    console.error('[M2M Accounts GET] Failed to read account summaries:', error);
    return NextResponse.json({ error: 'Failed to read accounts.' }, { status: 500 });
  }
}
