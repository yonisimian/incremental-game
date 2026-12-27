import { z } from 'zod'

import type { EffectDef, EnemyRefundOutput } from '../types.js'

/**
 * Schema for the `enemyRefundModifier` effect's params.
 *
 * An *offensive refund cut* carried by a passive attack: while it is unlocked,
 * the opponent gets back less for every generator they sell. `refundFactor`
 * multiplies the victim's sell refund — `0.5` halves it, so the usual 50% of a
 * copy's price becomes 25%.
 *
 * Strictly between 0 and 1: a factor of 1 is a no-op and above it would gift
 * the victim a better refund (the same debuff-intent reasoning as
 * `enemyCostModifier`'s `> 1`), and 0 would delete the refund outright rather
 * than cut it — `power` scaling floors at `MIN_DEBUFF_FACTOR` for the same
 * reason.
 */
const schema = z.strictObject({
  /** Multiplies the victim's generator sell refund (e.g. `0.5` = half back). */
  refundFactor: z.number().gt(0).lt(1),
})

/** Params for the `enemyRefundModifier` effect (inferred from its schema). */
export type EnemyRefundModifierParams = z.infer<typeof schema>

/**
 * State-independent: echoes the authored factor as an {@link EnemyRefundOutput}.
 * Whether it applies (the attack is an unlocked passive one held by the *other*
 * player) is decided by `collectEnemyRefundFactor`, which owns this output.
 */
function apply(p: EnemyRefundModifierParams): EnemyRefundOutput {
  return { kind: 'enemyRefund', refundFactor: p.refundFactor }
}

export const enemyRefundModifier: EffectDef<EnemyRefundModifierParams> = {
  schema,
  apply,
  // Passive only: `collectEnemyRefundFactor` reads it from the attacks in force,
  // and an active attack would need a debuff window this effect doesn't join.
  hosts: ['passiveAttack'],
}
