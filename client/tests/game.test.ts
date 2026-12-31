import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Goal, RoundEndMessage, RoundStartMessage, StateUpdateMessage } from '@game/shared'
import {
  COUNTDOWN_SEC,
  getAvailableUpgrades,
  getAttackPrepareCost,
  NEUTRAL_ATTACK_PARAMS,
  getModeDefinition,
  isMaxed,
  isUnlimited,
  ROUND_DURATION_SEC,
} from '@game/shared'
import testTreeFile from '@game/shared/test-trees/test.json'

// ─── Module-level mocks ──────────────────────────────────────────────

// Mock network.ts — game.ts imports getSeq, queueAction, resetSeq, send* from it.
vi.mock('../src/network.js', () => {
  let seq = 0
  return {
    getSeq: vi.fn(() => seq),
    queueAction: vi.fn(),
    resetSeq: vi.fn(() => {
      seq = 0
    }),
    sendQuickMatch: vi.fn(() => true),
    sendRoomCreate: vi.fn(() => true),
    sendRoomJoin: vi.fn(() => true),
    sendRoomBrowse: vi.fn(() => true),
    sendRoomStart: vi.fn(),
    sendRoomUpdate: vi.fn(),
    sendQuit: vi.fn(() => true),
    flushBatch: vi.fn(),
    sendPause: vi.fn(),
    sendUnpause: vi.fn(),
    sendBotRequest: vi.fn(),
    sendRematch: vi.fn(() => true),
  }
})

// ─── Helpers ─────────────────────────────────────────────────────────

type GameModule = typeof import('../src/game.js')

async function loadGame(): Promise<GameModule> {
  vi.resetModules()
  // resetModules wipes the runtime mode registry — re-register the tree on the
  // fresh module instance before importing code that reads it.
  const shared = await import('@game/shared')
  shared.loadTree('test', testTreeFile)
  return await import('../src/game.js')
}

const defaultTimedGoal: Goal = { type: 'timed', label: '⏱ Timed', durationSec: ROUND_DURATION_SEC }

const testDef = getModeDefinition('test')

function makeRoundStart(overrides: Partial<RoundStartMessage> = {}): RoundStartMessage {
  return {
    type: 'ROUND_START',
    matchId: 'test-match',
    seatToken: 'test-seat',
    config: { mode: 'test', goal: defaultTimedGoal },
    opponentName: '',
    vsBot: false,
    serverTime: Date.now(),
    perks: [],
    ...overrides,
  }
}

const defaultUpgrades: Record<string, number> = {
  'sh-unlock': 0,
  'sc-unlock': 0,
}

function makeStateUpdate(overrides: Partial<StateUpdateMessage> = {}): StateUpdateMessage {
  return {
    type: 'STATE_UPDATE',
    tick: 1,
    ackSeq: 0,
    player: {
      score: 0,
      resources: { r0: 0 },
      upgrades: { ...defaultUpgrades },
      generators: {},
      pendingAttacks: [],
      meta: {},
    },
    opponent: {
      score: 0,
      resources: { r0: 0 },
      rates: {},
    },
    timeLeft: 55,
    paused: false,
    ...overrides,
  }
}

function makeRoundEnd(overrides: Partial<RoundEndMessage> = {}): RoundEndMessage {
  return {
    type: 'ROUND_END',
    winner: 'player',
    reason: 'complete',
    matchId: 'test-match',
    finalScores: { player: 42, opponent: 10 },
    durationSec: 60,
    stats: { totalClicks: 30, peakCps: 8, upgradesPurchased: [] },
    ...overrides,
  }
}

/** Advance into the 'playing' state by sending ROUND_START + ticking through countdown. */
function enterPlaying(game: GameModule): void {
  game.handleServerMessage(makeRoundStart())
  advancePastCountdown()
}

/** Enter test-mode playing state. */
function enterTestPlaying(game: GameModule): void {
  game.handleServerMessage(
    makeRoundStart({
      config: { mode: 'test', goal: defaultTimedGoal },
    }),
  )
  advancePastCountdown()
}

/**
 * Tick through the countdown into the playing phase. The countdown interval
 * fires once per second and always needs at least one tick to transition (it
 * decrements then checks `<= 0`), so advance at least 1s even when
 * `COUNTDOWN_SEC` is 0.
 */
function advancePastCountdown(): void {
  vi.advanceTimersByTime(Math.max(COUNTDOWN_SEC, 1) * 1000)
}

// ─── Tests ───────────────────────────────────────────────────────────

describe('game.ts', () => {
  let game: GameModule

  beforeEach(async () => {
    vi.useFakeTimers()
    game = await loadGame()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  // ── Initial state ────────────────────────────────────────────────

  describe('initial state', () => {
    it('starts on the lobby screen', () => {
      expect(game.getState().screen).toBe('lobby')
    })

    it('has zeroed player state', () => {
      const s = game.getState()
      expect(s.player.score).toBe(0)
    })
  })

  describe('SERVER_STATUS', () => {
    it('stores the counts and calls the status handler, not a full render', () => {
      const onChange = vi.fn()
      const onStatus = vi.fn()
      game.setStateChangeHandler(onChange)
      game.setServerStatusHandler(onStatus)
      game.handleServerMessage({
        type: 'SERVER_STATUS',
        activeRooms: 2,
        onlinePlayers: 7,
        queuedGoals: ['timed'],
      })
      expect(game.getState().onlinePlayers).toBe(7)
      expect(game.getState().queuedGoals).toEqual(['timed'])
      expect(game.getState().serverActiveRooms).toBe(2)
      expect(onStatus).toHaveBeenCalledOnce()
      expect(onChange).not.toHaveBeenCalled()
    })
  })

  // ── quickMatch → waiting ─────────────────────────────────────────

  describe('quickMatch', () => {
    it('transitions from lobby to waiting', () => {
      game.quickMatch()
      expect(game.getState().screen).toBe('waiting')
    })

    it('is a no-op outside lobby', () => {
      game.quickMatch()
      game.quickMatch() // already on waiting screen
      expect(game.getState().screen).toBe('waiting')
    })

    it('stays on lobby when WebSocket is not connected', async () => {
      const { sendQuickMatch } = await import('../src/network.js')
      vi.mocked(sendQuickMatch).mockReturnValueOnce(false) // simulate disconnected
      game.quickMatch()
      expect(game.getState().screen).toBe('lobby')
    })
  })

  // ── ROUND_START → countdown ──────────────────────────────────────

  describe('ROUND_START', () => {
    it('resolves a pending room join when a full room starts directly', () => {
      const resolved = vi.fn()
      game.setRoomJoinResolvedCallback(resolved)

      game.handleServerMessage(makeRoundStart())

      expect(resolved).toHaveBeenCalledOnce()
    })

    it('transitions to countdown screen', () => {
      game.handleServerMessage(makeRoundStart())
      expect(game.getState().screen).toBe('countdown')
    })

    it('stores matchId and upgrade definitions', () => {
      game.handleServerMessage(makeRoundStart({ matchId: 'm-123' }))
      const s = game.getState()
      expect(s.matchId).toBe('m-123')
      // Upgrades are derived from the registered tree for this goal (the timed
      // goal excludes the buy-upgrade trophy), not copied off the wire.
      expect(s.upgrades.length).toBe(getAvailableUpgrades(testDef, defaultTimedGoal).length)
    })

    it('counts down from COUNTDOWN_SEC to playing', () => {
      game.handleServerMessage(makeRoundStart())
      expect(game.getState().countdown).toBe(COUNTDOWN_SEC)

      for (let i = COUNTDOWN_SEC - 1; i >= 1; i--) {
        vi.advanceTimersByTime(1000)
        expect(game.getState().countdown).toBe(i)
        expect(game.getState().screen).toBe('countdown')
      }

      vi.advanceTimersByTime(1000)
      expect(game.getState().screen).toBe('playing')
    })

    it('derives upgrades from the registered tree with unlimited limits intact', () => {
      // The client derives upgrades from its own registered tree rather than the
      // wire, so `Infinity` purchase limits survive (they would otherwise be
      // mangled to `null` by JSON transport) and are never treated as maxed.
      const unlimitedId = testDef.upgrades.find(isUnlimited)!.id
      game.handleServerMessage(makeRoundStart())
      const stored = game.getState().upgrades.find((u) => u.id === unlimitedId)!
      expect(stored.purchaseLimit).toBe(Infinity)
      expect(isUnlimited(stored)).toBe(true)
      const player = game.getState().player
      expect(isMaxed(player, testDef, stored)).toBe(false)
      expect(
        isMaxed({ ...player, upgrades: { ...player.upgrades, [unlimitedId]: 5 } }, testDef, stored),
      ).toBe(false)
    })
  })

  // ── Clicks (optimistic) ──────────────────────────────────────────

  describe('doClick', () => {
    it('is a no-op outside playing screen', () => {
      // Still on 'lobby'
      game.doClick()
      expect(game.getState().player.score).toBe(0)
    })

    it('is a no-op while clicking is locked', () => {
      enterTestPlaying(game)
      expect(game.getState().screen).toBe('playing')
      game.handleServerMessage(makeStateUpdate()) // sc-unlock: 0

      game.doClick()
      expect(game.getState().player.score).toBe(0)
    })
  })

  // ── Purchases (optimistic) ───────────────────────────────────────

  describe('doBuy', () => {
    it('is a no-op outside playing screen', () => {
      game.doBuy('u1')
      expect(game.getState().player.upgrades.u1).toBeUndefined()
    })
  })

  describe('doBuyGeneratorMax', () => {
    it('buys the maximum affordable generators and queues actions', async () => {
      enterTestPlaying(game)
      game.handleServerMessage(
        makeStateUpdate({
          ackSeq: 0,
          player: {
            score: 0,
            resources: { r1: 100 },
            // g0 is gated behind the g1-g2 upgrade; grant it so buy-max applies.
            upgrades: { ...defaultUpgrades, 'g1-g2': 1 },
            generators: {},
            pendingAttacks: [],
            meta: {},
          },
          opponent: {
            score: 0,
            resources: { r0: 0 },
            rates: {},
          },
          timeLeft: 55,
        }),
      )

      const { queueAction } = await import('../src/network.js')
      vi.mocked(queueAction).mockClear()

      game.doBuyGeneratorMax('g0')
      const s = game.getState()
      const count = s.player.generators.g0

      expect(count).toBeGreaterThan(0)
      expect(s.player.resources.r1).toBeLessThan(100)
      expect(vi.mocked(queueAction)).toHaveBeenCalledTimes(count)
    })
  })

  describe('doSellGenerator', () => {
    it('sells a generator optimistically and queues a sell action', async () => {
      enterTestPlaying(game)
      game.handleServerMessage(
        makeStateUpdate({
          ackSeq: 0,
          player: {
            score: 0,
            resources: { r1: 0 },
            upgrades: { ...defaultUpgrades, 'g1-g2': 1 },
            generators: { g0: 1 },
            pendingAttacks: [],
            meta: {},
          },
          opponent: {
            score: 0,
            resources: { r0: 0 },
            rates: {},
          },
          timeLeft: 55,
        }),
      )

      const { queueAction } = await import('../src/network.js')
      vi.mocked(queueAction).mockClear()

      game.doSellGenerator('g0')

      const s = game.getState()
      expect(s.player.generators.g0).toBe(0)
      expect(s.player.resources.r1).toBeGreaterThan(0)
      expect(vi.mocked(queueAction)).toHaveBeenCalledTimes(1)
      expect(vi.mocked(queueAction)).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'sell_generator', generatorId: 'g0' }),
      )
    })

    it('replays an unacked sell action on top of server state', () => {
      enterTestPlaying(game)
      game.handleServerMessage(
        makeStateUpdate({
          ackSeq: 0,
          player: {
            score: 0,
            resources: { r1: 0 },
            upgrades: { ...defaultUpgrades, 'g1-g2': 1 },
            generators: { g0: 1 },
            pendingAttacks: [],
            meta: {},
          },
          opponent: {
            score: 0,
            resources: { r0: 0 },
            rates: {},
          },
          timeLeft: 55,
        }),
      )

      game.doSellGenerator('g0')
      expect(game.getState().player.generators.g0).toBe(0)
      expect(game.getState().player.resources.r1).toBeGreaterThan(0)

      game.handleServerMessage(
        makeStateUpdate({
          ackSeq: 0,
          player: {
            score: 0,
            resources: { r1: 0 },
            upgrades: { ...defaultUpgrades, 'g1-g2': 1 },
            generators: { g0: 1 },
            pendingAttacks: [],
            meta: {},
          },
          opponent: {
            score: 0,
            resources: { r0: 0 },
            rates: {},
          },
          timeLeft: 54,
        }),
      )

      const s = game.getState()
      expect(s.player.generators.g0).toBe(0)
      expect(s.player.resources.r1).toBeGreaterThan(0)
    })
  })

  // ── Active attacks (optimistic) ──────────────────────────────────

  describe('doActivateAttack', () => {
    // Resolve the (flattened) upgrade ids that gate the attack panel and a0, so
    // the test tracks the tree rather than hard-coding authoring ids.
    const panelUpgrade = testDef.upgrades.find((u) =>
      u.effects?.some(
        (e) => e.type === 'panelUnlock' && (e as { panel?: string }).panel === 'attack',
      ),
    )!
    const a0Upgrade = testDef.upgrades.find((u) =>
      u.effects?.some(
        (e) => e.type === 'unlockAttack' && (e as { attack?: string }).attack === 'a0',
      ),
    )!

    /** a0's authored Wood prepare cost, read from the tree rather than pinned here. */
    const woodCost = getAttackPrepareCost(
      testDef.attacks.find((a) => a.id === 'a0')!,
      NEUTRAL_ATTACK_PARAMS,
    ).r0
    /** Wood held by an armed player: the cost over again, so a strike leaves a remainder. */
    const armedWood = woodCost * 2

    /** A player snapshot that has the panel + a0 unlocked and enough Wood to arm. */
    function armedPlayer(): StateUpdateMessage['player'] {
      return {
        score: 0,
        resources: { r0: armedWood },
        upgrades: { ...defaultUpgrades, [panelUpgrade.id]: 1, [a0Upgrade.id]: 1 },
        generators: {},
        pendingAttacks: [],
        meta: { gameSec: 5 },
      }
    }

    it('activates optimistically, deducts the prepare cost, and queues an action', async () => {
      enterTestPlaying(game)
      game.handleServerMessage(makeStateUpdate({ ackSeq: 0, player: armedPlayer() }))

      const { queueAction } = await import('../src/network.js')
      vi.mocked(queueAction).mockClear()

      game.doActivateAttack('a0')

      const s = game.getState()
      expect(s.player.pendingAttacks).toHaveLength(1)
      expect(s.player.pendingAttacks[0]?.attack).toBe('a0')
      expect(s.player.resources.r0).toBe(armedWood - woodCost)
      expect(vi.mocked(queueAction)).toHaveBeenCalledTimes(1)
      expect(vi.mocked(queueAction)).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'activate_attack', attackId: 'a0' }),
      )
    })

    it('is a no-op when the prepare cost is unaffordable', async () => {
      enterTestPlaying(game)
      game.handleServerMessage(
        makeStateUpdate({
          ackSeq: 0,
          player: { ...armedPlayer(), resources: { r0: Math.max(0, woodCost - 1) } },
        }),
      )

      const { queueAction } = await import('../src/network.js')
      vi.mocked(queueAction).mockClear()

      game.doActivateAttack('a0')

      expect(game.getState().player.pendingAttacks).toHaveLength(0)
      expect(vi.mocked(queueAction)).not.toHaveBeenCalled()
    })

    it('replays an unacked activation on top of server state', () => {
      enterTestPlaying(game)
      game.handleServerMessage(makeStateUpdate({ ackSeq: 0, player: armedPlayer() }))

      game.doActivateAttack('a0')
      expect(game.getState().player.pendingAttacks).toHaveLength(1)

      // A server snapshot that still hasn't acked the activation — it must be
      // re-applied so the pending strike doesn't flicker away.
      game.handleServerMessage(makeStateUpdate({ ackSeq: 0, player: armedPlayer() }))
      const s = game.getState()
      expect(s.player.pendingAttacks).toHaveLength(1)
      expect(s.player.resources.r0).toBe(armedWood - woodCost)
    })

    /** The armed player, with a0 resting until game second `untilSec`. */
    function restingPlayer(untilSec: number): StateUpdateMessage['player'] {
      return { ...armedPlayer(), cooldowns: [{ kind: 'attack', id: 'a0', untilSec }] }
    }

    it('refuses to predict an activation while the attack is cooling down', async () => {
      enterTestPlaying(game)
      game.handleServerMessage(makeStateUpdate({ ackSeq: 0, player: restingPlayer(9) }))
      const { queueAction } = await import('../src/network.js')
      vi.mocked(queueAction).mockClear()

      game.doActivateAttack('a0')

      expect(game.getState().player.pendingAttacks).toHaveLength(0)
      expect(game.getState().player.resources.r0).toBe(armedWood)
      expect(vi.mocked(queueAction)).not.toHaveBeenCalled()
    })

    it('predicts the activation once the rest has lifted', () => {
      enterTestPlaying(game)
      // gameSec 5, rest lifted at 5.
      game.handleServerMessage(makeStateUpdate({ ackSeq: 0, player: restingPlayer(5) }))
      game.doActivateAttack('a0')
      expect(game.getState().player.pendingAttacks).toHaveLength(1)
    })

    it('drops a replayed activation the snapshot’s cooldown refuses, and keeps the cooldown', () => {
      enterTestPlaying(game)
      game.handleServerMessage(makeStateUpdate({ ackSeq: 0, player: armedPlayer() }))
      game.doActivateAttack('a0')
      expect(game.getState().player.pendingAttacks).toHaveLength(1)

      // The server has not seen the activation, but reports a0 resting — the
      // replay must be refused rather than shown until the next snapshot.
      game.handleServerMessage(makeStateUpdate({ ackSeq: 0, player: restingPlayer(9) }))
      const s = game.getState()
      expect(s.player.pendingAttacks).toHaveLength(0)
      expect(s.player.resources.r0).toBe(armedWood)
      expect(s.player.cooldowns).toEqual([{ kind: 'attack', id: 'a0', untilSec: 9 }])
    })
  })

  describe('doActivatePact', () => {
    const PACT = 'p-accord'
    const SIGN = 'sign-p-accord'

    /**
     * Re-register the test mode with one active pact (300 r0, 2s to prepare, 15s,
     * 45s rest) and the
     * upgrade that signs it, on the module instance `game.ts` reads from.
     */
    async function withActivePact(): Promise<void> {
      const shared = await import('@game/shared')
      const base = shared.getModeDefinition('test')
      shared.registerMode('test', {
        ...base,
        pacts: [
          ...base.pacts,
          {
            id: PACT,
            kind: 'active',
            activationCost: { r0: { baseCost: 300 } },
            prepareTimeSec: 2,
            durationSec: 15,
            cooldownSec: 45,
            effects: [
              {
                type: 'mirrorStatModifier',
                source: 'r0',
                field: 'r0',
                stage: 'additive',
                perUnit: 1,
              },
            ],
          },
        ],
        upgrades: [
          ...base.upgrades,
          {
            id: SIGN,
            category: base.upgrades[0].category,
            cost: [{}],
            purchaseLimit: 1,
            effects: [{ type: 'unlockPact', pact: PACT }],
          },
        ],
      })
    }

    /** A snapshot of a signer at game second 5 holding 1000 r0. */
    function signerSnapshot(
      patch: Partial<StateUpdateMessage['player']> = {},
      ackSeq = 0,
    ): StateUpdateMessage {
      return makeStateUpdate({
        ackSeq,
        player: {
          score: 0,
          resources: { r0: 1000 },
          upgrades: { ...defaultUpgrades, [SIGN]: 1 },
          generators: {},
          pendingAttacks: [],
          meta: { gameSec: 5 },
          ...patch,
        },
      })
    }

    it('predicts the activation: pays, schedules the window, stamps the rest, queues the action', async () => {
      await withActivePact()
      enterTestPlaying(game)
      game.handleServerMessage(signerSnapshot())
      const { queueAction } = await import('../src/network.js')
      vi.mocked(queueAction).mockClear()

      game.doActivatePact(PACT)

      const p = game.getState().player
      expect(p.resources.r0).toBe(700)
      // Signed at 5: preparing until 7, open until 22, resting until 67.
      expect(p.activePacts).toEqual([{ pact: PACT, opensAtSec: 7, expiresAtSec: 22 }])
      expect(p.cooldowns).toEqual([{ kind: 'pact', id: PACT, untilSec: 67 }])
      expect(vi.mocked(queueAction)).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'activate_pact', pactId: PACT }),
      )
    })

    it('refuses while the pact is cooling down, however rich the signer is', async () => {
      await withActivePact()
      enterTestPlaying(game)
      game.handleServerMessage(
        signerSnapshot({
          resources: { r0: 1e9 },
          cooldowns: [{ kind: 'pact', id: PACT, untilSec: 30 }],
        }),
      )
      const { queueAction } = await import('../src/network.js')
      vi.mocked(queueAction).mockClear()

      game.doActivatePact(PACT)

      expect(game.getState().player.activePacts).toBeUndefined()
      expect(vi.mocked(queueAction)).not.toHaveBeenCalled()
    })

    it('keeps the enemy’s gift windows and the incoming click rate from each snapshot', () => {
      enterTestPlaying(game)
      const window = { pact: 'p-accord', opensAtSec: 0, expiresAtSec: 20 }
      game.handleServerMessage(
        makeStateUpdate({
          opponent: {
            score: 0,
            resources: {},
            rates: {},
            pacts: ['p-accord'],
            pactWindows: [window],
          },
          incomingAutoClicksPerSec: 3,
        }),
      )
      expect(game.getState().opponentPactWindows).toEqual([window])
      expect(game.getState().incomingAutoClicksPerSec).toBe(3)
      // Replaced, not accumulated: a quiet snapshot clears both.
      game.handleServerMessage(makeStateUpdate())
      expect(game.getState().opponentPactWindows).toEqual([])
      expect(game.getState().incomingAutoClicksPerSec).toBe(0)
    })

    it('replays an unacked activation on the next snapshot, and drops one it refuses', async () => {
      await withActivePact()
      enterTestPlaying(game)
      game.handleServerMessage(signerSnapshot())
      game.doActivatePact(PACT)

      // Not yet acked: the window must survive reconciliation, paid once.
      game.handleServerMessage(signerSnapshot())
      expect(game.getState().player.activePacts).toEqual([
        { pact: PACT, opensAtSec: 7, expiresAtSec: 22 },
      ])
      expect(game.getState().player.resources.r0).toBe(700)

      // A snapshot that can no longer afford it: the replay is refused.
      game.handleServerMessage(signerSnapshot({ resources: { r0: 100 } }))
      expect(game.getState().player.activePacts).toBeUndefined()
      expect(game.getState().player.resources.r0).toBe(100)
    })
  })

  describe('doClaimMilestone', () => {
    /** A snapshot of a player who has earned `earned` r0. */
    function earnerSnapshot(earned: number): StateUpdateMessage {
      return makeStateUpdate({
        player: {
          score: earned,
          resources: { r0: 0 },
          upgrades: { ...defaultUpgrades },
          generators: {},
          pendingAttacks: [],
          meta: { gameSec: 5 },
          earned: { r0: earned },
        },
      })
    }

    it('predicts a met claim and queues it', async () => {
      enterTestPlaying(game)
      game.handleServerMessage(earnerSnapshot(100))
      const { queueAction } = await import('../src/network.js')
      vi.mocked(queueAction).mockClear()

      game.doClaimMilestone('earn-r0')

      expect(game.getState().player.milestones).toEqual(['earn-r0'])
      expect(vi.mocked(queueAction)).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'claim_milestone', milestoneId: 'earn-r0' }),
      )
    })

    it('refuses a claim whose condition is not met', async () => {
      enterTestPlaying(game)
      game.handleServerMessage(earnerSnapshot(99))
      const { queueAction } = await import('../src/network.js')
      vi.mocked(queueAction).mockClear()

      game.doClaimMilestone('earn-r0')

      expect(game.getState().player.milestones).toBeUndefined()
      expect(vi.mocked(queueAction)).not.toHaveBeenCalled()
    })

    it('replays an unacked claim on the next snapshot, without touching the snapshot', () => {
      enterTestPlaying(game)
      game.handleServerMessage(earnerSnapshot(100))
      game.doClaimMilestone('earn-r0')

      const next = earnerSnapshot(120)
      game.handleServerMessage(next)
      expect(game.getState().player.milestones).toEqual(['earn-r0'])
      expect(game.getState().player.earned).toEqual({ r0: 120 })
      expect(next.player.milestones).toBeUndefined()
    })

    /** A snapshot of a player with `patch` on a bare test-mode state. */
    function snapshot(patch: Record<string, unknown>): StateUpdateMessage {
      return makeStateUpdate({
        player: {
          score: 0,
          resources: { r0: 0 },
          upgrades: { ...defaultUpgrades },
          generators: {},
          pendingAttacks: [],
          meta: { gameSec: 5 },
          ...patch,
        },
      })
    }

    it('predicts a grant with the claim', () => {
      enterTestPlaying(game)
      game.handleServerMessage(snapshot({ counts: { clicks: 3 } }))
      game.doClaimMilestone('click-grant')
      const { player } = game.getState()
      expect(player.resources.r0).toBe(40)
      expect(player.earned?.r0).toBe(40)
      expect(player.generators.g0).toBe(1)
    })

    it('counts predicted clicks, and replays them on top of the snapshot', () => {
      enterTestPlaying(game)
      // Clicking unlocked (`sc-unlock`).
      const unlocked = { upgrades: { ...defaultUpgrades, 'sc-unlock': 1 }, counts: { clicks: 1 } }
      game.handleServerMessage(snapshot(unlocked))
      game.doClick()
      game.doClick()
      expect(game.getState().player.counts?.clicks).toBe(3)
      game.handleServerMessage(snapshot(unlocked))
      expect(game.getState().player.counts?.clicks).toBe(3)
    })

    it('claims a race only once the server has settled it for the player', () => {
      enterTestPlaying(game)
      game.handleServerMessage(snapshot({ counts: { clicks: 5 } }))
      game.doClaimMilestone('race-clicks')
      expect(game.getState().player.milestones).toBeUndefined()
      game.handleServerMessage(
        snapshot({ counts: { clicks: 5 }, races: { won: ['race-clicks'], lost: [] } }),
      )
      game.doClaimMilestone('race-clicks')
      expect(game.getState().player.milestones).toEqual(['race-clicks'])
    })
  })

  describe('STATE_UPDATE', () => {
    it('adopts server state when no pending actions', () => {
      enterPlaying(game)
      game.handleServerMessage(
        makeStateUpdate({
          ackSeq: 0,
          player: {
            score: 5,
            resources: { r0: 5 },
            upgrades: { ...defaultUpgrades },
            generators: {},
            pendingAttacks: [],
            meta: {},
          },
          opponent: {
            score: 3,
            resources: { r0: 3 },
            rates: {},
          },
          timeLeft: 50,
        }),
      )

      const s = game.getState()
      expect(s.player.score).toBe(5)
      expect(s.opponent.score).toBe(3)
      expect(s.timeLeft).toBe(50)
    })

    it('stores incoming debuffs and clears them on the next debuff-free update', () => {
      enterPlaying(game)
      game.handleServerMessage(
        makeStateUpdate({
          debuffs: [{ stage: 'multiplicative', field: 'r0', value: 0.9 }],
        }),
      )
      expect(game.getState().debuffs).toEqual([
        { stage: 'multiplicative', field: 'r0', value: 0.9 },
      ])

      // An update without `debuffs` resets to empty (no lingering debuff).
      game.handleServerMessage(makeStateUpdate())
      expect(game.getState().debuffs).toEqual([])
    })

    it('resets debuffs at the start of a new round', () => {
      enterPlaying(game)
      game.handleServerMessage(
        makeStateUpdate({
          debuffs: [{ stage: 'multiplicative', field: 'r0', value: 0.9 }],
        }),
      )
      expect(game.getState().debuffs).toHaveLength(1)

      game.handleServerMessage(makeRoundStart())
      expect(game.getState().debuffs).toEqual([])
    })

    it('drops acknowledged batches', () => {
      enterTestPlaying(game)
      // Give currency and make an optimistic purchase
      game.handleServerMessage(
        makeStateUpdate({
          ackSeq: 0,
          player: {
            score: 50,
            resources: { r0: 50 },
            upgrades: { ...defaultUpgrades },
            generators: {},
            pendingAttacks: [],
            meta: {},
          },
        }),
      )
      game.doBuy('sc-unlock') // costs 50, optimistic

      // Server acks all pending batches and reports the post-purchase state
      game.handleServerMessage(
        makeStateUpdate({
          ackSeq: 999, // acks everything
          player: {
            score: 50,
            resources: { r0: 0 },
            upgrades: { ...defaultUpgrades, 'sc-unlock': 1 },
            generators: {},
            pendingAttacks: [],
            meta: {},
          },
        }),
      )

      // No pending → adopts server state exactly
      expect(game.getState().player.resources.r0).toBe(0)
      expect(game.getState().player.upgrades['sc-unlock']).toBe(1)
    })

    it('replays unacked purchases on top of server state', () => {
      enterPlaying(game)

      // Give the player enough currency via server state
      game.handleServerMessage(
        makeStateUpdate({
          ackSeq: 0,
          player: {
            score: 50,
            resources: { r0: 50 },
            upgrades: { ...defaultUpgrades },
            generators: {},
            pendingAttacks: [],
            meta: {},
          },
        }),
      )

      // Buy sc-unlock (costs 50) — optimistic
      game.doBuy('sc-unlock')
      expect(game.getState().player.upgrades['sc-unlock']).toBe(1)
      expect(game.getState().player.resources.r0).toBe(0)

      // Server sends update that hasn't seen the buy yet (ackSeq=0)
      game.handleServerMessage(
        makeStateUpdate({
          ackSeq: 0,
          player: {
            score: 55,
            resources: { r0: 55 },
            upgrades: { ...defaultUpgrades },
            generators: {},
            pendingAttacks: [],
            meta: {},
          },
        }),
      )

      // Pending purchase should be replayed on top of server state
      expect(game.getState().player.upgrades['sc-unlock']).toBe(1)
      expect(game.getState().player.resources.r0).toBe(5) // 55 - 50
    })

    it('replays unacked highlight on top of server state', () => {
      enterTestPlaying(game)

      // Give player the highlight-unlock upgrade so setHighlight works
      game.handleServerMessage(
        makeStateUpdate({
          player: {
            score: 5,
            resources: { r0: 5, r1: 5 },
            upgrades: { 'sh-unlock': 1 },
            generators: {},
            pendingAttacks: [],
            meta: { highlight: 'r0' },
          },
        }),
      )

      game.setHighlight('r1')
      expect(game.getState().player.meta.highlight).toBe('r1')

      // Server sends update that still shows old highlight
      game.handleServerMessage(
        makeStateUpdate({
          ackSeq: 0,
          player: {
            score: 5,
            resources: { r0: 5, r1: 5 },
            upgrades: { 'sh-unlock': 1 },
            generators: {},
            pendingAttacks: [],
            meta: { highlight: 'r0' },
          },
        }),
      )

      // Pending highlight should be replayed
      expect(game.getState().player.meta.highlight).toBe('r1')
      // …but the confirmed highlight is still the server's.
      expect(game.getConfirmedHighlight()).toBe('r0')
    })

    it('replays an unacked highlight release on top of server state', () => {
      enterTestPlaying(game)

      const serverPlayer = {
        score: 5,
        resources: { r0: 5, r1: 5 },
        upgrades: { 'sh-unlock': 1 },
        generators: {},
        pendingAttacks: [],
        meta: { highlight: 'r0' },
      }
      game.handleServerMessage(makeStateUpdate({ player: serverPlayer }))

      game.setHighlight(null)
      expect(game.getState().player.meta.highlight).toBeNull()

      // A snapshot that predates the release must not resurrect the old
      // selection — the replay has to re-apply the release, not just switches.
      game.handleServerMessage(makeStateUpdate({ ackSeq: 0, player: serverPlayer }))
      expect(game.getState().player.meta.highlight).toBeNull()
    })
  })

  // ── A strike that moves the highlight ────────────────────────────

  describe('highlight moved by an enemy strike', () => {
    const highlightPlayer = (highlight: string | null) => ({
      score: 5,
      resources: { r0: 5, r1: 5 },
      upgrades: { 'sh-unlock': 1 },
      generators: {},
      pendingAttacks: [],
      meta: { highlight },
    })
    const moved = (to: string) =>
      [{ attack: 'misdirection', direction: 'incoming', kind: 'highlight', to, t: 5 }] as const

    it("adopts the server's moved highlight once the player's own switch is acked", () => {
      enterTestPlaying(game)
      game.handleServerMessage(makeStateUpdate({ player: highlightPlayer('r0') }))

      // The player's switch (batch 1) reached the server before the strike,
      // which then moved the highlight on: the acked switch must not be
      // replayed over the server's answer.
      game.setHighlight('r1')
      game.handleServerMessage(
        makeStateUpdate({
          ackSeq: 1,
          player: highlightPlayer('r0'),
          attackEvents: [...moved('r0')],
        }),
      )
      expect(game.getState().player.meta.highlight).toBe('r0')
      expect(game.getConfirmedHighlight()).toBe('r0')
    })

    it('keeps a switch the player made after the strike, until the server acks it', () => {
      enterTestPlaying(game)
      game.handleServerMessage(makeStateUpdate({ player: highlightPlayer('r1') }))

      // The strike moves the highlight r1 → r0.
      game.handleServerMessage(
        makeStateUpdate({
          ackSeq: 0,
          player: highlightPlayer('r0'),
          attackEvents: [...moved('r0')],
        }),
      )
      expect(game.getState().player.meta.highlight).toBe('r0')

      // The player switches straight back (batch 1, not yet acked)…
      game.setHighlight('r1')
      expect(game.getState().player.meta.highlight).toBe('r1')

      // …so a snapshot from before the server saw it must not flicker the
      // highlight back to where the strike left it.
      game.handleServerMessage(makeStateUpdate({ ackSeq: 0, player: highlightPlayer('r0') }))
      expect(game.getState().player.meta.highlight).toBe('r1')
      expect(game.getConfirmedHighlight()).toBe('r0')

      // Once acked, the server's state carries it and nothing is replayed.
      game.handleServerMessage(makeStateUpdate({ ackSeq: 1, player: highlightPlayer('r1') }))
      expect(game.getState().player.meta.highlight).toBe('r1')
      expect(game.getConfirmedHighlight()).toBe('r1')
    })
  })

  // ── ROUND_END ────────────────────────────────────────────────────

  describe('ROUND_END', () => {
    it('transitions to ended screen', () => {
      enterPlaying(game)
      game.handleServerMessage(makeRoundEnd())
      expect(game.getState().screen).toBe('ended')
    })

    it('stores end data', () => {
      enterPlaying(game)
      game.handleServerMessage(makeRoundEnd({ winner: 'opponent' }))
      expect(game.getState().endData!.winner).toBe('opponent')
    })

    it('sets final scores from server', () => {
      enterPlaying(game)
      game.handleServerMessage(
        makeRoundEnd({
          finalScores: { player: 100, opponent: 50 },
        }),
      )
      expect(game.getState().player.score).toBe(100)
      expect(game.getState().opponent.score).toBe(50)
    })
  })

  // ── resetForMatch ────────────────────────────────────────────────

  describe('resetForMatch', () => {
    it('resets to lobby screen with clean state', () => {
      enterPlaying(game)
      game.handleServerMessage(
        makeStateUpdate({
          player: {
            score: 10,
            resources: { r0: 10 },
            upgrades: { ...defaultUpgrades },
            generators: {},
            pendingAttacks: [],
            meta: {},
          },
        }),
      )
      game.resetForMatch()

      const s = game.getState()
      expect(s.screen).toBe('lobby')
      expect(s.mode).toBeNull()
      expect(s.player.score).toBe(0)
      expect(s.matchId).toBeNull()
      expect(s.endData).toBeNull()
      expect(s.countdown).toBe(COUNTDOWN_SEC)
    })
  })

  // ── cancelQueue ────────────────────────────────────────────────────

  describe('cancelQueue', () => {
    it('transitions from waiting to lobby', async () => {
      game.quickMatch()
      expect(game.getState().screen).toBe('waiting')
      game.cancelQueue()
      expect(game.getState().screen).toBe('lobby')
      const { sendQuit } = await import('../src/network.js')
      expect(vi.mocked(sendQuit)).toHaveBeenCalledOnce()
    })

    it('is a no-op on lobby screen', () => {
      game.cancelQueue()
      expect(game.getState().screen).toBe('lobby')
    })

    it('is a no-op on playing screen', () => {
      enterPlaying(game)
      game.cancelQueue()
      expect(game.getState().screen).toBe('playing')
    })
  })

  // ── resignMatch ──────────────────────────────────────────────────────

  describe('resignMatch', () => {
    it('sends QUIT and stays in the match until the server ends the round', async () => {
      enterPlaying(game)
      const { sendQuit } = await import('../src/network.js')
      vi.mocked(sendQuit).mockClear()
      game.resignMatch()
      expect(vi.mocked(sendQuit)).toHaveBeenCalledOnce()
      expect(game.getState().screen).toBe('playing')
      game.handleServerMessage(makeRoundEnd({ reason: 'quit', winner: 'opponent' }))
      expect(game.getState().screen).toBe('ended')
      expect(game.getState().endData!.reason).toBe('quit')
      expect(game.getState().endData!.winner).toBe('opponent')
    })

    it('shows the end screen when resigning during countdown', () => {
      game.handleServerMessage(makeRoundStart())
      expect(game.getState().screen).toBe('countdown')
      game.resignMatch()
      game.handleServerMessage(makeRoundEnd({ reason: 'quit', winner: 'opponent' }))
      expect(game.getState().screen).toBe('ended')
    })

    it('falls back to lobby when the socket is not connected', async () => {
      enterPlaying(game)
      const { sendQuit } = await import('../src/network.js')
      vi.mocked(sendQuit).mockReturnValueOnce(false)
      game.resignMatch()
      expect(game.getState().screen).toBe('lobby')
    })

    it('falls back to lobby when no ROUND_END arrives in time', async () => {
      // A socket drop mid-match leaves the client on 'playing' with a match
      // the server no longer has; the QUIT then gets no answer.
      enterPlaying(game)
      const { sendQuit } = await import('../src/network.js')
      vi.mocked(sendQuit).mockClear()
      game.resignMatch()
      expect(game.getState().resigning).toBe(true)
      vi.advanceTimersByTime(game.RESIGN_TIMEOUT_MS - 1)
      expect(game.getState().screen).toBe('playing')
      vi.advanceTimersByTime(1)
      expect(game.getState().screen).toBe('lobby')
      expect(game.getState().resigning).toBe(false)
    })

    it('flushes queued actions before sending QUIT', async () => {
      enterPlaying(game)
      const { flushBatch, sendQuit } = await import('../src/network.js')
      vi.mocked(flushBatch).mockClear()
      vi.mocked(sendQuit).mockClear()
      game.resignMatch()
      expect(vi.mocked(flushBatch)).toHaveBeenCalledOnce()
      expect(vi.mocked(flushBatch).mock.invocationCallOrder[0]).toBeLessThan(
        vi.mocked(sendQuit).mock.invocationCallOrder[0],
      )
    })

    it('ignores a ROUND_END that arrives after the fallback already left the match', () => {
      enterPlaying(game)
      game.resignMatch()
      vi.advanceTimersByTime(game.RESIGN_TIMEOUT_MS)
      expect(game.getState().screen).toBe('lobby')
      game.handleServerMessage(makeRoundEnd({ reason: 'quit', winner: 'opponent' }))
      expect(game.getState().screen).toBe('lobby')
      expect(game.getState().endData).toBeNull()
    })

    it('ignores a ROUND_END stamped for a match other than the current one', () => {
      // The fallback left the old match and a new one started; the old
      // verdict then arrives late.
      enterPlaying(game)
      game.resignMatch()
      vi.advanceTimersByTime(game.RESIGN_TIMEOUT_MS)
      game.handleServerMessage(makeRoundStart({ matchId: 'next-match' }))
      advancePastCountdown()
      game.handleServerMessage(
        makeRoundEnd({ matchId: 'test-match', reason: 'quit', winner: 'opponent' }),
      )
      expect(game.getState().screen).toBe('playing')
      expect(game.getState().matchId).toBe('next-match')
    })

    it('still accepts a ROUND_END from an older server that sends no matchId', () => {
      enterPlaying(game)
      game.handleServerMessage(makeRoundEnd({ matchId: undefined }))
      expect(game.getState().screen).toBe('ended')
    })

    it('does not fall back once the server has answered', () => {
      enterPlaying(game)
      game.resignMatch()
      game.handleServerMessage(makeRoundEnd({ reason: 'quit', winner: 'opponent' }))
      expect(game.getState().resigning).toBe(false)
      vi.advanceTimersByTime(game.RESIGN_TIMEOUT_MS)
      expect(game.getState().screen).toBe('ended')
    })

    it('sends QUIT only once while the answer is pending', async () => {
      enterPlaying(game)
      const { sendQuit } = await import('../src/network.js')
      vi.mocked(sendQuit).mockClear()
      game.resignMatch()
      game.resignMatch()
      expect(vi.mocked(sendQuit)).toHaveBeenCalledOnce()
    })

    it('ignores pause while the answer is pending', async () => {
      game.handleServerMessage(makeRoundStart({ vsBot: true }))
      advancePastCountdown()
      const { sendPause } = await import('../src/network.js')
      vi.mocked(sendPause).mockClear()
      game.resignMatch()
      game.togglePause()
      expect(vi.mocked(sendPause)).not.toHaveBeenCalled()
    })

    it('ignores input while the answer is pending', async () => {
      enterPlaying(game)
      const { queueAction } = await import('../src/network.js')
      vi.mocked(queueAction).mockClear()
      const scoreBefore = game.getState().player.score
      game.resignMatch()
      game.doClick()
      game.doBuyGenerator('g0')
      expect(vi.mocked(queueAction)).not.toHaveBeenCalled()
      expect(game.getState().player.score).toBe(scoreBefore)
    })

    it('is a no-op on lobby screen', async () => {
      const { sendQuit } = await import('../src/network.js')
      vi.mocked(sendQuit).mockClear()
      game.resignMatch()
      expect(game.getState().screen).toBe('lobby')
      expect(vi.mocked(sendQuit)).not.toHaveBeenCalled()
    })
  })

  // ── Browse rooms ─────────────────────────────────────────────────

  describe('browse rooms', () => {
    const room = {
      code: 'ABCDEF',
      host: 'Host',
      settings: {
        mode: 'test' as const,
        goal: defaultTimedGoal,
        perkPick: { on: false, pick: 1, offered: 1 },
        visibility: 'public' as const,
      },
    }

    async function browseMock() {
      const { sendRoomBrowse } = await import('../src/network.js')
      vi.mocked(sendRoomBrowse).mockClear() // the mock instance outlives loadGame()
      return vi.mocked(sendRoomBrowse)
    }

    it('opens from the lobby, asks for the list and shows it when it arrives', async () => {
      const sendRoomBrowse = await browseMock()
      game.browseRooms()
      expect(sendRoomBrowse).toHaveBeenCalledOnce()
      expect(game.getState().screen).toBe('browse')
      expect(game.getState().publicRooms).toBeNull()
      game.handleServerMessage({ type: 'ROOM_LIST', rooms: [room], activeRooms: 3 })
      expect(game.getState().publicRooms).toEqual([room])
      expect(game.getState().serverActiveRooms).toBe(3)
    })

    it('asks again every poll while open, and stops once left', async () => {
      const sendRoomBrowse = await browseMock()
      game.browseRooms()
      vi.advanceTimersByTime(game.BROWSE_POLL_MS * 2)
      expect(sendRoomBrowse).toHaveBeenCalledTimes(3)
      game.leaveBrowse()
      expect(game.getState().screen).toBe('lobby')
      vi.advanceTimersByTime(game.BROWSE_POLL_MS * 2)
      expect(sendRoomBrowse).toHaveBeenCalledTimes(3)
    })

    it('stops polling once a join lands in the room', async () => {
      const sendRoomBrowse = await browseMock()
      game.browseRooms()
      game.handleServerMessage({ type: 'ROOM_LIST', rooms: [room], activeRooms: 1 })
      game.handleServerMessage({
        type: 'ROOM_JOINED',
        code: 'ABCDEF',
        settings: room.settings,
        players: ['Host', 'Me'],
      })
      vi.advanceTimersByTime(game.BROWSE_POLL_MS * 2)
      expect(sendRoomBrowse).toHaveBeenCalledOnce()
      expect(game.getState().screen).toBe('room')
      expect(game.getState().publicRooms).toBeNull()
    })

    it('ignores a list that arrives after leaving', () => {
      game.browseRooms()
      game.leaveBrowse()
      game.handleServerMessage({ type: 'ROOM_LIST', rooms: [room], activeRooms: 1 })
      expect(game.getState().publicRooms).toBeNull()
    })

    it('sends a host’s visibility change and applies it at once', async () => {
      const { sendRoomUpdate } = await import('../src/network.js')
      vi.mocked(sendRoomUpdate).mockClear()
      const settings = { ...room.settings, visibility: 'private' as const }
      game.handleServerMessage({ type: 'ROOM_CREATED', code: 'ABCDEF', settings, players: ['Me'] })
      game.updateRoomSettings({ visibility: 'public' })
      expect(sendRoomUpdate).toHaveBeenCalledWith({ visibility: 'public' })
      expect(game.getState().roomSettings!.visibility).toBe('public')
    })

    it('creates a room and joins by code from the Rooms screen only', async () => {
      const { sendRoomCreate, sendRoomJoin } = await import('../src/network.js')
      vi.mocked(sendRoomCreate).mockClear()
      vi.mocked(sendRoomJoin).mockClear()
      expect(game.createRoom()).toBe(false)
      expect(game.joinRoom('ABCDEF')).toBe(false)
      expect(sendRoomCreate).not.toHaveBeenCalled()
      expect(sendRoomJoin).not.toHaveBeenCalled()
      game.browseRooms()
      expect(game.joinRoom('ABCDEF')).toBe(true)
      expect(sendRoomJoin).toHaveBeenCalledExactlyOnceWith('ABCDEF', '')
      expect(game.createRoom()).toBe(true)
      expect(sendRoomCreate).toHaveBeenCalledExactlyOnceWith('')
      game.handleServerMessage({
        type: 'ROOM_CREATED',
        code: 'ABCDEF',
        settings: room.settings,
        players: [''],
      })
      expect(game.getState().screen).toBe('room')
      expect(game.getState().publicRooms).toBeNull()
    })

    it('returns to the Rooms screen, polling again, on leaving or losing the room', async () => {
      const sendRoomBrowse = await browseMock()
      game.browseRooms()
      game.handleServerMessage({
        type: 'ROOM_CREATED',
        code: 'ABCDEF',
        settings: room.settings,
        players: [''],
      })
      game.cancelQueue()
      expect(game.getState().screen).toBe('browse')
      expect(game.getState().roomCode).toBeNull()
      expect(sendRoomBrowse).toHaveBeenCalledTimes(2)
      vi.advanceTimersByTime(game.BROWSE_POLL_MS)
      expect(sendRoomBrowse).toHaveBeenCalledTimes(3)

      game.handleServerMessage({
        type: 'ROOM_CREATED',
        code: 'ABCDEF',
        settings: room.settings,
        players: [''],
      })
      game.handleServerMessage({ type: 'ROOM_CLOSED', reason: 'expired' })
      expect(game.getState().screen).toBe('browse')
      expect(sendRoomBrowse).toHaveBeenCalledTimes(4)
    })

    it('stays on the list when that room filled, and refreshes it', async () => {
      const sendRoomBrowse = await browseMock()
      game.browseRooms()
      game.joinRoom('ABCDEF')
      game.handleServerMessage({ type: 'ROOM_ERROR', reason: 'full' })
      expect(game.getState().screen).toBe('browse')
      expect(game.getState().roomError).toBe('full')
      expect(sendRoomBrowse).toHaveBeenCalledTimes(2)
    })
  })

  // ── startRoomMatch ───────────────────────────────────────────────

  describe('startRoomMatch', () => {
    const settings = {
      mode: 'test' as const,
      goal: defaultTimedGoal,
      perkPick: { on: false, pick: 1, offered: 1 },
      visibility: 'private' as const,
    }

    it('asks the server to start once the room is full', async () => {
      const { sendRoomStart } = await import('../src/network.js')
      game.handleServerMessage({ type: 'ROOM_CREATED', code: 'ABCDEF', settings, players: ['Me'] })
      game.handleServerMessage({ type: 'ROOM_PLAYER_JOINED', name: 'Them' })
      game.startRoomMatch()
      expect(sendRoomStart).toHaveBeenCalledOnce()
      // The match begins on ROUND_START, not on the click.
      expect(game.getState().screen).toBe('room')
    })

    it('does nothing while alone or as the joiner', async () => {
      const { sendRoomStart } = await import('../src/network.js')
      vi.mocked(sendRoomStart).mockClear() // the mock instance outlives loadGame()
      game.handleServerMessage({ type: 'ROOM_CREATED', code: 'ABCDEF', settings, players: ['Me'] })
      game.startRoomMatch()
      game.handleServerMessage({
        type: 'ROOM_JOINED',
        code: 'ABCDEF',
        settings,
        players: ['Them', 'Me'],
      })
      game.startRoomMatch()
      expect(sendRoomStart).not.toHaveBeenCalled()
    })
  })

  // ── rematch ──────────────────────────────────────────────────────

  describe('rematch', () => {
    it('re-sends the match id and seat token of the match just played', async () => {
      const { sendRematch } = await import('../src/network.js')
      game.handleServerMessage(makeRoundStart({ matchId: 'm-fixed', seatToken: 'seat-1' }))
      game.handleServerMessage(makeRoundEnd({ matchId: 'm-fixed' }))
      game.rematch()
      expect(sendRematch).toHaveBeenCalledWith(expect.any(String), 'm-fixed', 'seat-1')
    })
  })

  // ── ROUND_END reason handling ──────────────────────────────────────

  describe('ROUND_END reason', () => {
    it('shows ended screen when user resigned', () => {
      enterPlaying(game)
      game.handleServerMessage(makeRoundEnd({ reason: 'quit', winner: 'opponent' }))
      expect(game.getState().screen).toBe('ended')
      expect(game.getState().endData!.winner).toBe('opponent')
    })

    it('shows ended screen when opponent quits', () => {
      enterPlaying(game)
      game.handleServerMessage(makeRoundEnd({ reason: 'quit', winner: 'player' }))
      expect(game.getState().screen).toBe('ended')
      expect(game.getState().endData!.reason).toBe('quit')
    })

    it('shows ended screen on forfeit', () => {
      enterPlaying(game)
      game.handleServerMessage(makeRoundEnd({ reason: 'forfeit', winner: 'player' }))
      expect(game.getState().screen).toBe('ended')
      expect(game.getState().endData!.reason).toBe('forfeit')
    })
  })

  // ── Test tree: setHighlight ────────────────────────────────────────────

  describe('setHighlight', () => {
    function unlockHighlight(g: GameModule): void {
      g.handleServerMessage(
        makeStateUpdate({
          player: {
            score: 0,
            resources: { r0: 0, r1: 0 },
            upgrades: { 'sh-unlock': 1 },
            generators: {},
            pendingAttacks: [],
            meta: { highlight: 'r0' },
          },
        }),
      )
    }

    it('is a no-op before purchasing the unlock upgrade', () => {
      enterTestPlaying(game)
      game.setHighlight('r1')
      expect(game.getState().player.meta.highlight).toBe('r0') // unchanged
    })

    it('optimistically updates highlight after unlock', () => {
      enterTestPlaying(game)
      unlockHighlight(game)
      expect(game.getState().player.meta.highlight).toBe('r0') // from createInitialState
      game.setHighlight('r1')
      expect(game.getState().player.meta.highlight).toBe('r1')
    })

    it('is a no-op outside playing screen', () => {
      game.setHighlight('ale')
      expect(game.getState().screen).toBe('lobby')
    })

    it('is a no-op when already set to same value', async () => {
      enterTestPlaying(game)
      unlockHighlight(game)
      game.setHighlight('r1')
      const { queueAction } = await import('../src/network.js')
      vi.mocked(queueAction).mockClear()
      game.setHighlight('r1') // same value
      expect(vi.mocked(queueAction)).not.toHaveBeenCalled()
    })

    it('rejects an invalid target resource', () => {
      enterTestPlaying(game)
      unlockHighlight(game)
      game.setHighlight('bogus')
      expect(game.getState().player.meta.highlight).toBe('r0') // unchanged
    })

    it('releases the highlight on null', () => {
      enterTestPlaying(game)
      unlockHighlight(game)
      game.setHighlight(null)
      expect(game.getState().player.meta.highlight).toBeNull()
    })

    it('cycles each resource, then released, then round again', () => {
      enterTestPlaying(game)
      unlockHighlight(game)
      expect(game.getState().player.meta.highlight).toBe('r0')
      game.cycleHighlight()
      expect(game.getState().player.meta.highlight).toBe('r1')
      game.cycleHighlight()
      expect(game.getState().player.meta.highlight).toBeNull()
      game.cycleHighlight()
      expect(game.getState().player.meta.highlight).toBe('r0')
    })

    it('does not cycle while the highlight is locked', () => {
      enterTestPlaying(game)
      const before = game.getState().player.meta.highlight
      game.cycleHighlight()
      expect(game.getState().player.meta.highlight).toBe(before)
    })
  })

  // ── Test tree: doBuy ───────────────────────────────────────────────────

  describe('test tree doBuy', () => {
    function giveR0(g: GameModule, amount: number): void {
      g.handleServerMessage(
        makeStateUpdate({
          player: {
            score: amount,
            resources: { r0: amount, r1: 0 },
            upgrades: { 'sh-unlock': 1, 'sc-unlock': 0 },
            generators: {},
            pendingAttacks: [],
            meta: { highlight: 'r0' },
          },
        }),
      )
    }

    it('deducts r0 for r0-cost upgrades', () => {
      enterTestPlaying(game)
      giveR0(game, 50)
      game.doBuy('sc-unlock') // costs 50 r0
      expect(game.getState().player.upgrades['sc-unlock']).toBe(1)
      expect(game.getState().player.resources.r0).toBe(0)
    })

    // ── Cost options: `pay-any-way` costs 400 r0, or 100 r0 + 100 r1, or 300 r1.

    function holding(g: GameModule, resources: Record<string, number>, ackSeq = 0): void {
      g.handleServerMessage(
        makeStateUpdate({
          ackSeq,
          player: {
            score: 0,
            resources: { r0: 0, r1: 0, ...resources },
            upgrades: { 'sh-unlock': 1, 'sc-unlock': 0 },
            generators: {},
            pendingAttacks: [],
            meta: { highlight: 'r0' },
          },
        }),
      )
    }

    it('pays a named cost option and sends it', async () => {
      enterTestPlaying(game)
      holding(game, { r0: 150, r1: 150 })
      const { queueAction } = await import('../src/network.js')
      vi.mocked(queueAction).mockClear()
      game.doBuy('pay-any-way', 1)
      expect(game.getState().player.resources).toMatchObject({ r0: 50, r1: 50 })
      expect(queueAction).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'buy', upgradeId: 'pay-any-way', costOption: 1 }),
      )
    })

    it('sends no cost option when the first one is paid', async () => {
      enterTestPlaying(game)
      holding(game, { r0: 400 })
      const { queueAction } = await import('../src/network.js')
      vi.mocked(queueAction).mockClear()
      game.doBuy('pay-any-way')
      expect(game.getState().player.resources.r0).toBe(0)
      expect(vi.mocked(queueAction).mock.calls[0][0]).not.toHaveProperty('costOption')
    })

    it('pays a named cost option, and refuses one the player cannot afford', () => {
      enterTestPlaying(game)
      holding(game, { r1: 1000 })
      game.doBuy('pay-any-way', 0) // 400 r0: unaffordable, though option 2 is not
      expect(game.getState().player.upgrades['pay-any-way']).toBeFalsy()
      game.doBuy('pay-any-way', 2)
      expect(game.getState().player.upgrades['pay-any-way']).toBe(1)
      expect(game.getState().player.resources.r1).toBe(700)
    })

    it('replays an unacked buy with its cost option on top of the server state', () => {
      enterTestPlaying(game)
      holding(game, { r0: 1000, r1: 1000 })
      game.doBuy('pay-any-way', 2)
      // The server hasn't seen the buy yet: same snapshot, a little income later.
      holding(game, { r0: 1010, r1: 1010 })
      expect(game.getState().player.upgrades['pay-any-way']).toBe(1)
      expect(game.getState().player.resources).toMatchObject({ r0: 1010, r1: 710 })
    })
  })

  // ── Test tree: attack slots ────────────────────────────────────────────

  describe('test tree attack slots', () => {
    /** The test tree's unlock node for `attack`. */
    const unlockOf = (attack: string): string =>
      testDef.upgrades.find((u) =>
        u.effects?.some((e) => e.type === 'unlockAttack' && e.attack === attack),
      )!.id
    const A0 = unlockOf('a0')
    const A1 = unlockOf('a1')

    /**
     * Re-register the test mode with a single active slot on the *same* module
     * instance `game.ts` reads from (the registry is process-global per module
     * graph, and `loadGame` has just rebuilt that graph).
     */
    async function squeezeActiveSlots(): Promise<void> {
      const shared = await import('@game/shared')
      const base = shared.getModeDefinition('test')
      shared.registerMode('test', {
        ...base,
        effects: [
          ...(base.effects ?? []).filter((e) => e.type !== 'attackSlots'),
          { type: 'attackSlots', attackKind: 'active', value: 1 },
        ],
      })
    }

    /** A server snapshot with the attack panel open and `owned` unlock nodes. */
    function snapshot(owned: Record<string, number>, ackSeq = 0): StateUpdateMessage {
      return makeStateUpdate({
        ackSeq,
        player: {
          score: 0,
          resources: { r0: 1000, r1: 1000 },
          upgrades: { ...defaultUpgrades, 'a-unlock': 1, [A0]: 0, [A1]: 0, ...owned },
          generators: {},
          pendingAttacks: [],
          // Late enough in the round that the attack unlocks' time gates are open.
          meta: { highlight: 'r0', gameSec: 3600 },
        },
      })
    }

    it('refuses to predict an unlock past the player’s slots', async () => {
      await squeezeActiveSlots()
      enterTestPlaying(game)
      game.handleServerMessage(snapshot({ [A0]: 1 }))
      const { queueAction } = await import('../src/network.js')
      vi.mocked(queueAction).mockClear()

      game.doBuy(A1)
      expect(game.getState().player.upgrades[A1]).toBe(0)
      expect(vi.mocked(queueAction)).not.toHaveBeenCalled()
    })

    it('predicts the unlock while a slot is free', async () => {
      await squeezeActiveSlots()
      enterTestPlaying(game)
      game.handleServerMessage(snapshot({}))

      game.doBuy(A0)
      expect(game.getState().player.upgrades[A0]).toBe(1)
    })

    it('drops a replayed unlock the server’s snapshot has left no slot for', async () => {
      await squeezeActiveSlots()
      enterTestPlaying(game)
      game.handleServerMessage(snapshot({}))

      // Optimistic: the one slot is free, so a0's unlock is predicted.
      game.doBuy(A0)
      expect(game.getState().player.upgrades[A0]).toBe(1)

      // The server has not seen that buy (ackSeq 0) but reports a1 unlocked —
      // the slot is taken, so the replay must drop the pending a0 rather than
      // show two held attacks until the next snapshot corrects it.
      game.handleServerMessage(snapshot({ [A1]: 1 }, 0))
      expect(game.getState().player.upgrades[A1]).toBe(1)
      expect(game.getState().player.upgrades[A0]).toBe(0)
    })
  })

  // ── Test tree: enemy purchase lock ─────────────────────────────────────

  describe('test tree purchase lock', () => {
    /** A server snapshot: funded, `sh-unlock` (free) unbought, optionally locked. */
    function snapshot(locked: boolean, ackSeq = 0): StateUpdateMessage {
      return makeStateUpdate({
        ackSeq,
        player: {
          score: 0,
          resources: { r0: 1000, r1: 1000 },
          upgrades: { ...defaultUpgrades },
          generators: {},
          pendingAttacks: [],
          ...(locked ? { incomingPurchaseLocks: [{ scope: 'upgrade', untilSec: 30 }] } : {}),
          meta: { highlight: 'r0', gameSec: 20 },
        },
      })
    }

    it('refuses to predict a buy while the server-stamped lock is in force', async () => {
      enterTestPlaying(game)
      game.handleServerMessage(snapshot(true))
      const { queueAction } = await import('../src/network.js')
      vi.mocked(queueAction).mockClear()

      game.doBuy('sh-unlock')
      expect(game.getState().player.upgrades['sh-unlock']).toBe(0)
      expect(vi.mocked(queueAction)).not.toHaveBeenCalled()
    })

    it('predicts the buy again once the stamp is gone', () => {
      enterTestPlaying(game)
      game.handleServerMessage(snapshot(true))
      game.handleServerMessage(snapshot(false))
      game.doBuy('sh-unlock')
      expect(game.getState().player.upgrades['sh-unlock']).toBe(1)
    })

    it('drops a replayed buy the server’s snapshot has since locked', () => {
      enterTestPlaying(game)
      game.handleServerMessage(snapshot(false))

      // Optimistic: unlocked, so the free upgrade is predicted.
      game.doBuy('sh-unlock')
      expect(game.getState().player.upgrades['sh-unlock']).toBe(1)

      // The server has not seen that buy (ackSeq 0) and reports a lock in
      // force: the replay must drop the pending buy — the server will — rather
      // than show it owned until the next snapshot corrects it.
      game.handleServerMessage(snapshot(true, 0))
      expect(game.getState().player.upgrades['sh-unlock']).toBe(0)
    })
  })

  // ── Test tree: forward-only cost scaling ──────────────────────────

  describe('test tree forward-only cost scaling', () => {
    /** 10 g0 owned and `g1-dpf` (g0 growth ×0.9) affordable but unbought. */
    function snapshot(): StateUpdateMessage {
      return makeStateUpdate({
        ackSeq: 0,
        player: {
          score: 0,
          resources: { r0: 1000, r1: 1000 },
          upgrades: { ...defaultUpgrades, 'g1-g2': 1, 'g1-af': 1, 'g1-dp': 1, 'g1-dpf': 0 },
          generators: { g0: 10 },
          pendingAttacks: [],
          meta: { highlight: 'r0', gameSec: 20 },
        },
      })
    }

    it('replays [scaling upgrade, generator] at the anchored price', () => {
      enterTestPlaying(game)
      const server = snapshot()
      game.handleServerMessage(server)

      game.doBuy('g1-dpf')
      game.doBuyGenerator('g0')
      const predicted = structuredClone(game.getState().player)
      expect(predicted.generators.g0).toBe(11)
      expect(predicted.generatorCostBases?.g0).toBeDefined()

      // Unacked: the replay must anchor just as the optimistic buy did, or the
      // generator would be re-priced retroactively and the resources would jump.
      game.handleServerMessage(server)
      const replayed = game.getState().player
      expect(replayed.resources).toEqual(predicted.resources)
      expect(replayed.generatorCostBases).toEqual(predicted.generatorCostBases)
    })
  })

  // ── Test tree: sell data ───────────────────────────────────────────────

  describe('test tree sell data', () => {
    it('replays an unacked sell onto the server tally without counting it twice', () => {
      enterTestPlaying(game)
      const server = makeStateUpdate({
        ackSeq: 0,
        player: {
          score: 0,
          resources: { r0: 0, r1: 0 },
          upgrades: { ...defaultUpgrades },
          generators: { g0: 3 },
          generatorSales: { g0: { sold: 1, refunded: 5 } },
          pendingAttacks: [],
          meta: { highlight: 'r0', gameSec: 20 },
        },
      })
      game.handleServerMessage(server)

      game.doSellGenerator('g0')
      const predicted = structuredClone(game.getState().player)
      expect(predicted.generatorSales?.g0.sold).toBe(2)
      expect(predicted.generatorSales?.g0.refunded).toBe(5 + predicted.resources.r1)

      // Unacked: the replay re-applies the sell on top of the server's tally,
      // and must not have mutated the snapshot it was replayed from.
      game.handleServerMessage(server)
      expect(game.getState().player.generatorSales).toEqual(predicted.generatorSales)
      expect(server.player.generatorSales).toEqual({ g0: { sold: 1, refunded: 5 } })
    })
  })

  // ── Test tree: pact discount ───────────────────────────────────────────

  describe('test tree pact discount', () => {
    /**
     * A server snapshot with 7 🪵 — enough for Axe Handling (10 🪵) only at the
     * stamped half price — and `be-af-mr` unbought.
     */
    function snapshot(ackSeq = 0): StateUpdateMessage {
      return makeStateUpdate({
        ackSeq,
        player: {
          score: 0,
          resources: { r0: 7, r1: 0 },
          upgrades: { ...defaultUpgrades, 'be-af-mr': 0 },
          generators: {},
          pendingAttacks: [],
          pactCostFactors: [{ pact: 'p2', scope: 'upgrade', id: 'be-af-mr', costFactor: 0.5 }],
          meta: { highlight: 'r0', gameSec: 20 },
        },
      })
    }

    it('predicts the buy at the stamped discount', () => {
      enterTestPlaying(game)
      game.handleServerMessage(snapshot())
      game.doBuy('be-af-mr')
      expect(game.getState().player.upgrades['be-af-mr']).toBe(1)
      expect(game.getState().player.resources.r0).toBe(2)
    })

    it('replays an unacknowledged buy at the same discount the server charged', () => {
      enterTestPlaying(game)
      game.handleServerMessage(snapshot())
      game.doBuy('be-af-mr')

      // The server has not seen the buy (ackSeq 0): the replay must price it
      // off the snapshot's stamp, not the authored 10 it could not afford —
      // otherwise the predicted purchase would flicker away until the ack.
      game.handleServerMessage(snapshot(0))
      expect(game.getState().player.upgrades['be-af-mr']).toBe(1)
      expect(game.getState().player.resources.r0).toBe(2)
    })
  })

  // ── Test tree: enemy refund cut ────────────────────────────────────────

  describe('test tree refund cut', () => {
    /** Three g0 owned, no Ale, and the opponent's refund cut stamped at half. */
    function snapshot(ackSeq = 0): StateUpdateMessage {
      return makeStateUpdate({
        ackSeq,
        player: {
          score: 0,
          resources: { r0: 0, r1: 0 },
          upgrades: { ...defaultUpgrades, 'g1-g2': 1 },
          generators: { g0: 3 },
          pendingAttacks: [],
          incomingRefundFactor: 0.5,
          meta: { highlight: 'r0', gameSec: 20 },
        },
      })
    }

    const g0 = testDef.generators.find((g) => g.id === 'g0')!

    it('predicts the sell at the stamped cut — the figure the card quotes', async () => {
      enterTestPlaying(game)
      game.handleServerMessage(snapshot())
      const shared = await import('@game/shared')
      const full = shared.getGeneratorSellRefund(g0, 3, 0.5, 1)
      const cut = shared.getGeneratorSellRefund(g0, 3, 0.5, 0.5)
      expect(cut).toBeLessThan(full)

      // The card quotes the cut refund, marked down.
      const { generatorsPanel } = await import('../src/ui/panels/generators-panel.js')
      const { formatNumber } = await import('../src/ui/format-number.js')
      const { DISCOUNTED_COST_MARKER } = await import('../src/ui/helpers.js')
      const container = { innerHTML: '' } as HTMLElement
      generatorsPanel.render(container, game.getState())
      const icon = shared.getResourceIcon(shared.getModeFlavor(testDef), 'r1')
      expect(container.innerHTML).toContain(
        `+${icon}${formatNumber(cut)} ${DISCOUNTED_COST_MARKER}`,
      )

      // And the optimistic sell credits exactly that.
      game.doSellGenerator('g0')
      expect(game.getState().player.generators.g0).toBe(2)
      expect(game.getState().player.resources.r1).toBe(cut)
    })

    it('replays an unacknowledged sell at the cut the server applied', async () => {
      enterTestPlaying(game)
      game.handleServerMessage(snapshot())
      game.doSellGenerator('g0')

      // The server has not seen the sell (ackSeq 0): the replay must refund it
      // off the snapshot's stamp, or the balance would jump until the ack.
      game.handleServerMessage(snapshot(0))
      const shared = await import('@game/shared')
      expect(game.getState().player.generators.g0).toBe(2)
      expect(game.getState().player.resources.r1).toBe(
        shared.getGeneratorSellRefund(g0, 3, 0.5, 0.5),
      )
    })
  })

  // ── Test tree: pact bonuses on the wire ────────────────────────────────

  describe('test tree pact bonuses', () => {
    const ROUTE = {
      pact: 'p3',
      modifiers: [{ stage: 'multiplicative' as const, field: 'r0', value: 1.2 }],
    }

    it('replaces the bonuses and shared pacts from each snapshot, and clears them on round start', () => {
      enterTestPlaying(game)
      game.handleServerMessage(
        makeStateUpdate({
          pactBonuses: [ROUTE],
          opponent: { resources: {}, rates: {}, pacts: ['p3'] },
        }),
      )
      expect(game.getState().pactBonuses).toEqual([ROUTE])
      expect(game.getState().opponentPacts).toEqual(['p3'])

      // State, not a delta: a snapshot without them empties both.
      game.handleServerMessage(makeStateUpdate())
      expect(game.getState().pactBonuses).toEqual([])
      expect(game.getState().opponentPacts).toEqual([])

      game.handleServerMessage(
        makeStateUpdate({
          pactBonuses: [ROUTE],
          opponent: { resources: {}, rates: {}, pacts: ['p3'] },
        }),
      )
      game.handleServerMessage(makeRoundStart())
      expect(game.getState().pactBonuses).toEqual([])
      expect(game.getState().opponentPacts).toEqual([])
    })

    it('credits a predicted click with the pact bonus the server will apply', () => {
      enterTestPlaying(game)
      game.handleServerMessage(
        makeStateUpdate({
          player: {
            score: 0,
            resources: { r0: 0, r1: 0 },
            upgrades: { 'sc-unlock': 1 },
            generators: {},
            pendingAttacks: [],
            meta: { highlight: 'r0' },
          },
          // Each click pays +4 🪵 more (an enemy-peak-CPS mirror, resolved).
          pactBonuses: [
            { pact: 'p3', modifiers: [{ stage: 'additive', field: 'clickIncome', value: 4 }] },
          ],
        }),
      )
      game.doClick()
      // sc-unlock's +1 plus the mirrored 4.
      expect(game.getState().player.resources.r0).toBe(5)
    })

    it('stops predicting a window’s bonus just before the window closes', () => {
      const now = vi.spyOn(performance, 'now').mockReturnValue(1000)
      try {
        enterTestPlaying(game)
        const snapshot = (opponentWindowSec?: number) =>
          makeStateUpdate({
            ackSeq: 999,
            player: {
              score: 0,
              resources: { r0: 0, r1: 0 },
              upgrades: { 'sc-unlock': 1 },
              generators: {},
              pendingAttacks: [],
              activePacts: [{ pact: 'p3', opensAtSec: 0, expiresAtSec: 12 }],
              meta: { highlight: 'r0', gameSec: 10 },
            },
            pactBonuses: [
              { pact: 'p3', modifiers: [{ stage: 'additive', field: 'clickIncome', value: 4 }] },
            ],
            opponent: {
              resources: {},
              rates: {},
              ...(opponentWindowSec === undefined
                ? {}
                : {
                    pacts: ['p3'],
                    pactWindows: [{ pact: 'p3', opensAtSec: 0, expiresAtSec: opponentWindowSec }],
                  }),
            },
          })
        game.handleServerMessage(snapshot())
        game.doClick()
        expect(game.getState().player.resources.r0).toBe(5)

        // 1.6s on, a click would reach the server after the window at 12 closes.
        now.mockReturnValue(2600)
        game.doClick()
        expect(game.getState().player.resources.r0).toBe(6)

        // Unless the opponent's window of the same pact is still open.
        game.handleServerMessage(snapshot(20))
        now.mockReturnValue(4200)
        game.doClick()
        expect(game.getState().player.resources.r0).toBe(5)
      } finally {
        now.mockRestore()
      }
    })

    it('does not count an own window still preparing as keeping the bonus', () => {
      const now = vi.spyOn(performance, 'now').mockReturnValue(1000)
      try {
        enterTestPlaying(game)
        game.handleServerMessage(
          makeStateUpdate({
            ackSeq: 999,
            player: {
              score: 0,
              resources: { r0: 0, r1: 0 },
              upgrades: { 'sc-unlock': 1 },
              generators: {},
              pendingAttacks: [],
              activePacts: [{ pact: 'p3', opensAtSec: 20, expiresAtSec: 35 }],
              meta: { highlight: 'r0', gameSec: 10 },
            },
            pactBonuses: [
              { pact: 'p3', modifiers: [{ stage: 'additive', field: 'clickIncome', value: 4 }] },
            ],
            opponent: {
              resources: {},
              rates: {},
              pacts: ['p3'],
              pactWindows: [{ pact: 'p3', opensAtSec: 0, expiresAtSec: 12 }],
            },
          }),
        )
        game.doClick()
        expect(game.getState().player.resources.r0).toBe(5)

        // The opponent's window closes at 12; the player's own opens only at 20.
        now.mockReturnValue(2600)
        game.doClick()
        expect(game.getState().player.resources.r0).toBe(6)
      } finally {
        now.mockRestore()
      }
    })
  })

  // ── Test tree: doClick ─────────────────────────────────────────────────

  describe('test tree doClick', () => {
    /** Unlock clicking (sc-unlock grants +1 clickIncome) with both buckets empty. */
    function unlockClicking(g: GameModule): void {
      g.handleServerMessage(
        makeStateUpdate({
          player: {
            score: 0,
            resources: { r0: 0, r1: 0 },
            upgrades: { 'sc-unlock': 1 },
            generators: {},
            pendingAttacks: [],
            meta: { highlight: 'r0' },
          },
        }),
      )
    }

    it('predicts a debuffed click at the value the server will credit', () => {
      enterTestPlaying(game)
      // Same state, plus the ×0.5 clickIncome debuff the server reports from the
      // opponent's passive attack — prediction must fold it in or the click
      // flickers back on the next reconciliation.
      game.handleServerMessage(
        makeStateUpdate({
          player: {
            score: 0,
            resources: { r0: 0, r1: 0 },
            upgrades: { 'sc-unlock': 1 },
            generators: {},
            pendingAttacks: [],
            meta: { highlight: 'r0' },
          },
          debuffs: [{ stage: 'multiplicative', field: 'clickIncome', value: 0.5 }],
        }),
      )
      game.doClick('r0')
      const s = game.getState()
      expect(s.player.resources.r0).toBeCloseTo(0.5, 6)
      expect(s.player.score).toBeCloseTo(0.5, 6)
    })

    it('credits a clicked non-score resource without adding to score', () => {
      enterTestPlaying(game)
      unlockClicking(game)
      game.doClick('r1')
      const s = game.getState()
      expect(s.player.resources.r1).toBe(1) // click income credited to r1
      expect(s.player.resources.r0).toBe(0) // score bucket untouched
      expect(s.player.score).toBe(0) // clicking r1 never adds to score
    })

    it('credits the score resource and adds to score', () => {
      enterTestPlaying(game)
      unlockClicking(game)
      game.doClick('r0') // r0 is the score resource
      const s = game.getState()
      expect(s.player.resources.r0).toBe(1)
      expect(s.player.score).toBe(1)
    })

    it('defaults to the score resource when no target is given', () => {
      enterTestPlaying(game)
      unlockClicking(game)
      game.doClick()
      const s = game.getState()
      expect(s.player.resources.r0).toBe(1)
      expect(s.player.score).toBe(1)
    })

    it('falls back to the score resource for an unknown target', () => {
      enterTestPlaying(game)
      unlockClicking(game)
      game.doClick('bogus')
      const s = game.getState()
      expect(s.player.resources.r0).toBe(1)
      expect(s.player.score).toBe(1)
      expect(s.player.resources.bogus).toBeUndefined()
    })
  })

  // ── Click target (cycled by the Z hotkey) ──────────────────────────

  describe('click target', () => {
    /** Unlock clicking with both buckets empty so the Z hotkey is active. */
    function unlockClicking(g: GameModule): void {
      g.handleServerMessage(
        makeStateUpdate({
          player: {
            score: 0,
            resources: { r0: 0, r1: 0 },
            upgrades: { 'sc-unlock': 1 },
            generators: {},
            pendingAttacks: [],
            meta: {},
          },
        }),
      )
    }

    it('defaults to the score resource', () => {
      enterTestPlaying(game)
      unlockClicking(game)
      expect(game.getClickTarget(testDef)).toBe('r0') // r0 is the score resource
    })

    it('cycleClickTarget advances to the next resource', () => {
      enterTestPlaying(game)
      unlockClicking(game)
      game.cycleClickTarget()
      expect(game.getClickTarget(testDef)).toBe('r1')
    })

    it('cycleClickTarget wraps back to the first resource', () => {
      enterTestPlaying(game)
      unlockClicking(game)
      game.cycleClickTarget() // r0 -> r1
      game.cycleClickTarget() // r1 -> r0 (wrap)
      expect(game.getClickTarget(testDef)).toBe('r0')
    })

    it('setClickTarget chooses a resource directly', () => {
      enterTestPlaying(game)
      unlockClicking(game)
      game.setClickTarget('r1')
      expect(game.getClickTarget(testDef)).toBe('r1')
      game.setClickTarget('r0')
      expect(game.getClickTarget(testDef)).toBe('r0')
    })

    it('setClickTarget ignores an unknown resource and a locked click', () => {
      enterTestPlaying(game)
      game.handleServerMessage(makeStateUpdate()) // sc-unlock: 0 → clicking locked
      game.setClickTarget('r1')
      expect(game.getClickTarget(testDef)).toBe('r0')
      unlockClicking(game)
      game.setClickTarget('bogus')
      expect(game.getClickTarget(testDef)).toBe('r0')
    })

    it('doClick() with no target uses the cycled target', () => {
      enterTestPlaying(game)
      unlockClicking(game)
      game.cycleClickTarget() // now targeting r1
      game.doClick()
      const s = game.getState()
      expect(s.player.resources.r1).toBe(1) // credited the cycled target
      expect(s.player.resources.r0).toBe(0) // score bucket untouched
      expect(s.player.score).toBe(0) // r1 is not the score resource
    })

    it('an explicit doClick target still wins over the cycled target', () => {
      enterTestPlaying(game)
      unlockClicking(game)
      game.cycleClickTarget() // targeting r1
      game.doClick('r0') // explicit target overrides
      const s = game.getState()
      expect(s.player.resources.r0).toBe(1)
      expect(s.player.score).toBe(1)
    })

    it('cycleClickTarget is a no-op when clicking is locked', () => {
      enterTestPlaying(game)
      game.handleServerMessage(makeStateUpdate()) // sc-unlock: 0 → clicking locked
      game.cycleClickTarget()
      expect(game.getClickTarget(testDef)).toBe('r0') // unchanged
    })

    it('cycleClickTarget is a no-op outside the playing screen', () => {
      // Still on 'lobby'
      game.cycleClickTarget()
      expect(game.getClickTarget(testDef)).toBe('r0') // unchanged
    })

    it('resets to the score resource when a new round starts', () => {
      enterTestPlaying(game)
      unlockClicking(game)
      game.cycleClickTarget() // now targeting r1
      expect(game.getClickTarget(testDef)).toBe('r1')

      game.handleServerMessage(makeRoundStart()) // fresh match
      expect(game.getClickTarget(testDef)).toBe('r0') // back to the default
    })
  })

  // ── Auto-click target (where a partner's pact clicks land) ─────────

  describe('auto-click target', () => {
    beforeEach(() => {
      enterTestPlaying(game)
      game.handleServerMessage(
        makeStateUpdate({
          player: {
            score: 0,
            resources: { r0: 0, r1: 0 },
            upgrades: { 'sc-unlock': 1 },
            generators: {},
            pendingAttacks: [],
            meta: {},
          },
        }),
      )
    })

    it('is the score resource before the first click', () => {
      expect(game.getAutoClickTarget(testDef)).toBe('r0')
    })

    it('follows the resource last clicked, not the Space target', () => {
      game.doClick('r1')
      expect(game.getAutoClickTarget(testDef)).toBe('r1')
      game.cycleClickTarget() // Space now targets r1; nothing clicked
      game.doClick('r0')
      expect(game.getAutoClickTarget(testDef)).toBe('r0')
    })

    it('resets to the score resource when a new round starts', () => {
      game.doClick('r1')
      game.handleServerMessage(makeRoundStart())
      expect(game.getAutoClickTarget(testDef)).toBe('r0')
    })

    it('predicts one click at the income a real click would pay', () => {
      expect(game.predictClickIncome()).toBe(1)
    })
  })
})
