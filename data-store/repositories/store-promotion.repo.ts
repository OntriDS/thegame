import { kvGet, kvSet, kvSAdd, kvSMembers, kvMGet } from '../kv';
import type { StorePromotionV1 } from '@/types/store-promotion';

const INDEX_KEY = 'thegame:index:store-promotions';
const DATA_PREFIX = 'thegame:data:store-promotion:';

export async function getStorePromotionById(id: string): Promise<StorePromotionV1 | null> {
  return kvGet<StorePromotionV1>(`${DATA_PREFIX}${id}`);
}

export async function getStorePromotions(): Promise<StorePromotionV1[]> {
  const ids = await kvSMembers(INDEX_KEY);
  if (!ids.length) return [];
  const records = await kvMGet<StorePromotionV1>(ids.map((id) => `${DATA_PREFIX}${id}`));
  return records.filter((record): record is StorePromotionV1 => Boolean(record));
}

export async function getActiveStorePromotion(itemId: string, now: string): Promise<StorePromotionV1 | null> {
  const records = await getStorePromotions();
  return records.find((offer) =>
    offer.itemId === itemId && offer.status === 'approved' &&
    offer.startsAt <= now && now < offer.endsAt
  ) ?? null;
}

/** Include the next approved window so storefront caches can activate it on time. */
export async function getStorePromotionForProjection(itemId: string, now: string): Promise<StorePromotionV1 | null> {
  const records = await getStorePromotions();
  return records
    .filter((offer) => offer.itemId === itemId && offer.status === 'approved' && offer.endsAt > now)
    .sort((a, b) => a.startsAt.localeCompare(b.startsAt))[0] ?? null;
}

export async function hasOverlappingStorePromotion(
  itemId: string,
  startsAt: string,
  endsAt: string,
  exceptId?: string,
): Promise<boolean> {
  const records = await getStorePromotions();
  return records.some((offer) => offer.itemId === itemId && offer.status === 'approved' &&
    offer.id !== exceptId && offer.startsAt < endsAt && startsAt < offer.endsAt);
}

export async function saveStorePromotion(offer: StorePromotionV1): Promise<StorePromotionV1> {
  await kvSet(`${DATA_PREFIX}${offer.id}`, offer);
  await kvSAdd(INDEX_KEY, offer.id);
  return offer;
}
