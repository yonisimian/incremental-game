/**
 * Milestones: rewards a player claims by hand once a condition on their own
 * state is met (see `MilestoneDefinition`). Pure functions of one player's
 * state, so the server, client prediction and the simulator judge and apply a
 * claim the same way. A claimed milestone's reward effects are held through
 * `forEachHeldEffectSource`, so nothing here touches production.
 */
import { milestoneById } from './effects/registry.js'
import type { ModeDefinition } from './modes/types.js'
import type { MilestoneDefinition, PlayerState } from './types.js'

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
  }
}

/** Whether the player has claimed milestone `milestoneId`. */
export function isMilestoneClaimed(state: Readonly<PlayerState>, milestoneId: string): boolean {
  return state.milestones?.includes(milestoneId) ?? false
}

/** Whether a milestone's condition holds now and it isn't claimed yet. */
export function isMilestoneClaimable(
  state: Readonly<PlayerState>,
  milestone: MilestoneDefinition,
): boolean {
  if (isMilestoneClaimed(state, milestone.id)) return false
  const { current, target } = milestoneProgress(state, milestone)
  return current >= target
}

/**
 * Why a claim of `milestoneId` would be refused: `unknown` (no such
 * milestone), `claimed` (already claimed) or `unmet` (its condition doesn't
 * hold now); `null` when the claim is valid.
 */
export function milestoneBlockReason(
  state: Readonly<PlayerState>,
  milestoneId: string,
  mode: ModeDefinition,
): 'unknown' | 'claimed' | 'unmet' | null {
  const milestone = milestoneById(mode).get(milestoneId)
  if (!milestone) return 'unknown'
  if (isMilestoneClaimed(state, milestoneId)) return 'claimed'
  const { current, target } = milestoneProgress(state, milestone)
  return current >= target ? null : 'unmet'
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
 * Claim milestone `milestoneId`: its reward effects are held from now on.
 * Mutates `state`; callers validate first (`isValidMilestoneClaim`).
 */
export function applyMilestoneClaim(state: PlayerState, milestoneId: string): void {
  state.milestones = [...(state.milestones ?? []), milestoneId]
}

/** The milestones the player can claim right now, in authored order. */
export function claimableMilestones(
  state: Readonly<PlayerState>,
  mode: ModeDefinition,
): MilestoneDefinition[] {
  return (mode.milestones ?? []).filter((m) => isMilestoneClaimable(state, m))
}
