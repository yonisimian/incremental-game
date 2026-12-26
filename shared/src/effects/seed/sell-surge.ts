import { z } from 'zod'

import { MODIFIER_STAGES, type Modifier } from '../../modifiers/types.js'
import type { ModeDefinition } from '../../modes/types.js'
import { sellSurgeStacks, sellSurgeValue } from '../../sell-surge.js'
import type { PlayerState } from '../../types.js'
import type { EffectDef } from '../types.js'

/**
 * Schema for the `sellSurge` effect's params.
 *
 * A short bonus per generator sold: each sale of `generator` (any generator
 * when it is `'all'`) opens its own `durationSec` window, and while windows are open
 * the effect feeds `perSold × open windows` to `field` at `stage` — e.g. +1
 * click income per sale for 10 s, so selling three gives +3, dropping by one as
 * each sale's window closes. At most `maxStacks` sales count at once; the cap
 * is required because buying and selling the cheapest generator in a loop
 * would otherwise farm the bonus without limit.
 *
 * `field` is an addressable target, validated at boot like `relativeModifier`'s.
 * Additive adds `perSold × n`; multiplicative and global multiply by
 * `1 + perSold × n`. A raw {@link Modifier}, so the owning upgrade's level does
 * not compound it.
 */
const schema = z.strictObject({
  /** Count only this generator's sales, or `'all'` for every generator's. */
  generator: z.string(),
  field: z.string(),
  stage: z.enum(MODIFIER_STAGES),
  /** The bonus per open window. */
  perSold: z.number().gt(0),
  /** How long each sale's window stays open, in game seconds. */
  durationSec: z.number().gt(0),
  /** The most sales counted at once. */
  maxStacks: z.number().int().positive(),
})

/** Params for the `sellSurge` effect (inferred from its schema). */
export type SellSurgeParams = z.infer<typeof schema>

/** The modifier at the current open windows, or `null` while none is open. */
function apply(
  p: SellSurgeParams,
  state: Readonly<PlayerState>,
  mode: ModeDefinition,
): Modifier | null {
  const open = sellSurgeStacks(state, mode, p)
  if (!open) return null
  return { stage: p.stage, field: p.field, value: sellSurgeValue(p, open.stacks) }
}

export const sellSurge: EffectDef<SellSurgeParams> = {
  schema,
  apply,
  dynamic: true,
  hosts: ['upgrade', 'perk'],
}
