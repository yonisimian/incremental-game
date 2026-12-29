import { z } from 'zod'

import { guardCostFactors } from '../../modifiers/value-guard.js'
import type { EffectDef, UpgradeCostOutput } from '../types.js'

/**
 * Schema for the `upgradeCost` effect's params: every upgrade in `category`
 * costs `costFactor` times its price (e.g. `0.75` = 25% cheaper), compounding
 * with the owning upgrade's owned count. Leaves the price growth per level
 * alone, so a discount is the same share at every level.
 *
 * `costFactor` must be a discount (`< 1`), or a markup (`> 1`) on a ref flagged
 * `drawback` — the cost half of a trade-off upgrade.
 */
const schema = z
  .strictObject({
    category: z.string(),
    costFactor: z.number().positive(),
    /**
     * Marks this ref as the cost half of a trade-off upgrade: its value must then
     * hurt the holder instead of helping them. Strict both ways, so a sign typo
     * fails at load on either side, and the editor tints the block as a drawback.
     */
    drawback: z.boolean().optional(),
  })
  .superRefine(guardCostFactors('upgradeCost', ['costFactor']))

/** Params for the `upgradeCost` effect (inferred from its schema). */
export type UpgradeCostParams = z.infer<typeof schema>

/**
 * State-independent: echoes the authored discount. The compounding and
 * stacking happen in `upgradeCostFactors`, which owns this output.
 */
function apply(p: UpgradeCostParams): UpgradeCostOutput {
  return { kind: 'upgradeCost', category: p.category, costFactor: p.costFactor }
}

export const upgradeCost: EffectDef<UpgradeCostParams> = {
  schema,
  apply,
  hosts: ['mode', 'upgrade', 'perk'],
}
