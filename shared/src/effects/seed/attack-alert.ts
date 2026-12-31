import { z } from 'zod'

import type { AttackAlertOutput, EffectDef } from '../types.js'

/**
 * Schema for the `attackAlert` effect's params.
 *
 * Grants the owner alert points, an early warning of enemy active strikes. A
 * pending enemy strike is seen `alertPoints / stealthPoints` game seconds
 * before it lands, where `stealthPoints` is the attack's own (stamped on the
 * strike at activation). While a strike is that close, the server includes it
 * in the owner's opponent view (`OpponentView.incomingAttacks`) and the client
 * shows a countdown. `revealAttack` adds the attack's id to that warning, which
 * the client resolves to a name — without it the warning says only that
 * *something* is coming.
 *
 * `alertPoints` scales with the owned count in `collectAttackAlert`
 * (`alertPoints × owned`), so "+2 points per level" is one authored ref on a
 * multi-level node. `revealAttack` is a flag and does not scale. A grant must
 * carry at least one of the two — a ref granting neither would be a node that
 * is bought and does nothing.
 *
 * The alert never moves the strike: it decides only when the warning appears.
 * The lead is deliberately not clamped to any attack's prepare time either: a
 * lead longer than the delay simply means the warning appears at activation.
 */
const schema = z
  .strictObject({
    /** Alert points granted, per owned level. */
    alertPoints: z.number().positive().optional(),
    /** Whether the warning names the incoming attack. */
    revealAttack: z.boolean().optional(),
  })
  .refine((p) => p.alertPoints !== undefined || p.revealAttack === true, {
    error:
      'attackAlert must grant alert points (alertPoints), a reveal (revealAttack: true), or both',
  })

/** Params for the `attackAlert` effect (inferred from its schema). */
export type AttackAlertParams = z.infer<typeof schema>

/**
 * State-independent: echoes the authored grant as an {@link AttackAlertOutput}.
 * The owned-count scaling and the cross-grant fold happen in
 * `collectAttackAlert`, which owns this output.
 */
function apply(p: AttackAlertParams): AttackAlertOutput {
  return {
    kind: 'attackAlert',
    alertPoints: p.alertPoints ?? 0,
    revealAttack: p.revealAttack ?? false,
  }
}

export const attackAlert: EffectDef<AttackAlertParams> = { schema, apply }
