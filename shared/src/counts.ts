/**
 * Counts of things a player did this round (`PlayerState.counts`): clicks,
 * attacks launched, and generator copies and upgrade levels bought. They never
 * drop, so a counted milestone condition ("attack 20 times") stays met.
 *
 * Each counter is kept by the shared function that applies its action
 * (`applyPurchase`, `applyGeneratorPurchase`, `applyAttackActivation`), so the
 * server, client prediction and the simulator count alike. Clicks have no such
 * function: every place that credits a real click calls {@link countClicks}.
 */
import type { PlayerState } from './types.js'

/** What a counter counts. A per-item kind is kept per id and summed for "any". */
export type CountKind = 'clicks' | 'attacks' | 'generatorsBought' | 'upgradesBought'

/** The `counts` key of a counter: the kind, then `:<id>` for a per-item one. */
function countKey(kind: CountKind, id?: string): string {
  return id === undefined ? kind : `${kind}:${id}`
}

function bump(state: PlayerState, key: string, by: number): void {
  state.counts ??= {}
  state.counts[key] = (state.counts[key] ?? 0) + by
}

/** Count `n` clicks, at each place a real click is credited (never a gifted one). */
export function countClicks(state: PlayerState, n = 1): void {
  bump(state, countKey('clicks'), n)
}

/** Count one attack launched. */
export function countAttack(state: PlayerState): void {
  bump(state, countKey('attacks'), 1)
}

/** Count one copy of generator `id` bought. */
export function countGeneratorBought(state: PlayerState, id: string): void {
  bump(state, countKey('generatorsBought', id), 1)
}

/** Count one level of upgrade `id` bought. */
export function countUpgradeBought(state: PlayerState, id: string): void {
  bump(state, countKey('upgradesBought', id), 1)
}

/**
 * A counter's value: of item `id` for a per-item kind, or summed over every
 * item when `id` is absent.
 */
export function countOf(state: Readonly<PlayerState>, kind: CountKind, id?: string): number {
  const counts = state.counts
  if (!counts) return 0
  if (id !== undefined || kind === 'clicks' || kind === 'attacks')
    return counts[countKey(kind, id)] ?? 0
  const prefix = `${kind}:`
  let sum = 0
  for (const [key, value] of Object.entries(counts)) if (key.startsWith(prefix)) sum += value
  return sum
}
