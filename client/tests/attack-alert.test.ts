/**
 * The client side of the attack alert: `incomingAttacks` is replaced from each
 * snapshot and cleared at round start, each strike in view keeps one sticky
 * toast that counts down and is dismissed once the strike lands, and the
 * espionage panel lists what is inbound.
 *
 * Node tier: the VFX module is mocked, so the toast assertions are on *what* the
 * game layer asked to show (the toast's rendering is `toast.dom.test.ts`'s).
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { IncomingAttack, RoundStartMessage, StateUpdateMessage } from '@game/shared'
import {
  COUNTDOWN_SEC,
  ROUND_DURATION_SEC,
  createInitialState,
  getAttackIcon,
  getModeDefinition,
  getModeFlavor,
} from '@game/shared'
import testTreeFile from '@game/shared/test-trees/test.json'
import type { GameState } from '../src/game.js'
import { espionagePanel } from '../src/ui/panels/espionage-panel.js'

vi.mock('../src/network.js', () => ({
  getSeq: vi.fn(() => 0),
  queueAction: vi.fn(),
  resetSeq: vi.fn(),
  sendQuickMatch: vi.fn(() => true),
  sendRoomCreate: vi.fn(() => true),
  sendRoomJoin: vi.fn(() => true),
  sendRoomUpdate: vi.fn(),
  sendQuit: vi.fn(),
  sendBotRequest: vi.fn(),
}))

/** One mocked toast handle per spawn, so each warning's dismissal is visible. */
const { spawnToast, handles } = vi.hoisted(() => {
  const handles: { dismiss: ReturnType<typeof vi.fn> }[] = []
  const spawnToast = vi.fn(
    (_text: string, _tone: string, _opts?: { icon?: string; sticky?: boolean }) => {
      const handle = { dismiss: vi.fn() }
      handles.push(handle)
      return handle
    },
  )
  return { spawnToast, handles }
})
vi.mock('../src/ui/vfx/index.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/ui/vfx/index.js')>()),
  spawnToast,
}))

type GameModule = typeof import('../src/game.js')

async function loadGame(): Promise<GameModule> {
  vi.resetModules()
  const shared = await import('@game/shared')
  shared.loadTree('test', testTreeFile)
  return await import('../src/game.js')
}

const roundStart: RoundStartMessage = {
  type: 'ROUND_START',
  matchId: 'test-match',
  seatToken: 'test-seat',
  config: {
    mode: 'test',
    goal: { type: 'timed', label: '⏱ Timed', durationSec: ROUND_DURATION_SEC },
  },
  opponentName: '',
  vsBot: false,
  serverTime: Date.now(),
  perks: [],
}

/** A snapshot at `gameSec` carrying `incomingAttacks` (absent when omitted). */
function snapshot(gameSec: number, incomingAttacks?: IncomingAttack[]): StateUpdateMessage {
  return {
    type: 'STATE_UPDATE',
    tick: 1,
    ackSeq: 0,
    player: {
      score: 0,
      resources: { r0: 0 },
      upgrades: {},
      generators: {},
      pendingAttacks: [],
      meta: { gameSec },
    },
    opponent: {
      score: 0,
      resources: { r0: 0 },
      rates: {},
      ...(incomingAttacks ? { incomingAttacks } : {}),
    },
    timeLeft: 55,
    paused: false,
  }
}

describe('incomingAttacks — state and toasts', () => {
  let game: GameModule

  beforeEach(async () => {
    vi.useFakeTimers()
    spawnToast.mockClear()
    handles.length = 0
    game = await loadGame()
    game.handleServerMessage(roundStart)
    vi.advanceTimersByTime(Math.max(COUNTDOWN_SEC, 1) * 1000)
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('replaces the list from each snapshot and empties it when the field is absent', () => {
    game.handleServerMessage(snapshot(10, [{ readyAtSec: 14 }]))
    expect(game.getState().incomingAttacks).toEqual([{ readyAtSec: 14 }])
    game.handleServerMessage(snapshot(10.5, [{ readyAtSec: 14 }, { readyAtSec: 15 }]))
    expect(game.getState().incomingAttacks).toHaveLength(2)
    game.handleServerMessage(snapshot(14.5))
    expect(game.getState().incomingAttacks).toEqual([])
  })

  it('keeps one sticky toast per strike across snapshots', () => {
    game.handleServerMessage(snapshot(10, [{ readyAtSec: 14 }]))
    expect(spawnToast).toHaveBeenCalledTimes(1)
    const [text, tone, opts] = spawnToast.mock.calls[0]
    expect(text).toBe('Enemy attack lands in 4.0s')
    expect(tone).toBe('warning')
    // Sticky: no timer of its own, so it cannot vanish before the strike lands.
    expect(opts).toEqual({
      icon: '⚠️',
      sticky: true,
      countdown: { template: 'Enemy attack lands in {}s', untilSec: 14 },
    })

    // The same strike, rebroadcast as it counts down, keeps its one toast.
    game.handleServerMessage(snapshot(10.5, [{ readyAtSec: 14 }]))
    game.handleServerMessage(snapshot(11, [{ readyAtSec: 14 }]))
    expect(spawnToast).toHaveBeenCalledTimes(1)

    // A second strike joining the list gets its own toast.
    game.handleServerMessage(snapshot(11.5, [{ readyAtSec: 14 }, { readyAtSec: 20 }]))
    expect(spawnToast).toHaveBeenCalledTimes(2)
    expect(spawnToast.mock.calls[1][0]).toBe('Enemy attack lands in 8.5s')
  })

  it('dismisses a warning only once its strike leaves the list', () => {
    game.handleServerMessage(snapshot(10, [{ readyAtSec: 14 }, { readyAtSec: 20 }]))
    // However long the wall-clock wait, the toast stays while the strike is inbound.
    vi.advanceTimersByTime(60_000)
    game.handleServerMessage(snapshot(13.5, [{ readyAtSec: 14 }, { readyAtSec: 20 }]))
    expect(handles[0].dismiss).not.toHaveBeenCalled()

    // The first strike landed: its toast goes, the other stays.
    game.handleServerMessage(snapshot(14.5, [{ readyAtSec: 20 }]))
    expect(handles[0].dismiss).toHaveBeenCalledTimes(1)
    expect(handles[1].dismiss).not.toHaveBeenCalled()
  })

  it('names the attack, with its own icon, when the warning carries its id', () => {
    game.handleServerMessage(snapshot(10, [{ readyAtSec: 12.25, attack: 'a0' }]))
    const [text, , opts] = spawnToast.mock.calls[0]
    expect(text).toContain('Steal') // the test tree's a0 flavor name
    expect(text).not.toContain('Enemy attack')
    expect(text).toContain('lands in 2.3s')
    expect(opts?.icon).toBe(getAttackIcon(getModeFlavor(getModeDefinition('test')), 'a0'))
  })

  it('never shows a negative countdown', () => {
    game.handleServerMessage(snapshot(15, [{ readyAtSec: 14 }]))
    expect(spawnToast.mock.calls[0][0]).toBe('Enemy attack lands in 0.0s')
  })

  it('clears the list, and its toasts, at the start of a new round', () => {
    game.handleServerMessage(snapshot(10, [{ readyAtSec: 14 }]))
    expect(game.getState().incomingAttacks).toHaveLength(1)
    game.handleServerMessage(roundStart)
    expect(game.getState().incomingAttacks).toEqual([])
    expect(handles[0].dismiss).toHaveBeenCalledTimes(1)
  })
})

describe('espionage panel — incoming strikes', () => {
  const modeDef = getModeDefinition('test')

  function makeState(incomingAttacks: IncomingAttack[]): GameState {
    const player = createInitialState(modeDef)
    player.meta.gameSec = 20
    return {
      screen: 'playing',
      mode: 'test',
      goal: { type: 'timed', label: '⏱ Timed', durationSec: 60 },
      player,
      opponent: { resources: {}, rates: {} },
      opponentPurchaseFeed: [],
      debuffs: [],
      pactBonuses: [],
      opponentPacts: [],
      opponentPactWindows: [],
      incomingAutoClicksPerSec: 0,
      incomingAttacks,
      timeLeft: 60,
      paused: false,
      resigning: false,
      vsBot: false,
      matchId: null,
      seatToken: null,
      upgrades: [],
      countdown: 0,
      endData: null,
      playerName: 'p1',
      quickGoal: 'random',
      queuedGoal: null,
      opponentName: 'p2',
      roomCode: null,
      roomSettings: null,
      roomPlayers: [],
      isRoomCreator: false,
      roomSeatToken: null,
      roomOpponentAway: false,
      serverActiveRooms: 0,
      onlinePlayers: 0,
      queuedGoals: [],
      roomError: null,
      publicRooms: null,
    }
  }

  function render(state: GameState): string {
    const container = { innerHTML: '' } as HTMLElement
    espionagePanel.render(container, state)
    return container.innerHTML
  }

  it('lists each inbound strike, soonest first, with no espionage researched', () => {
    const html = render(makeState([{ readyAtSec: 28 }, { readyAtSec: 23.5, attack: 'a0' }]))
    expect(html).toContain('Enemy Attacks')
    const named = html.indexOf('lands in 3.5s.')
    const bare = html.indexOf('⚠️ Enemy attack lands in 8.0s.')
    expect(named).toBeGreaterThan(-1)
    expect(bare).toBeGreaterThan(named)
    expect(html).toContain('No intel yet')
  })

  it('stays silent with nothing inbound', () => {
    expect(render(makeState([]))).not.toContain('lands in')
  })
})
