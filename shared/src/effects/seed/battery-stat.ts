import { z } from 'zod'

import { guardScaledStatValue } from '../../modifiers/value-guard.js'
import type { StatDirection } from '../../modifiers/value-guard.js'
import type { BatteryStatOutput, EffectDef } from '../types.js'

/** The highlight-battery parameters a `batteryStat` effect can move. */
export const BATTERY_STATS = ['factor', 'maxCharge', 'chargeRate', 'drainRate'] as const
export type BatteryStat = (typeof BATTERY_STATS)[number]

/** How a `batteryStat` adjustment combines with the current value. */
const BATTERY_STAT_OPS = ['add', 'mult'] as const
export type BatteryStatOp = (typeof BATTERY_STAT_OPS)[number]

/**
 * Which way each battery stat has to move to help its holder: a higher peak, a
 * bigger tank, faster charging, slower draining. Read by
 * {@link guardScaledStatValue}; a ref flagged `drawback` must move the other way.
 */
export const BATTERY_STAT_DIRECTION: Readonly<Record<BatteryStat, StatDirection>> = {
  factor: 'increase',
  maxCharge: 'increase',
  chargeRate: 'increase',
  drainRate: 'decrease',
}

/**
 * Schema for the `batteryStat` effect's params.
 *
 * Moves one of the highlight battery's parameters while the owning upgrade is
 * held: its peak `factor`, its `maxCharge` capacity, or its `chargeRate` /
 * `drainRate`. `op` picks how — `add` shifts the value, `mult` scales it — and
 * both compound with the owned count (`add × owned`, `mult ** owned`) in
 * `collectBatteryParams`.
 *
 * One effect with a `stat` enum rather than four near-identical effects: a closed
 * enum rejects an authored typo at boot, generates one editor form instead of
 * four, and keeps the owned-count folding in a single place.
 *
 * `value` is guarded per `stat` and `op` from {@link BATTERY_STAT_DIRECTION}
 * (`mult` of `0.9` is a *good* thing on `drainRate` and a bad one on `factor`):
 * it must help, or hurt on a ref flagged `drawback`. `add` lands in the stat's
 * own unit, so it is judged by sign alone. `collectBatteryParams` still clamps
 * the resolved parameters to their floors, for a product of several refs.
 */
const schema = z
  .strictObject({
    stat: z.enum(BATTERY_STATS),
    op: z.enum(BATTERY_STAT_OPS),
    value: z.number(),
    /**
     * Marks this ref as the cost half of a trade-off upgrade: its value must then
     * hurt the holder instead of helping them. Strict both ways, so a sign typo
     * fails at load on either side, and the editor tints the block as a drawback.
     */
    drawback: z.boolean().optional(),
  })
  .superRefine(guardScaledStatValue('batteryStat', BATTERY_STAT_DIRECTION, { rawAdd: true }))

/** Params for the `batteryStat` effect (inferred from its schema). */
export type BatteryStatParams = z.infer<typeof schema>

/**
 * State-independent: echoes the authored adjustment as a
 * {@link BatteryStatOutput}. The owned-count compounding, cross-upgrade stacking,
 * and clamping all happen in `collectBatteryParams`, which owns this output.
 */
function apply(p: BatteryStatParams): BatteryStatOutput {
  return { kind: 'batteryStat', stat: p.stat, op: p.op, value: p.value }
}

export const batteryStat: EffectDef<BatteryStatParams> = {
  schema,
  apply,
  hosts: ['mode', 'upgrade', 'perk'],
}
