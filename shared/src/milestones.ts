/**
 * Milestones: rewards a player claims by hand once a condition on their own
 * state is met (see `MilestoneDefinition`). Pure functions of one player's
 * state, so the server, client prediction and the simulator judge and apply a
 * claim the same way. A claimed milestone's reward effects are held through
 * `forEachHeldEffectSource`, so nothing here touches production.
 *
 * Races are the one part that needs both players: the server settles them
 * (`settleRaces`) and stamps the result on each state (`PlayerState.races`),
 * which everything else only reads.
 */
import { milestoneById } from './effects/registry.js'
import { countOf } from './counts.js'
import { readGameSec, recordPurchaseTime } from './game-clock.js'
import { generatorRoom } from './generators.js'
import { creditResource } from './modifiers/pipeline.js'
import { grantUpgradeLevel } from './modes/index.js'
import type { ModeDefinition } from './modes/types.js'
import { timedUpgradeIds } from './time-bonus.js'
import { isMaxed } from './upgrade-limit.js'
import type { MilestoneDefinition, MilestoneRaces, PlayerState } from './types.js'

/** Where a player stands on a milestone's condition: `current` toward `target`. */
export interface MilestoneProgress {
  readonly current: number
  readonly target: number
}

/** The sum of a record's values. */
function total(record: Readonly<Record<string, number>>): number {
  let sum = 0
  for (const value of Object.values(record)) sum += value
  return sum
}

/**
 * Read a milestone's condition on `state`: the one place a condition is
 * judged, for the claim, the card and the bot alike.
 */
export function milestoneProgress(
  state: Readonly<PlayerState>,
  milestone: MilestoneDefinition,
): MilestoneProgress {
  const { condition } = milestone
  switch (condition.type) {
    case 'earned':
      return { current: state.earned?.[condition.resource] ?? 0, target: condition.amount }
    case 'generators':
      return {
        current:
          condition.generator === undefined
            ? total(state.generators)
            : (state.generators[condition.generator] ?? 0),
        target: condition.count,
      }
    case 'upgrades':
      return {
        current:
          condition.upgrade === undefined
            ? total(state.upgrades)
            : (state.upgrades[condition.upgrade] ?? 0),
        target: condition.count,
      }
    case 'clicks':
    case 'attacks':
      return { current: countOf(state, condition.type), target: condition.count }
    case 'generatorsBought':
      return {
        current: countOf(state, 'generatorsBought', condition.generator),
        target: condition.count,
      }
    case 'upgradesBought':
      return {
        current: countOf(state, 'upgradesBought', condition.upgrade),
        target: condition.count,
      }
  }
}

/** Whether a milestone's condition holds on `state` now. */
export function isMilestoneMet(
  state: Readonly<PlayerState>,
  milestone: MilestoneDefinition,
): boolean {
  const { current, target } = milestoneProgress(state, milestone)
  return current >= target
}

/** Whether the player has claimed milestone `milestoneId`. */
export function isMilestoneClaimed(state: Readonly<PlayerState>, milestoneId: string): boolean {
  return state.milestones?.includes(milestoneId) ?? false
}

/**
 * Why a claim of a known milestone is refused:
 *
 * - `claimed`: already claimed.
 * - `expired`: a timed milestone whose deadline has passed.
 * - `lost`: a race the opponent met first.
 * - `unmet`: the condition doesn't hold now (a race not yet met).
 * - `not-reserved`: a race met but not yet settled by the server.
 */
type ClaimBlock = 'claimed' | 'expired' | 'lost' | 'unmet' | 'not-reserved'

/**
 * Why a claim of `milestone` would be refused, or `null` when it is valid. A
 * won race is claimable even if its condition no longer holds: it was met when
 * the server settled it.
 */
function claimBlock(
  state: Readonly<PlayerState>,
  milestone: MilestoneDefinition,
): ClaimBlock | null {
  if (isMilestoneClaimed(state, milestone.id)) return 'claimed'
  const type = milestone.type ?? 'regular'
  if (type === 'timed' && readGameSec(state) >= (milestone.untilSec ?? Infinity)) return 'expired'
  if (type === 'race') {
    if (state.races?.lost.includes(milestone.id)) return 'lost'
    if (state.races?.won.includes(milestone.id)) return null
    return isMilestoneMet(state, milestone) ? 'not-reserved' : 'unmet'
  }
  return isMilestoneMet(state, milestone) ? null : 'unmet'
}

/** Whether the player can claim `milestone` right now. */
export function isMilestoneClaimable(
  state: Readonly<PlayerState>,
  milestone: MilestoneDefinition,
): boolean {
  return claimBlock(state, milestone) === null
}

/**
 * Why a claim of `milestoneId` would be refused: `unknown` (no such
 * milestone), or one of the reasons a known one is refused (see
 * `ClaimBlock`); `null` when the claim is valid.
 */
export function milestoneBlockReason(
  state: Readonly<PlayerState>,
  milestoneId: string,
  mode: ModeDefinition,
): 'unknown' | ClaimBlock | null {
  const milestone = milestoneById(mode).get(milestoneId)
  if (!milestone) return 'unknown'
  return claimBlock(state, milestone)
}

/** Whether a `claim_milestone` of `milestoneId` is valid: a known milestone, claimable now. */
export function isValidMilestoneClaim(
  state: Readonly<PlayerState>,
  milestoneId: string,
  mode: ModeDefinition,
): boolean {
  return milestoneBlockReason(state, milestoneId, mode) === null
}

/**
 * Claim milestone `milestoneId`: its reward effects are held from now on, and
 * its grant is given now. Mutates `state`; callers validate first
 * (`isValidMilestoneClaim`).
 *
 * A granted resource is credited like income, so it counts as score and as
 * earned. Granted upgrade levels come before generators, as in a perk's start
 * grant, and both stop at the player's limits: a grant past a limit is capped
 * at it, since boot can't know what the player will own by then.
 */
export function applyMilestoneClaim(
  state: PlayerState,
  milestoneId: string,
  mode: ModeDefinition,
): void {
  state.milestones = [...(state.milestones ?? []), milestoneId]
  const grant = milestoneById(mode).get(milestoneId)?.reward.grant
  if (!grant) return
  const timed = timedUpgradeIds(mode)
  for (const [key, count] of Object.entries(grant.upgrades ?? {})) {
    const def = mode.upgrades.find((u) => u.id === key)
    if (!def) continue
    for (let i = 0; i < count && !isMaxed(state, mode, def); i++) {
      grantUpgradeLevel(state, key, mode)
      recordPurchaseTime(state, key, timed.has(key))
    }
  }
  for (const [key, amount] of Object.entries(grant.resources ?? {}))
    creditResource(state, key, amount, mode.scoreResource)
  for (const [key, count] of Object.entries(grant.generators ?? {})) {
    const def = mode.generators.find((g) => g.id === key)
    if (!def) continue
    state.generators[key] =
      (state.generators[key] ?? 0) + Math.min(count, generatorRoom(state, mode, def))
  }
}

/** The milestones the player can claim right now, in authored order. */
export function claimableMilestones(
  state: Readonly<PlayerState>,
  mode: ModeDefinition,
): MilestoneDefinition[] {
  return (mode.milestones ?? []).filter((m) => isMilestoneClaimable(state, m))
}

/**
 * Settle the race milestones nobody holds yet: each one whose condition holds
 * for at least one player goes to every player it holds for (both, on a tie),
 * and is lost by the rest. Returns whether anything was settled, so the caller
 * logs the new {@link MilestoneRaces} only then. Mutates `players`' `races`.
 *
 * Run by the server at each check (after an action batch, the bot's actions
 * and an income tick), and by a solo simulation with one player.
 */
export function settleRaces(players: readonly PlayerState[], mode: ModeDefinition): boolean {
  let settled = false
  for (const milestone of mode.milestones ?? []) {
    if (milestone.type !== 'race') continue
    const id = milestone.id
    const open = players.every((p) => !p.races?.won.includes(id) && !p.races?.lost.includes(id))
    if (!open) continue
    const winners = players.map((p) => isMilestoneMet(p, milestone))
    if (!winners.some(Boolean)) continue
    players.forEach((p, i) => {
      const races: MilestoneRaces = p.races ?? { won: [], lost: [] }
      p.races = winners[i]
        ? { won: [...races.won, id], lost: races.lost }
        : { won: races.won, lost: [...races.lost, id] }
    })
    settled = true
  }
  return settled
}
