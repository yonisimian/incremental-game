import type { PlayerState, UpgradeDefinition } from './types.js'
import type { CostFactors } from './cost.js'
import { applyCostFactors, scaledCost, stampedCostFactors } from './cost.js'

/**
 * The cost factors in force for one upgrade — the upgrade-side twin of
 * `collectGeneratorCostFactors`, and the seam every upgrade price goes through.
 *
 * Today that is what the server has stamped on the player: the inflation an
 * opponent's attacks inflict composed with the discounts the pacts in force
 * grant (upgrades have no friendly cost-reduction effect of their own yet; a
 * `generatorCost`-style one would compose here too).
 */
export function upgradeCostFactors(state: Readonly<PlayerState>, upgradeId: string): CostFactors {
  return stampedCostFactors(state, 'upgrade', upgradeId)
}

/**
 * Cost map for the next level, with each currency's per-level scaling applied.
 *
 * `factors` reshapes every currency's curve before the price is rounded, so a
 * factor is folded in exactly once and both sides of the network agree on the
 * resulting integer. It is required rather than defaulted on purpose: a price
 * quoted without the factors in force would disagree with the price the server
 * charges, and requiring it makes the compiler — not a rejected purchase — find
 * the call site that forgot. Pass `upgradeCostFactors(state, def.id)` where a
 * player state is in hand, `NEUTRAL_COST_FACTORS` where there is no opponent
 * (the dev simulator, balance metrics).
 */
export function getUpgradeNextCost(
  def: UpgradeDefinition,
  currentLevel: number,
  factors: CostFactors,
): Record<string, number> {
  const out: Record<string, number> = {}
  for (const [currency, entry] of Object.entries(def.cost)) {
    out[currency] = Math.round(scaledCost(applyCostFactors(entry, factors), currentLevel))
  }
  return out
}

/** True if `resources` covers every currency required by `cost`. */
export function isCostAffordable(
  resources: Readonly<Record<string, number>>,
  cost: Readonly<Record<string, number>>,
): boolean {
  return Object.entries(cost).every(([currency, amount]) => (resources[currency] ?? 0) >= amount)
}

/** Sum of all currency amounts in the next-level cost (score-equivalent total). */
export function getUpgradeCostTotal(
  def: UpgradeDefinition,
  currentLevel: number,
  factors: CostFactors,
): number {
  return Object.values(getUpgradeNextCost(def, currentLevel, factors)).reduce(
    (sum, amt) => sum + amt,
    0,
  )
}

/**
 * The currency an upgrade is paid in — used to drive the single-currency
 * highlight mechanic (bot plans, dev-sim). Upgrade costs are single-currency
 * today, so this returns that currency; `fallback` is used only when the cost
 * map is empty. When multi-currency costs are introduced, this needs a
 * deliberate selection rule (e.g. weighted by production rate or scarcity)
 * rather than picking an arbitrary key.
 */
export function getCostCurrency(def: UpgradeDefinition, fallback: string): string {
  return Object.keys(def.cost)[0] ?? fallback
}
