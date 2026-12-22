import { z } from 'zod'

import { readHighlight } from '../../highlight.js'
import { highlightSurgeEndsAt } from '../../highlight-surge.js'
import type { Modifier } from '../../modifiers/types.js'
import type { PlayerState } from '../../types.js'
import type { EffectDef } from '../types.js'

/**
 * Schema for the `highlightSurge` effect's params.
 *
 * A temporary multiplier on the highlight: for `durationSec` game seconds after
 * the `clock` upgrade is bought, the highlighted resource gets a further
 * `×factor` — the highlight's whole factor is multiplied, so a ×2 highlight
 * surges to ×20 at `factor: 10`. Afterwards it pays nothing.
 *
 * `clock` names the upgrade whose purchase starts the window — normally the one
 * carrying this very effect, like a time clock's (it is one of
 * `TIME_EFFECT_TYPES`, so boot validation checks the id and the editor offers a
 * picker). Each purchase of the clock restarts the window from that purchase;
 * levels never stack the factor.
 */
const schema = z.strictObject({
  clock: z.string(),
  factor: z.number().gt(1),
  durationSec: z.number().gt(0),
})

/** Params for the `highlightSurge` effect (inferred from its schema). */
export type HighlightSurgeParams = z.infer<typeof schema>

/**
 * A raw multiplicative {@link Modifier} on the highlighted resource while the
 * window is open — raw, not a `baseModifier`, so the owned count never
 * compounds it. Inactive (returns `null`) before the clock is bought, after the
 * window closes, and while nothing is highlighted (the window still runs out).
 */
function apply(p: HighlightSurgeParams, state: Readonly<PlayerState>): Modifier | null {
  const highlight = readHighlight(state)
  if (highlight === null) return null
  if (highlightSurgeEndsAt(state, p.clock, p.durationSec) === null) return null
  return { stage: 'multiplicative', field: highlight, value: p.factor }
}

export const highlightSurge: EffectDef<HighlightSurgeParams> = {
  schema,
  apply,
  dynamic: true,
}
