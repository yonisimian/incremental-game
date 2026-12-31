// The fidelity test: a real server match, replayed side by side through the
// strategy simulator from its own log, must land where the match did. It fails
// whenever the server and the simulator drift apart — an income stage, a strike,
// an inbound effect or an ordering one of them handles and the other doesn't.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type WebSocket from 'ws'
import type { Goal, MatchLog } from '@game/shared'
import {
  COUNTDOWN_SEC,
  compareReplay,
  getAvailableUpgrades,
  getModeDefinition,
  matchLogToStrategy,
  simulate,
} from '@game/shared'
import { createBot } from '../src/bot.js'
import { Match } from '../src/match.js'
import { createMockWs, sentOfType } from './_helpers.js'

const ROUND_SEC = 120
const GOAL: Goal = { type: 'timed', label: '⏱ Timed', durationSec: ROUND_SEC }
const BATCH_MS = 500

describe('match log replay', () => {
  let ws1: WebSocket

  beforeEach(() => {
    vi.useFakeTimers()
    ws1 = createMockWs()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  /**
   * Play a full round: a scripted player clicking, buying and claiming
   * milestones every batch against the idler bot, which builds an economy,
   * attacks, signs pacts and claims milestones.
   */
  function playRound(): MatchLog {
    const mode = getModeDefinition('test')
    const bot = createBot('test', mode, getAvailableUpgrades(mode, GOAL))
    const m = new Match({ id: 'p1', ws: ws1 }, { id: 'bot', ws: null }, 'test', GOAL, { bot })
    m.start()
    vi.advanceTimersByTime(COUNTDOWN_SEC * 1000)

    // Every batch: a few clicks, then a try at the cheap economy upgrades and
    // every generator. Most tries are refused; only what the server accepts
    // reaches the log.
    const wishlist = ['be-af-mr', 'sh-unlock', 'g-unlock']
    let seq = 0
    for (let elapsed = 0; elapsed < ROUND_SEC * 1000; elapsed += BATCH_MS) {
      const now = Date.now()
      m.handleMessage(
        'p1',
        JSON.stringify({
          type: 'ACTION_BATCH',
          seq: ++seq,
          actions: [
            ...Array.from({ length: 4 }, () => ({ type: 'click', timestamp: now, resource: 'r0' })),
            ...wishlist.map((upgradeId) => ({ type: 'buy', timestamp: now, upgradeId })),
            // Paid the second of its three ways (100 r0 + 100 r1), so the replay
            // has to charge the option the log names.
            { type: 'buy', timestamp: now, upgradeId: 'pay-any-way', costOption: 1 },
            ...mode.generators.map((g) => ({
              type: 'buy_generator',
              timestamp: now,
              generatorId: g.id,
            })),
            // Refused until each milestone's condition is met, then claimed once.
            ...(mode.milestones ?? []).map((ms) => ({
              type: 'claim_milestone',
              timestamp: now,
              milestoneId: ms.id,
            })),
          ],
        }),
      )
      vi.advanceTimersByTime(BATCH_MS)
    }
    vi.advanceTimersByTime(BATCH_MS * 4)

    const [end] = sentOfType(ws1, 'ROUND_END')
    expect(end.log).toBeDefined()
    return end.log!
  }

  it('reproduces both players from the log alone', () => {
    const log = playRound()
    // The round exercised what the replay has to reproduce.
    expect(log.players[0].actions.length).toBeGreaterThan(0)
    expect(log.players[0].clicks.length).toBeGreaterThan(0)
    expect(log.players[1].strikes.length).toBeGreaterThan(0)
    expect(log.players[0].inbound.length).toBeGreaterThan(0)
    expect(log.players[0].actions).toContainEqual(
      expect.objectContaining({ kind: 'buy', upgradeId: 'pay-any-way', costOption: 1 }),
    )
    for (const player of log.players)
      expect(player.actions).toContainEqual(expect.objectContaining({ kind: 'claim_milestone' }))
    const claimed = log.players.flatMap((p) =>
      p.actions.flatMap((a) => (a.kind === 'claim_milestone' ? [a.milestoneId] : [])),
    )
    // A grant, a counted condition, a race and a deadline: each has its own
    // way to drift (credits, counters, the logged race result, the clock).
    expect(claimed).toEqual(
      expect.arrayContaining(['click-grant', 'buy-upgrade', 'race-clicks', 'timed-r0']),
    )
    for (const player of log.players) expect(player.inbound.some((c) => c.races)).toBe(true)

    for (const seat of [0, 1] as const) {
      const result = simulate(matchLogToStrategy(log, seat), {
        timing: 'timestamps',
        goal: { kind: 'timed', durationSec: log.durationSec },
      })
      // Exact up to the samples' 6-digit rounding: the replay runs the server's
      // own rules in the server's order, so any larger gap means the two drifted.
      const gap = compareReplay(result, log.players[seat].samples)
      expect(gap.maxGap, `seat ${seat}`).toBeLessThan(1e-5)
      expect(result.notReached, `seat ${seat}`).toEqual([])
    }
  })
})
