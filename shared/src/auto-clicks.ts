/**
 * Automatic clicks a player's own effects make (`autoClick`). The clicks an
 * opponent's pact gives them (`partnerAutoClick`) are resolved in `pacts.ts`;
 * the server and the simulator credit the two together, by one rule.
 */

import { forEachHeldEffectOutput } from './effects/index.js'
import type { ModeDefinition } from './modes/types.js'
import type { PlayerState } from './types.js'
import { isClickUnlocked } from './unlock-gates.js'

/**
 * The automatic clicks per second `state`'s own upgrades, perks and mode
 * effects make: each held `autoClick`, times its level, times the owned count
 * of the generator it names. `0` while the player has not unlocked clicking.
 */
export function collectAutoClicks(state: Readonly<PlayerState>, mode: ModeDefinition): number {
  if (!isClickUnlocked(state, mode)) return 0
  let clicksPerSec = 0
  forEachHeldEffectOutput(state, mode, 'autoClick', (out, owned) => {
    if (!('kind' in out) || out.kind !== 'autoClick') return
    const copies = out.generator === undefined ? 1 : (state.generators[out.generator] ?? 0)
    clicksPerSec += out.clicksPerSec * owned * copies
  })
  return clicksPerSec
}
