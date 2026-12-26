// @ts-nocheck
// app/api/players/route.ts
import { NextResponse, NextRequest } from 'next/server';
import { v4 as uuid } from 'uuid';
import type { Player } from '@/types/entities';
import { getAllPlayers, upsertPlayer } from '@/data-store/datastore';
import { requireAdminAuth, requireAdminOrM2MAuth } from '@/lib/api-auth';

// Force dynamic rendering - this route accesses cookies
export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  if (!(await requireAdminAuth(req))) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const players = await getAllPlayers();
  return NextResponse.json(players);
}

export async function POST(req: NextRequest) {
  if (!(await requireAdminOrM2MAuth(req))) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  
  try {
    const body = (await req.json()) as Player;
    const {
      links: _dropEmbeddedLinks,
      accountId: _dropEmbeddedAccountId,
      ...bodyWithoutLinks
    } = body as Player & { characterIds?: unknown; accountId?: unknown };
    const cleanBody = { ...bodyWithoutLinks };
    delete cleanBody.characterIds;
    const incomingCharacterId = typeof body.characterId === 'string'
      ? body.characterId.trim()
      : null;

    const player = {
      ...(cleanBody as Player),
      id: cleanBody.id || uuid(),
      characterId: incomingCharacterId || null,
      createdAt: cleanBody.createdAt ? new Date(cleanBody.createdAt) : new Date(),
      updatedAt: new Date(),
      lastActiveAt: cleanBody.lastActiveAt ? new Date(cleanBody.lastActiveAt) : new Date()
    };
    const saved = await upsertPlayer(player);
    return NextResponse.json(saved);
  } catch (error) {
    console.error('[API] Error saving player:', error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Failed to save player' },
      { status: 500 }
    );
  }
}

