// app/api/tasks/[id]/route.ts
import { NextResponse, NextRequest } from 'next/server';
import { getTaskById, removeTask } from '@/data-store/datastore';
import { requireAdminOrM2MAuth } from '@/lib/api-auth';
import { withTaskTimestampResponseAliases } from '@/lib/utils/task-lifecycle-utils';

// Force dynamic rendering - this route accesses cookies
export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  if (!(await requireAdminOrM2MAuth(req))) return new NextResponse('Unauthorized', { status: 401 });
  const t = await getTaskById(params.id);
  if (!t) return new NextResponse('Not Found', { status: 404 });
  return NextResponse.json(withTaskTimestampResponseAliases(t));
}

export async function DELETE(req: NextRequest, { params }: { params: { id: string } }) {
  if (!(await requireAdminOrM2MAuth(req))) return new NextResponse('Unauthorized', { status: 401 });
  const cascade = req.nextUrl.searchParams.get('cascadeActiveChildren') === '1';
  await removeTask(params.id, { cascadeDeleteActiveChildren: cascade });
  return new NextResponse(null, { status: 204 });
}


