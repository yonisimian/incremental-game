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
 * — see the addressable-field catalog), scale it by `factor`, and contribute it
 * to `field` at the given pipeline `stage`. (E.g. "add peak CPS to click income"
 * or "+1% rate per 1000 of a resource held".)
 *
 * `source` is a namespaced key (`resource:r0` = a stockpile, `meta:peakCps` =
 * live peak CPS, `sales:sold:g0` / `sales:refunded:r1` = this round's sales).
 * `field` is a `Modifier` target (`clickIncome`, a resource rate, or a
 * generator). `factor` defaults to `1`. `validateModeDefinition` rejects an
 * unknown `source`/`field` at boot.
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
  factor: z.number().gt(0).optional(),
})

/** Params for the `relativeModifier` effect (inferred from its schema). */
export type RelativeModifierParams = z.infer<typeof schema>

/**
 * Reads `source` from state and emits a modifier on `field`. For `additive` and
 * `increased` the value is `source × factor`; for `multiplicative` it's
 * `1 + source × factor` (so a source of 0 is a no-op rather than zeroing
 * income). Inactive (returns `null`) when the source is non-positive or
 * unrecognized — which also keeps a 0 source from neutralizing a multiplicative
 * target.
 */
function apply(
  p: RelativeModifierParams,
  state: Readonly<PlayerState>,
  mode: ModeDefinition,
): Modifier | null {
  const v = readSourceValue(p.source, state, mode)
  if (v === null || v <= 0) return null
  const factor = p.factor ?? 1
  return bonusModifier(p.stage, p.field, v * factor)
}

export const relativeModifier: EffectDef<RelativeModifierParams> = { schema, apply, dynamic: true }
