// @game/shared — turn one side of a recorded match into a replayable strategy,
// and measure how faithfully a replay reproduces the real round.

import type { LoggedAction, MatchLog, PlayerLog } from '../match-log.js'
import type { SimResult } from './simulate.js'
import type { QueueStrategy, SimAction } from './strategy.js'

/** A seat in a match log: player 1 is `0`, player 2 is `1`. */
export type LogSeat = 0 | 1

/**
 * The strategy that replays seat `seat` of `log`: the perks the player took,
 * every accepted action at the round time it was applied (`at`), the recorded clicks, what the player's own
 * strikes found, and what the opponent did to them. Run it with the
 * `timestamps` timing to reproduce the round; `asap` plays the same build with
 * no hesitation.
 */
export function matchLogToStrategy(log: MatchLog, seat: LogSeat, name?: string): QueueStrategy {
  const me = log.players[seat]
  const them = log.players[seat === 0 ? 1 : 0]
  const strategy: QueueStrategy = {
    version: 1,
    name: name ?? defaultName(log, seat),
    mode: log.mode,
    actions: me.actions.map(toSimAction),
  }
  if (me.perks && me.perks.length > 0) strategy.perks = [...me.perks]
  if (me.clicks.length > 0) strategy.clicks = me.clicks
  if (me.strikes.length > 0) strategy.outcomes = me.strikes
  if (me.pactsMet) strategy.pactsMet = me.pactsMet
  if (them.strikes.length > 0 || me.inbound.length > 0)
    strategy.incoming = { strikes: them.strikes, inbound: me.inbound }
  return strategy
}

function defaultName(log: MatchLog, seat: LogSeat): string {
  const who = log.players[seat].bot ? 'bot' : `P${seat + 1}`
  return `${log.matchId.slice(0, 8)} ${who}`
}

function toSimAction(action: LoggedAction): SimAction {
  const { t, ...rest } = action
  return { ...rest, at: t }
}

/** How far a replay's score drifted from the real round's. */
export interface ReplayGap {
  /** The largest score gap at any sampled second, as a fraction of the real score there. */
  maxGap: number
  /** The round second the largest gap was at. */
  maxGapAtSec: number
  /** The gap at the end of the round, as a fraction of the real final score. */
  finalGap: number
}

/**
 * Compare a replay's score against the real round's samples, second by
 * second. A balance-unchanged replay that strays far from the real round
 * isn't trustworthy for that game: something the replay can't model mattered.
 * Seconds where the real score is still zero are skipped (no fraction to take).
 */
export function compareReplay(result: SimResult, samples: PlayerLog['samples']): ReplayGap {
  const byTime = new Map(result.snapshots.map((s) => [timeKey(s.timeSec), s.score]))
  const finalReplay = result.snapshots.at(-1)?.score ?? 0
  let maxGap = 0
  let maxGapAtSec = 0
  let finalGap = 0
  for (const sample of samples) {
    if (sample.score === 0) continue
    // The real round's last sample can fall past the replay's last tick (a
    // round ending between ticks); compare it against the replay's end.
    const replay = byTime.get(timeKey(sample.t)) ?? (sample === samples.at(-1) ? finalReplay : null)
    if (replay === null) continue
    const gap = Math.abs(replay - sample.score) / sample.score
    if (gap > maxGap) {
      maxGap = gap
      maxGapAtSec = sample.t
    }
    if (sample === samples.at(-1)) finalGap = gap
  }
  return { maxGap, maxGapAtSec, finalGap }
}

/** Round times as map keys, immune to float noise. */
function timeKey(sec: number): number {
  return Math.round(sec * 1000)
}
