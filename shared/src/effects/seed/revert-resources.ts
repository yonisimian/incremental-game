import { z } from 'zod'

import type { EffectDef, ResourceRevertOutput } from '../types.js'

/**
 * Schema for the `revertResources` effect's params.
 *
 * Carried by an *active* attack: when the attack strikes, every resource the
 * victim holds goes back to what they held `seconds` ago — a rewind of their
 * stockpile. Per resource the victim ends on the *lower* of now and then, so a
 * rewind only ever takes: what they gained since is gone, what they spent since
 * stays spent. Score (total ever earned) is untouched, as with a steal.
 *
 * `seconds` is the attack's magnitude, so the attacker's `power` stat scales it
 * (`power ×1.5` on a 10s rewind reaches back 15s). Further back than the round
 * has run reads the starting amounts.
 *
 * The effect only describes the rewind; `resolveAttackStrike` owns the
 * arithmetic, against the victim's recent history that only the server keeps.
 */
const schema = z.strictObject({
  /** How far back to rewind the victim's stockpile, in game seconds. */
  seconds: z.number().positive(),
})

/** Params for the `revertResources` effect (inferred from its schema). */
type RevertResourcesParams = z.infer<typeof schema>

/** State-independent: echoes the authored look-back as a {@link ResourceRevertOutput}. */
function apply(p: RevertResourcesParams): ResourceRevertOutput {
  return { kind: 'resourceRevert', seconds: p.seconds }
}

export const revertResources: EffectDef<RevertResourcesParams> = {
  schema,
  apply,
  // A rewind resolves on a strike, and only `resolveAttackStrike` reads this
  // output — an active attack is the one host where it can ever fire.
  hosts: ['activeAttack'],
}
