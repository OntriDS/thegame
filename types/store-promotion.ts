import type { Money, UtcIsoString } from '@/types/entities';

/** First standalone persisted offer contract. It does not change Item or Sale V1. */
export interface StorePromotionV1 {
  schemaVersion: 1;
  id: string;
  itemId: string;
  percentOff: number;
  startsAt: UtcIsoString;
  endsAt: UtcIsoString;
  approvalRef: string;
  status: 'approved' | 'cancelled';
  regularPrice: Money;
  dropPrice: Money;
  createdAt: UtcIsoString;
  updatedAt: UtcIsoString;
  cancelledAt?: UtcIsoString;
}
