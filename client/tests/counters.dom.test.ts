// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { COUNTDOWN_SEC, getModeDefinition } from '@game/shared'
import type { GameState } from '../src/game.js'
import {
  TIME_LEFT_ATTR,
  countdownSpan,
  counterAttr,
  paintCounters,
  syncCounters,
} from '../src/ui/counters.js'

/** A paused snapshot, so nothing advances between sync and paint. */
function makeState(): GameState {
  return {
    screen: 'playing',
    mode: 'test',
    goal: null,
    player: {
      score: 42,
      resources: { r0: 5, r1: 7 },
      upgrades: {},
      generators: {},
      pendingAttacks: [],
      meta: { gameSec: 10 },
    },
    opponent: { score: 9, resources: { r0: 3 }, rates: {} },
    opponentPurchaseFeed: [],
    incomingAttacks: [],
    pactBonuses: [],
    opponentPacts: [],
    opponentPactWindows: [],
    incomingAutoClicksPerSec: 0,
    debuffs: [],
    timeLeft: 30,
    paused: true,
    resigning: false,
    vsBot: false,
    matchId: 'counters-dom',
    seatToken: null,
    upgrades: [],
    countdown: COUNTDOWN_SEC,
    endData: null,
    playerName: '',
    quickGoal: 'random',
    queuedGoal: null,
    opponentName: '',
    roomCode: null,
    roomSettings: null,
    roomPlayers: [],
    isRoomCreator: false,
    serverActiveRooms: 0,
    onlinePlayers: 0,
    queuedGoals: [],
    roomError: null,
    publicRooms: null,
  }
}

afterEach(() => {
  document.body.innerHTML = ''
  vi.restoreAllMocks()
})

describe('paintCounters', () => {
  it('fills every element that opted in through the markup helpers', () => {
    document.body.innerHTML = `
      <span id="own-r1"${counterAttr('own', 'r1')}>?</span>
      <span id="own-score"${counterAttr('own')}>?</span>
      <span id="their-r0"${counterAttr('theirs', 'r0')}>?</span>
      <span id="their-score"${counterAttr('theirs')}>?</span>
      <span id="timer"${TIME_LEFT_ATTR}>?</span>
      <p id="countdown">${countdownSpan({ template: 'lands in {}s', untilSec: 14 }, 0)}</p>
    `
    syncCounters(makeState(), getModeDefinition('test'), {})
    paintCounters()

    const text = (id: string) => document.getElementById(id)?.textContent
    expect(text('own-r1')).toBe('7')
    expect(text('own-score')).toBe('42')
    expect(text('their-r0')).toBe('3')
    expect(text('their-score')).toBe('9')
    expect(text('timer')).toBe('0:30')
    expect(text('countdown')).toBe('lands in 4.0s')
  })

  it('leaves a counter it does not track yet alone', () => {
    document.body.innerHTML = `<span id="unknown"${counterAttr('theirs', 'r1')}>kept</span>`
    syncCounters(makeState(), getModeDefinition('test'), {})
    paintCounters()
    expect(document.getElementById('unknown')?.textContent).toBe('kept')
  })

  it('holds values and the clock where they stand while a resign is in flight', () => {
    let now = 1_000
    vi.spyOn(performance, 'now').mockImplementation(() => now)
    document.body.innerHTML = `
      <span id="own-r0"${counterAttr('own', 'r0')}>?</span>
      <span id="timer"${TIME_LEFT_ATTR}>?</span>
    `
    const modeDef = getModeDefinition('test')
    const live = { ...makeState(), matchId: 'counters-resign', paused: false, timeLeft: 5 }
    syncCounters(live, modeDef, { r0: 10 })

    now += 200
    syncCounters({ ...live, resigning: true }, modeDef, { r0: 10 })
    paintCounters()
    const text = (id: string) => document.getElementById(id)?.textContent
    const held = { r0: text('own-r0'), timer: text('timer') }
    expect(held.r0).toBe('7') // 5 + 10/s × 0.2s, then held

    now += 200
    paintCounters()
    expect({ r0: text('own-r0'), timer: text('timer') }).toEqual(held)
  })

  describe('the round timer', () => {
    let now = 0
    const modeDef = getModeDefinition('test')
    const timer = (): string => {
      paintCounters()
      return document.getElementById('timer')!.textContent
    }

    /** Mount the timer and return how to deliver a snapshot saying `timeLeft`. */
    async function mountTimer(matchId: string) {
      const game = await import('../src/game.js')
      let count = game.getSnapshotCount()
      vi.spyOn(game, 'getSnapshotCount').mockImplementation(() => count)
      now = 1_000
      vi.spyOn(performance, 'now').mockImplementation(() => now)
      document.body.innerHTML = `<span id="timer"${TIME_LEFT_ATTR}>?</span>`
      return (timeLeft: number, paused = false): void => {
        count++
        syncCounters({ ...makeState(), matchId, paused, timeLeft }, modeDef, {})
      }
    }

    // Below the last seconds the timer shows hundredths, so a stall is visible.
    it('keeps its pace through a late snapshot', async () => {
      const snapshot = await mountTimer('timer-late')
      snapshot(5)
      now += 895 // the 4.5 snapshot, due at 500, lands 395ms late
      expect(timer()).toBe('4:10')
      snapshot(4.5)
      expect(timer()).toBe('4:10')
      now += 100
      expect(timer()).toBe('4:00')
    })

    it('stands still while paused, and never ticks up when play resumes', async () => {
      const snapshot = await mountTimer('timer-pause')
      snapshot(5)
      now += 500
      expect(timer()).toBe('4:50')
      snapshot(4.6, true)
      now += 5000
      expect(timer()).toBe('4:50')
      snapshot(4.6)
      now += 600
      expect(timer()).toBe('4:00')
    })

    it('follows the server up when its clock really was held', async () => {
      const snapshot = await mountTimer('timer-held')
      snapshot(5)
      now += 3000
      snapshot(4.5)
      expect(timer()).toBe('4:50')
    })
  })
})
