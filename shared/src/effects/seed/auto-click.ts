import { z } from 'zod'

import { MAX_CPS } from '../../game-config.js'
import type { AutoClickOutput, EffectDef } from '../types.js'

/**
 * Schema for the `autoClick` effect's params.
 *
 * Clicks for its holder: `clicksPerSec` automatic clicks per second per level
 * owned, each worth what a real click would earn right now, credited to what
 * the player last clicked on. A player who has not unlocked clicking gets
 * nothing. With `generator`, the rate is also per copy of that generator owned,
 * which makes the generator the auto-clicker.
 *
 *  - `clicksPerSec: 2` — two clicks a second.
 *  - `clicksPerSec: 0.1, generator: 'g0'` — a tenth of a click a second per `g0`.
 *
 * `clicksPerSec` is bounded by the human click-rate limit (`MAX_CPS`), as
 * `partnerAutoClick` is; the total over levels, copies and sources is not.
 */
const schema = z.strictObject({
  clicksPerSec: z.number().positive().max(MAX_CPS),
  /** Scale the rate by the owned count of this generator. */
  generator: z.string().optional(),
})

/** Params for the `autoClick` effect (inferred from its schema). */
export type AutoClickParams = z.infer<typeof schema>

/**
 * State-independent: echoes the rate as an {@link AutoClickOutput}. The levels
 * and the generator count are applied in `collectAutoClicks`, its one reader.
 */
function apply(p: AutoClickParams): AutoClickOutput {
  return {
    kind: 'autoClick',
    clicksPerSec: p.clicksPerSec,
    ...(p.generator === undefined ? {} : { generator: p.generator }),
  }
}

export const autoClick: EffectDef<AutoClickParams> = {
  schema,
  apply,
  hosts: ['mode', 'upgrade', 'perk'],
}
