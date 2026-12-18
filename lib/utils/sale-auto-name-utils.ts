import { SaleType } from '@/types/enums';
import type { Site } from '@/types/entities';
import { getSiteNameFromId } from '@/lib/utils/site-options-utils';
import { parseDateToUTC } from '@/lib/utils/date-parsers';;
import { toKebabEntityName } from '@/lib/utils/entity-name';

export type SaleTimelineFields = {
  doneAt?: Date | string | null;
  chargedAt?: Date | string | null;
  saleDate?: Date | string | null;
  createdAt?: Date | string | null;
};

function timelinePartToDate(raw: unknown): Date | null {
  if (raw === null || raw === undefined || raw === '') return null;
  if (raw instanceof Date) {
    return Number.isFinite(raw.getTime()) ? raw : null;
  }
  const d = parseDateToUTC(raw as string);
  return Number.isFinite(d.getTime()) ? d : null;
}

/**
 * Single timeline for titles & finrec period: **doneAt → chargedAt → saleDate → createdAt → fallback**.
 * Fallback should be a sane draft default (e.g. `new Date()`) only when all are missing.
 */
export function resolveCanonicalSaleTimelineDate(
  input: SaleTimelineFields | null | undefined,
  fallback: Date
): Date {
  if (!input) return fallback;
  for (const key of ['doneAt', 'chargedAt', 'saleDate', 'createdAt'] as const) {
    const d = timelinePartToDate(input[key]);
    if (d) return d;
  }
  return fallback;
}

/** UTC calendar date as DD-MM-YY (hyphens). */
export function formatSaleAutoDateDDMMYY(date: Date): string {
  const d = date instanceof Date && Number.isFinite(date.getTime()) ? date : new Date();
  const dd = String(d.getUTCDate()).padStart(2, '0');
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
  const yy = String(d.getUTCFullYear()).slice(-2);
  return `${dd}-${mm}-${yy}`;
}

export function getSaleTypeLabelForAutoName(type: SaleType): string {
  switch (type) {
    case SaleType.BOOTH:
      return 'booth sale';
    case SaleType.DIRECT:
      return 'direct sale';
    case SaleType.NETWORK:
      return 'network sale';
    case SaleType.ONLINE:
      return 'online sale';
    default:
      return 'sale';
  }
}

/** Coerce API/string sale type to enum for labeling. */
export function coerceSaleTypeForAutoName(input: SaleType | string | undefined | null): SaleType {
  if (input === undefined || input === null) return SaleType.DIRECT;
  if (typeof input !== 'string') return input;
  const u = String(input).trim().toUpperCase();
  const map: Record<string, SaleType> = {
    DIRECT: SaleType.DIRECT,
    BOOTH: SaleType.BOOTH,
    NETWORK: SaleType.NETWORK,
    ONLINE: SaleType.ONLINE,
  };
  return map[u] ?? SaleType.DIRECT;
}

/**
 * Sale-sourced financial primary title (server): kebab-case type, resolved site label, and date.
 * Omits the site segment when the label is empty.
 */
export function buildFinrecTitleFromSaleParts(
  saleType: SaleType | string | undefined | null,
  siteDisplayName: string,
  at: Date
): string {
  const typeLabel = getSaleTypeLabelForAutoName(coerceSaleTypeForAutoName(saleType));
  const site = (siteDisplayName ?? '').trim();
  const dateLabel = formatSaleAutoDateDDMMYY(at);
  const parts = [typeLabel, site, dateLabel].filter((p) => p.length > 0);
  return toKebabEntityName(parts.join(' '));
}

/**
 * Standard sale name: kebab-case type, site display name, and DD-MM-YY.
 * If there is no site, omit that segment. When site is set, label resolves via catalog (falls back to stored id if unknown).
 */
export function buildAutoSaleName(type: SaleType, siteId: string, saleDate: Date, sites: Site[]): string {
  const typeLabel = getSaleTypeLabelForAutoName(type);
  const rawSite = siteId?.trim() ?? '';
  const siteLabel = rawSite ? getSiteNameFromId(rawSite, sites).trim() : '';
  const dateLabel = formatSaleAutoDateDDMMYY(saleDate);
  const parts = [typeLabel, siteLabel, dateLabel].filter((p) => p.length > 0);
  return toKebabEntityName(parts.join(' '));
}
