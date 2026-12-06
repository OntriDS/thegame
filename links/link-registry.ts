// @ts-nocheck
// links/link-registry.ts
// Links system (Rosetta Stone pattern) — persist and query links (KV). Each link connects exactly two entities.
import 'server-only';

import { LinkType, EntityType } from '@/types/enums';
import type { Link } from '@/types/entities';
import { kvGet, kvSet, kvDel, kvSAdd, kvSRem, kvSMembers, kvScan, kvMGet } from '@/lib/utils/kv';
import { buildDataKey, buildLinkKey, buildLinksGlobalIndexKey, buildLinksIndexKey } from '@/data-store/keys';
import { validateLink } from './link-validation';

const LINK_MGET_CHUNK = 500;

async function canonicalizePlayerFinancialLink(link: Link): Promise<Link> {
  if (link.linkType !== LinkType.PLAYER_FINREC) return link;

  if (
    link.source?.type !== EntityType.PLAYER ||
    link.target?.type !== EntityType.FINANCIAL ||
    link.relationship !== 'cash-out'
  ) {
    throw new Error('Legacy PLAYER_FINREC input must be Player → FinancialRecord with relationship cash-out.');
  }

  const financialRecord = await kvGet<{ type?: string }>(buildDataKey(EntityType.FINANCIAL, link.target.id));
  if (!financialRecord) {
    throw new Error(`Cannot normalize PLAYER_FINREC: FinancialRecord ${link.target.id} does not exist.`);
  }

  const relationship = financialRecord.type === 'personal'
    ? 'ledger-entry'
    : financialRecord.type === 'company'
      ? 'cash-out-counterparty'
      : null;
  if (!relationship) {
    throw new Error(`Cannot normalize PLAYER_FINREC for unsupported FinancialRecord type: ${String(financialRecord.type)}.`);
  }

  return {
    ...link,
    linkType: LinkType.FINREC_PLAYER,
    source: link.target,
    target: link.source,
    relationship,
  };
}

function chunkKeys(keys: string[], size: number): string[][] {
  const out: string[][] = [];
  for (let i = 0; i < keys.length; i += size) {
    out.push(keys.slice(i, i + size));
  }
  return out;
}

async function mgetLinksByKeys(linkKeys: string[]): Promise<Link[]> {
  if (linkKeys.length === 0) return [];
  const merged: Link[] = [];
  for (const chunk of chunkKeys(linkKeys, LINK_MGET_CHUNK)) {
    const rows = await kvMGet<Link | string>(chunk);
    for (const raw of rows) {
      if (raw == null) continue;
      if (typeof raw === 'string') {
        try {
          const parsed = JSON.parse(raw) as Link;
          if (parsed) merged.push(parsed);
        } catch {
          /* skip */
        }
      } else {
        merged.push(raw as Link);
      }
    }
  }
  return merged;
}

export async function createLink(link: Link, options?: { skipValidation?: boolean }): Promise<boolean> {
  link = await canonicalizePlayerFinancialLink(link);

  if (
    link.linkType === LinkType.FINREC_PLAYER &&
    (
      link.source?.type !== EntityType.FINANCIAL ||
      link.target?.type !== EntityType.PLAYER ||
      !['ledger-entry', 'cash-out-counterparty'].includes(link.relationship || '')
    )
  ) {
    throw new Error('FINREC_PLAYER requires FinancialRecord → Player with relationship ledger-entry or cash-out-counterparty.');
  }

  if (!options?.skipValidation) {
    const validation = await validateLink(link.linkType, link.source, link.target, link.relationship);
    if (!validation.isValid) {
      console.error('🔥 [createLink] ❌ Validation failed:', validation.reason);
      throw new Error(`Link validation failed: ${validation.reason}`);
    }
  }
  
  const existing = await getLinksFor(link.source);
  const dup = existing.find(l =>
    l.linkType === link.linkType &&
    l.target.type === link.target.type &&
    l.target.id === link.target.id &&
    l.relationship === link.relationship
  );
  if (dup) {
    return false; // Idempotent: silently skip duplicates, return false
  }
  
  await kvSet(buildLinkKey(link.id), link);
  
  await kvSAdd(buildLinksIndexKey(link.source.type, link.source.id), link.id);
  await kvSAdd(buildLinksIndexKey(link.target.type, link.target.id), link.id);
  await kvSAdd(buildLinksGlobalIndexKey(), link.id);
  
  return true; // Link was created
}

export async function getLinksFor(entity: { type: EntityType; id: string }, timing?: { measure?: <T>(name: string, operation: () => Promise<T>) => Promise<T> }): Promise<Link[]> {
  const ids = timing?.measure
    ? await timing.measure('links_smembers', () => kvSMembers(buildLinksIndexKey(entity.type, entity.id)))
    : await kvSMembers(buildLinksIndexKey(entity.type, entity.id));
  if (!ids.length) return [];
  const keys = ids.map(buildLinkKey);
  return timing?.measure
    ? timing.measure('links_mget', () => mgetLinksByKeys(keys))
    : mgetLinksByKeys(keys);
}

export async function removeLink(linkId: string): Promise<void> {
  const key = buildLinkKey(linkId);
  const existing = await kvGet<Link>(key);
  if (existing) {
    // Remove from both source and target indexes
    await kvSRem(buildLinksIndexKey(existing.source.type, existing.source.id), linkId);
    await kvSRem(buildLinksIndexKey(existing.target.type, existing.target.id), linkId);
    await kvSRem(buildLinksGlobalIndexKey(), linkId);
  }
  await kvDel(key);
}

export async function getAllLinks(): Promise<Link[]> {
  const globalKey = buildLinksGlobalIndexKey();
  let ids = await kvSMembers(globalKey);
  if (!ids.length) {
    const keys = await kvScan('thegame:links:link:', 2000);
    ids = keys.map((k: string) => String(k).replace('thegame:links:link:', ''));
    if (ids.length) {
      await Promise.all(ids.map((id) => kvSAdd(globalKey, id)));
    }
  }
  if (!ids.length) return [];

  const linkKeys = ids.map(buildLinkKey);
  return mgetLinksByKeys(linkKeys);
}




