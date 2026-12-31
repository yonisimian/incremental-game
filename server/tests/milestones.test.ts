// Claiming a milestone on the server: refused until its condition is met,
// accepted once, logged, and never shown to the opponent. Runs on the test
// mode's `earn-r0` milestone (earn 100 r0).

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

  const claim = (m: Match, milestoneId: unknown): void => {
    m.handleMessage(
      'p1',
      JSON.stringify({
        type: 'ACTION_BATCH',
        seq: ++seq,
        actions: [{ type: 'claim_milestone', timestamp: Date.now(), milestoneId }],
      }),
    )
    vi.advanceTimersByTime(BROADCAST_INTERVAL_MS)
  }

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

  it("keeps the opponent's milestones hidden", () => {
    const m = startMatch()
    earn(100)
    claim(m, 'earn-r0')
    expect(JSON.stringify(latestUpdate(ws2).opponent)).not.toContain('earn-r0')
  })
})
