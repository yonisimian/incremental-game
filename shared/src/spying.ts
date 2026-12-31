// @game/shared — sending spies: the paid alternative to always-on espionage.
//
// A mode with a `spying` block hides the opponent's intel until a spy comes
// back with it. The upgrades (`accessEnemyData`) still decide *which* data a
// player can learn; the spy decides *when*. Paying and the trip are the
// sender's own state, so the server, the client's prediction and the simulator
// share the rules here. Only the server holds the opponent's state, so it alone
// writes the report (`Match.resolveSpies`).

import {
  ENEMY_DATA_CPS_KEY,
  ENEMY_DATA_PERKS_KEY,
  ENEMY_DATA_PURCHASES_KEY,
  enemyDataKeysFor,
} from './effects/seed/access-enemy-data.js'
import { readGameSec } from './game-clock.js'
import { hasEnemyDataAccess } from './modes/index.js'
import type { ModeDefinition } from './modes/types.js'
import type { PlayerState } from './types.js'
import { isCostAffordable } from './upgrade-costs.js'

/**
 * Why a spy cannot be sent right now. `spy-out` and `unaffordable` lift with
 * time; the rest are permanent for the current state.
 */
export type SpyBlockReason =
  | 'no-spying' // the mode's espionage is always on
  | 'no-intel' // no upgrade says what to look for, so the spy would learn nothing
  | 'spy-out' // one spy at a time
  | 'unaffordable'

/** Whether the player's upgrades let them see any opponent data at all. */
export function hasAnyIntel(state: Readonly<PlayerState>, mode: ModeDefinition): boolean {
  return [
    ...mode.resources.flatMap(enemyDataKeysFor),
    ENEMY_DATA_CPS_KEY,
    ENEMY_DATA_PURCHASES_KEY,
    ENEMY_DATA_PERKS_KEY,
  ].some((key) => hasEnemyDataAccess(state, mode, key))
}

/** Whether this player's spy is still on its trip. */
export function isSpyOut(state: Readonly<PlayerState>): boolean {
  return state.spyReturnsAtSec !== undefined && state.spyReturnsAtSec > readGameSec(state)
}

export function spyBlockReason(
  state: Readonly<PlayerState>,
  mode: ModeDefinition,
): SpyBlockReason | null {
  if (!mode.spying) return 'no-spying'
  if (!hasAnyIntel(state, mode)) return 'no-intel'
  if (isSpyOut(state)) return 'spy-out'
  if (!isCostAffordable(state.resources, mode.spying.cost)) return 'unaffordable'
  return null
}

/**
 * Send a spy: pay, and schedule the return `travelSec` from now. Mutates
 * `state`; callers check {@link spyBlockReason} first. Never touches `score`.
 */
export function applySpySend(state: PlayerState, mode: ModeDefinition): void {
  if (!mode.spying) return
  for (const [currency, amount] of Object.entries(mode.spying.cost))
    state.resources[currency] = (state.resources[currency] ?? 0) - amount
  state.spyReturnsAtSec = readGameSec(state) + mode.spying.travelSec
}
