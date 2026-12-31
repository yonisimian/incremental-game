import type { CostEntry, GeneratorDefinition, PlayerState } from './types.js'
import type { ModeDefinition } from './modes/types.js'
import type { EffectOutput, GeneratorCostOutput, GeneratorRefundOutput } from './effects/index.js'
// Importing from the effects barrel ensures seed effects (incl. `generatorCost`)
// are registered whenever cost factors are collected.
import { forEachHeldEffectOutput } from './effects/index.js'
import { ALL_GENERATORS_FIELD } from './modifiers/types.js'
import type { CostFactors } from './cost.js'
import {
  applyCostFactors,
  combineCostFactors,
  isFlatCost,
  isNeutralCostFactors,
  NEUTRAL_COST_FACTORS,
  pactCostFactors,
  scaledCost,
  stampedCostFactors,
} from './cost.js'
import { generatorGate, isGranted } from './unlock-gates.js'
import { raisedLimit } from './limit-raises.js'
import { GENERATOR_SELL_REFUND_RATE } from './game-config.js'
import { recordSellTime } from './game-clock.js'
import { sellTimesRetention } from './sell-surge.js'
import { generatorCostCurrency } from './generator-sales.js'

// ─── Held, bought and produced copies ────────────────────────────────

/**
 * How many copies of `generatorId` the player holds that a meta generator
 * produced ({@link PlayerState.producedGenerators}), never above the held count.
 */
export function producedGeneratorCount(state: Readonly<PlayerState>, generatorId: string): number {
  const held = state.generators[generatorId] ?? 0
  return Math.min(held, state.producedGenerators?.[generatorId] ?? 0)
}

/**
 * How many copies of `generatorId` the player holds that they bought (or
 * stole, or started with): the held count minus the produced copies. The
 * index of the next copy on the cost curve, so produced copies never raise
 * the price; also the copies a sale can take back.
 */
export function boughtGeneratorCount(state: Readonly<PlayerState>, generatorId: string): number {
  return (state.generators[generatorId] ?? 0) - producedGeneratorCount(state, generatorId)
}

/**
 * Take `count` held copies of `generatorId` away (a sale, a steal), bought
 * copies first: a produced copy goes only once no bought one is left. Never
 * takes more than is held.
 */
export function removeGeneratorCopies(
  state: PlayerState,
  generatorId: string,
  count: number,
): void {
  const held = state.generators[generatorId] ?? 0
  const left = Math.max(0, held - count)
  state.generators[generatorId] = left
  const produced = state.producedGenerators?.[generatorId]
  if (produced !== undefined && produced > left)
    state.producedGenerators = { ...state.producedGenerators, [generatorId]: left }
}

/** The generator's single {@link CostEntry} (its cost curve). */
function generatorCostEntry(def: GeneratorDefinition): CostEntry {
  return Object.values(def.cost)[0] ?? { baseCost: 0 }
}

/** The generator's cost curve with this player's anchored base (if any) swapped in. */
function anchoredCostEntry(def: GeneratorDefinition, state: Readonly<PlayerState>): CostEntry {
  const entry = generatorCostEntry(def)
  const baseCost = state.generatorCostBases?.[def.id]
  return baseCost === undefined ? entry : { ...entry, baseCost }
}

/**
 * Which factor set a generator price resolves at:
 *  - `'buy'`: the price paid — the player's own reductions, the pacts'
 *    discounts and the opponent's inflation.
 *  - `'sell'`: the price a refund is based on — the same minus the inflation,
 *    so a refund never exceeds what a rebuy costs (see {@link getGeneratorSellRefund}).
 *  - `'own'`: the player's own reductions alone, nothing stamped.
 */
export type CostPurpose = 'buy' | 'sell' | 'own'

/**
 * Whether an effect output is a generator cost reduction. Other outputs carry a
 * different `kind` (e.g. `panelUnlock`) or none at all (a production `Modifier`),
 * so match the tag explicitly.
 */
function isCostOutput(out: EffectOutput): out is GeneratorCostOutput {
  return 'kind' in out && out.kind === 'generatorCost'
}

/**
 * Aggregate every held `generatorCost` effect (the mode's own, and owned
 * upgrades') into per-generator cost factors, then fold in what the server has
 * stamped on this player for `purpose`: the discounts the pacts in force grant
 * (`'buy'` and `'sell'`) and the inflation the opponent's attacks inflict
 * (`'buy'` only).
 *
 * Own factors stack multiplicatively and compound with the owning upgrade's
 * owned count (`factor ** owned`); the stamped factors carry no owned count (an
 * attack or pact is in force or it isn't) and multiply in afterwards, so a
 * reduction, an inflation and a discount on the same generator all commute.
 * Generators with none are absent from the map (callers fall back to
 * `NEUTRAL_COST_FACTORS`).
 */
export function collectGeneratorCostFactors(
  state: Readonly<PlayerState>,
  mode: ModeDefinition,
  purpose: CostPurpose,
): Map<string, CostFactors> {
  const factors = new Map<string, { costFactor: number; scalingFactor: number }>()
  forEachHeldEffectOutput(state, mode, 'generatorCost', (o, owned) => {
    if (!isCostOutput(o)) return
    const entry = factors.get(o.generator) ?? { costFactor: 1, scalingFactor: 1 }
    if (o.costFactor !== undefined) entry.costFactor *= o.costFactor ** owned
    if (o.scalingFactor !== undefined) entry.scalingFactor *= o.scalingFactor ** owned
    factors.set(o.generator, entry)
  })
  if (
    purpose === 'own' ||
    (state.incomingCostFactors === undefined && state.pactCostFactors === undefined)
  )
    return factors
  // A whole-scope inflation hits generators the player has no reduction for, so
  // walk the mode's list rather than only the entries collected above.
  for (const gen of mode.generators) {
    const stamped =
      purpose === 'buy'
        ? stampedCostFactors(state, 'generator', gen.id)
        : pactCostFactors(state, 'generator', gen.id)
    if (isNeutralCostFactors(stamped)) continue
    const own = factors.get(gen.id) ?? NEUTRAL_COST_FACTORS
    factors.set(gen.id, { ...combineCostFactors(own, stamped) })
  }
  return factors
}

/**
 * Apply cost factors to a generator definition, returning a cost-adjusted copy.
 * The cost entry's `base` is scaled by `costFactor`; the growth portion of its
 * scaling is scaled by `scalingFactor` (exponential: `1 + (scaleFactor-1)*sf`;
 * linear: `scaleFactor*sf`). With neutral factors the definition is unchanged.
 */
export function applyGeneratorCostFactors(
  def: GeneratorDefinition,
  factors: CostFactors = NEUTRAL_COST_FACTORS,
): GeneratorDefinition {
  if (isNeutralCostFactors(factors)) return def
  const currency = generatorCostCurrency(def)
  const scaled: CostEntry = applyCostFactors(generatorCostEntry(def), factors)
  return { ...def, cost: { [currency]: scaled } }
}

/**
 * Make own cost-scaling changes forward-only: for every generator whose own
 * `scalingFactor` differs between `before` (own factors collected before an
 * upgrade was granted) and now, re-anchor its base so the price at the current
 * owned count is unchanged and only later copies follow the new growth.
 *
 * `costFactor` needs no anchor (it scales every level alike), and stamped enemy
 * or pact factors stay out of it so they apply on top and vanish cleanly.
 */
export function anchorGeneratorCurves(
  state: PlayerState,
  mode: ModeDefinition,
  before: ReadonlyMap<string, CostFactors>,
): void {
  const after = collectGeneratorCostFactors(state, mode, 'own')
  for (const def of mode.generators) {
    const was = before.get(def.id)?.scalingFactor ?? 1
    const now = after.get(def.id)?.scalingFactor ?? 1
    // Anchored at the next copy's place on the curve: the bought copies.
    const owned = boughtGeneratorCount(state, def.id)
    if (was === now || owned === 0) continue
    const entry = anchoredCostEntry(def, state)
    if (entry.scaleType === undefined || entry.scaleFactor === undefined) continue
    const price = scaledCost(applyCostFactors(entry, { costFactor: 1, scalingFactor: was }), owned)
    const step = 1 + (entry.scaleFactor - 1) * now
    const baseCost =
      entry.scaleType === 'exponential'
        ? price / step ** owned
        : price - entry.scaleFactor * now * owned
    state.generatorCostBases = { ...state.generatorCostBases, [def.id]: baseCost }
  }
}

/**
 * Resolve a generator's cost-adjusted definition for a given player + mode.
 * Convenience over `collectGeneratorCostFactors` + `applyGeneratorCostFactors`
 * for single-generator call sites, with the player's anchored base applied.
 *
 * `purpose` decides whether the opponent's cost inflation is folded in: a price
 * being paid carries it, a refund does not. Required rather than defaulted so a
 * new refund site can't silently price at `'buy'` and reopen the money pump.
 */
export function resolveGeneratorDef(
  def: GeneratorDefinition,
  state: Readonly<PlayerState>,
  mode: ModeDefinition,
  purpose: CostPurpose,
): GeneratorDefinition {
  const factors = collectGeneratorCostFactors(state, mode, purpose).get(def.id)
  const baseCost = state.generatorCostBases?.[def.id]
  const anchored =
    baseCost === undefined
      ? def
      : { ...def, cost: { [generatorCostCurrency(def)]: anchoredCostEntry(def, state) } }
  return applyGeneratorCostFactors(anchored, factors)
}

/**
 * Compute the cost of the next copy of a generator. `owned` is the copy's
 * index on the curve: the *bought* copies ({@link boughtGeneratorCount}).
 */
export function getGeneratorCost(def: GeneratorDefinition, owned: number): number {
  return Math.floor(scaledCost(generatorCostEntry(def), owned))
}

/** Compute the total cost to buy `quantity` additional copies. */
export function getGeneratorBulkCost(
  def: GeneratorDefinition,
  owned: number,
  quantity: number,
): number {
  if (quantity <= 0) return 0
  let total = 0
  for (let i = 0; i < quantity; i += 1) {
    total += getGeneratorCost(def, owned + i)
  }
  return total
}

/**
 * Refund for selling one copy, given the *cost-adjusted* definition. Prices the
 * copy being removed (index `owned - 1`) — the same price a re-buy will charge,
 * before the opponent's inflation.
 *
 * Callers must resolve the definition with `purpose: 'sell'`: **without** the
 * opponent's cost inflation, and **with** the pacts' discounts. Including the
 * inflation would make the refund track the attack: at ×2 or more a copy would
 * refund more than it cost to buy, turning the attack into a gift. Leaving out a
 * discount would let a copy bought at the discounted price refund off the full
 * one, so a deep enough discount would sell back at a profit. Either way a
 * sell/re-buy loop would print money; with both, any `rate < 1` keeps the refund
 * below the rebuy price.
 *
 * `rate` is the share of the price refunded, the player's own
 * {@link getGeneratorRefundRate}. `refundFactor` is the one enemy effect a
 * refund *does* take: the cut an opponent's `enemyRefundModifier` attacks
 * inflict, read off the seller's state with {@link incomingRefundFactor} (`1`
 * when none). Both required, like `purpose` on {@link resolveGeneratorDef}, so
 * a new refund site can't quote one figure while the sell credits another.
 */
export function getGeneratorSellRefund(
  def: GeneratorDefinition,
  owned: number,
  rate: number,
  refundFactor: number,
): number {
  if (owned <= 0) return 0
  return Math.floor(getGeneratorCost(def, owned - 1) * rate * refundFactor)
}

/** The mode's refund rate before any upgrade (`sellRefund.rate`, or the default). */
export function baseGeneratorRefundRate(mode: ModeDefinition): number {
  return mode.sellRefund?.rate ?? GENERATOR_SELL_REFUND_RATE
}

/** Whether an effect output raises a generator refund. */
function isRefundOutput(out: EffectOutput): out is GeneratorRefundOutput {
  return 'kind' in out && out.kind === 'generatorRefund'
}

/**
 * The share of `generatorId`'s price this player's sale refunds: the mode's base
 * rate plus every held `generatorRefund` naming that generator or `'allGenerators'` (each
 * `add × owned`), capped at the mode's `sellRefund.max`. Without a
 * `sellRefund`, the max is the base rate, so nothing raises it (boot rejects a
 * `generatorRefund` in such a mode).
 */
export function getGeneratorRefundRate(
  state: Readonly<PlayerState>,
  mode: ModeDefinition,
  generatorId: string,
): number {
  const base = baseGeneratorRefundRate(mode)
  let rate = base
  forEachHeldEffectOutput(state, mode, 'generatorRefund', (o, owned) => {
    if (!isRefundOutput(o)) return
    if (o.generator === ALL_GENERATORS_FIELD || o.generator === generatorId) rate += o.add * owned
  })
  return Math.min(rate, mode.sellRefund?.max ?? base)
}

/**
 * The factor the opponent's attacks multiply this player's generator sell
 * refund by — the server-stamped {@link PlayerState.incomingRefundFactor}, or
 * `1` when no cut is in force.
 */
export function incomingRefundFactor(state: Readonly<PlayerState>): number {
  return state.incomingRefundFactor ?? 1
}

/**
 * Can the player sell a copy of this generator right now? Only a bought copy
 * sells: a produced one cost nothing, so it has nothing to refund, and selling
 * it would farm sell-surge bonuses for free.
 */
export function canSellGenerator(state: Readonly<PlayerState>, def: GeneratorDefinition): boolean {
  return boughtGeneratorCount(state, def.id) > 0
}

/**
 * Decrement the owned count, credit the refund, count the sale in
 * `state.generatorSales` and, in a mode with a sell surge, date it in
 * `meta.sellTimes`. Mirrors `applyGeneratorPurchase`: resolves cost
 * factors itself and credits `state.resources` only — never `state.score`.
 * Resolves at `'sell'` so the refund ignores enemy inflation, refunds at the
 * player's own {@link getGeneratorRefundRate}, and applies the enemy's refund
 * cut (see {@link getGeneratorSellRefund}).
 */
export function applyGeneratorSell(
  state: PlayerState,
  generatorId: string,
  mode: ModeDefinition,
): void {
  const def = mode.generators.find((g) => g.id === generatorId)
  if (!def) return
  const effectiveDef = resolveGeneratorDef(def, state, mode, 'sell')
  // A sale takes back a bought copy, priced at its place on the curve.
  const owned = boughtGeneratorCount(state, def.id)
  if (owned <= 0) return
  const refund = getGeneratorSellRefund(
    effectiveDef,
    owned,
    getGeneratorRefundRate(state, mode, def.id),
    incomingRefundFactor(state),
  )
  const currency = generatorCostCurrency(def)
  state.resources[currency] = (state.resources[currency] ?? 0) + refund
  removeGeneratorCopies(state, def.id, 1)
  recordGeneratorSale(state, def.id, refund)
  const retention = sellTimesRetention(mode)
  if (retention) recordSellTime(state, def.id, retention.keepSec, retention.keepCount)
}

/** Count one sold copy of `generatorId` and its refund in `state.generatorSales`. */
function recordGeneratorSale(state: PlayerState, generatorId: string, refund: number): void {
  const prev = state.generatorSales?.[generatorId]
  state.generatorSales = {
    ...state.generatorSales,
    [generatorId]: { sold: (prev?.sold ?? 0) + 1, refunded: (prev?.refunded ?? 0) + refund },
  }
}

/**
 * How many copies can the player afford right now, up to `room` (the copies
 * they may still hold, {@link generatorRoom}; unlimited by default).
 */
export function getMaxAffordableGeneratorCount(
  state: Readonly<PlayerState>,
  def: GeneratorDefinition,
  room = Infinity,
): number {
  const budget = state.resources[generatorCostCurrency(def)] ?? 0
  if (budget <= 0 || room <= 0) return 0

  const owned = boughtGeneratorCount(state, def.id)
  if (isFlatCost(generatorCostEntry(def))) {
    // Divide by the floored per-unit cost so the fast path matches
    // `getGeneratorCost` (cost reductions can make `base` fractional).
    const unitCost = getGeneratorCost(def, owned)
    return unitCost <= 0 ? 0 : Math.min(room, Math.floor(budget / unitCost))
  }

  let affordable = 0
  let remaining = budget
  while (affordable < room) {
    const cost = getGeneratorCost(def, owned + affordable)
    // Guard against a non-increasing curve (e.g. a degenerate `scaleFactor < 1`)
    // whose floored cost hits 0: a free copy would loop forever. Stop counting,
    // mirroring the flat fast-path's zero-cost bail-out.
    if (cost <= 0) break
    if (cost > remaining) break
    remaining -= cost
    affordable += 1
  }

  return affordable
}

/** Can the player afford the next copy of this generator? */
export function canAffordGenerator(
  state: Readonly<PlayerState>,
  def: GeneratorDefinition,
): boolean {
  const cost = getGeneratorCost(def, boughtGeneratorCount(state, def.id))
  return (state.resources[generatorCostCurrency(def)] ?? 0) >= cost
}

/**
 * Is this generator available to the player yet? A generator is gated by any
 * `generatorUnlock` effect naming it: locked until that grant is in force (an
 * owned upgrade, or the mode's starting effects, which grant for the whole round).
 * A generator nothing unlocks is always available.
 */
export function isGeneratorUnlocked(
  state: Readonly<PlayerState>,
  gen: GeneratorDefinition,
  mode: ModeDefinition,
): boolean {
  const gate = generatorGate(mode, gen.id)
  if (!gate) return true // nothing gates this generator → always available
  return isGranted(state, gate)
}

// ─── Limits ──────────────────────────────────────────────────────────

/**
 * The most copies of `def` the player may hold now: its authored `limit` plus
 * `value × owned` for every `generatorLimit` raise they hold. `Infinity` when
 * the generator has no `limit`.
 */
export function generatorLimit(
  state: Readonly<PlayerState>,
  mode: ModeDefinition,
  def: GeneratorDefinition,
): number {
  if (def.limit === undefined) return Infinity
  return raisedLimit(state, mode, 'generatorLimit', def.id, def.limit)
}

/**
 * How many more copies of `def` the player may hold: {@link generatorLimit}
 * minus what they own (bought and produced alike), never below 0. Buying, Buy max and the attacker's side
 * of a steal all stop here; losing copies is never limited.
 */
export function generatorRoom(
  state: Readonly<PlayerState>,
  mode: ModeDefinition,
  def: GeneratorDefinition,
): number {
  return Math.max(0, generatorLimit(state, mode, def) - (state.generators[def.id] ?? 0))
}

/** Deduct cost and increment owned count for a generator. */
export function applyGeneratorPurchase(
  state: PlayerState,
  generatorId: string,
  mode: ModeDefinition,
): void {
  const def = mode.generators.find((g) => g.id === generatorId)
  if (!def) return
  const effectiveDef = resolveGeneratorDef(def, state, mode, 'buy')
  const cost = getGeneratorCost(effectiveDef, boughtGeneratorCount(state, def.id))
  state.resources[generatorCostCurrency(def)] -= cost
  state.generators[def.id] = (state.generators[def.id] ?? 0) + 1
}
