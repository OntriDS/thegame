// types/type-aliases.ts
// All TypeScript type aliases - compile-time only, not runtime values

// Import the const structures that these types are derived from
import { 
  UNIVERSAL_STRUCTURE, 
  LEGACY_AREA_VALUES,
  LEGACY_STATION_VALUES,
  NOTE_TAGS, 
  ItemType, 
  ItemCategory,
  DigitalSubType, 
  ArtworkSubType, 
  PrintSubType,
  StickerSubType,
  MerchSubType,
  CraftSubType,
  MaterialSubType,
  EquipmentSubType,
  BundleSubType
} from './enums';

// Business Structure Types
export type Area = keyof typeof UNIVERSAL_STRUCTURE;
export type Station = typeof UNIVERSAL_STRUCTURE[Area][number];
export type LegacyArea = typeof LEGACY_AREA_VALUES[number];
export type LegacyStation = typeof LEGACY_STATION_VALUES[number];
export type PersistedArea = Area | LegacyArea;
export type PersistedStation = Station | LegacyStation;

// Re-export SubType enums as types for backward compatibility
export type { DigitalSubType, ArtworkSubType, PrintSubType, StickerSubType, MerchSubType, CraftSubType, MaterialSubType, EquipmentSubType, BundleSubType };

// Union type for all possible SubItemTypes (all Item categories)
export type SubItemType = 
  | DigitalSubType 
  | ArtworkSubType 
  | PrintSubType
  | StickerSubType
  | MerchSubType 
  | CraftSubType
  | MaterialSubType 
  | EquipmentSubType
  | BundleSubType;

// Type aliases for Item types and categories
export type ItemTypeValue = `${ItemType}`;
export type ItemCategoryValue = `${ItemCategory}`;

// File Attachment Types
export type OriginalFileType = 'pdf' | 'sketch' | 'template' | 'source';
export type AccessoryFileType = 'vector' | 'framed' | 'backframe' | 'on-wood' | 'template';

// Union type for all file types
export type FileType = OriginalFileType | AccessoryFileType;

// Note System Types
export type NoteTag = typeof NOTE_TAGS[number];
