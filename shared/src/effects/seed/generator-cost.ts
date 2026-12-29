import { z } from 'zod'

import { guardCostFactors } from '../../modifiers/value-guard.js'
import type { GeneratorCostOutput } from '../types.js'
import type { EffectDef } from '../types.js'

/**
 * Schema for the `generatorCost` effect's params.
 *
 * The "price decrease" / "price factor decrease" track: while the owning upgrade
 * is owned, the named generator's cost curve is reduced. `costFactor` scales the
 * base cost (e.g. `0.95` = 5% cheaper); `scalingFactor` scales the growth portion
 * of `costScaling` (e.g. `0.98` = 2% slower price growth) from the current copy
 * on, leaving copies already owned at their price. Both default to `1`
 * (no change) and compound with the owning upgrade's owned count.
 *
 * Each factor must be a discount (`< 1`), or a markup (`> 1`) on a ref flagged
 * `drawback` — the cost half of a trade-off upgrade.
 */
const schema = z
  .strictObject({
    generator: z.string(),
    costFactor: z.number().positive().optional(),
    scalingFactor: z.number().positive().optional(),
    /**
     * Marks this ref as the cost half of a trade-off upgrade: its value must then
     * hurt the holder instead of helping them. Strict both ways, so a sign typo
     * fails at load on either side, and the editor tints the block as a drawback.
     */
    drawback: z.boolean().optional(),
  })
  .superRefine(guardCostFactors('generatorCost', ['costFactor', 'scalingFactor']))

/** Params for the `generatorCost` effect (inferred from its schema). */
export type GeneratorCostParams = z.infer<typeof schema>

/**
 * State-independent: echoes the authored reduction as a {@link GeneratorCostOutput}.
 * The owned-count compounding and multi-upgrade stacking happen in
 * `collectGeneratorCostFactors`, which owns this output.
 */
function apply(p: GeneratorCostParams): GeneratorCostOutput {
  return {
    kind: 'generatorCost',
    generator: p.generator,
    costFactor: p.costFactor,
    scalingFactor: p.scalingFactor,
  }
}

export const generatorCost: EffectDef<GeneratorCostParams> = {
  schema,
  apply,
  hosts: ['mode', 'upgrade', 'perk'],
}
