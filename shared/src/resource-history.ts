// @game/shared — a player's recent stockpile history, for the attacks that
// rewind it (`revertResources`).
//
// Only the server keeps one per player (and the simulator, for the player it
// replays): a rewind is a cross-player effect, resolved where both states and
// the victim's past are in hand. A plain array, oldest first, trimmed on every
// append to what the longest reachable rewind can read — a handful of seconds
// of ticks, so the copy-on-sample and the shift stay trivially cheap.

/** One snapshot of a player's stockpile, at round time `t` (game seconds). */
export interface ResourceSample {
  readonly t: number
  readonly resources: Readonly<Record<string, number>>
}

/**
 * Slack on a sample's time when looking one up: the round clock is a running
 * sum of tick lengths, so "ten seconds before 12.25" can land a hair off the
 * 2.25 sample that is meant.
 */
const SAMPLE_TIME_EPSILON = 1e-6

/**
 * Append a snapshot of `resources` at round time `t`, then drop the samples no
 * lookup reaching back at most `keepSec` can read: everything older than the
 * newest sample at or before `t - keepSec`, which is kept, since that is the
 * one such a lookup lands on. A `keepSec` of `Infinity` keeps everything.
 */
export function recordResourceSample(
  history: ResourceSample[],
  t: number,
  resources: Readonly<Record<string, number>>,
  keepSec: number,
): void {
  history.push({ t, resources: { ...resources } })
  const horizon = t - keepSec
  while (history.length > 1 && history[1].t <= horizon + SAMPLE_TIME_EPSILON) history.shift()
}

/**
 * What the stockpile held at round time `t`: the newest sample taken at or
 * before `t`. Earlier than every sample — a rewind longer than the round has
 * run, or than the history was kept for — reads the oldest one, which at the
 * round's start is the starting amounts. `undefined` only for an empty history.
 */
export function resourcesAt(
  history: readonly ResourceSample[],
  t: number,
): Readonly<Record<string, number>> | undefined {
  for (let i = history.length - 1; i >= 0; i--) {
    if (history[i].t <= t + SAMPLE_TIME_EPSILON) return history[i].resources
  }
  return history[0]?.resources
}
