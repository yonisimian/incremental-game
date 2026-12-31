import type { CostEntry, CostScope, EnemyCostFactor, PlayerState } from './types.js'

/**
 * Scaled price of a single {@link CostEntry} at `level` (`baseCost` is the
 * level-0 price): flat, one of the four formulas, or a hand-set `table` (see
 * {@link CostEntry} for each). The one evaluator every price goes through —
 * upgrades, generators, buy max, previews, the bot and the simulator. Shared by
 * upgrade and generator costs.
 */
export function scaledCost(entry: CostEntry, level: number): number {
  const { baseCost, scaleType, scaleFactor: f } = entry
  if (scaleType === 'table') return tablePrice(entry, level)
  if (scaleType === undefined || f === undefined) return baseCost
  switch (scaleType) {
    case 'linear':
      return baseCost + f * level
    case 'exponential':
      return baseCost * f ** level
    case 'power':
      return baseCost * (1 + level) ** f
    case 'logarithmic':
      return baseCost * (1 + f * Math.log2(1 + level))
  }
}

/**
 * A `table` entry's price at `level`: `baseCost` at 0, `table[level - 1]` up to
 * the table's end, and its last price from there on (a missing table, which
 * validation refuses, reads as flat).
 */
function tablePrice(entry: CostEntry, level: number): number {
  const table = entry.table
  if (level <= 0 || table === undefined || table.length === 0) return entry.baseCost
  return table[Math.min(level, table.length) - 1]
}

/** Whether a cost entry's price is constant across levels (no effective growth). */
export function isFlatCost(entry: CostEntry): boolean {
  const { scaleType, scaleFactor } = entry
  if (scaleType === 'table') return (entry.table ?? []).every((p) => p === entry.baseCost)
  if (scaleType === undefined || scaleFactor === undefined) return true
  if (scaleType === 'exponential') return scaleFactor === 1
  return scaleFactor === 0
}

/**
 * Why a {@link CostEntry} is malformed, or `null` when it is sound. The one rule
 * the tree schema (files) and `validateModeDefinition` (modes built in code)
 * share:
 *
 * - a formula needs a `scaleFactor` and no `table`;
 * - a `table` needs a non-empty `table` and no `scaleFactor`, and its prices
 *   must be positive and never fall (each at least the one before, the first at
 *   least `baseCost`), so a price never drops as a player buys;
 * - a flat entry carries neither.
 *
 * The prices and the factor being positive is the schema's job on the file path.
 */
export function costEntryProblem(entry: CostEntry): string | null {
  const { scaleType, scaleFactor, table } = entry
  if (scaleType === undefined) {
    if (scaleFactor !== undefined || table !== undefined)
      return 'a flat cost (no scaleType) must not set scaleFactor or table'
    return null
  }
  if (scaleType !== 'table') {
    if (scaleFactor === undefined) return `a ${scaleType} cost needs a scaleFactor`
    if (table !== undefined)
      return `a ${scaleType} cost must not set a table (only scaleType table does)`
    return null
  }
  if (scaleFactor !== undefined) return 'a table cost must not set scaleFactor'
  if (table === undefined || table.length === 0)
    return 'a table cost needs at least one price in table (levels 1, 2, …)'
  let previous = entry.baseCost
  for (const [index, price] of table.entries()) {
    if (!(Number.isFinite(price) && price > 0))
      return `table price ${index + 1} (level ${index + 1}) must be a positive number; got ${price}`
    if (price < previous)
      return `table price ${index + 1} (level ${index + 1}) is ${price}, below ${index === 0 ? `baseCost ${previous}` : `level ${index}'s ${previous}`}: a price must never fall`
    previous = price
  }
  return null
}

/**
 * The entry with its level-0 price moved to `baseCost`, keeping the growth: a
 * formula's factor is untouched, and a table's prices shift by the same amount,
 * so each level still costs the same *above* the base. Used to swap a
 * generator's forward-only anchor in for its authored base.
 */
export function rebaseCost(entry: CostEntry, baseCost: number): CostEntry {
  if (entry.scaleType !== 'table' || entry.table === undefined) return { ...entry, baseCost }
  const shift = baseCost - entry.baseCost
  return { ...entry, baseCost, table: entry.table.map((p) => p + shift) }
}

/**
 * The level-0 price that puts `entry`'s curve, its growth bent by
 * `scalingFactor`, through `price` at `level` — the forward-only anchor
 * (`anchorGeneratorCurves`). Every curve is affine in its base, so this solves
 * `price = base·slope + offset` for the base: the multiplicative curves divide,
 * the additive ones (linear, table) subtract. A flat entry has no growth to bend
 * and returns `price`.
 */
export function anchoredBaseCost(
  entry: CostEntry,
  scalingFactor: number,
  level: number,
  price: number,
): number {
  const { scaleType, scaleFactor: f } = entry
  if (scaleType === 'table')
    return price - (tablePrice(entry, level) - entry.baseCost) * scalingFactor
  if (scaleType === undefined || f === undefined) return price
  switch (scaleType) {
    case 'linear':
      return price - f * scalingFactor * level
    case 'exponential':
      return price / (1 + (f - 1) * scalingFactor) ** level
    case 'power':
      return price / (1 + level) ** (f * scalingFactor)
    case 'logarithmic':
      return price / (1 + f * scalingFactor * Math.log2(1 + level))
  }
}

// ─── Cost factors ────────────────────────────────────────────────────

/**
 * A reshaping of a cost curve: one multiplier on its price and one on its
 * growth. `1` is neutral on both, below 1 makes the entity cheaper (a friendly
 * `generatorCost` upgrade) and above 1 dearer (an `enemyCostModifier` attack).
 *
 * Shared by upgrades and generators — the two priced entities differ in how many
 * currencies they take, not in how a factor bends their curve.
 */
export interface CostFactors {
  /**
   * Multiplies the price at every level (e.g. `0.95` = 5% cheaper, `1.25` = 25%
   * dearer), on every curve.
   */
  readonly costFactor: number
  /**
   * Multiplies the growth portion of the cost curve (`scaleFactor - 1` on an
   * exponential one; see {@link applyCostFactors} for each curve).
   */
  readonly scalingFactor: number
}

/** No reshaping at all — the authored curve, unchanged. */
export const NEUTRAL_COST_FACTORS: CostFactors = { costFactor: 1, scalingFactor: 1 }

/** Whether these factors leave the curve untouched. */
export function isNeutralCostFactors(factors: CostFactors): boolean {
  return factors.costFactor === 1 && factors.scalingFactor === 1
}

/**
 * Compose two factor pairs by multiplying each knob. Multiplication is
 * commutative, so a reduction and an inflation on the same entity land on the
 * same price whichever order they're combined in.
 */
export function combineCostFactors(a: CostFactors, b: CostFactors): CostFactors {
  if (isNeutralCostFactors(b)) return a
  if (isNeutralCostFactors(a)) return b
  return {
    costFactor: a.costFactor * b.costFactor,
    scalingFactor: a.scalingFactor * b.scalingFactor,
  }
}

/**
 * Apply cost factors to a single {@link CostEntry}, returning a reshaped copy
 * (the entry itself when the factors are neutral). `costFactor` scales the price
 * at every level. `scalingFactor` scales the curve's *growth*, so `1` keeps the
 * authored curve and a flat entry stays flat:
 *
 * - `exponential`: the step `1 + (scaleFactor − 1)·sf`.
 * - `linear`: the per-level increment `× sf` (and `× cf`, being a price).
 * - `power` / `logarithmic`: the factor `× sf` (the exponent, the log weight).
 * - `table`: each price's rise above the base `× sf` (and `× cf`).
 *
 * Callers apply this to the curve **before** rounding the scaled price, so the
 * factor is folded in once and both sides of the network land on the same
 * integer.
 */
export function applyCostFactors(entry: CostEntry, factors: CostFactors): CostEntry {
  if (isNeutralCostFactors(factors)) return entry
  const { costFactor: cf, scalingFactor: sf } = factors
  const base = entry.baseCost
  const scaledBase = base * cf
  if (entry.scaleType === 'table' && entry.table !== undefined)
    return {
      ...entry,
      baseCost: scaledBase,
      table: entry.table.map((p) => (sf === 1 ? p * cf : scaledBase + (p - base) * cf * sf)),
    }
  if (entry.scaleType === undefined || entry.scaleFactor === undefined)
    return { ...entry, baseCost: scaledBase }
  const f = entry.scaleFactor
  return {
    ...entry,
    baseCost: scaledBase,
    scaleFactor:
      entry.scaleType === 'exponential'
        ? 1 + (f - 1) * sf
        : entry.scaleType === 'linear'
          ? f * cf * sf
          : f * sf,
  }
}

/**
 * Fold a stamped list of per-entity factors down to the pair in force on one
 * entity. Entries naming no `id` apply to every entity of their scope; entries
 * naming one apply only to it. Several stack multiplicatively, matching how
 * friendly `generatorCost` reductions stack. Neutral when the list is absent or
 * nothing matches, which is the overwhelmingly common case (no allocation, no
 * work). Shared by the two stamped lists a `PlayerState` carries.
 */
function foldStampedFactors(
  entries: readonly EnemyCostFactor[] | undefined,
  scope: CostScope,
  id: string,
): CostFactors {
  if (entries === undefined || entries.length === 0) return NEUTRAL_COST_FACTORS
  let costFactor = 1
  let scalingFactor = 1
  for (const entry of entries) {
    if (entry.scope !== scope) continue
    if (entry.id !== undefined && entry.id !== id) continue
    costFactor *= entry.costFactor ?? 1
    scalingFactor *= entry.scalingFactor ?? 1
  }
  return costFactor === 1 && scalingFactor === 1
    ? NEUTRAL_COST_FACTORS
    : { costFactor, scalingFactor }
}

/**
 * The cost inflation the opponent's passive attacks currently inflict on this
 * player for one entity — the victim-side read of
 * {@link PlayerState.incomingCostFactors}.
 */
export function incomingCostFactors(
  state: Readonly<PlayerState>,
  scope: CostScope,
  id: string,
): CostFactors {
  return foldStampedFactors(state.incomingCostFactors, scope, id)
}

/**
 * The discount the pacts in force currently grant this player on one entity —
 * the beneficiary-side read of {@link PlayerState.pactCostFactors}, and the
 * exact twin of {@link incomingCostFactors} over the other stamped list. The
 * two compose by multiplication (see `combineCostFactors`), so an inflated and
 * mirrored item lands on the same price whichever is folded first.
 */
export function pactCostFactors(
  state: Readonly<PlayerState>,
  scope: CostScope,
  id: string,
): CostFactors {
  return foldStampedFactors(state.pactCostFactors, scope, id)
}

/**
 * Everything stamped on the player that bends one entity's price — the enemy's
 * inflation composed with the pacts' discounts. The one read both priced
 * entities share, so neither can forget a list.
 */
export function stampedCostFactors(
  state: Readonly<PlayerState>,
  scope: CostScope,
  id: string,
): CostFactors {
  return combineCostFactors(
    incomingCostFactors(state, scope, id),
    pactCostFactors(state, scope, id),
  )
}
