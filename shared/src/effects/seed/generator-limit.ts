import { z } from 'zod'

import type { EffectDef, GeneratorLimitOutput } from '../types.js'

/**
 * Schema for the `generatorLimit` effect's params.
 *
 * Raises a generator's cap: while the owning upgrade is held, the player may
 * hold `value × owned` more copies of `generator` than its authored `limit`.
 * `generatorLimit` in `generators.ts` owns the sum.
 *
 * One generator per ref: a node that raises several carries one ref per
 * generator. Additive only, like `attackSlots`: a multiplier on a small copy
 * count buys nothing but rounding questions. `value` is a positive integer,
 * since a raise of nothing would be a node that is bought and does nothing.
 *
 * Upgrades only. On the mode it would just be a different base, which is what
 * the generator's `limit` is for. `validateModeDefinition` also rejects an
 * unknown generator and one with no `limit` to raise.
 *
 * `generator` is a plain `z.string()` so the editor form can introspect it;
 * it's validated against the mode's generators at load.
 */
const schema = z.strictObject({
  /** Id of the generator whose cap is raised. */
  generator: z.string(),
  /** Copies added to the cap, per owned level of this upgrade. */
  value: z.number().int().positive(),
})

/** Params for the `generatorLimit` effect (inferred from its schema). */
export type GeneratorLimitParams = z.infer<typeof schema>

/**
 * State-independent: echoes the authored raise as a {@link GeneratorLimitOutput}.
 * That is what lets the raise table be built once per mode.
 */
function apply(p: GeneratorLimitParams): GeneratorLimitOutput {
  return { kind: 'generatorLimit', generator: p.generator, value: p.value }
}

export const generatorLimit: EffectDef<GeneratorLimitParams> = {
  schema,
  apply,
  hosts: ['upgrade'],
}
