// Claiming a milestone on the server: refused until its condition is met,
// accepted once, logged, and shown to the opponent only with milestone intel;
// a race settled for the first player to meet it, and logged for the replay.
// Runs on the test mode's `earn-r0` (earn 100 r0) and `race-clicks` (5 clicks)
// milestones.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type WebSocket from 'ws'
import { BROADCAST_INTERVAL_MS, COUNTDOWN_SEC } from '@game/shared'
import { Match } from '../src/match.js'
import { createMockWs, latestUpdate, sentOfType } from './_helpers.js'

const GOAL = { type: 'timed', label: 'Timed', durationSec: 600 } as const

describe('claiming a milestone', () => {
  let ws1: WebSocket
  let ws2: WebSocket
  let seq = 0

  beforeEach(() => {
    vi.useFakeTimers()
    ws1 = createMockWs()
    ws2 = createMockWs()
    seq = 0
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  function startMatch(): Match {
    const m = new Match({ id: 'p1', ws: ws1 }, { id: 'p2', ws: ws2 }, 'test', GOAL)
    m.start()
    vi.advanceTimersByTime(COUNTDOWN_SEC * 1000 + BROADCAST_INTERVAL_MS)
    return m
  }

  const send = (m: Match, actions: object[], who = 'p1'): void => {
    m.handleMessage(who, JSON.stringify({ type: 'ACTION_BATCH', seq: ++seq, actions }))
    vi.advanceTimersByTime(BROADCAST_INTERVAL_MS)
  }

  const claim = (m: Match, milestoneId: unknown, who = 'p1'): void => {
    send(m, [{ type: 'claim_milestone', timestamp: Date.now(), milestoneId }], who)
  }

  const clicks = (n: number) =>
    Array.from({ length: n }, () => ({ type: 'click', timestamp: Date.now(), resource: 'r0' }))

  /** Run the clock until player 1 has earned `amount` r0. */
  const earn = (amount: number): void => {
    while ((latestUpdate(ws1).player.earned?.r0 ?? 0) < amount)
      vi.advanceTimersByTime(BROADCAST_INTERVAL_MS)
  }

  it('refuses a claim before the condition is met, and an unknown milestone', () => {
    const m = startMatch()
    claim(m, 'earn-r0')
    claim(m, 'nope')
    claim(m, { not: 'an id' })
    expect(latestUpdate(ws1).player.milestones).toBeUndefined()
  })

  it('accepts a claim once the condition is met, once, and logs it', () => {
    const m = startMatch()
    earn(100)
    claim(m, 'earn-r0')
    claim(m, 'earn-r0')
    expect(latestUpdate(ws1).player.milestones).toEqual(['earn-r0'])

    m.handleMessage('p1', JSON.stringify({ type: 'QUIT' }))
    const log = sentOfType(ws2, 'ROUND_END')[0]?.log ?? sentOfType(ws1, 'ROUND_END')[0]?.log
    const claims = log?.players[0].actions.filter((a) => a.kind === 'claim_milestone')
    expect(claims).toEqual([expect.objectContaining({ milestoneId: 'earn-r0' })])
  })

  it('settles a race for the first player to meet it, and logs it for both', () => {
    const m = startMatch()
    send(m, clicks(5))
    expect(latestUpdate(ws1).player.races).toEqual({ won: ['race-clicks'], lost: [] })
    expect(latestUpdate(ws2).player.races).toEqual({ won: [], lost: ['race-clicks'] })

    send(m, clicks(5), 'p2')
    claim(m, 'race-clicks', 'p2')
    claim(m, 'race-clicks')
    expect(latestUpdate(ws1).player.milestones).toEqual(['race-clicks'])
    expect(latestUpdate(ws2).player.milestones).toBeUndefined()

    m.handleMessage('p1', JSON.stringify({ type: 'QUIT' }))
    const log = sentOfType(ws2, 'ROUND_END')[0]?.log ?? sentOfType(ws1, 'ROUND_END')[0]?.log
    expect(log?.players[0].inbound).toContainEqual(
      expect.objectContaining({ races: { won: ['race-clicks'], lost: [] } }),
    )
    expect(log?.players[1].inbound).toContainEqual(
      expect.objectContaining({ races: { won: [], lost: ['race-clicks'] } }),
    )
  })

  it("shows the opponent's claims only with milestone intel", () => {
    const m = startMatch()
    earn(100)
    claim(m, 'earn-r0')
    expect(latestUpdate(ws2).opponent.milestones).toBeUndefined()
    // The espionage chain to the ledger: e-se-mr → e-se-pk → e-se-ml.
    m.grantResourcesForTest('p2', { r0: 1_000 })
    const buy = (upgradeId: string) => ({ type: 'buy', timestamp: Date.now(), upgradeId })
    send(m, [buy('e-se-mr'), buy('e-se-pk'), buy('e-se-ml')], 'p2')
    expect(latestUpdate(ws2).opponent.milestones).toEqual(['earn-r0'])
  })
})
