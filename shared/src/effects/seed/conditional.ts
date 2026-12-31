import { z } from 'zod'

import { ConditionSchema, conditionalBranch, type ConditionalParams } from '../../conditions.js'
import { applyEffect, normalizeEffectOutputs } from '../registry.js'
import type { ModeDefinition } from '../../modes/types.js'
import type { PlayerState } from '../../types.js'
import type { EffectDef, EffectOutput } from '../types.js'

/** A branch effect: a regular effect ref, validated against its own schema at boot. */
const BranchRefSchema = z.looseObject({ type: z.string() })

/**
 * Schema for the `conditional` effect's params: a {@link ConditionSchema}
 * condition, the `then` effects held while it holds (at least one), and the
 * `otherwise` effects held while it doesn't (optional).
 *
 * Each branch effect is a regular effect with its own schema, so a hurting
 * `otherwise` ("produce less below 100 generators") carries its own `drawback`
 * flag and obeys that effect's guard, exactly as it would sitting on an
 * upgrade. `validateModeDefinition` checks every branch effect: its params,
 * that it is allowed on the `'conditional'` host and on the host the
 * conditional sits on, and that its condition names known things.
 */
const schema = z.strictObject({
  condition: ConditionSchema,
  then: z.array(BranchRefSchema).min(1),
  otherwise: z.array(BranchRefSchema).optional(),
})

/**
 * The outputs of the branch in force: what the `then` effects emit while the
 * condition holds, what the `otherwise` effects emit while it doesn't. Each
 * output passes through unchanged, so `collectModifiers` compounds a branch's
 * `baseModifier` by the owning upgrade's level as it would compound one
 * authored directly. Typed walks (`forEachHeldEffectOutput`) look inside a
 * conditional the same way, through `conditionalBranch`.
 */
function apply(
  params: ConditionalParams,
  state: Readonly<PlayerState>,
  mode: ModeDefinition,
): readonly EffectOutput[] | null {
  const branch = conditionalBranch(params, state, mode)
  if (branch.length === 0) return null
  return branch.flatMap((ref) => normalizeEffectOutputs(applyEffect(ref, state, mode)))
}

/**
 * `conditional`: hold some effects while a condition on the player's own state
 * holds, and others (or none) while it doesn't. Dynamic: which branch pays
 * moves with live state. Allowed wherever a held-effect walk reads effects; its
 * branches take only effects allowed on `'conditional'`.
 */
export const conditional: EffectDef<ConditionalParams> = {
  schema,
  apply,
  dynamic: true,
  hosts: ['mode', 'upgrade', 'perk', 'milestone'],
}
