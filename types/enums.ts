
// types/enums.ts
// All enums and constants - single source of truth for application state

// ============================================================================
// UNIVERSAL STRUCTURE - Single source of truth for areas and stations
// ============================================================================

/** Universal Structure - canonical area/station source; values are kebab-case slugs for storage/API. */
export const UNIVERSAL_STRUCTURE = {
  admin: ['strategy', 'finances', 'team', 'inventory', 'transport', 'rents', 'projects'],
  research: ['library', 'education', 'classes'],
  dev: ['systems', 'web3'],
  art: ['artworld', 'digitals', 'design', 'animation', 'audio', 'games'],
  workshop: ['craft', 'prototypes'],
  sales: ['direct', 'booth', 'network', 'marketing', 'online', 'portfolio', 'dispatches', 'shop', 'bookings'],
  personal: ['family', 'food', 'health', 'earnings', 'other', 'growth'],
} as const;

// Areas (top-level business areas)
export const COMPANY_AREAS = ['admin', 'research', 'dev', 'art', 'workshop', 'sales'] as const;
export const PERSONAL_AREAS = ['personal'] as const;
export const ALL_AREAS = [...COMPANY_AREAS, ...PERSONAL_AREAS] as const;

/** Pre-migration slugs accepted by read paths while persisted records are reconciled. */
export const LEGACY_AREA_VALUES = ['art-design', 'maker-space'] as const;
export const LEGACY_STATION_VALUES = [
  'partnerships', 'items', 'studies', 'processes', 'reviews', 'ebooks', 'innovation', 'apps-dev', 'systems-dev', 'digital-art',
  'art', 'paint', 'direct-sales', 'booth-sales', 'online-sales', 'gallery-store', 'rewards', 'transport-p', 'rent-p', 'other-p',
] as const;

/** Old area/station pairs and the canonical destination for read-time normalization. */
export const LEGACY_STRUCTURE_MIGRATIONS = {
  'admin/partnerships': { area: 'admin', station: 'strategy' },
  'admin/items': { area: 'admin', station: 'inventory' },
  'research/studies': { area: 'research', station: 'education' },
  'research/ebooks': { area: 'research', station: 'education' },
  'research/processes': { area: 'research', station: 'library' },
  'research/reviews': { area: 'research', station: 'library' },
  'research/innovation': { area: 'workshop', station: 'prototypes' },
  'dev/systems-dev': { area: 'dev', station: 'systems' },
  'art-design/art': { area: 'art', station: 'artworld' },
  'art/paint': { area: 'art', station: 'artworld' },
  'art-design/digital-art': { area: 'art', station: 'digitals' },
  'maker-space/craft': { area: 'workshop', station: 'craft' },
  'sales/direct-sales': { area: 'sales', station: 'direct' },
  'sales/booth-sales': { area: 'sales', station: 'booth' },
  'sales/online-sales': { area: 'sales', station: 'online' },
  'sales/gallery-store': { area: 'sales', station: 'shop' },
  'personal/rewards': { area: 'personal', station: 'earnings' },
  'personal/transport-p': { area: 'admin', station: 'transport' },
  'personal/rent-p': { area: 'admin', station: 'rents' },
  'personal/other-p': { area: 'personal', station: 'other' },
} as const;

const LEGACY_AREA_RENAMES = {
  'art-design': 'art',
  'maker-space': 'workshop',
} as const;

export function normalizePersistedArea(area: string): Area | null {
  if (Object.prototype.hasOwnProperty.call(UNIVERSAL_STRUCTURE, area)) return area as Area;
  return (LEGACY_AREA_RENAMES as Record<string, Area>)[area] ?? null;
}

export function normalizePersistedStructure(area: string, station: string): { area: Area; station: Station } | null {
  const migrated = LEGACY_STRUCTURE_MIGRATIONS[`${area}/${station}` as keyof typeof LEGACY_STRUCTURE_MIGRATIONS];
  if (migrated) return migrated;

  const canonicalArea = normalizePersistedArea(area);
  if (!canonicalArea) return null;
  const stations = UNIVERSAL_STRUCTURE[canonicalArea];
  if (!stations || !stations.includes(station as never)) return null;
  return { area: canonicalArea, station: station as Station };
}

export function normalizePersistedStation(station: string): Station | null {
  const canonical = Object.values(UNIVERSAL_STRUCTURE).some((stations) => stations.includes(station as never));
  if (canonical) return station as Station;
  const match = Object.entries(LEGACY_STRUCTURE_MIGRATIONS).find(([key]) => key.endsWith(`/${station}`));
  return match?.[1].station ?? null;
}

// Type exports
export type Area = typeof ALL_AREAS[number];
export type Station = typeof UNIVERSAL_STRUCTURE[Area][number];

// ============================================================================
// STATION CATEGORIES - Derived from UNIVERSAL_STRUCTURE for SearchableSelect
// ============================================================================

/** Station categories for SearchableSelect grouping - derived from UNIVERSAL_STRUCTURE */
export const STATION_CATEGORIES = {
  admin: UNIVERSAL_STRUCTURE.admin,
  research: UNIVERSAL_STRUCTURE.research,
  dev: UNIVERSAL_STRUCTURE.dev,
  art: UNIVERSAL_STRUCTURE.art,
  workshop: UNIVERSAL_STRUCTURE.workshop,
  sales: UNIVERSAL_STRUCTURE.sales,
  personal: UNIVERSAL_STRUCTURE.personal,
} as const;

/** Company areas shown on finance dashboard breakdown (excludes dev). */
export const FINANCE_DASHBOARD_COMPANY_AREA_KEYS = [
  'admin',
  'research',
  'art',
  'workshop',
  'sales',
] as const;


// ============================================================================
// SITE ENUMS
// ============================================================================

/** Physical Site Business Types */
export enum PhysicalBusinessType {
  STORE = 'store',                          // Physical store (Smoking Lounge, Tagua...)
  SELLING_POINT = 'selling-point',          // Stores, Ferias, Festivals that buy at discount (El Hornito, Eco Feria, Envision...)
  TEACHING_SPACE = 'teaching-space',        // Teaching sites (Jungle Academy...)
  HQ = 'hq',                                // HQ sites (Home, Feria Box...)
  ART_GALLERY = 'art-gallery',              // Gallery sites (Gallery 1084...)
  DESIGN_SPACE = 'design-space',            // Design hub sites (Design Hub...)
  WORKSHOP = 'workshop',                    // Workshop sites (Workshop...)
  STORAGE = 'storage',                      // Warehouse sites (Home, Feria Box...)
  PROVIDER = 'provider',                    // Provider sites (Colono, Iguana Verde, Art Depot...)
  LIVING_SPACE = 'living-space',            // Living sites (Rents for Living Space...)
  BANK = 'bank',                            // Bank sites (BCR, BN...)
}

/** Cloud Digital Types */
export enum DigitalSiteType {
  REPOSITORY = 'repository',                  // Repos
  DATABASE = 'database',                      // Drives, Cloud Storage
  LOCAL = 'local',                            // Local/On-device storage
  WEBSITEAPP = 'website-app',                 // Websites Apps
  NFT_PLATFORM = 'nft-platform',              // NFT Platforms
  SOCIAL_MEDIA = 'social-media',              // Social Media Platforms
  LLM_AGENT = 'llm-agent',                    // LLM Agents (ChatGPT, Gemini, Claude, etc.)
  BANKING_PLATFORM = 'banking-platform',      // Banking Platforms
}

/** System Site Purposes */
export enum SystemSiteType {
  UNIVERSAL_TRACKING = 'universal-tracking', // Items no longer at specific sites
  SOLD_ITEMS = 'sold-items',         // Sold items tracking
  ARCHIVED = 'archived',           // Archived/historical items
}

/** SiteType enum for backward compatibility with entities */
export enum SiteType {
  PHYSICAL = 'physical',  // Physical locations with addresses
  DIGITAL_SITE = 'digital-site',    // Digital/cloud storage locations
  SYSTEM = 'system'       // System-managed locations
}

/** Status of Sites - controls state */
export enum SiteStatus {
  ACTIVE = 'active',    // Site is in use
  INACTIVE = 'inactive',  // Site is not being used
}

/** Site categories for UI organization and SearchableSelect grouping */
export const SITE_CATEGORIES = {
  [SiteType.PHYSICAL]: [
    PhysicalBusinessType.STORE,
    PhysicalBusinessType.SELLING_POINT,
    PhysicalBusinessType.TEACHING_SPACE,
    PhysicalBusinessType.HQ,
    PhysicalBusinessType.ART_GALLERY,
    PhysicalBusinessType.DESIGN_SPACE,
    PhysicalBusinessType.WORKSHOP,
    PhysicalBusinessType.STORAGE,
    PhysicalBusinessType.PROVIDER,
    PhysicalBusinessType.LIVING_SPACE,
    PhysicalBusinessType.BANK,
  ],
  [SiteType.DIGITAL_SITE]: [
    DigitalSiteType.REPOSITORY,
    DigitalSiteType.DATABASE,
    DigitalSiteType.LOCAL,
    DigitalSiteType.WEBSITEAPP,
    DigitalSiteType.NFT_PLATFORM,
    DigitalSiteType.SOCIAL_MEDIA,
    DigitalSiteType.LLM_AGENT,
    DigitalSiteType.BANKING_PLATFORM,
  ],
  [SiteType.SYSTEM]: [
    SystemSiteType.UNIVERSAL_TRACKING,
    SystemSiteType.SOLD_ITEMS,
    SystemSiteType.ARCHIVED,
  ]
} as const;

// ============================================================================
// TASK ENUMS
// ============================================================================

/** Mission Tree & hierarchies */
export enum TaskType {
  MISSION_GROUP = 'mission-group',   // Folder/container for missions tree tasks
  MISSION = 'mission',
  MILESTONE = 'milestone',
  GOAL = 'goal',
  ASSIGNMENT = 'assignment',
  RECURRENT_GROUP = 'recurrent-group',      // Folder/container for recurrent tree tasks
  RECURRENT_TEMPLATE = 'recurrent-template',   // Sets frequency pattern for instances
  RECURRENT_INSTANCE = 'recurrent-instance',    // Spawned with due date from templates or Individual creation
  AUTOMATION = 'automation'            // Automation tasks (e.g., monthly close) for User and Agents
}

/** Task categories for UI organization and SearchableSelect grouping */
export const TASK_CATEGORIES = {
  MISSION: [
    TaskType.MISSION_GROUP,
    TaskType.MISSION,
    TaskType.MILESTONE,
    TaskType.GOAL,
    TaskType.ASSIGNMENT,
  ],
  RECURRENT: [
    TaskType.RECURRENT_GROUP,
    TaskType.RECURRENT_TEMPLATE,
    TaskType.RECURRENT_INSTANCE,
  ],
  AUTOMATION: [TaskType.AUTOMATION],
} as const;

/** Recurrent task frequency options */
export enum RecurrentFrequency {
  ONCE = 'once',
  DAILY = 'daily',
  WEEKLY = 'weekly',
  MONTHLY = 'monthly',
  CUSTOM = 'custom',
  ALWAYS = 'always'
}

/** Workflow state of a Task */
export enum TaskStatus {
  CREATED = 'created',
  ON_HOLD = 'on-hold',
  IN_PROGRESS = 'in-progress',
  FINISHING = 'finishing',
  DONE = 'done',
  COLLECTED = 'collected',
  FAILED = 'failed',
  NONE = 'none',        // no status
}

/** Optional urgency flag (--► replaces "Awaiting / Urgent …") */
export enum TaskPriority {
  NOT_NOW = 'not-now',
  SLOW = 'slow',
  NORMAL = 'normal',
  IMPORTANT = 'important',
  URGENT = 'urgent',
}

// ============================================================================
// FINANCIAL ENUMS
// ============================================================================

/** Status of Records (completed tasks) */
export enum FinancialStatus {
  PENDING = 'pending',
  DONE = 'done',
  COLLECTED = 'collected',
  VOIDED = 'voided',
}

/** In-game currency system */
export enum Currency {
  USD = 'USD',              // US Dollars - primary business currency for inventories, payments, etc.
  JUNGLE_COINS = 'J$',               // Jungle Coins - reward tokens that convert to USD (like Zelda gems)
  BTC = 'BTC',              // Bitcoin - cryptocurrency asset
  CRC = 'CRC',              // Costa Rica Colon - local currency
}


// ============================================================================
//  POINTS ENUMS
// ============================================================================

/** Points System Enums */
export enum PointType {
  XP = 'xp',   // Experience Points
  RP = 'rp',    // Research Points
  FP = 'fp',    // Family Points 
  HP = 'hp',    // Health Points
}

// ============================================================================
// ITEM ENUMS
// ============================================================================

/** All Items - Products, Bundles, Materials and Equipment */
export enum ItemType {
  // MODEL_ITEM - Individual products that can be separated by model, subtype, site and collection
  DIGITAL = 'digital',
  ARTWORK = 'artwork',
  PRINT = 'print',
  STICKER = 'sticker',
  MERCH = 'merch',
  CRAFT = 'craft',
  // BUNDLE_ITEM - Business Logic Items that are Packs of the same Type of Item.
  BUNDLE = 'bundle',            // Pack of Stickers or Prints
  // RESOURCE_ITEM - Materials and Equipment for production
  MATERIAL = 'material',
  EQUIPMENT = 'equipment',
}

/** Item Categories for UI organization and business logic */
export enum ItemCategory {
  MODEL_ITEM = 'MODEL_ITEM',      // Individual products (Digital, Artwork, Print, Sticker, Merch)
  BUNDLE_ITEM = 'BUNDLE_ITEM',     // Business Logic Items (Sticker Bundle, Print Bundle)
  RESOURCE_ITEM = 'RESOURCE_ITEM',   // Production resources (Material, Equipment)
}

/** Inventory tab values - Organized by Item Categories */
export enum InventoryTab {
  // MODEL_ITEM tabs
  DIGITAL = 'digital',
  ARTWORKS = 'artworks',
  STICKERS = 'stickers',
  PRINTS = 'prints',
  MERCH = 'merch',
  CRAFT = 'crafts',
  // BUNDLE_ITEM tabs
  BUNDLES = 'bundles',    // Business Logic Items (Bundles)
  // RESOURCE_ITEM tabs
  MATERIALS = 'materials',
  EQUIPMENT = 'equipment',
  // LIFECYCLE tabs
  SOLD_ITEMS = 'sold-items',  // Items that have been sold
}

/** Lifecycle state of ONE Item /SKU */
export enum ItemStatus {
  IN_PROGRESS = 'in-progress',
  CREATED = 'created',
  FOR_SALE = 'for-sale',
  SOLD = 'sold',
  TO_ORDER = 'to-order',
  TO_DO = 'to-do',
  GIFTED = 'gifted',
  RESERVED = 'reserved',
  CONSIGNMENT = 'consignment',
  OBSOLETE = 'obsolete',
  DAMAGED = 'damaged',
  IDLE = 'idle',
  LEGACY = 'legacy',
}

/** Creative collections */
export enum Collection {
  NO_COLLECTION = 'no-collection',
  ORGANIC_IMAGINARY = 'organic-imaginary',
  ANIMAL_KINGDOM = 'animal-kingdom',
  MUSHLAND = 'mushland',
  SEVEN_ELEMENTS = 'seven-elements',
  BITCOIN = 'bitcoin',
  DOPE_CREW = 'dope-crew',
  WORDS = 'words',
  FRUITS_VEGGIES = 'fruits-veggies',
  FLOWERS = 'flowers',
  KINGS_QUEENS = 'kings-queens',
  POLYGONAL_HD = 'polygonal-hd',
  RELIQUIAS = 'reliquias',
  BITUAYA = 'bituaya',
  LANDSCAPES = 'landscapes',
  EXILIADO = 'exiliado',
  CLIENT_WORK = 'client-work',
}

// ============================================================================
// ITEM SUBTYPES ENUMS
// ============================================================================

/** Digital Item SubTypes */
export enum DigitalSubType {
  DIGITAL_ART = "digital-art",
  DIGITIZATION = "digitization",
  ANIMATION = "animation",
  NFT = "nft",
  THREE_D_MODEL = "three-d-model"
}

/** Artwork Item SubTypes */
export enum ArtworkSubType {
  ACRYLIC_CANVAS = "acrylic-on-canvas",
  ACRYLIC_WOOD = "acrylic-on-wood",
  ASSEMBLAGE = "assemblage",
  MURAL = "mural",
  FURNITURE_ART = "furniture-art"
}

/** Print Item SubTypes */
export enum PrintSubType {
  GICLEE_PRINT = "giclee-print",
  POSTER_PRINT = "poster-print",
  PRINT_ON_FRAME = "print-on-frame"
}

/** Sticker Item SubTypes */
export enum StickerSubType {
  BRILLIANT_WHITE = "brilliant-white",
  REFLECTIVE = "reflective",
  MATE = "mate",
  DEPRECATED = "deprecated"
}

/** Merch Item SubTypes */
export enum MerchSubType {
  BACKPACK = "backpack",
  BAG = "bag",
  MUG = "mug",
  PRINTS_INT_GICLEE_BACKFRAMED = "prints-giclee-framed-int",
  RASHGUARD = "rashguard",
  SHOES = "shoes",
  SPORTS_BRA = "sports-bra",
  STICKERS_INT_KISSCUT = "stickers-kisscut-int",
  T_SHIRT = "t-shirt",
  T_SHIRT_ALLOVER = "t-shirt-allover",
  T_SHIRT_TANKTOP = "t-shirt-tanktop",
  OTHER_MERCHANDISE = "other-merchandise"
}

/** Craft Item SubTypes */
export enum CraftSubType {
  FRAME = "frame",
  FURNITURE = "furniture",
  STANDS = "stands",
}

/** Bundle Item SubTypes */
export enum BundleSubType {
  STICKERS = "sticker",
  PRINTS = "print"
}

/** Material Item SubTypes */
export enum MaterialSubType {
  ART_MATERIAL = "art-material",
  DESIGN_MATERIAL = "design-material",
  WORKSHOP_MATERIAL = "workshop-material"
}

/** Equipment Item SubTypes */
export enum EquipmentSubType {
  ART_EQUIPMENT = "art-equipment",
  DESIGN_EQUIPMENT = "design-equipment",
  WORKSHOP_EQUIPMENT = "workshop-equipment",
  SALES_EQUIPMENT = "store-equipment",
  PERSONAL_EQUIPMENT = "personal-equipment",
  VEHICLE = "vehicle",
}

// ============================================================================
// SALES ENUMS
// ============================================================================

/** Sales transaction types */
export enum SaleType {
  DIRECT = 'direct',
  BOOTH = 'booth',
  NETWORK = 'network',
  ONLINE = 'online',
}

/** Sales transaction status */
export enum SaleStatus {
  PENDING = 'pending',      // Sale isNotCharged
  ON_HOLD = 'on-hold',      // Waiting for other reasons
  CHARGED = 'charged',      // Sale is Charged
  COLLECTED = 'collected',  // Sale is Collected for reporting
  CANCELLED = 'cancelled',  // Sale is Cancelled
}

/** Payment methods for sales */
export enum PaymentMethod {
  // Regular payment methods
  FIAT_USD = 'fiat-usd',
  FIAT_CRC = 'fiat-crc',
  BTC = 'btc',
  CARD = 'card',
  SINPE = 'sinpe',
  PAYPAL = 'paypal',
  WIRE_TRANSFER = 'wire-transfer',

  // Special payment methods
  GIFT = 'gift',
  EXCHANGE = 'exchange',
  OTHER = 'other',
}

/** Payment method categories for UI organization */
export const PAYMENT_METHOD_CATEGORIES: {
  REGULAR: PaymentMethod[];
  SPECIAL: PaymentMethod[];
} = {
  REGULAR: [
    PaymentMethod.FIAT_USD,
    PaymentMethod.FIAT_CRC,
    PaymentMethod.BTC,
    PaymentMethod.CARD,
    PaymentMethod.SINPE,
    PaymentMethod.PAYPAL,
    PaymentMethod.WIRE_TRANSFER,
  ],
  SPECIAL: [PaymentMethod.GIFT, PaymentMethod.EXCHANGE, PaymentMethod.OTHER],
};

// ============================================================================
// CHARACTER ENUMS
// ============================================================================

/** Character roles */
export enum CharacterRole {
  FOUNDER = 'founder',
  TEAM = 'team',
  AGENT = 'agent',
  CUSTOMER = 'customer',
  BENEFICIARY = 'beneficiary',
  PLAYER = 'player',
  APPRENTICE = 'apprentice',
  FAMILY = 'family',
  TOKENHOLDER = 'token-holder',
  PARTNER = 'partner',
  ADMIN = 'admin',
  DESIGNER = 'designer',
  MAKER = 'maker',
  SELLER = 'seller',
  RESEARCHER = 'researcher',
  DEV = 'dev',
  LIBRARIAN = 'librarian',
  COLLABORATOR = 'collaborator',
  STUDENT = 'student',
  ARTIST = 'artist',
  ARCHITECT = 'architect',
  ORCHESTRATOR = 'orchestrator', 
  TEACHER = 'teacher', 
  CYPHER = 'cypher', 
  GAMER = 'gamer', 
  COMMUNICATOR = 'communicator', 
  PROMOTER = 'promoter', 
  STRATEGIST = 'strategist', 
  ANALYST = 'analyst',
  ENTREPRENEUR = 'entrepreneur',
  INNOVATOR = 'innovator',
  GURU = 'guru',
  PM = 'pm',
  MARKETER = 'marketer'
}

/** Character role types for UI organization and permissions */
export const CHARACTER_ROLE_TYPES = {
  REGULAR: [
    CharacterRole.ADMIN,
    CharacterRole.RESEARCHER,
    CharacterRole.DEV,
    CharacterRole.DESIGNER,
    CharacterRole.MAKER,
    CharacterRole.SELLER,
    CharacterRole.LIBRARIAN,
    CharacterRole.STUDENT,
    CharacterRole.ARTIST,
    CharacterRole.ARCHITECT,
    CharacterRole.ORCHESTRATOR,
    CharacterRole.TEACHER,
    CharacterRole.CYPHER,
    CharacterRole.GAMER,
    CharacterRole.COMMUNICATOR,
    CharacterRole.PROMOTER,
    CharacterRole.STRATEGIST,
    CharacterRole.ANALYST,
    CharacterRole.ENTREPRENEUR,
    CharacterRole.INNOVATOR,
    CharacterRole.GURU,
    CharacterRole.PM,
    CharacterRole.MARKETER
  ],
  SPECIAL: [
    CharacterRole.FOUNDER,
    CharacterRole.PLAYER,
    CharacterRole.APPRENTICE,
    CharacterRole.TEAM,
    CharacterRole.FAMILY,
    CharacterRole.TOKENHOLDER,
    CharacterRole.PARTNER,
    CharacterRole.AGENT,
    CharacterRole.CUSTOMER,
    CharacterRole.BENEFICIARY,
    CharacterRole.COLLABORATOR
  ]
} as const;

export enum CognitiveSkill {
  DISCIPLINE = 'discipline',      // Consistency and focus
  LOGIC = 'logic',          // Analytical reasoning and deduction
  PERCEPTION = 'perception',     // Reaction and situational awareness
  VISION = 'vision',          // Foresight and macro-perspective
  WISDOM = 'wisdom',         // Deep knowledge and experiential understanding
  DECISION_MAKING = 'decision-making',    // Decision-making (valuation & risk): Choose under uncertainty
  CREATIVITY = 'creativity',         // Generate original ideas, view from new perspectives
  PROBLEM_SOLVING = 'problem-solving',    // Strategy generation: Diagnose blockers, generate options
  MEMORY = 'memory',              // Holding, manipulating, and recalling information
  PLANNING = 'planning',           // Prioritization: Choose strategy, order steps
  ORGANIZATION = 'organization',       // Sequencing: Structure info, assets, and steps
  TIME_MNGM = 'time-management',    // Estimation: Estimate durations, pace work
  CONCENTRATION = 'concentration',      // Sustained attention (focus)
}

export enum EmotionalSkill {
  SELF_AWARE = 'self-awareness',     // Self-monitoring: Notice performance drift, catch mistakes
  EMOTION_CONTROL = 'emotion-control',    // Emotional regulation: Modulate frustration, stress
  SELF_CONTROL = 'self-control',       // Inhibitory control: Resist impulses and delay gratification
  DETERMINATION = 'determination',      // Goal-directed persistence: Keep advancing long arcs
  INITIATIVE = 'initiative',         // Task initiation: Start without over-prepping
  RESILIENCE = 'resilience',     // Endurance and bounce-back capacity
  EMPATHY = 'empathy',         // Understanding and sharing feelings
  INTEGRITY = 'integrity',      // Honesty and moral compass
  CHARISMA = 'charisma',       // Charm and interpersonal magnetism
  LEADERSHIP = 'leadership',     // Authority and guiding presence
  COMMUNICATION = 'communication',  // Rhetoric and clear articulation
  AUTO_CRITIC = 'auto-criticism',   // Self-criticism
}

export enum TechnicalSkill {
  EFFICIENCY = 'efficiency',   // Coefficient of performance in Task Completion/Time to complete
  FITNESS = 'fitness',        // Physical health and strength
  DESIGN_THINKING = 'design-thinking', // Creativity with structure
  PROJECT_MANAGEMENT = 'project-management', // Planning and execution
  TEACHING = 'teaching',       // Educate or train others
  NEGOTIATION = 'negotiation',   // Influence and agreement
  NARRATIVE = 'narrative',     // Storytelling
  DEVELOPING = 'developing',   // Building/creating
  HANDCRAFTING = 'handcrafting', // Manual creation
  PAINTING = 'painting',       // Visual artworks creation
  ILLUSTRATION = 'illustration', // Visual art illustrations creation
}

/** Skills categories for UI organization and SearchableSelect grouping */
export const SKILLS_CATEGORIES = {
  COGNITIVE: Object.values(CognitiveSkill),
  EMOTIONAL: Object.values(EmotionalSkill),
  TECHNICAL: Object.values(TechnicalSkill),
} as const;

export enum CommColor {
  RED = 'red',               // Explained in detail later
  YELLOW = 'yellow',            // Explained in detail later
  GREEN = 'green',             // Explained in detail later
  BLUE = 'blue',              // Explained in detail later
  PURPLE = 'purple',            // Explained in detail later
  ORANGE = 'orange',            // Explained in detail later
  TURQUOISE = 'turquoise',         // Explained in detail later
  BROWN = 'brown',              // RARE: Red-Green, Pacific Bossy, traits unknown
  YELLOW_BLUE = 'yellow-blue',        // RARE: Yellow-Blue, Joyful Techinical, traits unknown
  YELLOW_GREEN = 'yellow-green',       // RARE: Yellow-Green, Pacific Joyful, possibly a Bob Marley
}

// ============================================================================
// LINK & ENTITY ENUMS
// ============================================================================

/** Link types (Rosetta Stone / Links system) — each value names one kind of link between two entities. */
export enum LinkType {
  // TASK relationships
  TASK_TASK = 'TASK_TASK',      // Child Task points to its parent Task
  TASK_ITEM = 'TASK_ITEM',      // Task created Item
  TASK_FINREC = 'TASK_FINREC',    // Task linked to Financial Record

  TASK_PLAYER = 'TASK_PLAYER',    // Task earned Player points (only for PLAYERS)
  TASK_CHARACTER = 'TASK_CHARACTER', // Task assigned to Character (customer, team member, etc.)
  TASK_AGENT = 'TASK_AGENT',    // Task assigned to AI Agent
  TASK_SITE = 'TASK_SITE',      // Task is performed at a Site

  // AGENT relationships
  AGENT_TASK = 'AGENT_TASK',    // AI Agent owns/performs Task

  // ITEM relationships
  ITEM_TASK = 'ITEM_TASK',      // Item was created by Task
  ITEM_SALE = 'ITEM_SALE',      // Item was sold in Sale
  ITEM_FINREC = 'ITEM_FINREC',    // Item tracked in Financial Record
  ITEM_PLAYER = 'ITEM_PLAYER',    // Item earned Player points (only for PLAYERS)
  ITEM_CHARACTER = 'ITEM_CHARACTER', // Item owned by Character (customer, team member, etc.)
  ITEM_SITE = 'ITEM_SITE',      // Item is located at a Site

  // SALE relationships
  SALE_TASK = 'SALE_TASK',      // Sale created Task
  SALE_ITEM = 'SALE_ITEM',      // Sale sold Item
  SALE_FINREC = 'SALE_FINREC',    // Sale linked to Financial Record
  SALE_PLAYER = 'SALE_PLAYER',    // Sale earned Player points
  SALE_CHARACTER = 'SALE_CHARACTER', // Sale customer/owner Character
  SALE_BUSINESS = 'SALE_BUSINESS',   // Sale counterparty is a Business
  SALE_SITE = 'SALE_SITE',      // Sale is performed at a Site

  // FINANCIAL RECORD relationships
  FINREC_TASK = 'FINREC_TASK',    // Financial Record tracks Task
  FINREC_ITEM = 'FINREC_ITEM',    // Financial Record bought Item
  FINREC_SALE = 'FINREC_SALE',    // Financial Record linked to Sale
  FINREC_PLAYER = 'FINREC_PLAYER',  // FinancialRecord → Player for Player J$ ledger attribution
  FINREC_CHARACTER = 'FINREC_CHARACTER', // Financial Record assigned to Character (customer, team member, etc.)
  FINREC_BUSINESS = 'FINREC_BUSINESS', // Financial Record assigned to Business
  FINREC_SITE = 'FINREC_SITE',      // Financial Record is related to a Site

  // CHARACTER relationships
  CHARACTER_TASK = 'CHARACTER_TASK',     // Character assigned to Task (customer, team member, etc.)
  CHARACTER_ITEM = 'CHARACTER_ITEM',     // Character owns/possesses this Item (customer, team member, etc.)
  CHARACTER_SALE = 'CHARACTER_SALE',     // Character is customer of this Sale (customer, team member, etc.)
  CHARACTER_FINREC = 'CHARACTER_FINREC',   // Character is assigned to this Financial Record (customer, team member, etc.)
  CHARACTER_SITE = 'CHARACTER_SITE',     // Character owns/controls a Site (canonical direction)
  CHARACTER_PLAYER = 'CHARACTER_PLAYER',   // When a Character belongs to a Player
  CHARACTER_BUSINESS = 'CHARACTER_BUSINESS', // Character is related to a Business (owner, rep, etc.)

  // SITE relationships (locations and places)
  SITE_TASK = 'SITE_TASK', // Site has Tasks performed there (reverse)
  SITE_CHARACTER = 'SITE_CHARACTER', // Reverse alias: Site -> Character
  SITE_FINREC = 'SITE_FINREC',    // Site has a related Financial Record (reverse)
  SITE_ITEM = 'SITE_ITEM',      // Site has a related Item (reverse)
  SITE_SALE = 'SITE_SALE',      // Site has a related Sale (reverse)
  SITE_SETTLEMENT = 'SITE_SETTLEMENT', // Site is located in a Settlement
  SITE_SITE = 'SITE_SITE',      // Site connected to another Site (inventory movement, logistics, etc.)

  // PLAYER relationships
  PLAYER_TASK = 'PLAYER_TASK', // Player has Tasks Points (reverse)
  PLAYER_FINREC = 'PLAYER_FINREC', // Legacy reverse input; createLink canonicalizes to FINREC_PLAYER
  PLAYER_ITEM = 'PLAYER_ITEM', // Player owns/possesses this Item (reverse)
  PLAYER_CHARACTER = 'PLAYER_CHARACTER', // Legacy reverse alias; canonical direction is CHARACTER_PLAYER

  // ACCOUNT relationships (authentication & identity)
  ACCOUNT_CHARACTER = 'ACCOUNT_CHARACTER', // Account owns Character (required)
  CHARACTER_ACCOUNT = 'CHARACTER_ACCOUNT', // Character belongs to Account (reverse)

  // CONTRACT relationships
  CHARACTER_CONTRACT = 'CHARACTER_CONTRACT', // Character is issuer (owner) or counterparty of a Contract
  CONTRACT_CHARACTER = 'CONTRACT_CHARACTER', // Legacy reverse direction
}

/** Entity Types for Link System */
export enum EntityType {
  // ULTRA ENTITIES - System Foundation
  ACCOUNT = 'account',       // Accounts entity for authentication login and are character and player linked
  LINK = 'link',          // link rows that connect other entities

  // CORE ENTITIES - Business Logic
  TASK = 'task',            // Tasks Missions, Milestones, Goals, Assignments, and Recurrents Tree
  ITEM = 'item',            // Items with Inventory and Stock tracking
  SALE = 'sale',            // Sales with lines and Payment Methods
  FINANCIAL = 'financial',   // Financial RecordS and Done Tasks
  CHARACTER = 'character',   // Main entity - Characters can have multiple roles (FOUNDER, PLAYER, CUSTOMER, etc.)
  SITE = 'site',            // Sites and locations can now be linked to Tasks, Sales and other entities
  PLAYER = 'player',        // Players are real people with authentication and progression

  // INFRA ENTITIES - Supporting Data
  AGENT = 'agent',              // Pixelbrain AI Agents with knowledge fields and education state
  SESSION = 'session',          // AI assistant conversation sessions
  SETTLEMENT = 'settlement',     // Settlement reference data for Sites
  REGION = 'region',            // Region scene definitions for map camera presets
  BUSINESS = 'business',         // Business Entities for contracts and finance
  CONTRACT = 'contract',        // Financial Contracts between Business Entities
}

// ============================================================================
// CHARACTER INFRA ENUMS
// ============================================================================

/** Types of Business Entities */
export enum BusinessType {
  COMPANY = 'company',        // A registered business entity
  INDIVIDUAL = 'individual',  // A person acting as a business entity
  DAO = 'dao',                // Decentralized Autonomous Organization
  NON_PROFIT = 'non-profit'   // Non-profit organization
}

// ============================================================================
// FINANCE INFRA ENUMS
// ============================================================================

/** Status of Contracts */
export enum ContractStatus {
  DRAFT = 'draft',            // Being created/negotiated
  ACTIVE = 'active',          // Currently in effect
  PAUSED = 'paused',           // Temporarily paused
  TERMINATED = 'terminated'  // Ended before expiration
}

/** Types of Contract Clauses */
export enum ContractClauseType {
  SALES_COMMISSION = 'commission',      // Products sold by Partner (Company pays commission)
  SALES_SERVICE = 'sales-service',      // My service performed for Partner (Company provides service)
  EXPENSE_SHARING = 'expense-sharing',   // Shared costs (e.g. booth cost)
  OTHER = 'other'
}

// ============================================================================
// LOG EVENT TYPES - Lifecycle events for entity logging
// ============================================================================

/** Log Event Types - Lifecycle events for entity logging */
export enum LogEventType {
  // Universal events (all entities)
  CREATED = 'CREATED',
  UPDATED = 'UPDATED',
  DONE = 'DONE',
  COLLECTED = 'COLLECTED',
  CANCELLED = 'CANCELLED',

  // Sale-specific events
  CHARGED = 'CHARGED',
  PENDING = 'PENDING',

  // Item-specific events
  SOLD = 'SOLD',
  MOVED = 'MOVED',
  GIFTED = 'GIFTED',
  DAMAGED = 'DAMAGED',

  // Player-specific events
  LEVEL_UP = 'LEVEL_UP',
  POINTS_CHANGED = 'POINTS_CHANGED',
  WIN_POINTS = 'WIN_POINTS',
  LOST_POINTS = 'LOST_POINTS',

  // Character-specific events
  ROLE_CHANGED = 'ROLE_CHANGED',
  OWNS_ITEM = 'OWNS_ITEM',           // Character owns an item
  REQUESTED_TASK = 'REQUESTED_TASK', // Character requested a task
  PURCHASED = 'PURCHASED',            // Character made a purchase
  TRANSACTED = 'TRANSACTED',          // Character in financial transaction
  BUSINESS_LINKED = 'BUSINESS_LINKED', // Business entity linked to character

  // Account-specific events
  EMAIL_VERIFIED = 'EMAIL_VERIFIED',
  PASSWORD_RESET = 'PASSWORD_RESET',
  LOGIN = 'LOGIN',
  LOGOUT = 'LOGOUT',

  // Site-specific events
  ACTIVATED = 'ACTIVATED',
  DEACTIVATED = 'DEACTIVATED',

  // Task-specific events
  UNCOMPLETED = 'UNCOMPLETED',

  // Task status events - match TaskStatus enum values
  ON_HOLD = 'ON_HOLD',           // Task goes to On Hold
  IN_PROGRESS = 'IN_PROGRESS',   // Task goes to In Progress
  FINISHING = 'FINISHING',       // Task goes to Finishing
  FAILED = 'FAILED',             // Task goes to Failed

  // Bulk operations
  BULK_IMPORT = 'BULK_IMPORT',
  BULK_EXPORT = 'BULK_EXPORT',
}

// ============================================================================
// NOTE SYSTEM
// ============================================================================

/** Note color themes - mapped to Universal Structure */
export enum NoteColor {
  WHITE = 'white',    // General, neutral
  ORANGE = 'orange',   // Ideas, creativity
  PURPLE = 'purple',   // Admin, strategy, management
  GREEN = 'green',    // Design, creative processes
  BLUE = 'blue',     // Research, studies, development
  YELLOW = 'yellow',   // Production, manufacturing
  PINK = 'pink',     // Sales, marketing
  RED = 'red',      // Challenges, problems, urgent
  GRAY = 'gray'      // Personal, private
}

/** Notebook types for the note-taking system */
export enum NotebookType {
  ALL_NOTES = 'all',
  CURRENT_SPRINT = 'current-sprint',
  CHALLENGES = 'challenges',
  ROAD_AHEAD = 'road-ahead',
  STRATEGY = 'strategy',
  IDEAS = 'ideas',
  GENERAL = 'general'
}

/** Status of Dev Sprints/Phases */
export enum DevSprintStatus {
  NOT_STARTED = 'not-started',
  IN_PROGRESS = 'in-progress',
  DONE = 'done',
}

// ============================================================================
// INFRASTRUCTURE & LIFECYCLE ENUMS
// ============================================================================

export enum EntitySchemaVersion {
  V1 = 1,
}

export enum LinkStatus {
  ACTIVE = 'active',
  ENDED = 'ended',
}

export enum EffectClaimStatus {
  CLAIMED = 'claimed',
  COMPLETED = 'completed',
  FAILED_RETRYABLE = 'failed-retryable',
  FAILED_TERMINAL = 'failed-terminal',
  AWAITING_RECONCILIATION = 'awaiting-reconciliation',
  COMPENSATED = 'compensated',
}

export enum WorkflowStatus {
  PENDING = 'pending',
  RUNNING = 'running',
  WAITING = 'waiting',
  COMPLETED = 'completed',
  FAILED_RETRYABLE = 'failed-retryable',
  FAILED_TERMINAL = 'failed-terminal',
  COMPENSATING = 'compensating',
  COMPENSATED = 'compensated',
}

export const WORKFLOW_TYPES = [
  'task-completion',
  'task-collection',
  'sale-settlement',
  'monthly-close',
  'akiles-weekly-schedule',
  'item-production',
  'item-acquisition',
  'account-triforce-migration',
  'link-normalization',
] as const;

/** Includes one retired workflow discriminator for reading persisted audit history. */
export type WorkflowType = typeof WORKFLOW_TYPES[number] | 'thegame-entities-period-audit';

export enum CanonicalLinkType {
  ACCOUNT_CHARACTER = 'ACCOUNT_CHARACTER',
  CHARACTER_PLAYER = 'CHARACTER_PLAYER',

  TASK_TASK = 'TASK_TASK',
  TASK_SITE = 'TASK_SITE',
  TASK_CHARACTER = 'TASK_CHARACTER',
  TASK_PLAYER = 'TASK_PLAYER',
  TASK_ITEM = 'TASK_ITEM',
  TASK_FINREC = 'TASK_FINREC',


  ITEM_SITE = 'ITEM_SITE',
  ITEM_CHARACTER = 'ITEM_CHARACTER',
  ITEM_SALE = 'ITEM_SALE',
  ITEM_FINREC = 'ITEM_FINREC',

  SALE_SITE = 'SALE_SITE',
  SALE_CHARACTER = 'SALE_CHARACTER',
  SALE_BUSINESS = 'SALE_BUSINESS',
  SALE_ITEM = 'SALE_ITEM',
  SALE_TASK = 'SALE_TASK',
  SALE_FINREC = 'SALE_FINREC',
  SALE_PLAYER = 'SALE_PLAYER',

  FINREC_SITE = 'FINREC_SITE',
  FINREC_CHARACTER = 'FINREC_CHARACTER',
  FINREC_BUSINESS = 'FINREC_BUSINESS',
  FINREC_ITEM = 'FINREC_ITEM',
  FINREC_TASK = 'FINREC_TASK',
  FINREC_SALE = 'FINREC_SALE',
  FINREC_PLAYER = 'FINREC_PLAYER',

  CHARACTER_SITE = 'CHARACTER_SITE',
  CHARACTER_BUSINESS = 'CHARACTER_BUSINESS',

  SITE_SETTLEMENT = 'SITE_SETTLEMENT',
  SITE_SITE = 'SITE_SITE',

  CHARACTER_CONTRACT = 'CHARACTER_CONTRACT',
  CONTRACT_CHARACTER = 'CONTRACT_CHARACTER',
}

export const LEGACY_LINK_NORMALIZATION = {
  CHARACTER_ACCOUNT: 'ACCOUNT_CHARACTER',
  PLAYER_CHARACTER: 'CHARACTER_PLAYER',

  ITEM_TASK: 'TASK_ITEM',
  ITEM_SALE: 'SALE_ITEM',
  ITEM_FINREC: 'FINREC_ITEM',

  SITE_TASK: 'TASK_SITE',
  SITE_ITEM: 'ITEM_SITE',
  SITE_SALE: 'SALE_SITE',
  SITE_FINREC: 'FINREC_SITE',
  SITE_CHARACTER: 'CHARACTER_SITE',

  PLAYER_TASK: 'TASK_PLAYER',
  PLAYER_FINREC: 'FINREC_PLAYER',
  CHARACTER_TASK: 'TASK_CHARACTER',
  CHARACTER_SALE: 'SALE_CHARACTER',
  CHARACTER_FINREC: 'FINREC_CHARACTER',
} as const;

// ============================================================================
// BOOTSTRAP CONSTANTS
// ============================================================================

/** 
 * FOUNDATIONAL BOOTSTRAP IDs 
 * These IDs are used to initialize the "First User" (The Triforce) in the system.
 * They must remain constant to ensure the bootstrap process and founder-only logic
 * (like special UI permissions) are deterministic.
 */
export const FOUNDER_CHARACTER_ID = 'cc4ba319-8788-436e-ab46-56a7a92b2564';
export const FOUNDER_PLAYER_ID = 'c83b2249-60a1-4b09-9874-5612f95c5da2';

// ============================================================================
// NOTE SYSTEM TAGS
// ============================================================================

/** Available tags derived from Universal Structure - DRY principle */
export const NOTE_TAGS = Object.values(UNIVERSAL_STRUCTURE).flat();
