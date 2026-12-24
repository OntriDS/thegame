// thegame/workflows/points-rewards-utils.ts
import type { Player, PlayerRewardsV1, PointAmountV1, Rewards } from '@/types/entities';
import { getPlayerById, getCharacterById, upsertPlayer } from '@/data-store/datastore';
import { makeLink } from '@/links/links-workflows';
import { createLink, getLinksFor } from '@/links/link-registry';
import { LinkType, EntityType, FOUNDER_PLAYER_ID, LogEventType } from '@/types/enums';
import { appendPlayerPointsLog, getMonthKeyFromTimestamp } from './entities-logging';
import { getUTCNow } from '@/lib/utils/utc-utils';
import { kvEval } from '@/lib/utils/kv';
import { buildDataKey, buildLogMonthKey, buildLogMonthsIndexKey } from '@/data-store/keys';

export interface PlayerPointsEffectClaim {
  idempotencyKey: string;
  leaseToken: string;
}

type PlayerPointsMutation = 'stage' | 'reward';

/**
 * Apply one source-keyed Player point mutation and complete its effect claim
 * in the same Redis script. A retry can therefore never repeat a balance
 * change after the claim has recorded the successful operation.
 */
async function applyPlayerPointsMutation(
  playerId: string,
  points: PointAmountV1,
  mutation: PlayerPointsMutation,
  effectClaim: PlayerPointsEffectClaim,
): Promise<void> {
  const playerKey = buildDataKey(EntityType.PLAYER, playerId);
  const claimKey = `thegame:effect:${effectClaim.idempotencyKey}`;
  const now = getUTCNow().toISOString();
  const monthKey = getMonthKeyFromTimestamp(now);
  const playerLogKey = buildLogMonthKey(EntityType.PLAYER, monthKey);
  const playerLogMonthsKey = buildLogMonthsIndexKey(EntityType.PLAYER);
  const result = await kvEval<number>(`
    local claimRaw = redis.call('GET', KEYS[2])
    if not claimRaw then return -1 end
    local claim = cjson.decode(claimRaw)
    if claim.status == 'completed' and claim.resultRef and claim.resultRef.type == 'player' and claim.resultRef.id == ARGV[1] then
      return 2
    end
    if claim.status ~= 'claimed' or claim.leaseToken ~= ARGV[2] then return -1 end

    local playerRaw = redis.call('GET', KEYS[1])
    if not playerRaw then return -2 end
    local player = cjson.decode(playerRaw)
    local rewards = player.rewards
    if not rewards or not rewards.points then return -3 end
    local balance = rewards.points
    local delta = cjson.decode(ARGV[4])
    local keys = {'hp', 'fp', 'rp', 'xp'}
    for _, key in ipairs(keys) do
      balance.pending[key] = tonumber(balance.pending[key] or 0)
      balance.vested[key] = tonumber(balance.vested[key] or 0)
      balance.current[key] = tonumber(balance.current[key] or 0)
      balance.historic[key] = tonumber(balance.historic[key] or 0)
      delta[key] = tonumber(delta[key] or 0)
      if delta[key] < 0 then return -4 end
    end

    if ARGV[3] == 'stage' then
      for _, key in ipairs(keys) do
        balance.pending[key] = balance.pending[key] + delta[key]
        balance.historic[key] = balance.historic[key] + delta[key]
      end
    else
      for _, key in ipairs(keys) do
        if balance.pending[key] < delta[key] then return -5 end
      end
      for _, key in ipairs(keys) do
        balance.pending[key] = balance.pending[key] - delta[key]
        balance.vested[key] = balance.vested[key] + delta[key]
        balance.current[key] = balance.current[key] + delta[key]
      end
    end

    player.updatedAt = ARGV[5]
    player.points = nil
    player.pendingPoints = nil
    player.totalPoints = nil
    redis.call('SET', KEYS[1], cjson.encode(player))

    -- Match upsertPlayer's POINTS_CHANGED side effect in the same atomic write.
    local changedLog = {
      id = 'points-changed-' .. ARGV[6],
      event = ARGV[7],
      entityId = ARGV[1],
      totalPoints = balance.historic,
      points = balance.current,
      description = 'Total points: XP=' .. tostring(balance.current.xp) .. ', RP=' .. tostring(balance.current.rp) .. ', FP=' .. tostring(balance.current.fp) .. ', HP=' .. tostring(balance.current.hp),
      timestamp = ARGV[5]
    }
    redis.call('LPUSH', KEYS[3], cjson.encode(changedLog))
    redis.call('SADD', KEYS[4], ARGV[8])

    claim.status = 'completed'
    claim.resultRef = {type = 'player', id = ARGV[1]}
    claim.errorCode = nil
    claim.updatedAt = ARGV[5]
    redis.call('SET', KEYS[2], cjson.encode(claim))
    return 1
  `, [playerKey, claimKey, playerLogKey, playerLogMonthsKey], [
    playerId,
    effectClaim.leaseToken,
    mutation,
    JSON.stringify(points),
    now,
    effectClaim.idempotencyKey,
    LogEventType.POINTS_CHANGED,
    monthKey,
  ]);

  if (result === -5) throw new Error('rewardPointsToPlayer: insufficient pending points for this source reward.');
  if (result === -2) throw new Error(`Player ${playerId} not found while applying task points.`);
  if (result === -3) throw new Error(`Player ${playerId} has no canonical rewards projection.`);
  if (result < 0) throw new Error('Player points effect claim was not owned by this workflow.');
}

export async function ensureTaskPointsLink(playerId: string, sourceId: string): Promise<void> {
  await createLink(makeLink(
    LinkType.TASK_PLAYER,
    { type: EntityType.TASK, id: sourceId },
    { type: EntityType.PLAYER, id: playerId },
    'points-earned',
  ));
}

const zeroPoints = (): PointAmountV1 => ({ hp: 0, fp: 0, rp: 0, xp: 0 });

function addPoints(left: PointAmountV1, right: PointAmountV1): PointAmountV1 {
  return {
    hp: Math.round(left.hp + right.hp),
    fp: Math.round(left.fp + right.fp),
    rp: Math.round(left.rp + right.rp),
    xp: Math.round(left.xp + right.xp),
  };
}

function subtractPoints(left: PointAmountV1, right: PointAmountV1): PointAmountV1 {
  return {
    hp: Math.max(0, Math.round(left.hp - right.hp)),
    fp: Math.max(0, Math.round(left.fp - right.fp)),
    rp: Math.max(0, Math.round(left.rp - right.rp)),
    xp: Math.max(0, Math.round(left.xp - right.xp)),
  };
}

function subtractPointsAllowNegative(left: PointAmountV1, right: PointAmountV1): PointAmountV1 {
  return {
    hp: Math.round(left.hp - right.hp),
    fp: Math.round(left.fp - right.fp),
    rp: Math.round(left.rp - right.rp),
    xp: Math.round(left.xp - right.xp),
  };
}

/** Read the canonical projection, with a one-way fallback for pre-rewards Players. */
export function getPlayerRewards(player: Player): PlayerRewardsV1 {
  if (player.rewards) return player.rewards;

  const current = player.points ?? zeroPoints();
  const pending = player.pendingPoints ?? zeroPoints();
  const historic = player.totalPoints ?? addPoints(current, pending);
  return {
    points: {
      pending,
      vested: historic,
      current,
      exchanged: zeroPoints(),
      historic: addPoints(historic, pending),
    },
    achievements: [],
    badges: player.badges ?? [],
  };
}

/** Persist only the canonical reward projection; legacy point fields are not written. */
function playerWithRewards(player: Player, rewards: PlayerRewardsV1): Player {
  const {
    points: _legacyPoints,
    pendingPoints: _legacyPendingPoints,
    totalPoints: _legacyTotalPoints,
    ...identity
  } = player;
  return { ...identity, rewards, updatedAt: getUTCNow() };
}

function asPointAmount(points: Rewards['points'] | undefined | null): PointAmountV1 {
  return {
    hp: Math.round(points?.hp || 0),
    fp: Math.round(points?.fp || 0),
    rp: Math.round(points?.rp || 0),
    xp: Math.round(points?.xp || 0),
  };
}

function assertNonNegativeDelta(delta: PointAmountV1, operation: string): void {
  if (Object.values(delta).some((value) => value < 0)) {
    throw new Error(`${operation}: point deltas must be non-negative.`);
  }
}

function assertCanConsumePoints(
  available: PointAmountV1,
  delta: PointAmountV1,
  bucket: string,
  operation: string,
): void {
  const insufficient = (['hp', 'fp', 'rp', 'xp'] as const).find((key) => delta[key] > available[key]);
  if (insufficient) {
    throw new Error(`${operation}: insufficient ${bucket} points for ${insufficient}.`);
  }
}

/**
 * Resolve a candidate id (playerId or characterId) to a valid playerId.
 * - If it's already a player id, return as-is.
 * - Else, if it's a character id, resolve the canonical CHARACTER_PLAYER link.
 * - Otherwise return null; callers must handle an unresolved recipient.
 */
export async function resolveToPlayerIdMaybeCharacter(candidateId?: string | null): Promise<string | null> {
  try {
    if (candidateId) {
      const asPlayer = await getPlayerById(candidateId);
      if (asPlayer) return candidateId;
      const asCharacter = await getCharacterById(candidateId);
      if (asCharacter) {
        const links = await getLinksFor({ type: EntityType.CHARACTER, id: asCharacter.id });
        const playerLink = links.find(link =>
          link.linkType === LinkType.CHARACTER_PLAYER &&
          link.relationship === 'primary' &&
          link.target.type === EntityType.PLAYER &&
          Boolean(link.target.id)
        );
        if (playerLink?.target.id) return playerLink.target.id;
        // Read-only migration fallback for legacy Characters not linked yet.
        if (asCharacter.playerId) return asCharacter.playerId;
      }
    }
  } catch (e) {
    console.warn('[resolveToPlayerIdMaybeCharacter] Resolution error:', e);
  }
  return null;
}

/**
 * Awards points to a player with idempotency and proper tracking
 * @param playerId - ID of the player to award points to
 * @param points - Points to award (XP, RP, FP, HP)
 * @param sourceId - ID of the entity that triggered the award
 * @param sourceType - Type of entity that can award points (task, sale, item)
 */
export async function awardPointsToPlayer(
  playerId: string,
  points: Rewards['points'] | undefined | null,
  sourceId: string,
  sourceType: string,
  customTimestamp?: string | Date
): Promise<void> {
  try {
    const normalizedSourceType = String(sourceType).toLowerCase();
    if (!points) return;
    if (normalizedSourceType === 'financial') {
      throw new Error('FinancialRecords cannot be a points source.');
    }

    const resolvedPlayerId = await resolveToPlayerIdMaybeCharacter(playerId);
    if (!resolvedPlayerId) return;

    // Get the player
    const player = await getPlayerById(resolvedPlayerId);
    if (!player) {
      return;
    }

    // Check if any points to award
    const hasPoints = (points.xp || 0) !== 0 || (points.rp || 0) !== 0 ||
      (points.fp || 0) !== 0 || (points.hp || 0) !== 0;

    if (!hasPoints) {
      return;
    }

    const delta = asPointAmount(points);
    const current = getPlayerRewards(player);
    const updatedPlayer = playerWithRewards(player, {
      ...current,
      points: {
        ...current.points,
        vested: addPoints(current.points.vested, delta),
        current: addPoints(current.points.current, delta),
        historic: addPoints(current.points.historic, delta),
      },
    });

    // Save updated player
    await upsertPlayer(updatedPlayer);

    // Create appropriate link based on source type - use forward links (SOURCE → PLAYER)
    let linkType: LinkType;
    let sourceEntityType: EntityType;

    switch (normalizedSourceType) {
      case 'task':
        linkType = LinkType.TASK_PLAYER;
        sourceEntityType = EntityType.TASK;
        break;
      case 'sale':
        linkType = LinkType.SALE_PLAYER;
        sourceEntityType = EntityType.SALE;
        break;
      case 'item':
        linkType = LinkType.ITEM_PLAYER;
        sourceEntityType = EntityType.ITEM;
        break;
      default:
        console.warn(`[awardPointsToPlayer] Unknown source type: ${sourceType}`);
        return;
    }

    const link = makeLink(
      linkType,
      { type: sourceEntityType, id: sourceId },
      { type: EntityType.PLAYER, id: resolvedPlayerId },
      'points-earned'
    );

    await createLink(link);
    await appendPlayerPointsLog(resolvedPlayerId, points, sourceId, normalizedSourceType, customTimestamp);
  } catch (error) {
    console.error(`[awardPointsToPlayer] ❌ Failed to award points:`, error);
    throw error;
  }
}

/**
 * Stages points for a player (Pending state)
 * Used when a task is Done or Sale is Charged, but not yet Collected
 * @returns true if pending points were actually updated (for effect-registry idempotency)
 */
export async function stagePointsForPlayer(
  playerId: string,
  points: Rewards['points'] | undefined | null,
  sourceId: string,
  sourceType: string,
  customTimestamp?: string | Date,
  effectClaim?: PlayerPointsEffectClaim,
): Promise<boolean> {
  try {
    const normalizedSourceType = String(sourceType).toLowerCase();
    if (!points) return false;

    const resolvedPlayerId = await resolveToPlayerIdMaybeCharacter(playerId);
    if (!resolvedPlayerId) return false;

    const player = await getPlayerById(resolvedPlayerId);
    if (!player) return false;

    // Check if any points to stage
    const hasPoints = (points.xp || 0) !== 0 || (points.rp || 0) !== 0 ||
      (points.fp || 0) !== 0 || (points.hp || 0) !== 0;

    if (!hasPoints) return false;

    const delta = asPointAmount(points);
    const current = getPlayerRewards(player);
    const updatedPlayer = playerWithRewards(player, {
      ...current,
      points: {
        ...current.points,
        pending: addPoints(current.points.pending, delta),
        historic: addPoints(current.points.historic, delta),
      },
    });

    if (effectClaim) {
      await applyPlayerPointsMutation(resolvedPlayerId, delta, 'stage', effectClaim);
    } else {
      await upsertPlayer(updatedPlayer);
    }

    // Record the resolved recipient as soon as Task points enter pending state.
    // The link is idempotent and remains the source evidence when the points
    // later vest on collection.
    if (normalizedSourceType === 'task' || normalizedSourceType === 'sale') {
      await createLink(makeLink(
        normalizedSourceType === 'task' ? LinkType.TASK_PLAYER : LinkType.SALE_PLAYER,
        { type: normalizedSourceType === 'task' ? EntityType.TASK : EntityType.SALE, id: sourceId },
        { type: EntityType.PLAYER, id: resolvedPlayerId },
        'points-earned'
      ));
    }
    return true;
  } catch (error) {
    console.error(`[stagePointsForPlayer] ❌ Failed to stage points:`, error);
    throw error;
  }
}

/**
 * Completely withdraws points that were previously staged but have NOT yet been rewarded.
 * Use when a task/record is deleted or unchecked before it was marked Collected.
 */
export async function withdrawStagedPointsFromPlayer(
  characterId: string,
  points: Rewards['points'] | undefined | null,
  sourceEntityId: string,
  sourceEntityType: string
): Promise<void> {
  try {
    if (!points) return;

    const resolvedPlayerId = await resolveToPlayerIdMaybeCharacter(characterId);
    if (!resolvedPlayerId) return;

    const player = await getPlayerById(resolvedPlayerId);
    if (!player) return;

    const hasPoints = (points.xp || 0) !== 0 || (points.rp || 0) !== 0 ||
      (points.fp || 0) !== 0 || (points.hp || 0) !== 0;

    if (!hasPoints) return;

    const delta = asPointAmount(points);
    const current = getPlayerRewards(player);
    const updatedPlayer = playerWithRewards(player, {
      ...current,
      points: {
        ...current.points,
        pending: subtractPoints(current.points.pending, delta),
        historic: subtractPoints(current.points.historic, delta),
      },
    });

    await upsertPlayer(updatedPlayer);

  } catch (error) {
    console.error(`[withdrawStagedPointsFromPlayer] ❌ Failed to withdraw staged points:`, error);
    throw error;
  }
}

/**
 * Un-rewards points that were previously rewarded.
 * This takes points OUT of the available balance and puts them BACK into pending/staged.
 * Use this when a record transitions from Collected -> Done/Created.
 */
export async function unrewardPointsForPlayer(
  characterId: string,
  points: Rewards['points'] | undefined | null,
  sourceEntityId: string,
  sourceEntityType: string
): Promise<void> {
  try {
    if (!points) return;

    const resolvedPlayerId = await resolveToPlayerIdMaybeCharacter(characterId);
    if (!resolvedPlayerId) return;

    const player = await getPlayerById(resolvedPlayerId);
    if (!player) return;

    const hasPoints = (points.xp || 0) !== 0 || (points.rp || 0) !== 0 ||
      (points.fp || 0) !== 0 || (points.hp || 0) !== 0;

    if (!hasPoints) return;

    const delta = asPointAmount(points);
    const current = getPlayerRewards(player);
    const updatedPlayer = playerWithRewards(player, {
      ...current,
      points: {
        ...current.points,
        pending: addPoints(current.points.pending, delta),
        vested: subtractPoints(current.points.vested, delta),
        current: subtractPoints(current.points.current, delta),
      },
    });

    await upsertPlayer(updatedPlayer);


  } catch (error) {
    console.error(`[unrewardPointsForPlayer] ❌ Failed to un-reward points:`, error);
    throw error;
  }
}

/**
 * Rewards previously staged points to a player (moves points from pending/staged to available balance).
 * NOTE: This is an internal state update for the user. It does not create logs/transactions on its own.
 * Use higher-level orchestrators for full transaction logic.
 *
 * @param characterId The player character ID
 * @param points The points to reward (must be exactly what was previously staged/pending)
 * @param sourceEntityId ID of the entity that triggered the reward
 * @param sourceEntityType Type of the entity
 */
export async function rewardPointsToPlayer(
  characterId: string,
  points: Rewards['points'] | undefined | null,
  sourceEntityId: string,
  sourceEntityType: string,
  customTimestamp?: string | Date,
  effectClaim?: PlayerPointsEffectClaim,
): Promise<void> {
  try {
    const normalizedSourceType = String(sourceEntityType).toLowerCase();
    if (!points) return;
    if (normalizedSourceType === 'financial') {
      throw new Error('FinancialRecords cannot be a points source.');
    }

    const resolvedPlayerId = await resolveToPlayerIdMaybeCharacter(characterId);
    if (!resolvedPlayerId) {
      if (effectClaim) throw new Error('rewardPointsToPlayer: Player recipient could not be resolved.');
      return;
    }

    const player = await getPlayerById(resolvedPlayerId);
    if (!player) {
      if (effectClaim) throw new Error(`rewardPointsToPlayer: Player ${resolvedPlayerId} was not found.`);
      return;
    }

    const hasPoints = (points.xp || 0) !== 0 || (points.rp || 0) !== 0 ||
      (points.fp || 0) !== 0 || (points.hp || 0) !== 0;

    if (!hasPoints) return;

    const delta = asPointAmount(points);
    const current = getPlayerRewards(player);
    assertNonNegativeDelta(delta, 'rewardPointsToPlayer');
    if (!effectClaim) {
      assertCanConsumePoints(current.points.pending, delta, 'pending', 'rewardPointsToPlayer');
    }
    const updatedPlayer = playerWithRewards(player, {
      ...current,
      points: {
        ...current.points,
        pending: subtractPoints(current.points.pending, delta),
        vested: addPoints(current.points.vested, delta),
        current: addPoints(current.points.current, delta),
      },
    });

    if (effectClaim) {
      await applyPlayerPointsMutation(resolvedPlayerId, delta, 'reward', effectClaim);
    } else {
      await upsertPlayer(updatedPlayer);
    }

    // Create Link and Log (Permanent Record)
    // We duplicate the awardPointsToPlayer logic here for full record keeping
    let linkType: LinkType;
    let resolvedSourceEntityType: EntityType;

    switch (normalizedSourceType) {
      case 'task': linkType = LinkType.TASK_PLAYER; resolvedSourceEntityType = EntityType.TASK; break;
      case 'sale': linkType = LinkType.SALE_PLAYER; resolvedSourceEntityType = EntityType.SALE; break;
      case 'item': linkType = LinkType.ITEM_PLAYER; resolvedSourceEntityType = EntityType.ITEM; break;
      default: linkType = LinkType.TASK_PLAYER; resolvedSourceEntityType = EntityType.TASK; break;
    }

    const link = makeLink(
      linkType,
      { type: resolvedSourceEntityType, id: sourceEntityId },
      { type: EntityType.PLAYER, id: resolvedPlayerId },
      'points-earned'
    );

    await createLink(link);
    await appendPlayerPointsLog(
      resolvedPlayerId,
      points,
      sourceEntityId,
      normalizedSourceType,
      customTimestamp,
      effectClaim
        ? `${normalizedSourceType}:${sourceEntityId}:points-rewarded:${effectClaim.leaseToken}`
        : undefined,
    );


  } catch (error) {
    console.error(`[rewardPointsToPlayer] ❌ Failed to reward points:`, error);
    throw error;
  }
}

/**
 * Removes points from a player (rollback function)
 * @param playerId - ID of the player to remove points from
 * @param points - Points to remove (XP, RP, FP, HP)
 */
export async function removePointsFromPlayer(
  playerId: string,
  points: Rewards['points'] | undefined | null
): Promise<void> {
  try {
    if (!points) return;

    // Get the player
    const player = await getPlayerById(playerId);
    if (!player) return;

    // Check if any points to remove
    const hasPoints = (points.xp || 0) > 0 || (points.rp || 0) > 0 ||
      (points.fp || 0) > 0 || (points.hp || 0) > 0;

    if (!hasPoints) return;

    const delta = asPointAmount(points);
    const current = getPlayerRewards(player);
    const updatedPlayer = playerWithRewards(player, {
      ...current,
      points: {
        ...current.points,
        current: subtractPoints(current.points.current, delta),
      },
    });

    // Save updated player
    await upsertPlayer(updatedPlayer);

  } catch (error) {
    console.error(`[removePointsFromPlayer] ❌ Failed to remove points:`, error);
    throw error;
  }
}

/**
 * Gets the bootstrap Player ID. Character IDs must never be returned here.
 */
export function getMainPlayerId(): string {
  return FOUNDER_PLAYER_ID;
}

/** Apply an explicit negative task penalty immediately to the Player wallet. */
export async function applyPenaltyToPlayer(
  playerId: string,
  points: Rewards['points'] | undefined | null,
  sourceId: string,
  sourceType: string,
  customTimestamp?: string | Date,
): Promise<boolean> {
  if (!points) return false;
  const delta = asPointAmount(points);
  const hasNegativePoints = Object.values(delta).some(value => value < 0);
  if (!hasNegativePoints) return false;

  const resolvedPlayerId = await resolveToPlayerIdMaybeCharacter(playerId);
  if (!resolvedPlayerId) return false;
  const player = await getPlayerById(resolvedPlayerId);
  if (!player) return false;

  const current = getPlayerRewards(player);
  await upsertPlayer(playerWithRewards(player, {
    ...current,
    points: {
      ...current.points,
      current: addPoints(current.points.current, delta),
      historic: addPoints(current.points.historic, delta),
    },
  }));

  if (sourceType === 'task') {
    await createLink(makeLink(
      LinkType.TASK_PLAYER,
      { type: EntityType.TASK, id: sourceId },
      { type: EntityType.PLAYER, id: resolvedPlayerId },
      'points-earned'
    ));
  }
  await appendPlayerPointsLog(resolvedPlayerId, points, sourceId, sourceType, customTimestamp);
  return true;
}

/** Reverse an explicit negative task penalty from the Player wallet. */
export async function reversePenaltyFromPlayer(
  playerId: string,
  points: Rewards['points'] | undefined | null,
): Promise<void> {
  if (!points) return;
  const delta = asPointAmount(points);
  const resolvedPlayerId = await resolveToPlayerIdMaybeCharacter(playerId);
  if (!resolvedPlayerId) return;
  const player = await getPlayerById(resolvedPlayerId);
  if (!player) return;

  const current = getPlayerRewards(player);
  const inverse = { xp: -delta.xp, rp: -delta.rp, fp: -delta.fp, hp: -delta.hp };
  await upsertPlayer(playerWithRewards(player, {
    ...current,
    points: {
      ...current.points,
      current: addPoints(current.points.current, inverse),
      historic: addPoints(current.points.historic, inverse),
    },
  }));
}

/** Reverse a task reward exactly according to its lifecycle state. */
export async function revokePointsFromPlayer(
  playerId: string,
  points: Rewards['points'] | undefined | null,
  wasCollected: boolean,
): Promise<void> {
  if (!points) return;
  const resolvedPlayerId = await resolveToPlayerIdMaybeCharacter(playerId);
  if (!resolvedPlayerId) return;
  const player = await getPlayerById(resolvedPlayerId);
  if (!player) return;

  const delta = asPointAmount(points);
  const current = getPlayerRewards(player);
  const nextPoints = wasCollected
    ? {
        ...current.points,
        vested: subtractPoints(current.points.vested, delta),
        current: subtractPointsAllowNegative(current.points.current, delta),
        historic: subtractPoints(current.points.historic, delta),
      }
    : {
        ...current.points,
        pending: subtractPoints(current.points.pending, delta),
        historic: subtractPoints(current.points.historic, delta),
      };

  await upsertPlayer(playerWithRewards(player, { ...current, points: nextPoints }));
}

/** Consume currently available points during an explicit points → J$ exchange. */
export async function exchangePointsForPlayer(
  playerId: string,
  points: Rewards['points'] | undefined | null,
): Promise<void> {
  if (!points) return;
  const resolvedPlayerId = await resolveToPlayerIdMaybeCharacter(playerId);
  if (!resolvedPlayerId) return;
  const player = await getPlayerById(resolvedPlayerId);
  if (!player) return;

  const delta = asPointAmount(points);
  const current = getPlayerRewards(player);
  assertNonNegativeDelta(delta, 'exchangePointsForPlayer');
  assertCanConsumePoints(current.points.current, delta, 'current', 'exchangePointsForPlayer');
  const updatedPlayer = playerWithRewards(player, {
    ...current,
    points: {
      ...current.points,
      current: subtractPoints(current.points.current, delta),
      exchanged: addPoints(current.points.exchanged, delta),
    },
  });
  await upsertPlayer(updatedPlayer);
}


