/**
 * The sell surge: each generator sale opens a window of game time in which a
 * bonus grows by one step, so selling several stacks it and each step runs out
 * on its own.
 *
 * Like the highlight surge (`highlight-surge.ts`), it is a **pure function of
 * history**: the windows are read off the sale times in `meta.sellTimes` and
 * the round clock in `meta.gameSec`, both written by the same shared code the
 * server, the client's prediction and the simulator run, so they agree on when
 * each step drops without any per-tick state.
 *
 * The production side is the `sellSurge` effect itself. This module holds the
 * window arithmetic, what the mode needs recorded ({@link sellTimesRetention}),
 * and {@link activeSellSurges}, which the UI reads to show what is running.
 */

import { ALL_GENERATORS_ID } from './effects/addressable.js'
import { forEachHeldEffectSource, prepareEffect } from './effects/registry.js'
import type { SellSurgeParams } from './effects/seed/sell-surge.js'
import { readGameSec, readSellTimes } from './game-clock.js'
import type { ModeDefinition } from './modes/types.js'
import type { PlayerState } from './types.js'

/** What a surge counts: the open windows, capped, and when the next one closes. */
export interface SellSurgeStacks {
  /** Sales whose window is open, capped at the surge's `maxStacks`. */
  readonly stacks: number
  /** The game second the oldest counted window closes, dropping one stack. */
  readonly nextDropSec: number
}

/**
 * The open windows of a surge: sales of `generator` (every generator when it
 * is `'all'`) at game second `t` with `now < t + durationSec`, newest `maxStacks`
 * of them. `null` when none is open.
 */
export function sellSurgeStacks(
  state: Readonly<PlayerState>,
  mode: ModeDefinition,
  p: Pick<SellSurgeParams, 'generator' | 'durationSec' | 'maxStacks'>,
): SellSurgeStacks | null {
  const now = readGameSec(state)
  const ids = p.generator === ALL_GENERATORS_ID ? mode.generators.map((g) => g.id) : [p.generator]
  const open = ids
    .flatMap((id) => readSellTimes(state, id))
    .filter((t) => now < t + p.durationSec)
    .sort((a, b) => a - b)
    .slice(-p.maxStacks)
  if (open.length === 0) return null
  return { stacks: open.length, nextDropSec: open[0] + p.durationSec }
}

/** The modifier value a surge contributes at `stacks` (see `sellSurge`). */
export function sellSurgeValue(
  p: Pick<SellSurgeParams, 'stage' | 'perSold'>,
  stacks: number,
): number {
  return p.stage === 'additive' ? p.perSold * stacks : 1 + p.perSold * stacks
}

/** How long and how many sale times a mode must keep, or `null` to keep none. */
export interface SellTimesRetention {
  /** The longest window any surge in the mode counts. */
  readonly keepSec: number
  /** The most stacks any surge in the mode counts. */
  readonly keepCount: number
}

const retentionCache = new WeakMap<ModeDefinition, SellTimesRetention | null>()

/**
 * What `applyGeneratorSell` must record for this mode's surges: the longest
 * window and the largest stack cap across every `sellSurge` an upgrade or perk
 * carries. `null` in a mode with none, so a sale records nothing. Cached per
 * mode.
 */
export function sellTimesRetention(mode: ModeDefinition): SellTimesRetention | null {
  const cached = retentionCache.get(mode)
  if (cached !== undefined) return cached
  let keepSec = 0
  let keepCount = 0
  for (const source of [...mode.upgrades, ...(mode.perks ?? [])]) {
    for (const ref of source.effects ?? []) {
      if (ref.type !== 'sellSurge') continue
      const p = prepareEffect(ref).params as SellSurgeParams
      keepSec = Math.max(keepSec, p.durationSec)
      keepCount = Math.max(keepCount, p.maxStacks)
    }
  }
  const retention = keepCount > 0 ? { keepSec, keepCount } : null
  retentionCache.set(mode, retention)
  return retention
}

/** One surge with at least one open window. */
export interface ActiveSellSurge extends SellSurgeStacks {
  /** The pipeline field it feeds (`clickIncome`, a resource, a generator…). */
  readonly field: string
  /** Its stage, which decides whether `value` adds or multiplies. */
  readonly stage: SellSurgeParams['stage']
  /** The modifier value at the current stacks. */
  readonly value: number
}

/** Every held surge with an open window, for the UI's countdown. */
export function activeSellSurges(
  state: Readonly<PlayerState>,
  mode: ModeDefinition,
): ActiveSellSurge[] {
  const surges: ActiveSellSurge[] = []
  forEachHeldEffectSource(
    state,
    mode,
    (refs) => {
      for (const ref of refs) {
        if (ref.type !== 'sellSurge') continue
        const p = prepareEffect(ref).params as SellSurgeParams
        const open = sellSurgeStacks(state, mode, p)
        if (open)
          surges.push({
            ...open,
            field: p.field,
            stage: p.stage,
            value: sellSurgeValue(p, open.stacks),
          })
      }
    },
    'sellSurge',
  )
  return surges
}
