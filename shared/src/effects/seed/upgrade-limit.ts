import { z } from 'zod'

import type { EffectDef, UpgradeLimitOutput } from '../types.js'

/**
 * Schema for the `upgradeLimit` effect's params.
 *
 * Raises another upgrade's level limit: while the owning upgrade is held, the
 * target can be bought `value × owned` more times than its authored
 * `purchaseLimit`. `upgradeLimit` in `upgrade-limit.ts` owns the sum.
 *
 * One target per ref: a node that raises several upgrades carries one ref per
 * target. Additive only, like `attackSlots`: a multiplier on a small level
 * count buys nothing but rounding questions. `value` is a positive integer,
 * since a raise of nothing would be a node that is bought and does nothing.
 *
 * Upgrades only. On the mode it would just be a different base, which is what
 * `purchaseLimit` is for. `validateModeDefinition` also rejects an unknown or
 * unlimited target, a self-raise and a cycle of raises.
 */
const schema = z.strictObject({
  /** Id of the upgrade whose limit is raised. */
  upgrade: z.string(),
  /** Levels added to the target's limit, per owned level of this upgrade. */
  value: z.number().int().positive(),
})

/** Params for the `upgradeLimit` effect (inferred from its schema). */
export type UpgradeLimitParams = z.infer<typeof schema>

/**
 * State-independent: echoes the authored raise as an {@link UpgradeLimitOutput}.
 * That is what lets the raise table be built once per mode.
 */
function apply(p: UpgradeLimitParams): UpgradeLimitOutput {
  return { kind: 'upgradeLimit', upgrade: p.upgrade, value: p.value }
}

export const upgradeLimit: EffectDef<UpgradeLimitParams> = {
  schema,
  apply,
  hosts: ['upgrade'],
}
