import { randomUUID } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { requireAdminOrM2MAuth } from '@/lib/api-auth';
import { ensureLink, repairLinkIndexes, removeLinkAndIndexes } from '@/links/link-registry';
import { EntityType, LinkType } from '@/types/enums';

export const dynamic = 'force-dynamic';

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

export async function POST(req: NextRequest) {
  if (!(await requireAdminOrM2MAuth(req))) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    const body = record(await req.json());
    const operation = body?.operation;
    if (operation === 'ensure') {
      const linkInput = record(body?.link);
      const source = record(linkInput?.source);
      const target = record(linkInput?.target);
      const linkType = linkInput?.linkType;
      const requestedLinkId = linkInput?.id;
      if (
        !source || !target ||
        typeof source.type !== 'string' || typeof source.id !== 'string' ||
        typeof target.type !== 'string' || typeof target.id !== 'string' ||
        typeof linkType !== 'string' ||
        (requestedLinkId !== undefined && (typeof requestedLinkId !== 'string' || !requestedLinkId.trim())) ||
        (linkInput?.relationship !== undefined && typeof linkInput.relationship !== 'string')
      ) {
        return NextResponse.json({ error: 'link must provide source and target {type,id}, linkType, and an optional id and string relationship.' }, { status: 400 });
      }
      if (!Object.values(EntityType).includes(source.type as EntityType) || !Object.values(EntityType).includes(target.type as EntityType)) {
        return NextResponse.json({ error: 'source.type and target.type must be canonical TheGame entity types.' }, { status: 400 });
      }
      if (!Object.values(LinkType).includes(linkType as LinkType)) {
        return NextResponse.json({ error: 'linkType must be a canonical TheGame LinkType.' }, { status: 400 });
      }

      const link = {
        id: typeof requestedLinkId === 'string' ? requestedLinkId.trim() : randomUUID(),
        linkType: linkType as LinkType,
        source: { type: source.type as EntityType, id: source.id },
        target: { type: target.type as EntityType, id: target.id },
        ...(typeof linkInput?.relationship === 'string' && linkInput.relationship
          ? { relationship: linkInput.relationship }
          : {}),
        createdAt: new Date().toISOString(),
      };
      const result = await ensureLink(link, typeof requestedLinkId === 'string' ? requestedLinkId.trim() : undefined);
      return NextResponse.json({ success: true, ...result });
    }

    if (operation === 'remove') {
      if (typeof body?.linkId !== 'string' || !body.linkId.trim()) {
        return NextResponse.json({ error: 'linkId is required for remove.' }, { status: 400 });
      }
      return NextResponse.json({ success: true, ...await removeLinkAndIndexes(body.linkId) });
    }

    if (operation === 'repair-index') {
      if (typeof body?.linkId !== 'string' || !body.linkId.trim()) {
        return NextResponse.json({ error: 'linkId is required for repair-index.' }, { status: 400 });
      }
      const result = await repairLinkIndexes(body.linkId);
      return NextResponse.json({ success: result.repaired, ...result }, { status: result.repaired ? 200 : 409 });
    }

    return NextResponse.json({ error: 'operation must be ensure, remove, or repair-index.' }, { status: 400 });
  } catch (error) {
    console.error('[Links API] Repair failed:', error);
    return NextResponse.json({
      error: error instanceof Error ? error.message : 'Failed to repair link.',
    }, { status: 500 });
  }
}
