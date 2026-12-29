import { z } from 'zod'

import { MODIFIER_STAGES } from '../../modifiers/types.js'
import { guardHeldModifierValue } from '../../modifiers/value-guard.js'
import type { BaseModifierOutput } from '../types.js'
import type { EffectDef } from '../types.js'

/**
 * Schema for the `baseModifier` effect's params.
 *
 * The flat per-upgrade production bonus: while the owning upgrade is held, apply
 * `value` to `field` at the given pipeline `stage`. `field` may name a resource
 * (e.g. `r0`), a generator (e.g. `g0`), or `clickIncome`. The owned-count
 * compounding happens in `collectModifiers`, which owns the
 * {@link BaseModifierOutput} kind.
 *
 * A bonus unless flagged `drawback`, and then a penalty to the holder — the cost
 * half of a trade-off upgrade ("generators produce 30% less, cost 60% less").
 * The pipeline floors every bucket and rate at `0`, so a penalty can zero a
 * production line but never drive it negative.
 */
const schema = z
  .strictObject({
    stage: z.enum(MODIFIER_STAGES),
    field: z.string(),
    value: z.number(),
    /**
     * Marks this ref as the cost half of a trade-off upgrade: its value must then
     * hurt the holder instead of helping them. Strict both ways, so a sign typo
     * fails at load on either side, and the editor tints the block as a drawback.
     */
    drawback: z.boolean().optional(),
  })
  .superRefine(guardHeldModifierValue('baseModifier'))

/** Params for the `baseModifier` effect (inferred from its schema). */
export type BaseModifierParams = z.infer<typeof schema>

/**
 * State-independent: echoes the authored bonus as a {@link BaseModifierOutput}.
 * The owned-count compounding and generator-target routing happen in
 * `collectModifiers`, which owns this output.
 */
function apply(p: BaseModifierParams): BaseModifierOutput {
  return { kind: 'baseModifier', stage: p.stage, field: p.field, value: p.value }
}

export const baseModifier: EffectDef<BaseModifierParams> = {
  schema,
  apply,
  hosts: ['mode', 'upgrade', 'perk'],
}
