import { z } from 'zod'

import type { EffectDef, GeneratorRefundOutput } from '../types.js'

/**
 * Schema for the `generatorRefund` effect's params.
 *
 * Raises the share of a generator's price a sale refunds: `add` percentage
 * points per level owned (`0.1` = +10%, so the usual 50% becomes 60%), for the
 * named `generator`, or every generator when it is `'allGenerators'`. Stacks by adding
 * across upgrades and perks, and the total is capped at the mode's
 * `sellRefund.max` (see `getGeneratorRefundRate`): a refund at or above the
 * price would let a sell and rebuy make money.
 */
const schema = z.strictObject({
  /** The generator whose refund rises, or `'allGenerators'` for every generator. */
  generator: z.string(),
  /** Percentage points added to the refund rate per level (`0.1` = +10%). */
  add: z.number().gt(0).lt(1),
})

/** Params for the `generatorRefund` effect (inferred from its schema). */
export type GeneratorRefundParams = z.infer<typeof schema>

/**
 * State-independent: echoes the authored raise as a {@link GeneratorRefundOutput}.
 * The owned-count compounding, stacking and cap happen in
 * `getGeneratorRefundRate`, which owns this output.
 */
function apply(p: GeneratorRefundParams): GeneratorRefundOutput {
  return { kind: 'generatorRefund', generator: p.generator, add: p.add }
}

export const generatorRefund: EffectDef<GeneratorRefundParams> = {
  schema,
  apply,
  hosts: ['upgrade', 'perk', 'milestone', 'conditional'],
}
