import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  Goal,
  RoomCreatedMessage,
  MatchResumedMessage,
  RoundEndMessage,
  RoundStartMessage,
  StateUpdateMessage,
} from '@game/shared'
import { ROUND_DURATION_SEC } from '@game/shared'
import testTreeFile from '@game/shared/test-trees/test.json'

// ─── Module-level mocks ──────────────────────────────────────────────

vi.mock('../src/network.js', () => ({
  getSeq: vi.fn(() => 0),
  queueAction: vi.fn(),
  resetSeq: vi.fn(),
  sendQuickMatch: vi.fn(() => true),
  sendRoomCreate: vi.fn(() => true),
  sendRoomJoin: vi.fn(() => true),
  sendRoomStart: vi.fn(),
  sendRoomUpdate: vi.fn(),
  sendQuit: vi.fn(() => true),
  flushBatch: vi.fn(),
  sendPause: vi.fn(),
  sendUnpause: vi.fn(),
  sendBotRequest: vi.fn(),
  sendRematch: vi.fn(() => true),
  sendResume: vi.fn(() => true),
  sendRoomResume: vi.fn(() => true),
  sendRoomBrowse: vi.fn(() => true),
}))

const { spawnToast, dismiss } = vi.hoisted(() => {
  const dismiss = vi.fn()
  return {
    dismiss,
    spawnToast: vi.fn((_text: string, _tone: string, _opts?: { countdown?: unknown }) => ({
      dismiss,
    })),
  }
})
vi.mock('../src/ui/vfx/index.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/ui/vfx/index.js')>()),
  spawnToast,
}))

/** A `sessionStorage` stand-in: the node test environment has none. */
function fakeStorage(): Storage {
  const items = new Map<string, string>()
  return {
    get length() {
      return items.size
    },
    clear: () => {
      items.clear()
    },
    getItem: (key) => items.get(key) ?? null,
    key: (i) => [...items.keys()][i] ?? null,
    removeItem: (key) => {
      items.delete(key)
    },
    setItem: (key, value) => {
      items.set(key, value)
    },
  }
}

// ─── Helpers ─────────────────────────────────────────────────────────

type GameModule = typeof import('../src/game.js')
type NetworkModule = typeof import('../src/network.js')
type TokenModule = typeof import('../src/resume-token.js')

const goal: Goal = { type: 'timed', label: '⏱ Timed', durationSec: ROUND_DURATION_SEC }

function roundStart(): RoundStartMessage {
  return {
    type: 'ROUND_START',
    matchId: 'match-1',
    seatToken: 'seat-1',
    config: { mode: 'test', goal },
    opponentName: 'Rival',
    vsBot: false,
    serverTime: Date.now(),
    perks: [],
  }
}

function matchResumed(overrides: Partial<MatchResumedMessage> = {}): MatchResumedMessage {
  return { ...roundStart(), type: 'MATCH_RESUMED', ackSeq: 12, countdownSec: 0, ...overrides }
}

function stateUpdate(score: number): StateUpdateMessage {
  return {
    type: 'STATE_UPDATE',
    tick: 40,
    ackSeq: 12,
    player: {
      score,
      resources: { r0: score },
      upgrades: {},
      generators: {},
      pendingAttacks: [],
      meta: { gameSec: 10 },
    },
    opponent: { score: 5, resources: {}, rates: {} },
    timeLeft: 20,
    paused: false,
  }
}

function roundEnd(): RoundEndMessage {
  return {
    type: 'ROUND_END',
    matchId: 'match-1',
    winner: 'player',
    reason: 'quit',
    finalScores: { player: 50, opponent: 5 },
    durationSec: 10,
    stats: { totalClicks: 0, peakCps: 0, upgradesPurchased: [] },
  }
}

// ─── Tests ───────────────────────────────────────────────────────────

describe('resume a match after reconnecting', () => {
  let game: GameModule
  let network: NetworkModule
  let token: TokenModule

  beforeEach(async () => {
    vi.useFakeTimers()
    vi.stubGlobal('sessionStorage', fakeStorage())
    vi.resetModules()
    const shared = await import('@game/shared')
    shared.loadTree('test', testTreeFile)
    network = await import('../src/network.js')
    vi.mocked(network.sendResume).mockClear()
    vi.mocked(network.resetSeq).mockClear()
    vi.mocked(network.sendQuit).mockClear()
    spawnToast.mockClear()
    dismiss.mockClear()
    token = await import('../src/resume-token.js')
    game = await import('../src/game.js')
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  describe('the token', () => {
    it('round-trips a seat and forgets it', () => {
      token.saveResumeToken({ matchId: 'm', seatToken: 's' })
      expect(token.loadResumeToken()).toEqual({ matchId: 'm', seatToken: 's' })
      token.clearResumeToken()
      expect(token.loadResumeToken()).toBeNull()
    })

    it('reads anything that is not a seat as none', () => {
      sessionStorage.setItem('match-seat', '{"matchId":1}')
      expect(token.loadResumeToken()).toBeNull()
      sessionStorage.setItem('match-seat', 'not json')
      expect(token.loadResumeToken()).toBeNull()
    })

    it('is saved when a match starts and dropped when it ends', () => {
      game.handleServerMessage(roundStart())
      expect(token.loadResumeToken()).toEqual({ matchId: 'match-1', seatToken: 'seat-1' })
      vi.advanceTimersByTime(1000)
      game.handleServerMessage(roundEnd())
      expect(token.loadResumeToken()).toBeNull()
    })

    it('is saved by the perk offer, so a reload during the pick resumes too', () => {
      game.handleServerMessage({
        type: 'PERK_OFFER',
        matchId: 'match-1',
        seatToken: 'seat-1',
        mode: 'test',
        opponentName: 'Rival',
        vsBot: false,
        offer: ['a', 'b', 'c'],
        pick: 1,
        preselected: ['b'],
        deadlineSec: 12,
        confirmed: true,
      })
      expect(token.loadResumeToken()).toEqual({ matchId: 'match-1', seatToken: 'seat-1' })
      expect(game.getState().perkPick).toMatchObject({ selected: ['b'], confirmed: true })
    })

    it('is dropped on leaving for the menu', () => {
      game.handleServerMessage(roundStart())
      game.resetForMatch()
      expect(token.loadResumeToken()).toBeNull()
    })
  })

  describe('the resume path', () => {
    it('does nothing without a token', () => {
      expect(game.resumeMatch()).toBe(false)
      expect(network.sendResume).not.toHaveBeenCalled()
      expect(game.getState().screen).toBe('lobby')
    })

    it('asks for the seat and waits on the resuming screen', () => {
      token.saveResumeToken({ matchId: 'match-1', seatToken: 'seat-1' })
      expect(game.resumeMatch()).toBe(true)
      expect(network.sendResume).toHaveBeenCalledWith('match-1', 'seat-1')
      expect(game.getState().screen).toBe('resuming')
    })

    it('restores a reloaded page into the running round, numbering batches from the ack', () => {
      token.saveResumeToken({ matchId: 'match-1', seatToken: 'seat-1' })
      game.resumeMatch()
      game.handleServerMessage(matchResumed())
      game.handleServerMessage(stateUpdate(80))

      const s = game.getState()
      expect(s.screen).toBe('playing')
      expect(s).toMatchObject({ matchId: 'match-1', seatToken: 'seat-1', mode: 'test' })
      expect(s.opponentName).toBe('Rival')
      expect(s.upgrades.length).toBeGreaterThan(0)
      expect(s.player.score).toBe(80)
      expect(s.timeLeft).toBe(20)
      expect(network.resetSeq).toHaveBeenLastCalledWith(12)
      expect(token.loadResumeToken()).toEqual({ matchId: 'match-1', seatToken: 'seat-1' })
    })

    it('keeps what a page that stayed open built up', () => {
      game.handleServerMessage(roundStart())
      vi.advanceTimersByTime(1000)
      game.handleServerMessage({
        ...stateUpdate(30),
        opponent: { score: 5, resources: {}, rates: {}, purchases: [{ t: 3 }] },
      })
      game.resumeMatch()
      game.handleServerMessage(matchResumed())
      expect(game.getState().screen).toBe('playing')
      expect(game.getState().opponentPurchaseFeed).toEqual([{ t: 3 }])
    })

    it('resumes into the countdown when it is still running', () => {
      token.saveResumeToken({ matchId: 'match-1', seatToken: 'seat-1' })
      game.resumeMatch()
      game.handleServerMessage(matchResumed({ countdownSec: 2 }))
      expect(game.getState().screen).toBe('countdown')
      expect(game.getState().countdown).toBe(2)
      vi.advanceTimersByTime(2000)
      expect(game.getState().screen).toBe('playing')
    })

    it('shows the result of a round that ended while away', () => {
      token.saveResumeToken({ matchId: 'match-1', seatToken: 'seat-1' })
      game.resumeMatch()
      game.handleServerMessage(matchResumed())
      game.handleServerMessage(roundEnd())
      expect(game.getState().screen).toBe('ended')
      expect(game.getState().endData?.reason).toBe('quit')
      expect(token.loadResumeToken()).toBeNull()
    })

    it('falls back to the menu when the seat is gone', () => {
      token.saveResumeToken({ matchId: 'match-1', seatToken: 'seat-1' })
      game.resumeMatch()
      game.handleServerMessage({ type: 'RESUME_FAILED' })
      expect(game.getState().screen).toBe('lobby')
      expect(game.getState().matchId).toBeNull()
      expect(token.loadResumeToken()).toBeNull()
    })

    it('gives the match up when another tab took the seat', () => {
      game.handleServerMessage(roundStart())
      game.seatReplaced()
      expect(game.getState().screen).toBe('lobby')
      expect(token.loadResumeToken()).toBeNull()
    })
  })

  describe("the opponent's connection", () => {
    it('puts up a sticky countdown until they come back', () => {
      game.handleServerMessage(roundStart())
      vi.advanceTimersByTime(1000)
      game.handleServerMessage({ type: 'OPPONENT_CONNECTION', connected: false, graceSec: 30 })
      const [text, , opts] = spawnToast.mock.calls[0]
      expect(text).toMatch(/^Rival disconnected — forfeits in/u)
      expect(opts).toMatchObject({ sticky: true })
      expect(opts?.countdown).toBeDefined()
      game.handleServerMessage({ type: 'OPPONENT_CONNECTION', connected: true })
      expect(dismiss).toHaveBeenCalledOnce()
      expect(spawnToast.mock.calls[1][0]).toBe('Rival reconnected')
    })

    it('takes the notice down when the round ends', () => {
      game.handleServerMessage(roundStart())
      vi.advanceTimersByTime(1000)
      game.handleServerMessage({ type: 'OPPONENT_CONNECTION', connected: false, graceSec: 30 })
      game.handleServerMessage(roundEnd())
      expect(dismiss).toHaveBeenCalledOnce()
    })

    it('starts the countdown once play starts when they dropped before it', () => {
      game.handleServerMessage(roundStart())
      game.handleServerMessage({ type: 'OPPONENT_CONNECTION', connected: false, graceSec: 30 })
      expect(spawnToast.mock.calls[0][0]).toBe('Rival disconnected — waiting for them to come back')
      vi.advanceTimersByTime(1000)
      expect(game.getState().screen).toBe('playing')
      expect(dismiss).toHaveBeenCalledOnce()
      expect(spawnToast.mock.calls[1][2]?.countdown).toBeDefined()
    })
  })
})

describe('go back to a room or the queue after reconnecting', () => {
  let game: GameModule
  let network: NetworkModule

  const roomCreated: RoomCreatedMessage = {
    type: 'ROOM_CREATED',
    code: 'ABCDEF',
    settings: {
      mode: 'test',
      goal,
      perkPick: { on: false, pick: 1, offered: 1 },
      visibility: 'private',
    },
    players: ['Me'],
    seatToken: 'room-seat',
  }

  beforeEach(async () => {
    vi.useFakeTimers()
    vi.stubGlobal('sessionStorage', fakeStorage())
    vi.resetModules()
    const shared = await import('@game/shared')
    shared.loadTree('test', testTreeFile)
    network = await import('../src/network.js')
    vi.mocked(network.sendRoomResume).mockClear()
    vi.mocked(network.sendQuickMatch).mockClear()
    spawnToast.mockClear()
    game = await import('../src/game.js')
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  it('asks for the room seat back with its token', () => {
    game.handleServerMessage(roomCreated)
    expect(game.resumeLobby()).toBe(true)
    expect(network.sendRoomResume).toHaveBeenCalledWith('ABCDEF', 'room-seat')
    expect(game.getState().screen).toBe('room')
  })

  it('goes to the Rooms screen, saying why, when the seat is gone', () => {
    game.handleServerMessage(roomCreated)
    game.resumeLobby()
    game.handleServerMessage({ type: 'ROOM_ERROR', reason: 'seat_lost' })
    const state = game.getState()
    expect(state.screen).toBe('browse')
    expect(state.roomError).toBe('seat_lost')
    expect(state.roomCode).toBeNull()
    expect(state.roomSeatToken).toBeNull()
  })

  it('takes the seat back as host, with the guest still away', () => {
    game.handleServerMessage(roomCreated)
    game.resumeLobby()
    game.handleServerMessage({
      ...roomCreated,
      players: ['Me', 'Guest'],
      opponentAway: true,
    })
    const state = game.getState()
    expect(state.screen).toBe('room')
    expect(state.isRoomCreator).toBe(true)
    expect(state.roomPlayers).toEqual(['Me', 'Guest'])
    expect(state.roomOpponentAway).toBe(true)
  })

  it('tracks the other player dropping and coming back', () => {
    game.handleServerMessage({ ...roomCreated, players: ['Me', 'Guest'] })
    game.handleServerMessage({ type: 'ROOM_PLAYER_CONNECTION', name: 'Guest', connected: false })
    expect(game.getState().roomOpponentAway).toBe(true)
    game.handleServerMessage({ type: 'ROOM_PLAYER_CONNECTION', name: 'Guest', connected: true })
    expect(game.getState().roomOpponentAway).toBe(false)
    game.handleServerMessage({ type: 'ROOM_PLAYER_CONNECTION', name: 'Guest', connected: false })
    game.handleServerMessage({ type: 'ROOM_PLAYER_LEFT', name: 'Guest', promoted: false })
    expect(game.getState().roomOpponentAway).toBe(false)
  })

  it('gives the room up when another tab took the seat', () => {
    game.handleServerMessage(roomCreated)
    game.seatReplaced()
    expect(game.getState().screen).toBe('browse')
    expect(game.resumeLobby()).toBe(false)
    expect(spawnToast.mock.calls[0][0]).toBe('This room continued in another tab')
  })

  it('joins the quick-match queue again on the goal it waited on, under the same ticket', () => {
    game.setQuickGoal('random')
    game.quickMatch()
    const ticket = vi.mocked(network.sendQuickMatch).mock.calls[0][2]
    expect(ticket).toMatch(/^[0-9a-f]{32}$/u)
    vi.mocked(network.sendQuickMatch).mockClear()
    expect(game.resumeLobby()).toBe(true)
    expect(network.sendQuickMatch).toHaveBeenCalledWith('', 'random', ticket)
    expect(game.getState().screen).toBe('waiting')
  })

  it('takes a fresh ticket for each stay in the queue', () => {
    game.quickMatch()
    game.cancelQueue()
    game.quickMatch()
    const [first, second] = vi.mocked(network.sendQuickMatch).mock.calls.map((c) => c[2])
    expect(first).not.toBe(second)
  })

  it('calls off a rematch wait, which the server dropped with the connection', () => {
    game.handleServerMessage(roundStart())
    game.handleServerMessage(roundEnd())
    game.rematch()
    expect(game.getState().screen).toBe('waiting')
    expect(game.resumeLobby()).toBe(false)
    expect(game.getState().screen).toBe('lobby')
    expect(spawnToast.mock.calls.at(-1)?.[0]).toMatch(/rematch was called off/u)
  })

  it('has nothing to resume from the menu', () => {
    expect(game.resumeLobby()).toBe(false)
    expect(network.sendRoomResume).not.toHaveBeenCalled()
    expect(network.sendQuickMatch).not.toHaveBeenCalled()
  })
})
