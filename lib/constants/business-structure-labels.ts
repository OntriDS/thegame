// Human-readable labels for canonical kebab-case area / station slugs (KV & entities).
// Same pattern as status-display-labels.ts — storage uses slugs; UI uses these maps.

import type { PersistedArea, PersistedStation } from '@/types/type-aliases';

export const AREA_DISPLAY_LABEL: Record<PersistedArea, string> = {
  admin: 'Admin',
  research: 'Research',
  dev: 'Dev',
  art: 'Art',
  workshop: 'Workshop',
  sales: 'Sales',
  personal: 'Personal',
  'art-design': 'Art/Design',
  'maker-space': 'Makerspace',
};

export const STATION_DISPLAY_LABEL: Record<PersistedStation, string> = {
  strategy: 'Strategy',
  finances: 'Finances',
  team: 'Team',
  inventory: 'Inventory',
  transport: 'Transport',
  rents: 'Rents',
  projects: 'Projects',
  library: 'Library',
  education: 'Education',
  classes: 'Classes',
  analysis: 'Analysis',
  systems: 'Systems',
  web3: 'Web3',
  artworld: 'Artworld',
  paint: 'Artworld',
  digitals: 'Digitals',
  design: 'Design',
  animation: 'Animation',
  audio: 'Audio',
  games: 'Games',
  writing: 'Writing',
  craft: 'Craft',
  prototypes: 'Prototypes',
  direct: 'Direct',
  booth: 'Booth',
  network: 'Network',
  marketing: 'Marketing',
  online: 'Online',
  portfolio: 'Portfolio',
  dispatches: 'Dispatches',
  shop: 'Shop',
  bookings: 'Bookings',
  family: 'Family',
  food: 'Food',
  health: 'Health',
  earnings: 'Earnings',
  other: 'Other',
  growth: 'Growth',
  partnerships: 'Partnerships',
  items: 'Items',
  studies: 'Studies',
  processes: 'Processes',
  reviews: 'Reviews',
  ebooks: 'Ebooks',
  innovation: 'Innovation',
  'apps-dev': 'Apps-Dev',
  'systems-dev': 'Systems-Dev',
  'digital-art': 'Digital Art',
  art: 'Art',
  'direct-sales': 'Direct-Sales',
  'booth-sales': 'Booth-Sales',
  'online-sales': 'Online-Sales',
  'gallery-store': 'Gallery-Store',
  rewards: 'Rewards',
  'transport-p': 'Transport-P',
  'rent-p': 'Rent-P',
  'other-p': 'Other-P',
};

export function getAreaDisplayLabel(area: PersistedArea | string | undefined | null): string {
  if (!area) return '';
  if (area in AREA_DISPLAY_LABEL) return AREA_DISPLAY_LABEL[area as PersistedArea];
  return String(area);
}

export function getStationDisplayLabel(station: PersistedStation | string | undefined | null): string {
  if (!station) return '';
  if (station in STATION_DISPLAY_LABEL) return STATION_DISPLAY_LABEL[station as PersistedStation];
  return String(station);
}
