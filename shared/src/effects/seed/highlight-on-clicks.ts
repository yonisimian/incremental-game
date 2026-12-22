import { z } from 'zod'

import type { EffectDef, HighlightOnClicksOutput } from '../types.js'

/**
 * Schema for the `highlightOnClicks` effect's params: none. Owning the upgrade
 * is the whole switch, so there is nothing to tune.
 */
const schema = z.strictObject({})

/** Params for the `highlightOnClicks` effect (inferred from its schema). */
export type HighlightOnClicksParams = z.infer<typeof schema>

/**
 * Moves the highlight off production and onto clicks while the owning upgrade is
 * held: every highlight bonus — the `highlightMultiplier` effects, the lantern,
 * incoming highlight debuffs and pact boosts — then scales the player's clicks
 * on the highlighted resource instead of its production.
 *
 * State-independent: echoes a {@link HighlightOnClicksOutput}. Whether it is in
 * force is decided by `isHighlightOnClicks`, and where the highlight lands by
 * `getHighlightTarget`, which own this output.
 */
function apply(): HighlightOnClicksOutput {
  return { kind: 'highlightOnClicks' }
}

export const highlightOnClicks: EffectDef<HighlightOnClicksParams> = { schema, apply }
