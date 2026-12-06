// app/api/links/route.ts
import { NextResponse, NextRequest } from 'next/server';
import { requireAdminOrM2MAuth } from '@/lib/api-auth';
import { getAllLinks, getLinksFor } from '@/links/link-registry';

// Force dynamic rendering - this route accesses cookies
export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const started = performance.now();
  const traceId = /^[a-f0-9-]{16,64}$/i.test(req.headers.get('x-pixelbrain-trace-id') || '')
    ? req.headers.get('x-pixelbrain-trace-id')!
    : null;
  const stages: Record<string, number> = {};
  const measure = async <T,>(name: string, operation: () => Promise<T>): Promise<T> => {
    const stageStart = performance.now();
    try { return await operation(); }
    finally { stages[name] = Math.round(performance.now() - stageStart); }
  };
  const respond = (body: unknown, status = 200) => {
    const response = NextResponse.json(body, { status });
    if (traceId) {
      const handlerMs = Math.round(performance.now() - started);
      response.headers.set('x-pixelbrain-trace-id', traceId);
      response.headers.set('x-thegame-links-timing', JSON.stringify({ ...stages, handler: handlerMs }));
      console.info(`[Links API timing] ${JSON.stringify({ trace_id: traceId, ...stages, handler: handlerMs, outcome: status })}`);
    }
    return response;
  };
  const authenticated = await measure('auth', () => requireAdminOrM2MAuth(req));
  if (!authenticated) return respond({ error: 'Unauthorized' }, 401);

  try {
    const { searchParams } = new URL(req.url);
    const entityType = searchParams.get('entityType');
    const entityId = searchParams.get('entityId');
    const entityIds = (searchParams.get('entityIds') || '')
      .split(',')
      .map((id) => id.trim())
      .filter(Boolean);
    let links: any[];

    if (entityType && entityId) {
      // Get links for specific entity
      links = await getLinksFor({ type: entityType as any, id: entityId }, { measure });
    } else if (entityType && entityIds.length > 0) {
      // Batched read for entity projections; preserve getLinksFor semantics.
      const grouped = await Promise.all(entityIds.map((id) => getLinksFor({ type: entityType as any, id })));
      links = grouped.flat();
      const seen = new Set<string>();
      links = links.filter((link) => !seen.has(link.id) && seen.add(link.id));
    } else {
      // Get all links
      links = await getAllLinks();
    }
    return respond(links);
  } catch (error) {
    console.error('[Links API] Error fetching links:', error);
    return respond({ error: 'Failed to fetch links' }, 500);
  }
}

export async function POST(req: NextRequest) {
  if (!(await requireAdminOrM2MAuth(req))) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    const link = await req.json();
    
    // Import createLink from server-side link registry
    const { createLink } = await import('@/links/link-registry');
    await createLink(link);
    
    return NextResponse.json({ success: true });
  } catch (error) {
    console.error('[Links API] Error creating link:', error);
    return NextResponse.json({ error: 'Failed to create link' }, { status: 500 });
  }
}
