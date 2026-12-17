// lib/utils/business-structure-utils.ts
// Business structure helper functions

import { UNIVERSAL_STRUCTURE, COMPANY_AREAS, PERSONAL_AREAS, normalizePersistedStation } from '@/types/enums';
import { SalesStation } from '@/lib/storage/taxonomy';
import type { Area, PersistedStation, Station } from '@/types/type-aliases';
import { STATION_DISPLAY_LABEL } from '@/lib/constants/business-structure-labels';
import { getStationColor, getSemanticIconTextClass } from '@/lib/constants/color-constants';

// Get all company areas
export function getCompanyAreas(): readonly Area[] {
  return COMPANY_AREAS;
}

// Get all personal areas
export function getPersonalAreas(): readonly Area[] {
  return PERSONAL_AREAS;
}

// Get all areas
export function getAllAreas(): readonly Area[] {
  return [...getCompanyAreas(), ...getPersonalAreas()] as const;
}

// Get all stations (flattened from all areas)
export function getAllStations(): Station[] {
  return Object.values(UNIVERSAL_STRUCTURE).flat();
}

// Get stations for a specific area
export function getStationsForArea(area: Area): readonly Station[] {
  return UNIVERSAL_STRUCTURE[area];
}

// Get area for a specific station
export function getAreaForStation(station: PersistedStation): Area | null {
  const canonicalStation = normalizePersistedStation(station);
  if (!canonicalStation) return null;
  for (const [area, stations] of Object.entries(UNIVERSAL_STRUCTURE)) {
    if ((stations as readonly Station[]).includes(canonicalStation)) {
      return area as Area;
    }
  }
  return null;
}

/** Combined value for SearchableSelect station options (`createStationCategoryOptions`: `Area:Station`). */
export function getStationSelectValue(station: PersistedStation | null | undefined): string {
  if (station == null || String(station).trim() === '') return 'none:';
  const area = getAreaForStation(station);
  return `${area || 'admin'}:${normalizePersistedStation(station) || station}`;
}

export function getStationIconSemanticTextClass(station: PersistedStation): string {
  const area = getAreaForStation(station);
  const color = getStationColor(normalizePersistedStation(station) || station as Station, area ?? undefined);
  return getSemanticIconTextClass(color);
}

// Check if a station belongs to company areas
export function isCompanyStation(station: PersistedStation): boolean {
  const canonicalStation = normalizePersistedStation(station);
  if (!canonicalStation) return false;
  const companyStations = getCompanyAreas().flatMap(area => UNIVERSAL_STRUCTURE[area]);
  return companyStations.includes(canonicalStation);
}

// Check if a station belongs to personal areas
export function isPersonalStation(station: PersistedStation): boolean {
  const canonicalStation = normalizePersistedStation(station);
  if (!canonicalStation) return false;
  const personalStations = getPersonalAreas().flatMap(area => UNIVERSAL_STRUCTURE[area]);
  return personalStations.includes(canonicalStation);
}

/**
 * Get financial type for a station
 * Uses COMPANY_AREAS and PERSONAL_AREAS from enums as source of truth
 */
export function getFinancialTypeForStation(station: PersistedStation): 'company' | 'personal' {
  return isCompanyStation(station) ? 'company' : 'personal';
}

/** Normalize an existing FinancialRecord for read/reporting without writing back to storage. */
export function normalizePersistedFinancialStructure<T extends {
  station: string;
  type: 'company' | 'personal';
  salesChannel?: string | null;
}>(record: T): T {
  const station = normalizePersistedStation(record.station);
  if (!station) return record;
  const salesChannel = typeof record.salesChannel === 'string'
    ? normalizePersistedStation(record.salesChannel) ?? record.salesChannel
    : record.salesChannel;
  const movedFromPersonal = record.station === 'transport-p' || record.station === 'rent-p';
  return {
    ...record,
    station,
    ...(salesChannel === undefined ? {} : { salesChannel }),
    ...(movedFromPersonal ? { type: 'company' as const } : {}),
  };
}

/**
 * Map SaleType to sales channel station
 * Returns the appropriate SALES station based on sale type
 */
export function getSalesChannelFromSaleType(saleType: string): Station | null {
  const key = String(saleType ?? '')
    .trim()
    .toUpperCase();

  const typeToChannel: Record<string, Station> = {
    DIRECT: SalesStation.DIRECT_SALES as Station,
    BOOTH: SalesStation.BOOTH_SALES as Station,
    NETWORK: SalesStation.NETWORK as Station,
    ONLINE: SalesStation.ONLINE_SALES as Station,
    NFT: SalesStation.ONLINE_SALES as Station,
  };

  return typeToChannel[key] ?? null;
}

/**
 * Normalize station values coming from UI/API/raw data to a canonical station slug.
 * Handles:
 * - canonical slugs: "booth"
 * - combined values: "sales:booth"
 * - legacy slugs: "booth-sales"
 * - display labels: "Booth"
 */
export function normalizeStationValue(value: string | Station | null | undefined): Station | null {
  if (value == null) return null;

  const raw = String(value).trim();
  if (!raw) return null;

  const stations = getAllStations();
  const canonicalLookup = new Map<string, Station>(
    stations.map((station) => [String(station).toLowerCase(), station])
  );

  const labelLookup = new Map<string, Station>(
    Object.entries(STATION_DISPLAY_LABEL).map(([station, label]) => [String(label).toLowerCase(), station as Station])
  );

  const candidates = new Set<string>();
  const combinedParts = raw.split(':');
  const tail = combinedParts.length > 1 ? combinedParts[combinedParts.length - 1] : raw;

  candidates.add(raw);
  candidates.add(raw.toLowerCase());
  candidates.add(raw.replace(/\s+/g, '-'));
  candidates.add(raw.replace(/\s+/g, '-').toLowerCase());
  candidates.add(tail);
  candidates.add(tail.toLowerCase());
  candidates.add(tail.replace(/\s+/g, '-'));
  candidates.add(tail.replace(/\s+/g, '-').toLowerCase());

  for (const candidate of candidates) {
    if (canonicalLookup.has(candidate)) return canonicalLookup.get(candidate)!;
    const normalized = normalizePersistedStation(candidate);
    if (normalized) return normalized;
  }

  for (const candidate of candidates) {
    const labelMatch = labelLookup.get(candidate.toLowerCase());
    if (labelMatch) return labelMatch;
  }

  return null;
}
