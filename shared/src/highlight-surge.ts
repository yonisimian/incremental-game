/**
 * The highlight surge: a window of game time, opened by buying an upgrade, in
 * which the highlight is many times stronger.
 *
 * Like the time clocks (`time-bonus`), it is a **pure function of history**: the
 * window is read off the clock upgrade's purchase time and the round clock, both
 * in `meta` and both stamped by the server, so the server tick, the client's
 * display and the simulator agree on when it closes without any per-tick state.
 *
 * The production side is the `highlightSurge` effect itself (a raw modifier on
 * the highlighted resource, folded into `getHighlightMultiplier` so the debuff
 * resolver and the UI see the same factor). This module adds the window
 * arithmetic and {@link activeHighlightSurges}, which the UI reads to show what
 * is running and for how long — including while the highlight is released, when
 * the effect emits nothing but the window still runs out.
 */

import { forEachHeldEffectSource, prepareEffect } from './effects/registry.js'
import type { HighlightSurgeParams } from './effects/seed/highlight-surge.js'
import { readGameSec, readPurchaseTimes } from './game-clock.js'
import type { ModeDefinition } from './modes/types.js'
import type { PlayerState } from './types.js'

/**
 * The game second the surge started by the `clock` upgrade's latest purchase
 * ends, or `null` while no window is open (never bought, or run out).
 *
 * Open while `now < start + durationSec`. The pipeline credits each tick at the
 * rates computed at its start, so the ticks starting in `[start, end)` cover
 * exactly `durationSec` of income.
 *
 * The latest purchase, not the first: buying the clock again restarts the window
 * (`timedUpgradeIds` keeps every purchase of a clock dated, so a rebuy is seen).
 */
export function highlightSurgeEndsAt(
  state: Readonly<PlayerState>,
  clock: string,
  durationSec: number,
): number | null {
  const start = readPurchaseTimes(state, clock).at(-1)
  if (start === undefined) return null
  const end = start + durationSec
  return readGameSec(state) < end ? end : null
}

/** One surge whose window is open. */
export interface ActiveHighlightSurge {
  /** The upgrade whose purchase opened it (what the UI names it by). */
  readonly clock: string
  /** The multiplier it puts on the highlight's factor. */
  readonly factor: number
  /** The game second it ends. */
  readonly endsAtSec: number
}

/**
 * Every held surge whose window is open, whether or not a resource is
 * highlighted right now — the UI shows the countdown either way, since releasing
 * the highlight does not pause it.
 */
export function activeHighlightSurges(
  state: Readonly<PlayerState>,
  mode: ModeDefinition,
): ActiveHighlightSurge[] {
  const surges: ActiveHighlightSurge[] = []
  forEachHeldEffectSource(
    state,
    mode,
    (refs) => {
      for (const ref of refs) {
        if (ref.type !== 'highlightSurge') continue
        const p = prepareEffect(ref).params as HighlightSurgeParams
        const endsAtSec = highlightSurgeEndsAt(state, p.clock, p.durationSec)
        if (endsAtSec !== null) surges.push({ clock: p.clock, factor: p.factor, endsAtSec })
      }
    },
    'highlightSurge',
  )
  return surges
}
