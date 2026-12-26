// @ts-nocheck
// links/link-registry.ts
// Links system (Rosetta Stone pattern) — persist and query links (KV). Each link connects exactly two entities.
import 'server-only';

import { createHash } from 'node:crypto';
import { LinkType, EntityType } from '@/types/enums';
import type { Link } from '@/types/entities';
import { kvGet, kvSet, kvDel, kvSAdd, kvSRem, kvSMembers, kvScan, kvMGet } from '@/lib/utils/kv';
import { buildDataKey, buildLinkKey, buildLinksGlobalIndexKey, buildLinksIndexKey } from '@/data-store/keys';
import { validateLink } from './link-validation';

const LINK_MGET_CHUNK = 500;
const MAX_LINKS = 5000;
const MAX_INDEX_KEYS = 20000;
const LINK_KEY_PREFIX = buildLinkKey('');
const ENTITY_INDEX_PREFIX = 'thegame:index:links:by-entity:';

async function mapBatched<T, R>(items: T[], batchSize: number, operation: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = [];
  for (let index = 0; index < items.length; index += batchSize) {
    results.push(...await Promise.all(items.slice(index, index + batchSize).map(operation)));
  }
  return results;
}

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

function canonicalizePlayerCharacterLink(link: Link): Link {
  if (link.linkType !== LinkType.PLAYER_CHARACTER) return link;

  if (
    link.source?.type !== EntityType.PLAYER ||
    link.target?.type !== EntityType.CHARACTER
  ) {
    throw new Error('Legacy PLAYER_CHARACTER input must be Player → Character.');
  }
  if (link.relationship && link.relationship !== 'primary') {
    throw new Error('Legacy PLAYER_CHARACTER input only supports relationship primary.');
  }

  return {
    ...link,
    linkType: LinkType.CHARACTER_PLAYER,
    source: link.target,
    target: link.source,
    relationship: 'primary',
  };
}

async function canonicalizeLink(link: Link): Promise<Link> {
  return canonicalizePlayerFinancialLink(canonicalizePlayerCharacterLink(link));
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

function sameLinkIdentity(a: Link, b: Link): boolean {
  return a.linkType === b.linkType &&
    a.source?.type === b.source?.type && a.source?.id === b.source?.id &&
    a.target?.type === b.target?.type && a.target?.id === b.target?.id &&
    (a.relationship || '') === (b.relationship || '');
}

function deterministicEnsureLinkId(link: Link): string {
  const namespace = Buffer.from('6ba7b8109dad11d180b400c04fd430c8', 'hex');
  const identity = [
    link.linkType,
    link.source.type,
    link.source.id,
    link.target.type,
    link.target.id,
    link.relationship || '',
  ].join('\u0000');
  const digest = createHash('sha1').update(namespace).update(identity).digest();
  digest[6] = (digest[6] & 0x0f) | 0x50;
  digest[8] = (digest[8] & 0x3f) | 0x80;
  const hex = digest.subarray(0, 16).toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

async function findPersistedIdentityMatches(link: Link): Promise<Link[]> {
  const keys = await kvScan(LINK_KEY_PREFIX, 2000);
  if (keys.length > MAX_LINKS) {
    throw new Error(`Link identity check exceeded the ${MAX_LINKS} persisted-link safety limit.`);
  }
  const persisted = await mgetLinksByKeys(keys);
  return persisted.filter((candidate) => sameLinkIdentity(candidate, link));
}

export async function createLink(link: Link, options?: { skipValidation?: boolean }): Promise<boolean> {
  link = await canonicalizeLink(link);

  if (!Object.values(LinkType).includes(link.linkType)) {
    throw new Error(`Unknown link type: ${String(link.linkType)}`);
  }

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

/**
 * Ensure one exact relationship exists without depending on a possibly broken
 * endpoint index. Existing persisted Links are found by scanning Link rows;
 * newly ensured Links use a deterministic UUID so concurrent retries write the
 * same row instead of creating distinct Link IDs.
 */
export async function ensureLink(link: Link, preferredLinkId?: string): Promise<{
  created: boolean;
  linkId: string;
  duplicateLinkIds: string[];
  indexRepair?: { membershipsAdded: number; membershipsRemoved: number };
}> {
  const canonical = await canonicalizeLink(link);

  if (preferredLinkId) {
    const requestedId = preferredLinkId.trim();
    if (!requestedId) throw new Error('Preferred Link ID cannot be blank.');
    const existingById = await kvGet<Link>(buildLinkKey(requestedId));
    if (existingById) {
      if (!sameLinkIdentity(existingById, canonical)) {
        throw new Error(`Link ID ${requestedId} is already used by a different relationship.`);
      }
      const indexes = await repairLinkIndexes(requestedId);
      if (!indexes.repaired) {
        throw new Error(`Existing Link ${requestedId} failed repair validation: ${indexes.reason || 'unknown validation failure'}`);
      }
      return {
        created: false,
        linkId: requestedId,
        duplicateLinkIds: [],
        indexRepair: { membershipsAdded: indexes.membershipsAdded, membershipsRemoved: indexes.membershipsRemoved },
      };
    }
  }

  const matches = await findPersistedIdentityMatches(canonical);
  if (matches.length > 0) {
    const [existing, ...duplicates] = matches;
    const indexes = await repairLinkIndexes(existing.id);
    if (!indexes.repaired) {
      throw new Error(`Existing matching Link ${existing.id} failed repair validation: ${indexes.reason || 'unknown validation failure'}`);
    }
    return {
      created: false,
      linkId: existing.id,
      duplicateLinkIds: duplicates.map((candidate) => candidate.id),
      indexRepair: { membershipsAdded: indexes.membershipsAdded, membershipsRemoved: indexes.membershipsRemoved },
    };
  }

  const ensured = {
    ...canonical,
    id: preferredLinkId?.trim() || deterministicEnsureLinkId(canonical),
  };
  const created = await createLink(ensured);
  if (created) {
    return { created: true, linkId: ensured.id, duplicateLinkIds: [] };
  }

  // A concurrently created conventional Link may have won createLink's
  // endpoint-index check. Resolve and return that persisted ID explicitly.
  const afterCreateMatches = await findPersistedIdentityMatches(ensured);
  if (afterCreateMatches.length === 0) {
    throw new Error('Link creation reported an existing relationship, but no matching persisted Link could be read back.');
  }
  return {
    created: false,
    linkId: afterCreateMatches[0].id,
    duplicateLinkIds: afterCreateMatches.slice(1).map((candidate) => candidate.id),
  };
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

/**
 * Repair every endpoint-index reference for one exact Link ID. When the Link
 * row exists, rebuild its expected memberships after validating its current
 * endpoints. When the row is absent, remove stale memberships for that ID.
 */
export async function repairLinkIndexes(linkId: string): Promise<{
  linkFound: boolean;
  repaired: boolean;
  membershipsAdded: number;
  membershipsRemoved: number;
  reason?: string;
}> {
  const id = typeof linkId === 'string' ? linkId.trim() : '';
  if (!id) throw new Error('linkId is required.');

  const link = await kvGet<Link>(buildLinkKey(id));
  const indexKeys = await kvScan(ENTITY_INDEX_PREFIX, MAX_INDEX_KEYS + 1);
  if (indexKeys.length > MAX_INDEX_KEYS) {
    throw new Error(`Link index repair exceeded the ${MAX_INDEX_KEYS} index-key safety limit.`);
  }

  const globalKey = buildLinksGlobalIndexKey();
  if (!link) {
    let membershipsRemoved = 0;
    const membershipRows = await mapBatched(indexKeys, 50, async (indexKey) => ({
      indexKey,
      hasId: (await kvSMembers(indexKey)).includes(id),
    }));
    for (const row of membershipRows) {
      if (!row.hasId) continue;
      await kvSRem(row.indexKey, id);
      membershipsRemoved += 1;
    }
    if ((await kvSMembers(globalKey)).includes(id)) {
      await kvSRem(globalKey, id);
      membershipsRemoved += 1;
    }
    return { linkFound: false, repaired: true, membershipsAdded: 0, membershipsRemoved };
  }

  const source = link.source;
  const target = link.target;
  if (!source?.type || !source?.id || !target?.type || !target?.id || !link.linkType) {
    return {
      linkFound: true,
      repaired: false,
      membershipsAdded: 0,
      membershipsRemoved: 0,
      reason: 'Persisted Link row is malformed; remove or correct the Link explicitly before repairing indexes.',
    };
  }

  const validation = await validateLink(link.linkType, source, target, link.relationship);
  if (!validation.isValid) {
    return {
      linkFound: true,
      repaired: false,
      membershipsAdded: 0,
      membershipsRemoved: 0,
      reason: validation.reason || 'Persisted Link failed canonical validation.',
    };
  }

  const expected = new Set([
    buildLinksIndexKey(source.type, source.id),
    buildLinksIndexKey(target.type, target.id),
  ]);
  let membershipsAdded = 0;
  let membershipsRemoved = 0;
  const membershipRows = await mapBatched(indexKeys, 50, async (indexKey) => ({
    indexKey,
    hasId: (await kvSMembers(indexKey)).includes(id),
  }));
  for (const row of membershipRows) {
    if (!row.hasId) continue;
    if (expected.has(row.indexKey)) continue;
    await kvSRem(row.indexKey, id);
    membershipsRemoved += 1;
  }

  for (const indexKey of expected) {
    if (!(await kvSMembers(indexKey)).includes(id)) {
      await kvSAdd(indexKey, id);
      membershipsAdded += 1;
    }
  }
  if (!(await kvSMembers(globalKey)).includes(id)) {
    await kvSAdd(globalKey, id);
    membershipsAdded += 1;
  }
  return { linkFound: true, repaired: true, membershipsAdded, membershipsRemoved };
}

/** Remove one exact Link row and any endpoint/global index references to it. */
export async function removeLinkAndIndexes(linkId: string): Promise<{
  linkFound: boolean;
  membershipsRemoved: number;
}> {
  const id = typeof linkId === 'string' ? linkId.trim() : '';
  if (!id) throw new Error('linkId is required.');
  const linkFound = !!(await kvGet<Link>(buildLinkKey(id)));
  const indexKeys = await kvScan(ENTITY_INDEX_PREFIX, MAX_INDEX_KEYS + 1);
  if (indexKeys.length > MAX_INDEX_KEYS) {
    throw new Error(`Link removal exceeded the ${MAX_INDEX_KEYS} index-key safety limit.`);
  }
  let membershipsRemoved = 0;
  const membershipRows = await mapBatched(indexKeys, 50, async (indexKey) => ({
    indexKey,
    hasId: (await kvSMembers(indexKey)).includes(id),
  }));
  for (const row of membershipRows) {
    if (!row.hasId) continue;
    await kvSRem(row.indexKey, id);
    membershipsRemoved += 1;
  }
  const globalKey = buildLinksGlobalIndexKey();
  if ((await kvSMembers(globalKey)).includes(id)) {
    await kvSRem(globalKey, id);
    membershipsRemoved += 1;
  }
  await kvDel(buildLinkKey(id));
  return { linkFound, membershipsRemoved };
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




