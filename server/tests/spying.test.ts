// Sending spies through a real match: nothing reaches the wire until a spy is
// back, the report is a snapshot that stays put until the next one, and a round
// with spies replays exactly from its log.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type WebSocket from 'ws'
import type { Goal, ModeDefinition } from '@game/shared'
import {
  BROADCAST_INTERVAL_MS,
  COUNTDOWN_SEC,
  compareReplay,
  getModeDefinition,
  matchLogToStrategy,
  registerMode,
  simulate,
} from '@game/shared'
import { Match } from '../src/match.js'
import { createMockWs, latestUpdate, sentOfType } from './_helpers.js'

const GOAL: Goal = { type: 'timed', label: '⏱ Timed', durationSec: 60 }
const BASE = getModeDefinition('test')
const TRAVEL_SEC = 5
const MODE: ModeDefinition = { ...BASE, spying: { cost: { r0: 100 }, travelSec: TRAVEL_SEC } }
/** Every espionage upgrade up to naming the enemy's upgrades, in unlock order. */
const FULL_INTEL = ['e-se-mr', 'e-se-mr-ps', 'e-se-cps', 'e-se-pk', 'e-se-p', 'e-p-ug', 'e-p-u']

describe('spying', () => {
  let ws1: WebSocket
  let ws2: WebSocket
  let seq = 0

  beforeEach(() => {
    vi.useFakeTimers()
    registerMode('test', MODE)
    ws1 = createMockWs()
    ws2 = createMockWs()
    seq = 0
  })

  afterEach(() => {
    vi.useRealTimers()
    registerMode('test', BASE)
  })

  function enterPlaying(): Match {
    const m = new Match({ id: 'p1', ws: ws1 }, { id: 'p2', ws: ws2 }, 'test', GOAL)
    m.start()
    vi.advanceTimersByTime(COUNTDOWN_SEC * 1000)
    m.grantResourcesForTest('p1', { r0: 20_000, r1: 5_000 })
    m.grantResourcesForTest('p2', { r0: 20_000, r1: 5_000 })
    return m
  }

  function act(m: Match, id: 'p1' | 'p2', ...actions: Record<string, unknown>[]): void {
    m.handleMessage(
      id,
      JSON.stringify({
        type: 'ACTION_BATCH',
        seq: ++seq,
        actions: actions.map((a) => ({ timestamp: Date.now(), ...a })),
      }),
    )
  }
  const buy = (...ids: string[]) => ids.map((upgradeId) => ({ type: 'buy', upgradeId }))
  const seconds = (sec: number) => vi.advanceTimersByTime(sec * 1000)

  /** Every purchase the viewer has been sent, in order. */
  const feed = () =>
    sentOfType(ws1, 'STATE_UPDATE').flatMap((u) => u.opponent.purchases?.map((p) => p.id) ?? [])

  it('keeps unlocked intel off the wire until the spy is back', () => {
    const m = enterPlaying()
    act(m, 'p1', ...buy(...FULL_INTEL))
    seconds(2)
    const before = latestUpdate(ws1).opponent
    expect(before.resources).toEqual({})
    expect(before.rates).toEqual({})
    expect(before).not.toHaveProperty('peakCps')
    expect(before).not.toHaveProperty('perks')
    expect(before).not.toHaveProperty('reportAtSec')

    const wood = latestUpdate(ws1).player.resources.r0
    act(m, 'p1', { type: 'send_spy' })
    seconds(1)
    // 100 r0 poorer, beside what the second earned.
    expect(latestUpdate(ws1).player.resources.r0).toBeLessThan(wood - 50)
    expect(latestUpdate(ws1).opponent.resources).toEqual({})

    seconds(TRAVEL_SEC)
    const report = latestUpdate(ws1).opponent
    expect(report.reportAtSec).toBeGreaterThan(0)
    expect(report.resources.r0).toBeGreaterThan(0)
    expect(report.rates.r0).toBeGreaterThan(0)
    expect(report.peakCps).toBe(0)
    expect(report.perks).toEqual([])
    expect(latestUpdate(ws1).player).not.toHaveProperty('spyReturnsAtSec')
  })

  it('shows the enemy as they were, until the next spy returns', () => {
    const m = enterPlaying()
    act(m, 'p1', ...buy('e-se-mr'), { type: 'send_spy' })
    seconds(TRAVEL_SEC + 1)
    const first = latestUpdate(ws1).opponent

    m.grantResourcesForTest('p2', { r0: 7_000 })
    seconds(3)
    expect(latestUpdate(ws1).opponent.resources).toEqual(first.resources)
    expect(latestUpdate(ws1).opponent.reportAtSec).toBe(first.reportAtSec)
    // The score is public either way, and stays live.
    expect(latestUpdate(ws1).opponent.score).toBeGreaterThan(first.score!)

    act(m, 'p1', { type: 'send_spy' })
    seconds(TRAVEL_SEC + 1)
    expect(latestUpdate(ws1).opponent.resources.r0).toBeGreaterThan(first.resources.r0 + 7_000)
  })

  it('refuses a second spy, a spy with nothing to look for, and one never paid for', () => {
    const m = enterPlaying()
    act(m, 'p1', { type: 'send_spy' })
    vi.advanceTimersByTime(BROADCAST_INTERVAL_MS)
    expect(latestUpdate(ws1).player).not.toHaveProperty('spyReturnsAtSec')

    act(m, 'p1', ...buy('e-se-mr'), { type: 'send_spy' }, { type: 'send_spy' })
    vi.advanceTimersByTime(BROADCAST_INTERVAL_MS)
    // One spy (100) and the upgrade (20) paid, no second spy.
    expect(latestUpdate(ws1).player.resources.r0).toBeGreaterThan(20_000 - 120 - 1)
    const { spyReturnsAtSec } = latestUpdate(ws1).player
    expect(spyReturnsAtSec).toBeDefined()

    // The enemy never learns a spy is out.
    expect(JSON.stringify(latestUpdate(ws2).opponent)).not.toContain('spyReturnsAtSec')
  })

  it('reports the purchases made since the last report, each once', () => {
    const m = enterPlaying()
    act(m, 'p2', ...buy('sh-unlock'))
    act(m, 'p1', ...buy(...FULL_INTEL), { type: 'send_spy' })
    seconds(1)
    act(m, 'p2', ...buy('e-se-mr'))
    seconds(2)
    expect(feed()).toEqual([])
    seconds(TRAVEL_SEC)
    // Not `sh-unlock`: it was bought before the first spy left.
    expect(feed()).toEqual(['e-se-mr'])

    act(m, 'p2', ...buy('e-se-sr'))
    seconds(2)
    expect(feed()).toEqual(['e-se-mr'])
    act(m, 'p1', { type: 'send_spy' })
    seconds(TRAVEL_SEC + 1)
    expect(feed()).toEqual(['e-se-mr', 'e-se-sr'])
  })

  it('ignores a spy in a mode whose espionage is always on', () => {
    registerMode('test', BASE)
    const m = enterPlaying()
    act(m, 'p1', ...buy('e-se-mr'), { type: 'send_spy' })
    vi.advanceTimersByTime(BROADCAST_INTERVAL_MS)
    const update = latestUpdate(ws1)
    expect(update.player).not.toHaveProperty('spyReturnsAtSec')
    expect(update.opponent.resources.r0).toBeGreaterThan(0)
    expect(update.opponent).not.toHaveProperty('reportAtSec')
  })

  it('replays exactly from the log', () => {
    // Free of test grants, which no log records: a cheap spy the base income
    // pays for, competing with the economy for the same resource.
    registerMode('test', { ...MODE, spying: { cost: { r0: 15 }, travelSec: TRAVEL_SEC } })
    const m = new Match({ id: 'p1', ws: ws1 }, { id: 'p2', ws: ws2 }, 'test', GOAL)
    m.start()
    vi.advanceTimersByTime(COUNTDOWN_SEC * 1000)
    for (let i = 0; i < GOAL.durationSec * 2; i++) {
      act(
        m,
        'p1',
        { type: 'click', resource: 'r0' },
        ...buy('e-se-mr'),
        { type: 'send_spy' },
        ...buy('sh-unlock', 'be-af-mr'),
      )
      vi.advanceTimersByTime(500)
    }
    seconds(2)
    const log = sentOfType(ws1, 'ROUND_END')[0].log!
    expect(log.players[0].actions.filter((a) => a.kind === 'send_spy').length).toBeGreaterThan(3)

    const result = simulate(matchLogToStrategy(log, 0), {
      timing: 'timestamps',
      goal: { kind: 'timed', durationSec: log.durationSec },
    })
    expect(compareReplay(result, log.players[0].samples).maxGap).toBeLessThan(1e-5)
    expect(result.notReached).toEqual([])
  })
})
