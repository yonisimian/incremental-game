import type { PlayerState, UpgradeDefinition } from './types.js'
import type { ModeDefinition } from './modes/types.js'
import type { CostFactors } from './cost.js'
import { applyCostFactors, combineCostFactors, scaledCost, stampedCostFactors } from './cost.js'
import { forEachHeldEffectOutput } from './effects/index.js'

/** Upgrade id → its category, built once per mode (read for every price quote). */
const categoryByIdCache = new WeakMap<ModeDefinition, ReadonlyMap<string, string | undefined>>()

function categoryOf(mode: ModeDefinition, upgradeId: string): string | undefined {
  let index = categoryByIdCache.get(mode)
  if (!index) {
    index = new Map(mode.upgrades.map((u) => [u.id, u.category]))
    categoryByIdCache.set(mode, index)
  }
  return index.get(upgradeId)
}

/**
 * The cost factors in force for one upgrade — the upgrade-side twin of
 * `collectGeneratorCostFactors`, and the seam every upgrade price goes through.
 *
 * The player's own `upgradeCost` discounts on the upgrade's category (from the
 * mode, owned upgrades and perks, compounding with the owned count), composed
 * with what the server has stamped on the player: the inflation an opponent's
 * attacks inflict and the discounts the pacts in force grant.
 */
export function upgradeCostFactors(
  state: Readonly<PlayerState>,
  mode: ModeDefinition,
  upgradeId: string,
): CostFactors {
  const stamped = stampedCostFactors(state, 'upgrade', upgradeId)
  const category = categoryOf(mode, upgradeId)
  if (category === undefined) return stamped
  let costFactor = 1
  forEachHeldEffectOutput(state, mode, 'upgradeCost', (o, owned) => {
    if ('kind' in o && o.kind === 'upgradeCost' && o.category === category)
      costFactor *= o.costFactor ** owned
  })
  if (costFactor === 1) return stamped
  return combineCostFactors({ costFactor, scalingFactor: 1 }, stamped)
}

/**
 * Cost map for the next level, paid through cost option `option` (an index into
 * `def.cost`), with each currency's per-level scaling applied. Throws on an
 * index the upgrade doesn't have: callers validate it first
 * (`purchaseBlockReason`), and pricing a bad one as free would grant the level.
 *
 * `factors` reshapes every currency's curve before the price is rounded, so a
 * factor is folded in exactly once and both sides of the network agree on the
 * resulting integer. It is required rather than defaulted on purpose: a price
 * quoted without the factors in force would disagree with the price the server
 * charges, and requiring it makes the compiler — not a rejected purchase — find
 * the call site that forgot. Pass `upgradeCostFactors(state, mode, def.id)` where a
 * player state is in hand, `NEUTRAL_COST_FACTORS` where there is no opponent
 * (the dev simulator, balance metrics).
 */
export function getUpgradeNextCost(
  def: UpgradeDefinition,
  currentLevel: number,
  factors: CostFactors,
  option: number,
): Record<string, number> {
  if (!isUpgradeCostOption(def, option))
    throw new Error(`upgrade '${def.id}' has no cost option ${option}`)
  const out: Record<string, number> = {}
  for (const [currency, entry] of Object.entries(def.cost[option])) {
    out[currency] = Math.round(scaledCost(applyCostFactors(entry, factors), currentLevel))
  }
  return out
}

/** Whether `option` names one of `def`'s cost options (a whole index in range). */
export function isUpgradeCostOption(def: UpgradeDefinition, option: number): boolean {
  return Number.isInteger(option) && option >= 0 && option < def.cost.length
}

/**
 * The cost option a quick buy pays: the first, in authored order, that the
 * player can afford at the price they are quoted, or `null` if none is
 * affordable. The one rule the client's quick buy, the bot and the dev
 * simulator share. `resources` is what there is to pay with: the player's
 * stockpile unless the caller tracks its own spending (the bot's wallet).
 */
export function pickUpgradeCost(
  state: Readonly<PlayerState>,
  mode: ModeDefinition,
  def: UpgradeDefinition,
  resources: Readonly<Record<string, number>> = state.resources,
): number | null {
  const owned = state.upgrades[def.id] ?? 0
  const factors = upgradeCostFactors(state, mode, def.id)
  for (let option = 0; option < def.cost.length; option++) {
    if (isCostAffordable(resources, getUpgradeNextCost(def, owned, factors, option))) return option
  }
  return null
}

/** True if `resources` covers every currency required by `cost`. */
export function isCostAffordable(
  resources: Readonly<Record<string, number>>,
  cost: Readonly<Record<string, number>>,
): boolean {
  return Object.entries(cost).every(([currency, amount]) => (resources[currency] ?? 0) >= amount)
}

/**
 * Sum of all currency amounts in the next level's first cost option
 * (score-equivalent total) — the figure price sorting compares.
 */
export function getUpgradeCostTotal(
  def: UpgradeDefinition,
  currentLevel: number,
  factors: CostFactors,
): number {
  return Object.values(getUpgradeNextCost(def, currentLevel, factors, 0)).reduce(
    (sum, amt) => sum + amt,
    0,
  )
}

/**
 * The currency an upgrade is paid in — used to drive the single-currency
 * highlight mechanic (bot plans, dev-sim): the first currency of the first cost
 * option, or `fallback` when that option is free. An upgrade whose cost names
 * several currencies, or that has several options, gets no smarter rule than
 * that yet (one weighted by production rate or scarcity, say).
 */
export function getCostCurrency(def: UpgradeDefinition, fallback: string): string {
  return Object.keys(def.cost[0]).at(0) ?? fallback
}
