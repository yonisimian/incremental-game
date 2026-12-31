import { z } from 'zod'

import { bonusModifier } from '../../modifiers/pipeline.js'
import { MODIFIER_STAGES, type Modifier } from '../../modifiers/types.js'
import type { ModeDefinition } from '../../modes/types.js'
import type { PlayerState } from '../../types.js'
import type { EffectDef } from '../types.js'
import { readSourceValue } from '../addressable.js'

/**
 * Schema for the `relativeModifier` effect's params.
 *
 * A state-relative production bonus: read a scalar from `source` (a state field
 * — see the addressable-field catalog), count the whole `step`s in it, and
 * contribute `steps × factor` to `field` at the given pipeline `stage`. (E.g.
 * "add peak CPS to click income", "+1% rate per 1000 of a resource held", or
 * with `step: 10` "+10% for every 10 generators owned".)
 *
 * `source` is a namespaced key (`resource:r0` = a stockpile, `meta:peakCps` =
 * live peak CPS, `generator:g0` / `generators` = copies owned, `upgrade:u3` = an
 * upgrade's level, `sales:sold:g0` / `sales:refunded:r1` = this round's sales).
 * `field` is a `Modifier` target (`clickIncome`, a resource rate, or a
 * generator). `validateModeDefinition` rejects an unknown `source`/`field` at
 * boot.
 *
 * `step` is how much of the source makes one step, and `factor` is what each
 * step is worth. Both are required in the editor, which seeds them at `1`; a
 * ref that leaves one out parses as `1`. The source is always rounded down
 * to whole steps, so the bonus jumps once per full step and holds in between —
 * which, at the default `step: 1`, also drops a fractional source's fraction
 * (a peak CPS of 3.7 counts as 3).
 *
 * Because it returns a raw {@link Modifier} (not a `baseModifier` output), the
 * value is applied verbatim — it does *not* compound with the owning upgrade's
 * owned count.
 *
 * Unlike `baseModifier`/`enemyProductionModifier`, the `factor` guard is
 * deliberately *stage-independent* (`> 0`, not stage-aware): `apply` normalizes
 * per stage (`additive`/`increased → v·factor`, `multiplicative → 1 +
 * v·factor`), so a positive factor is always a meaningful bonus regardless of
 * stage.
 */
const schema = z.strictObject({
  source: z.string(),
  field: z.string(),
  stage: z.enum(MODIFIER_STAGES),
  factor: z.number().gt(0).default(1),
  step: z.number().gt(0).default(1),
})

/** Params for the `relativeModifier` effect (inferred from its schema). */
export type RelativeModifierParams = z.infer<typeof schema>

/**
 * Reads `source` from state, counts its whole steps (`floor(source / step)`),
 * and emits a modifier on `field`. For `additive` and `increased` the value is
 * `steps × factor`; for `multiplicative` it's `1 + steps × factor` (so no steps
 * is a no-op rather than zeroing income). Inactive (returns `null`) when the
 * source is unrecognized or holds no whole step — which also keeps a 0 source
 * from neutralizing a multiplicative target.
 */
function apply(
  p: RelativeModifierParams,
  state: Readonly<PlayerState>,
  mode: ModeDefinition,
): Modifier | null {
  const v = readSourceValue(p.source, state, mode)
  if (v === null) return null
  const steps = Math.floor(v / p.step)
  if (steps <= 0) return null
  return bonusModifier(p.stage, p.field, steps * p.factor)
}

export const relativeModifier: EffectDef<RelativeModifierParams> = {
  schema,
  apply,
  dynamic: true,
  // On a conditional's branch too: `collectModifiers` reads it there.
  hosts: ['mode', 'upgrade', 'conditional'],
}
