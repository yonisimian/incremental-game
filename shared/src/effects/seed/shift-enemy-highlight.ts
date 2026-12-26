import { z } from 'zod'

import type { EffectDef, HighlightShiftOutput } from '../types.js'

/**
 * Schema for the `shiftEnemyHighlight` effect's params — it has none.
 *
 * Carried by an *active* attack: when the attack strikes, the victim's
 * highlight moves to the next resource in the mode's order (wrapping), and a
 * victim highlighting nothing gets the first resource highlighted — which
 * starts draining a charging highlight battery. One rule, no randomness, so a
 * replay reproduces it from the victim's own state.
 *
 * A one-shot change, not a lock: the victim can switch straight back. That is
 * what makes it a cheap attack — it costs the victim attention and, while they
 * don't notice, the bonus on the resource they wanted. It has no magnitude, so
 * the attacker's `power` never touches it.
 */
const schema = z.strictObject({})

/** Params for the `shiftEnemyHighlight` effect (inferred from its schema). */
export type ShiftEnemyHighlightParams = z.infer<typeof schema>

/**
 * State-independent: a bare {@link HighlightShiftOutput}. Where the highlight
 * moves is decided against the victim by `shiftHighlight`, which
 * `resolveAttackStrike` calls when the strike lands.
 */
function apply(): HighlightShiftOutput {
  return { kind: 'highlightShift' }
}

export const shiftEnemyHighlight: EffectDef<ShiftEnemyHighlightParams> = {
  schema,
  apply,
  // Resolves on a strike, and only `resolveAttackStrike` reads this output.
  hosts: ['activeAttack'],
}
