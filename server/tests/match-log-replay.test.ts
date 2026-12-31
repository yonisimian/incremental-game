// The fidelity test: a real server match, replayed side by side through the
// strategy simulator from its own log, must land where the match did. It fails
// whenever the server and the simulator drift apart — an income stage, a strike,
// an inbound effect or an ordering one of them handles and the other doesn't.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type WebSocket from 'ws'
import type { Goal, MatchLog, PactDefinition } from '@game/shared'
import {
  COUNTDOWN_SEC,
  compareReplay,
  getAvailableUpgrades,
  getModeDefinition,
  matchLogToStrategy,
  registerMode,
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
   * Play a full round: a scripted player clicking and buying every batch
   * against the idler bot, which builds an economy, attacks and signs pacts.
   */
  function playRound(extraActions: readonly Record<string, unknown>[] = []): MatchLog {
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
            ...extraActions.map((a) => ({ timestamp: now, ...a })),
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

  /** Replay both seats of `log` and hold them to the round it recorded. */
  function expectFaithfulReplay(log: MatchLog): void {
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
  }

  it('reproduces a conditional pact the enemy met, and one they missed', () => {
    const base = getModeDefinition('test')
    const bet = (id: string, amount: number): PactDefinition => ({
      id,
      kind: 'active',
      activationCost: { r0: { baseCost: 5 } },
      durationSec: 6,
      cooldownSec: 4,
      condition: { type: 'enemySpent', resource: 'r0', amount, withinSec: 10 },
      effects: [
        { type: 'pactProductionModifier', stage: 'multiplicative', field: 'clickIncome', value: 2 },
      ],
    })
    // p3 is met by nearly any purchase; drum-accord asks for more than anyone spends.
    const bets = new Map([bet('p3', 1), bet('drum-accord', 1e12)].map((p) => [p.id, p]))
    registerMode('test', {
      ...base,
      effects: [
        ...(base.effects ?? []),
        ...[...bets.keys()].map((pact) => ({ type: 'unlockPact', pact })),
      ],
      pacts: base.pacts.map((p) => bets.get(p.id) ?? p),
    })
    try {
      const log = playRound([...bets.keys()].map((pactId) => ({ type: 'activate_pact', pactId })))
      const met = new Set(log.players[0].pactsMet?.map((m) => m.pact))
      expect(met).toEqual(new Set(['p3']))
      // Signed again after a miss: the replay has to end the watch on time.
      const signings = log.players[0].actions.filter(
        (a) => a.kind === 'activate_pact' && a.pactId === 'drum-accord',
      )
      expect(signings.length).toBeGreaterThan(1)
      expectFaithfulReplay(log)
    } finally {
      registerMode('test', base)
    }
  })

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
    expectFaithfulReplay(log)
  })
})
