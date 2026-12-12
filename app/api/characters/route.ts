// @ts-nocheck
import { NextResponse, NextRequest } from 'next/server';
import { v4 as uuid } from 'uuid';
import { requireAdminAuth, requireAdminOrM2MAuth } from '@/lib/api-auth';
import { iamService } from '@/lib/iam-service';
import { CharacterRole, CHARACTER_ROLE_TYPES, EntityType, FinancialStatus, LinkType, SaleStatus } from '@/types/enums';
import { characterHasSpecialRole, normalizeCharacterRole } from '@/lib/character-roles';
import { canGrantSpecialRole, getRoleGrantDenialReason } from '@/lib/game-mechanics/roles-rules';
import { getAllCharacters, getCharacterById, upsertCharacter, getFinancialsByIds, getSalesByIds } from '@/data-store/datastore';
import type { Character } from '@/types/entities';
import { getLinksFor } from '@/links/link-registry';
import { getUTCNow } from '@/lib/utils/utc-utils';
import { extractMoneyValue } from '@/lib/utils/financial-utils';
import { entityNameValidationError } from '@/lib/utils/entity-name';

export const dynamic = 'force-dynamic';

type DirectorySortBy = 'name' | 'role';
type DirectorySortOrder = 'asc' | 'desc';
type DirectoryAmountTotals = {
  purchasedAmount: number;
  beneficiaryPaidAmount: number;
};

const parsePositiveInteger = (value: string | null, fallback: number, min: number): number => {
  if (!value) return fallback;
  const parsed = parseInt(value, 10);
  if (Number.isNaN(parsed) || parsed < min) return fallback;
  return parsed;
};

const parsePageSize = (value: string | null): number => {
  const parsed = parsePositiveInteger(value, 25, 1);
  return Math.min(Math.max(parsed, 5), 200);
};

const parseDirectorySortBy = (value: string | null): DirectorySortBy => {
  return value === 'role' ? 'role' : 'name';
};

const parseDirectorySortOrder = (value: string | null): DirectorySortOrder => {
  return value === 'desc' ? 'desc' : 'asc';
};

const getRoleSortValue = (character: Character): string => {
  return [...new Set(character.roles || [])]
    .map((role) => role)
    .sort((a, b) => a.localeCompare(b))
    .join('|')
    .toLowerCase();
};

const buildDirectoryRoleCounts = (characters: Character[]): Record<string, number> => {
  const result: Record<string, number> = {};
  for (const character of characters) {
    for (const role of character.roles || []) {
      result[role] = (result[role] ?? 0) + 1;
    }
  }
  return result;
};

const buildDirectoryAmountTotals = async (characterIds: string[]): Promise<Map<string, DirectoryAmountTotals>> => {
  const totals = new Map<string, DirectoryAmountTotals>();

  for (const characterId of characterIds) {
    totals.set(characterId, { purchasedAmount: 0, beneficiaryPaidAmount: 0 });
  }

  if (characterIds.length === 0) return totals;

  const characterLinks = await Promise.all(
    characterIds.map((characterId) =>
      getLinksFor({
        type: EntityType.CHARACTER,
        id: characterId
      })
      .then((links) => ({ characterId, links }))
    )
  );

  // Charged amount: SALE_CHARACTER links identify the related character;
  // Sale.characterId still distinguishes the customer link from a partner
  // link, and Sale.totals.totalRevenue supplies the commercial amount.
  const saleIdsByCharacter = new Map<string, Set<string>>();
  for (const { characterId, links } of characterLinks) {
    for (const link of links) {
      if (
        link.linkType !== LinkType.SALE_CHARACTER ||
        link.source.type !== EntityType.SALE ||
        link.target.type !== EntityType.CHARACTER ||
        (link.relationship && link.relationship !== 'customer')
      ) continue;

      const saleId = link.source.id;
      const saleIds = saleIdsByCharacter.get(characterId) || new Set<string>();
      saleIds.add(saleId);
      saleIdsByCharacter.set(characterId, saleIds);
    }
  }

  const allSaleIds = [...new Set([...saleIdsByCharacter.values()].flatMap((ids) => [...ids]))];
  const salesById = new Map((await getSalesByIds(allSaleIds)).map((sale) => [sale.id, sale]));

  for (const [characterId, saleIds] of saleIdsByCharacter) {
    for (const saleId of saleIds) {
      const sale = salesById.get(saleId);
      if (!sale || sale.status !== SaleStatus.CHARGED && sale.status !== SaleStatus.COLLECTED) continue;

      const amount = extractMoneyValue(sale.totals?.totalRevenue);
      if (!Number.isFinite(amount) || amount <= 0) continue;
      const current = totals.get(characterId);
      if (current) current.purchasedAmount += amount;
    }
  }

  // Beneficiary paid amount: canonical FINREC_CHARACTER links identify the
  // beneficiary and FinancialRecord.cost supplies the payout value.
  const financialIdToCharacterIds = new Map<string, Set<string>>();

  for (const { characterId, links } of characterLinks) {
    for (const link of links) {
      if (![LinkType.FINREC_CHARACTER, LinkType.CHARACTER_FINREC].includes(link.linkType)) continue;
      if (String(link.relationship || '').toLowerCase() !== 'beneficiary') continue;

      const financialRecordId = link.source.type === EntityType.FINANCIAL
        ? link.source.id
        : link.target.type === EntityType.FINANCIAL
          ? link.target.id
          : null;

      if (!financialRecordId) continue;

      const linkedCharacters = financialIdToCharacterIds.get(financialRecordId) || new Set<string>();
      linkedCharacters.add(characterId);
      financialIdToCharacterIds.set(financialRecordId, linkedCharacters);
    }
  }

  const beneficiaryFinancialIds = Array.from(financialIdToCharacterIds.keys());
  const beneficiaryFinancials = await getFinancialsByIds(beneficiaryFinancialIds);

  for (const financial of beneficiaryFinancials) {
    if (!financial) continue;

    const amount = extractMoneyValue(financial.cost);
    if (!Number.isFinite(amount) || amount === 0) continue;
    if (financial.status !== FinancialStatus.DONE) continue;

    // Costs are stored as negative values in this codebase, so convert for payout totals.
    const paidAmount = Math.abs(amount);
    if (paidAmount <= 0) continue;

    const linkedCharacters = financialIdToCharacterIds.get(financial.id);
    if (!linkedCharacters) continue;

    for (const characterId of linkedCharacters) {
      const current = totals.get(characterId);
      if (!current) continue;
      current.beneficiaryPaidAmount += paidAmount;
    }
  }

  return totals;
};

const VALID_CHARACTER_ROLES = new Set<string>(Object.values(CharacterRole) as string[]);
const parseCharacterRoles = (rawRoles: unknown, label: string): CharacterRole[] => {
  if (!rawRoles) return [];
  if (!Array.isArray(rawRoles)) {
    throw new Error(`${label} roles must be an array.`);
  }

  const seen = new Set<string>();
  const parsedRoles: CharacterRole[] = [];

  for (const rawRole of rawRoles) {
    if (typeof rawRole !== 'string') {
      throw new Error(`${label} roles must contain role strings.`);
    }

    // NORMALIZE: Ensure we compare and store lowercase roles
    const role = rawRole.trim().toLowerCase();
    if (!role) continue;

    if (!VALID_CHARACTER_ROLES.has(role)) {
      throw new Error(`Invalid role "${role}" in ${label.toLowerCase()} roles.`);
    }

    if (!seen.has(role)) {
      seen.add(role);
      parsedRoles.push(role as CharacterRole);
    }
  }

  return parsedRoles;
};

/**
 * GET /api/characters
 * Returns characters from the Game Data-Store.
 * If ?filter=special, only characters with at least one SPECIAL role are returned.
 * The Accounts modal should always use ?filter=special.
 */
export async function GET(req: NextRequest) {
  if (!(await requireAdminAuth(req))) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const filter = req.nextUrl.searchParams.get('filter');
  const view = req.nextUrl.searchParams.get('view');

  if (view === 'directory') {
    const search = (req.nextUrl.searchParams.get('search') || '').trim().toLowerCase();
    const roleFilter = normalizeCharacterRole(req.nextUrl.searchParams.get('role') || '');
    const sortBy = parseDirectorySortBy(req.nextUrl.searchParams.get('sortBy'));
    const sortOrder = parseDirectorySortOrder(req.nextUrl.searchParams.get('sortOrder'));
    const page = parsePositiveInteger(req.nextUrl.searchParams.get('page'), 1, 1);
    const pageSize = parsePageSize(req.nextUrl.searchParams.get('pageSize'));

    let characters = await getAllCharacters();

    if (filter === 'special') {
      characters = characters.filter((c) => characterHasSpecialRole(c.roles));
    }

    if (search) {
      characters = characters.filter((character) => {
        const searchable = [character.name, character.description, character.contactEmail, character.contactPhone]
          .map((value) => (value || '').toLowerCase())
          .join(' ');
        return searchable.includes(search);
      });
    }

    const roleCandidates = [...characters];
    if (roleFilter) {
      characters = characters.filter((character) => character.roles.includes(roleFilter));
    }

    const sortedCharacters = [...characters].sort((a, b) => {
      let comparison = 0;

      if (sortBy === 'role') {
        comparison = getRoleSortValue(a).localeCompare(getRoleSortValue(b));
        if (comparison === 0) {
          comparison = a.name.localeCompare(b.name);
        }
      } else {
        comparison = a.name.localeCompare(b.name);
      }

      if (comparison === 0) {
        comparison = a.id.localeCompare(b.id);
      }

      return sortOrder === 'asc' ? comparison : -comparison;
    });

    const total = sortedCharacters.length;
    const totalPages = total > 0 ? Math.max(1, Math.ceil(total / pageSize)) : 0;
    const safePage = total > 0 ? Math.min(Math.max(page, 1), totalPages) : 1;
    const start = (safePage - 1) * pageSize;
    const end = start + pageSize;
    const items = sortedCharacters.slice(start, end);
    const amountTotals = await buildDirectoryAmountTotals(items.map((character) => character.id));
    const enrichedItems = items.map((character) => {
      const totals = amountTotals.get(character.id);
      return {
        ...character,
        purchasedAmount: totals?.purchasedAmount ?? 0,
        beneficiaryPaidAmount: totals?.beneficiaryPaidAmount ?? 0,
      };
    });

    return NextResponse.json({
      items: enrichedItems,
      total,
      page: safePage,
      pageSize,
      totalPages,
      sortBy,
      sortOrder,
      search,
      roleFilter: roleFilter || null,
      roleCounts: buildDirectoryRoleCounts(roleCandidates),
      view: 'directory',
    });
  }

  let characters = await getAllCharacters();

  if (filter === 'special') {
    characters = characters.filter(c => characterHasSpecialRole(c.roles));
  }

  return NextResponse.json(characters);
}

export async function POST(req: NextRequest) {
  if (!(await requireAdminOrM2MAuth(req))) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

    const token =
      req.headers.get('Authorization')?.startsWith('Bearer ')
        ? req.headers.get('Authorization')!.substring(7).trim()
        : req.cookies.get('iam_session')?.value;

  try {
    const body = (await req.json()) as Character;
    const tokenUser = token ? await iamService.verifyJWT(token) : null;

    if (!tokenUser || !tokenUser.isActive) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    // A trusted provisioning M2M request is the system actor for this
    // canonical entity route. User JWT requests retain normal IAM checks.
    const actorRoles = tokenUser
      ? parseCharacterRoles(tokenUser.roles, 'Actor')
      : [CharacterRole.FOUNDER];
    const normalizedIncomingRoles = parseCharacterRoles(body.roles, 'Incoming');
    const existingCharacter = body.id ? await getCharacterById(body.id) : null;
    const nameError = entityNameValidationError(body.name, existingCharacter?.name, !existingCharacter);
    if (nameError) return NextResponse.json({ error: nameError }, { status: 400 });
    const existingRoles = parseCharacterRoles(existingCharacter?.roles, 'Existing');

    const addedRoles = normalizedIncomingRoles.filter((role) => !existingRoles.includes(role));
    const disallowedRole = addedRoles.find((role) =>
      !canGrantSpecialRole(actorRoles, role, {
        characterRoles: existingRoles,
        characterJungleCoins: existingCharacter?.wallet?.jungleCoins,
      }),
    );
    if (disallowedRole) {
      const denialReason = getRoleGrantDenialReason(actorRoles, disallowedRole, {
        characterRoles: existingRoles,
        characterJungleCoins: existingCharacter?.wallet?.jungleCoins,
      });
      return NextResponse.json(
        { error: denialReason || 'Forbidden: Only founders can grant this role' },
        { status: 403 },
      );
    }

    const isFounder = actorRoles.includes(CharacterRole.FOUNDER);
    const isAgent = actorRoles.includes(CharacterRole.AGENT);
    const regularRoles = new Set<CharacterRole>(CHARACTER_ROLE_TYPES.REGULAR as readonly CharacterRole[]);
    const changedRoles = new Set<CharacterRole>([
      ...existingRoles.filter((role) => !normalizedIncomingRoles.includes(role)),
      ...normalizedIncomingRoles.filter((role) => !existingRoles.includes(role)),
    ]);
    const changedProtectedRole = [...changedRoles].some((role) => !regularRoles.has(role));
    const changedRegularRole = [...changedRoles].some((role) => regularRoles.has(role));

    // Professional roles represent normal character development. Agents may
    // grant or remove only these roles. Founder/Team/Apprentice/Player and
    // other special roles remain governed by their dedicated rules/workflows.
    if (!isFounder && changedProtectedRole) {
      return NextResponse.json(
        { error: 'Forbidden: Only founders or the dedicated role workflow can change protected character roles' },
        { status: 403 }
      );
    }

    if (changedRegularRole && !isFounder && !isAgent) {
      return NextResponse.json(
        { error: 'Forbidden: Only agents or founders can change regular character roles' },
        { status: 403 }
      );
    }

    const { links: _dropEmbeddedLinks, ...bodyRest } = body;
    const character = {
      ...bodyRest,
      roles: normalizedIncomingRoles,
      id: body.id || uuid(),
      createdAt: body.createdAt ? new Date(body.createdAt) : getUTCNow(),
      updatedAt: getUTCNow(),
      lastActiveAt: body.lastActiveAt ? new Date(body.lastActiveAt) : getUTCNow(),
    };
    const saved = await upsertCharacter(character);
    return NextResponse.json(saved);
  } catch (error: any) {
    if (error instanceof Error && error.message.includes('roles')) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }

    console.error('[API] Error saving character:', error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Failed to save character' },
      { status: 500 }
    );
  }
}

