// A leaf module (no effects import), so the effect sources in `effects/addressable.ts` can read it.

import type { GeneratorDefinition, PlayerState } from './types.js'
import type { ModeDefinition } from './modes/types.js'

/** The single currency a generator is paid in (generators are single-currency). */
export function generatorCostCurrency(def: GeneratorDefinition): string {
  return Object.keys(def.cost)[0] ?? ''
}

/** This round's sells across every generator (see {@link getGeneratorSalesTotals}). */
export interface GeneratorSalesTotals {
  /** Copies sold, all generators together. */
  readonly sold: number
  /**
   * Refunds keyed by resource. Generators may be paid in different currencies,
   * so a single sum would add unlike amounts; a resource nothing was refunded
   * in has no entry.
   */
  readonly refunded: Readonly<Record<string, number>>
}

/** Sum {@link PlayerState.generatorSales} across generators: copies sold, and refunds per currency. */
export function getGeneratorSalesTotals(
  state: Readonly<PlayerState>,
  mode: ModeDefinition,
): GeneratorSalesTotals {
  let sold = 0
  const refunded: Record<string, number> = {}
  for (const def of mode.generators) {
    const sales = state.generatorSales?.[def.id]
    if (!sales) continue
    sold += sales.sold
    const currency = generatorCostCurrency(def)
    refunded[currency] = (refunded[currency] ?? 0) + sales.refunded
  }
  return { sold, refunded }
}
