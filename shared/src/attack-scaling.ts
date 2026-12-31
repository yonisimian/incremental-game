/**
 * Attack scaling: how hard a player chooses to throw a strike.
 *
 * An active attack with a `scaling` block takes a *scale* at activation, from 1
 * (as authored) up to `scaling.max`. Each stat the block names grows with it:
 * the prices (cost, prepare time, cooldown) and what they buy (power, window).
 * The choice is stamped on the pending strike, then on the debuff window it
 * opens, so the strike and its window are worth what was paid for.
 */

import type { ActiveDebuff, AttackDefinition, AttackScalingStat, PendingAttack } from './types.js'

/** The stats a scale makes dearer: at least one must grow, or the top scale is free. */
export const ATTACK_SCALING_PRICES: readonly AttackScalingStat[] = [
  'prepareCost',
  'prepareTime',
  'cooldown',
]

/** The stats a scale makes better: at least one must grow, or scaling is pointless. */
export const ATTACK_SCALING_GAINS: readonly AttackScalingStat[] = ['power', 'duration']

/** The step a scale is picked in, which `scaling.max` must land on. */
export const ATTACK_SCALE_STEP = 0.1

/** The most an attack may be scaled to. */
export const MAX_ATTACK_SCALE = 10

/**
 * The scale `requested` means for `def`: held inside `[1, scaling.max]`, and 1
 * for an attack that doesn't scale or a request that isn't a number — client
 * actions arrive unparsed. The server, the client's prediction and the
 * simulator all read a request through this.
 */
export function attackScale(def: AttackDefinition, requested: unknown): number {
  if (!def.scaling || typeof requested !== 'number' || Number.isNaN(requested)) return 1
  return Math.min(def.scaling.max, Math.max(1, requested))
}

/**
 * The factor `stat` is multiplied by at `scale`: `1 + rate × (scale − 1)`, so
 * a rate of 1 doubles it at scale 2 and a rate of 2 triples it.
 */
export function attackScaleFactor(
  def: AttackDefinition,
  stat: AttackScalingStat,
  scale: number,
): number {
  return 1 + (def.scaling?.[stat] ?? 0) * (scale - 1)
}

/** The scale a pending strike or an open window was thrown at (1 when unscaled). */
export function stampedScale(entry: PendingAttack | ActiveDebuff | undefined): number {
  return entry?.scale ?? 1
}

/** The part of a {@link PendingAttack} or window that records `scale`: nothing at 1. */
export function scaleStamp(scale: number): { scale?: number } {
  return scale === 1 ? {} : { scale }
}
