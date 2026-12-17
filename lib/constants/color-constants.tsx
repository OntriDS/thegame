// lib/constants/color-constants.tsx
// Centralized color definitions for all status badges

import { CharacterRole, TaskStatus, ItemStatus, SiteStatus, TaskPriority } from '@/types/enums';

// ============================================================================
// SHARED STATUS COLOR BASE (DRY PRINCIPLE)
// ============================================================================

/** Shared status color base to reduce duplication */
const STATUS_COLOR_BASE = {
  CREATED: 'border-orange-500 bg-orange-100 text-orange-800',
  ACTIVE: 'border-green-500 bg-green-100 text-green-800',
  IN_PROGRESS: 'border-blue-500 bg-blue-100 text-blue-800',
  DONE: 'border-green-500 bg-green-100 text-green-800',
  ON_HOLD: 'border-gray-500 bg-gray-100 text-gray-800',
  COLLECTED: 'border-yellow-500 bg-yellow-100 text-yellow-800',
  FAILED: 'border-red-500 bg-red-100 text-red-800',
  FINISHING: 'border-purple-500 bg-purple-100 text-purple-800',
  UPDATED: 'border-blue-500 bg-blue-100 text-blue-800',
  INACTIVE: 'border-gray-500 bg-gray-100 text-gray-800',
  FOR_SALE: 'border-blue-500 bg-blue-100 text-blue-800',
  SOLD: 'border-green-500 bg-green-100 text-green-800',
  OBSOLETE: 'border-red-500 bg-red-100 text-red-800',
  DAMAGED: 'border-red-500 bg-red-100 text-red-800',
  IDLE: 'border-gray-500 bg-gray-100 text-gray-800',
  LEGACY: 'border-purple-500 bg-purple-100 text-purple-800',
} as const;

// ============================================================================
// STATUS COLOR DEFINITIONS
// ============================================================================

/** Task Status Colors - Light & Dark Mode with border contrast */
export const TASK_STATUS_COLORS = {
  [TaskStatus.CREATED]: { light: STATUS_COLOR_BASE.CREATED, dark: STATUS_COLOR_BASE.CREATED },
  [TaskStatus.ON_HOLD]: { light: STATUS_COLOR_BASE.ON_HOLD, dark: STATUS_COLOR_BASE.ON_HOLD },
  [TaskStatus.IN_PROGRESS]: { light: STATUS_COLOR_BASE.IN_PROGRESS, dark: STATUS_COLOR_BASE.IN_PROGRESS },
  [TaskStatus.FINISHING]: { light: STATUS_COLOR_BASE.FINISHING, dark: STATUS_COLOR_BASE.FINISHING },
  [TaskStatus.DONE]: { light: STATUS_COLOR_BASE.DONE, dark: STATUS_COLOR_BASE.DONE },
  [TaskStatus.COLLECTED]: { light: STATUS_COLOR_BASE.COLLECTED, dark: STATUS_COLOR_BASE.COLLECTED },
  [TaskStatus.FAILED]: { light: STATUS_COLOR_BASE.FAILED, dark: STATUS_COLOR_BASE.FAILED },
  [TaskStatus.NONE]: { light: STATUS_COLOR_BASE.ON_HOLD, dark: STATUS_COLOR_BASE.ON_HOLD },
} as const;

/** Item Status Colors - Light & Dark Mode with border contrast */
export const ITEM_STATUS_COLORS = {
  [ItemStatus.IN_PROGRESS]: { light: STATUS_COLOR_BASE.IN_PROGRESS, dark: STATUS_COLOR_BASE.IN_PROGRESS },
  [ItemStatus.CREATED]: { light: STATUS_COLOR_BASE.CREATED, dark: STATUS_COLOR_BASE.CREATED },
  [ItemStatus.FOR_SALE]: { light: STATUS_COLOR_BASE.FOR_SALE, dark: STATUS_COLOR_BASE.FOR_SALE },
  [ItemStatus.SOLD]: { light: STATUS_COLOR_BASE.SOLD, dark: STATUS_COLOR_BASE.SOLD },
  [ItemStatus.TO_ORDER]: { light: STATUS_COLOR_BASE.IN_PROGRESS, dark: STATUS_COLOR_BASE.IN_PROGRESS },
  [ItemStatus.TO_DO]: { light: STATUS_COLOR_BASE.IN_PROGRESS, dark: STATUS_COLOR_BASE.IN_PROGRESS },
  [ItemStatus.GIFTED]: { light: 'border-gray-500 bg-gray-100 text-gray-800', dark: 'border-gray-500 bg-gray-100 text-gray-800' },
  [ItemStatus.RESERVED]: { light: STATUS_COLOR_BASE.FINISHING, dark: STATUS_COLOR_BASE.FINISHING },
  [ItemStatus.OBSOLETE]: { light: STATUS_COLOR_BASE.OBSOLETE, dark: STATUS_COLOR_BASE.OBSOLETE },
  [ItemStatus.DAMAGED]: { light: STATUS_COLOR_BASE.DAMAGED, dark: STATUS_COLOR_BASE.DAMAGED },
  [ItemStatus.IDLE]: { light: STATUS_COLOR_BASE.IDLE, dark: STATUS_COLOR_BASE.IDLE },
  [ItemStatus.CONSIGNMENT]: { light: STATUS_COLOR_BASE.FINISHING, dark: STATUS_COLOR_BASE.FINISHING },
  [ItemStatus.LEGACY]: { light: STATUS_COLOR_BASE.LEGACY, dark: STATUS_COLOR_BASE.LEGACY },
} as const;

/** Site Status Colors - Light & Dark Mode with border contrast */
export const SITE_STATUS_COLORS = {
  [SiteStatus.ACTIVE]: { light: STATUS_COLOR_BASE.ACTIVE, dark: STATUS_COLOR_BASE.ACTIVE },
  [SiteStatus.INACTIVE]: { light: STATUS_COLOR_BASE.INACTIVE, dark: STATUS_COLOR_BASE.INACTIVE },
} as const;

/** Financial Colors - for cost, revenue, profit, margin display */
export const FINANCIAL_COLORS = {
  negative: 'text-red-600 dark:text-red-400',
  positive: 'text-green-600 dark:text-green-400',
  neutral: 'text-muted-foreground',
  activeWhite: 'text-white',
  activeBlack: 'text-black',
} as const;

/** Points Colors - for XP, RP, FP, HP, J$ display */
export const POINTS_COLORS = {
  XP: 'border-orange-800 text-orange-800 dark:text-white',
  RP: 'border-blue-800 text-blue-800 dark:text-white',
  FP: 'border-purple-800 text-purple-800 dark:text-white',
  HP: 'border-green-800 text-green-800 dark:text-white',
  J$: 'border-yellow-800 text-yellow-800 dark:text-white',
  neutral: 'text-gray-800',
  activeWhite: 'text-white',
  activeBlack: 'text-black',
} as const;

/** Task Priority Icon Colors */
export const TASK_PRIORITY_ICON_COLORS = {
  [TaskPriority.URGENT]: 'text-red-600 dark:text-red-300',
  [TaskPriority.IMPORTANT]: 'text-amber-600 dark:text-amber-300',
  [TaskPriority.NOT_NOW]: 'text-gray-200 dark:text-gray-800',
  [TaskPriority.SLOW]: 'text-purple-400 dark:text-purple-600',
} as const;

/** Task Status Icon Colors */
export const TASK_STATUS_ICON_COLORS = {
  [TaskStatus.DONE]: 'text-green-600 dark:text-green-400',
  [TaskStatus.FAILED]: 'text-red-600 dark:text-red-400',
  [TaskStatus.COLLECTED]: 'text-emerald-600 dark:text-emerald-400',
} as const;

/**
 * Semantic text classes for station/area color tokens.
 * Used for icon coloring in tree/task components.
 */
export const SEMANTIC_TEXT_CLASSES = {
  white: 'text-slate-400 dark:text-slate-300',
  gray: 'text-gray-500 dark:text-gray-400',
  red: 'text-red-500 dark:text-red-400',
  purple: 'text-purple-600 dark:text-purple-500',
  cyan: 'text-cyan-600 dark:text-cyan-400',
  indigo: 'text-indigo-600 dark:text-indigo-400',
  turquoise: 'text-teal-600 dark:text-teal-300',
  orange: 'text-orange-600 dark:text-orange-500',
  amber: 'text-amber-600 dark:text-amber-400',
  yellow: 'text-yellow-600 dark:text-yellow-400',
  brown: 'text-amber-600 dark:text-amber-500',
  pink: 'text-pink-600 dark:text-pink-400',
  green: 'text-green-600 dark:text-green-600',
  royalblue: 'text-blue-600 dark:text-blue-400',
  violet: 'text-violet-600 dark:text-violet-800',
  emerald: 'text-emerald-600 dark:text-emerald-500',
  lime: 'text-lime-600 dark:text-lime-400',
  fuchsia: 'text-fuchsia-600 dark:text-fuchsia-400',
  rose: 'text-rose-600 dark:text-rose-400',
  sky: 'text-sky-600 dark:text-sky-400',
  stone: 'text-stone-600 dark:text-stone-400',
} as const;

/**
 * Convert semantic color token into a tailwind text class.
 */
export function getSemanticIconTextClass(color: string): string {
  return SEMANTIC_TEXT_CLASSES[color as keyof typeof SEMANTIC_TEXT_CLASSES] || 'text-muted-foreground';
}

/** Task Status Badge Colors - For weekly schedule badges (solid backgrounds) */
export const TASK_STATUS_BADGE_COLORS = {
  [TaskStatus.CREATED]: 'bg-slate-400/80 text-slate-50',
  [TaskStatus.ON_HOLD]: 'bg-yellow-500/80 text-yellow-50',
  [TaskStatus.IN_PROGRESS]: 'bg-blue-500/80 text-blue-50',
  [TaskStatus.FINISHING]: 'bg-cyan-500/80 text-cyan-50',
  [TaskStatus.DONE]: 'bg-green-500/80 text-green-50',
  [TaskStatus.FAILED]: 'bg-red-500/80 text-red-50',
  [TaskStatus.COLLECTED]: 'bg-gray-500/80 text-gray-50',
  [TaskStatus.NONE]: 'bg-muted text-muted-foreground',
} as const;

/** Role Colors - for character role badges */
const toRoleKey = (role: CharacterRole) => role.toUpperCase().replace(/-/g, '');

// Founder: Deep Purple - Ultimate Authority, Structure
const SPECIAL_ROLE_FOUNDER =      'border-1 border-purple-500  bg-purple-400  text-black  hover:bg-purple-600   dark:bg-purple-800  dark:text-white dark:hover:bg-purple-600';
const SPECIAL_ROLE_PLAYER =       'border-1 border-indigo-500    bg-indigo-300    text-black  hover:bg-indigo-600     dark:bg-indigo-800    dark:text-white dark:hover:bg-cyan-600';
const SPECIAL_ROLE_APPRENTICE =   'border-1 border-orange-500  bg-orange-400  text-black  hover:bg-orange-600   dark:bg-orange-700  dark:text-white dark:hover:bg-orange-600';
const SPECIAL_ROLE_TEAM =         'border-1 border-teal-500    bg-teal-400    text-black  hover:bg-teal-600     dark:bg-teal-800    dark:text-white dark:hover:bg-teal-600';
const SPECIAL_ROLE_TOKENHOLDER =  'border-1 border-amber-500   bg-amber-400   text-black  hover:bg-amber-600    dark:bg-amber-700   dark:text-white dark:hover:bg-amber-600';
const SPECIAL_ROLE_CUSTOMER =     'border-1 border-sky-500   bg-sky-400   text-black  hover:bg-sky-600       dark:bg-sky-700    dark:text-white dark:hover:bg-sky-600';
const SPECIAL_ROLE_FAMILY =       'border-1 border-pink-500    bg-pink-300    text-black  hover:bg-pink-600     dark:bg-pink-700    dark:text-white dark:hover:bg-pink-600';
const SPECIAL_ROLE_PARTNER =      'border-1 border-rose-500    bg-rose-300    text-black  hover:bg-rose-600     dark:bg-rose-800    dark:text-white dark:hover:bg-rose-600';
const SPECIAL_ROLE_BENEFICIARY =  'border-1 border-fuchsia-500 bg-fuchsia-400 text-black  hover:bg-fuchsia-600  dark:bg-fuchsia-700 dark:text-white dark:hover:bg-fuchsia-600';
const SPECIAL_ROLE_AGENT =     'border-1 border-stone-500   bg-stone-400   text-black  hover:bg-stone-600    dark:bg-stone-700   dark:text-white dark:hover:bg-stone-600';
const REGULAR_ROLE_DEFAULT =      'border-1 border-slate-500   bg-slate-300   text-black  hover:bg-slate-600    dark:bg-slate-800   dark:text-white dark:hover:bg-slate-600';

export const ROLE_COLORS = {
  // Special Roles - High contrast, vibrant colors
  [toRoleKey(CharacterRole.FOUNDER)]: SPECIAL_ROLE_FOUNDER,
  [toRoleKey(CharacterRole.PLAYER)]: SPECIAL_ROLE_PLAYER,
  [toRoleKey(CharacterRole.APPRENTICE)]: SPECIAL_ROLE_APPRENTICE,
  [toRoleKey(CharacterRole.TEAM)]: SPECIAL_ROLE_TEAM,
  [toRoleKey(CharacterRole.TOKENHOLDER)]: SPECIAL_ROLE_TOKENHOLDER,
  [toRoleKey(CharacterRole.FAMILY)]: SPECIAL_ROLE_FAMILY,
  [toRoleKey(CharacterRole.PARTNER)]: SPECIAL_ROLE_PARTNER,
  [toRoleKey(CharacterRole.AGENT)]: SPECIAL_ROLE_AGENT,
  [toRoleKey(CharacterRole.CUSTOMER)]: SPECIAL_ROLE_CUSTOMER,
  [toRoleKey(CharacterRole.BENEFICIARY)]: SPECIAL_ROLE_BENEFICIARY,
  [toRoleKey(CharacterRole.COLLABORATOR)]: SPECIAL_ROLE_PARTNER,
  // Regular Roles - all use the same neutral styling
  [toRoleKey(CharacterRole.ADMIN)]: REGULAR_ROLE_DEFAULT,
  [toRoleKey(CharacterRole.DESIGNER)]: REGULAR_ROLE_DEFAULT,
  [toRoleKey(CharacterRole.MAKER)]: REGULAR_ROLE_DEFAULT,
  [toRoleKey(CharacterRole.SELLER)]: REGULAR_ROLE_DEFAULT,
  [toRoleKey(CharacterRole.RESEARCHER)]: REGULAR_ROLE_DEFAULT,
  [toRoleKey(CharacterRole.DEV)]: REGULAR_ROLE_DEFAULT,
  [toRoleKey(CharacterRole.ARCHITECT)]: REGULAR_ROLE_DEFAULT,
  [toRoleKey(CharacterRole.LIBRARIAN)]: REGULAR_ROLE_DEFAULT,
  [toRoleKey(CharacterRole.STUDENT)]: REGULAR_ROLE_DEFAULT,
  [toRoleKey(CharacterRole.ARTIST)]: REGULAR_ROLE_DEFAULT,
  [toRoleKey(CharacterRole.ORCHESTRATOR)]: REGULAR_ROLE_DEFAULT,
  [toRoleKey(CharacterRole.TEACHER)]: REGULAR_ROLE_DEFAULT,
  [toRoleKey(CharacterRole.CYPHER)]: REGULAR_ROLE_DEFAULT,
  [toRoleKey(CharacterRole.GAMER)]: REGULAR_ROLE_DEFAULT,
  [toRoleKey(CharacterRole.COMMUNICATOR)]: REGULAR_ROLE_DEFAULT,
  [toRoleKey(CharacterRole.PROMOTER)]: REGULAR_ROLE_DEFAULT,
  [toRoleKey(CharacterRole.STRATEGIST)]: REGULAR_ROLE_DEFAULT,
  [toRoleKey(CharacterRole.ANALYST)]: REGULAR_ROLE_DEFAULT,
} as const;

// ============================================================================
// BUSINESS COLOR COMMUNICATION SYSTEM (DRY PRINCIPLE)
// ============================================================================
// The business model (areas and stations) drives the color system.
// Other parts of the project (notes, schedule cards, badges) USE these colors.

/**
 * Area Colors - Maps business areas to their semantic colors
 * This is the SINGLE SOURCE OF TRUTH for area-based visual communication
 */
export const AREA_COLORS = {
  admin: 'purple',
  research: 'cyan',
  dev: 'turquoise',
  art: 'green',
  workshop: 'orange',
  'art-design': 'green',
  'maker-space': 'orange',
  sales: 'amber',
  personal: 'stone',
} as const;

/**
 * Station Colors - Maps specific stations to their semantic colors
 * Inherits from parent area by default, but can have custom colors
 */
export const STATION_COLORS = {
  family: 'pink',
  health: 'green',
  rewards: 'gold',
  projects: 'violet',
} as const;

/**
 * Note-Specific Colors - Colors used ONLY in the notes system
 * Not tied to business areas/stations
 */
export const NOTE_SPECIFIC_COLORS = {
  IDEAS: 'gray',        // Ideas, creativity, brainstorming
  URGENT: 'red',        // Challenges, problems, urgent items
  NEUTRAL: 'white',     // General, neutral, default
} as const;

/**
 * Color Classes - Theme-aware Tailwind classes for all colors
 * Used by notes, schedule cards, badges, and any visual element needing area/station colors
 */
export const COLOR_CLASSES = {
  // Original colors
  white: 'bg-card border-border hover:bg-muted/50',
  gray: 'bg-muted/30 border-border hover:bg-muted/50',
  red: 'bg-red-50/50 border-red-200 hover:bg-red-100/50 dark:bg-red-950/20 dark:border-red-800/50 dark:hover:bg-red-900/30',

  // Area colors
  purple: 'bg-purple-50/50 border-purple-200 hover:bg-purple-100/50 dark:bg-purple-950/20 dark:border-purple-800/50 dark:hover:bg-purple-900/30',
  cyan: 'bg-cyan-50/50 border-cyan-200 hover:bg-cyan-100/50 dark:bg-cyan-950/20 dark:border-cyan-800/50 dark:hover:bg-cyan-900/30',
  indigo: 'bg-indigo-50/50 border-indigo-200 hover:bg-indigo-100/50 dark:bg-indigo-950/20 dark:border-indigo-800/50 dark:hover:bg-indigo-900/30',
  turquoise: 'bg-teal-50/50 border-teal-200 hover:bg-teal-100/50 dark:bg-teal-950/20 dark:border-teal-800/50 dark:hover:bg-teal-900/30',
  orange: 'bg-orange-50/50 border-orange-200 hover:bg-orange-100/50 dark:bg-orange-950/20 dark:border-orange-800/50 dark:hover:bg-orange-900/30',
  yellow: 'bg-yellow-50/50 border-yellow-200 hover:bg-yellow-100/50 dark:bg-yellow-950/20 dark:border-yellow-800/50 dark:hover:bg-yellow-900/30',
  brown: 'bg-amber-50/50 border-amber-200 hover:bg-amber-100/50 dark:bg-amber-950/20 dark:border-amber-800/50 dark:hover:bg-amber-900/30',

  // Station-specific colors
  pink: 'bg-pink-50/50 border-pink-200 hover:bg-pink-100/50 dark:bg-pink-950/20 dark:border-pink-800/50 dark:hover:bg-pink-900/30',
  green: 'bg-green-50/50 border-green-200 hover:bg-green-100/50 dark:bg-green-950/20 dark:border-green-800/50 dark:hover:bg-green-900/30',
  gold: 'bg-amber-50/50 border-amber-300 hover:bg-amber-100/50 dark:bg-amber-950/20 dark:border-amber-700/50 dark:hover:bg-amber-900/30',
  royalblue: 'bg-blue-50/50 border-blue-300 hover:bg-blue-100/50 dark:bg-blue-950/20 dark:border-blue-700/50 dark:hover:bg-blue-900/30',
} as const;

/**
 * Solid Color Classes - For elements requiring solid backgrounds (e.g. progress bars, charts)
 */
export const SOLID_COLOR_CLASSES = {
  white: 'bg-slate-200',
  gray: 'bg-gray-500',
  red: 'bg-red-500',
  purple: 'bg-purple-500',
  cyan: 'bg-cyan-500',
  indigo: 'bg-indigo-500',
  turquoise: 'bg-teal-500',
  orange: 'bg-orange-500',
  yellow: 'bg-yellow-500',
  brown: 'bg-amber-600',
  pink: 'bg-pink-500',
  green: 'bg-green-500',
  gold: 'bg-amber-400',
  royalblue: 'bg-blue-600',
} as const;

/** 
 * Legacy export for backward compatibility with notes system 
 * @deprecated Use COLOR_CLASSES instead
 */
export const NOTE_COLOR_CLASSES = COLOR_CLASSES;

/**
 * Get color for a business area
 */
export function getAreaColor(area: keyof typeof AREA_COLORS): string {
  return AREA_COLORS[area];
}

/**
 * Get color for a station (with fallback to parent area)
 */
export function getStationColor(station: string, fallbackArea?: keyof typeof AREA_COLORS): string {
  // Check if station has custom color
  if (station in STATION_COLORS) {
    return STATION_COLORS[station as keyof typeof STATION_COLORS];
  }
  // Fallback to area color if provided
  if (fallbackArea) {
    return AREA_COLORS[fallbackArea];
  }
  // Default fallback
  return 'gray';
}

/**
 * Get color classes for any color name
 */
export function getColorClasses(color: string): string {
  return COLOR_CLASSES[color as keyof typeof COLOR_CLASSES] || COLOR_CLASSES.white;
}

/**
 * Get color classes for a business area
 */
export function getAreaColorClasses(area: keyof typeof AREA_COLORS): string {
  const color = AREA_COLORS[area];
  return getColorClasses(color);
}

/**
 * Get color classes for a station (with fallback to parent area)
 */
export function getStationColorClasses(station: string, fallbackArea?: keyof typeof AREA_COLORS): string {
  const color = getStationColor(station, fallbackArea);
  return getColorClasses(color);
}

/**
 * Get note color classes (backward compatibility)
 * @deprecated Use getColorClasses instead
 */
export function getNoteColorClasses(color: string): string {
  return getColorClasses(color);
}

/**
 * Get color label for display
 */
export function getColorLabel(color: string): string {
  const colorLabels: Record<string, string> = {
    white: 'White',
    gray: 'Gray',
    red: 'Red',
    purple: 'Purple',
    cyan: 'Cyan',
    indigo: 'Indigo',
    turquoise: 'Turquoise',
    orange: 'Orange',
    yellow: 'Yellow',
    brown: 'Brown',
    pink: 'Pink',
    green: 'Green',
    gold: 'Gold',
    royalblue: 'Royal Blue',
  };
  return colorLabels[color] || 'White';
}

