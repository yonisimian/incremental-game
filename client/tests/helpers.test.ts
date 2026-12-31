import { describe, expect, it } from 'vitest'
import type { ModeFlavor, UpgradeDefinition } from '@game/shared'
import { COUNTDOWN_SEC, ROUND_DURATION_SEC } from '@game/shared'
import type { GameState } from '../src/game.js'
import {
  canBuy,
  formatDuration,
  formatTime,
  formatUpgradesPurchased,
  isUnlocked,
} from '../src/ui/helpers.js'

// ─── Test fixture helpers ────────────────────────────────────────────

function makeUpgrade(overrides: Partial<UpgradeDefinition> = {}): UpgradeDefinition {
  return {
    id: 'test-upgrade',
    cost: [{ r0: { baseCost: 10 } }],
    purchaseLimit: 1,
    ...overrides,
  }
}

function makeState(overrides: Partial<GameState['player']> = {}): GameState {
  return {
    screen: 'playing',
    mode: 'test',
    goal: { type: 'timed', label: '⏱ Timed', durationSec: ROUND_DURATION_SEC },
    player: {
      score: 0,
      resources: { r0: 100, r1: 100 },
      upgrades: {},
      generators: {},
      pendingAttacks: [],
      meta: { highlight: 'r0' },
      ...overrides,
    },
    opponent: {
      score: 0,
      resources: {},
      rates: {},
    },
    opponentPurchaseFeed: [],
    incomingAttacks: [],
    pactBonuses: [],
    opponentPacts: [],
    opponentPactWindows: [],
    incomingAutoClicksPerSec: 0,
    debuffs: [],
    timeLeft: ROUND_DURATION_SEC,
    paused: false,
    resigning: false,
    vsBot: false,
    matchId: 'test-match',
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
    roomSeatToken: null,
    roomOpponentAway: false,
    serverActiveRooms: 0,
    onlinePlayers: 0,
    queuedGoals: [],
    roomError: null,
    publicRooms: null,
  }
}

// ─── formatTime ──────────────────────────────────────────────────────

describe('formatTime', () => {
  it('uses M:SS at or above 10 seconds remaining', () => {
    expect(formatTime(95)).toBe('1:35')
    expect(formatTime(60)).toBe('1:00')
    expect(formatTime(10)).toBe('0:10')
    expect(formatTime(10.9)).toBe('0:10')
  })

  it('switches to seconds:centiseconds below 10 seconds', () => {
    expect(formatTime(9.99)).toBe('9:99')
    expect(formatTime(9)).toBe('9:00')
    expect(formatTime(1.5)).toBe('1:50')
    expect(formatTime(0.07)).toBe('0:07')
  })

  it('floors centiseconds (no rounding up)', () => {
    expect(formatTime(2.349)).toBe('2:34')
    expect(formatTime(0.009)).toBe('0:00')
  })

  it('clamps negatives to 0:00', () => {
    expect(formatTime(0)).toBe('0:00')
    expect(formatTime(-5)).toBe('0:00')
  })
})

// ─── formatDuration ──────────────────────────────────────────────────

describe('formatDuration', () => {
  it('formats whole seconds as m:ss', () => {
    expect(formatDuration(95)).toBe('1:35')
    expect(formatDuration(600)).toBe('10:00')
    expect(formatDuration(0)).toBe('0:00')
  })

  it('never shows centiseconds, even under 10s (unlike the live timer)', () => {
    expect(formatDuration(9.99)).toBe('0:09')
    expect(formatDuration(1.5)).toBe('0:01')
  })

  it('clamps negative spans to zero', () => {
    expect(formatDuration(-5)).toBe('0:00')
  })
})

// ─── isUnlocked ──────────────────────────────────────────────────────

describe('isUnlocked', () => {
  it('returns true when prerequisites are missing/undefined', () => {
    const u = makeUpgrade()
    expect(isUnlocked(makeState(), u)).toBe(true)
  })

  it('returns true when all prerequisites are owned (count >= 1)', () => {
    const u = makeUpgrade({
      prerequisites: {
        type: 'all',
        items: [
          { type: 'upgrade', id: 'parent-a' },
          { type: 'upgrade', id: 'parent-b' },
        ],
      },
    })
    const state = makeState({ upgrades: { 'parent-a': 1, 'parent-b': 1 } })
    expect(isUnlocked(state, u)).toBe(true)
  })

  it('returns false when any single prerequisite is unowned (AND-semantics)', () => {
    const u = makeUpgrade({
      prerequisites: {
        type: 'all',
        items: [
          { type: 'upgrade', id: 'parent-a' },
          { type: 'upgrade', id: 'parent-b' },
        ],
      },
    })
    const state = makeState({ upgrades: { 'parent-a': 1, 'parent-b': 0 } })
    expect(isUnlocked(state, u)).toBe(false)
  })

  it('returns true when any prerequisite is owned (OR-semantics)', () => {
    const u = makeUpgrade({
      prerequisites: {
        type: 'any',
        items: [
          { type: 'upgrade', id: 'parent-a' },
          { type: 'upgrade', id: 'parent-b' },
        ],
      },
    })
    const state = makeState({ upgrades: { 'parent-a': 1, 'parent-b': 0 } })
    expect(isUnlocked(state, u)).toBe(true)
  })

  it('returns true when nested prerequisite expressions are satisfied', () => {
    const u = makeUpgrade({
      prerequisites: {
        type: 'all',
        items: [
          { type: 'upgrade', id: 'parent-a' },
          {
            type: 'any',
            items: [
              { type: 'upgrade', id: 'parent-b' },
              { type: 'upgrade', id: 'parent-c' },
            ],
          },
        ],
      },
    })
    const state = makeState({ upgrades: { 'parent-a': 1, 'parent-b': 0, 'parent-c': 1 } })
    expect(isUnlocked(state, u)).toBe(true)
  })

  it('returns false when nested prerequisite expressions are not satisfied', () => {
    const u = makeUpgrade({
      prerequisites: {
        type: 'all',
        items: [
          { type: 'upgrade', id: 'parent-a' },
          {
            type: 'any',
            items: [
              { type: 'upgrade', id: 'parent-b' },
              { type: 'upgrade', id: 'parent-c' },
            ],
          },
        ],
      },
    })
    const state = makeState({ upgrades: { 'parent-a': 1, 'parent-b': 0, 'parent-c': 0 } })
    expect(isUnlocked(state, u)).toBe(false)
  })

  it('returns false when prerequisite key is missing entirely from upgrades map (treated as 0)', () => {
    const u = makeUpgrade({
      prerequisites: { type: 'all', items: [{ type: 'upgrade', id: 'ghost' }] },
    })
    const state = makeState({ upgrades: {} })
    expect(isUnlocked(state, u)).toBe(false)
  })

  it('returns true when prerequisite is owned multiple times (unlimited parent)', () => {
    const u = makeUpgrade({
      prerequisites: { type: 'all', items: [{ type: 'upgrade', id: 'stackable-parent' }] },
    })
    const state = makeState({ upgrades: { 'stackable-parent': 5 } })
    expect(isUnlocked(state, u)).toBe(true)
  })
})

// ─── canBuy ──────────────────────────────────────────────────────────

describe('canBuy', () => {
  /** `canBuy` as the tree calls it: on an upgrade that is part of the round. */
  const canBuyIn = (state: GameState, u: UpgradeDefinition): boolean =>
    canBuy({ ...state, upgrades: [u] }, u)

  it('returns true when unlocked AND can afford', () => {
    const u = makeUpgrade({ cost: [{ r0: { baseCost: 50 } }] })
    const state = makeState({ resources: { r0: 100, r1: 0 } })
    expect(canBuyIn(state, u)).toBe(true)
  })

  it('returns false when locked even if affordable', () => {
    const u = makeUpgrade({
      cost: [{ r0: { baseCost: 50 } }],
      prerequisites: { type: 'all', items: [{ type: 'upgrade', id: 'ghost' }] },
    })
    const state = makeState({ resources: { r0: 9999, r1: 9999 } })
    expect(canBuyIn(state, u)).toBe(false)
  })

  it('returns false when unlocked but cannot afford', () => {
    const u = makeUpgrade({ cost: [{ r0: { baseCost: 50 } }] })
    const state = makeState({ resources: { r0: 0, r1: 9999 } })
    expect(canBuyIn(state, u)).toBe(false)
  })

  it('returns false for one-shot upgrade already owned', () => {
    const u = makeUpgrade({ cost: [{ r0: { baseCost: 10 } }] })
    const state = makeState({
      resources: { r0: 9999, r1: 0 },
      upgrades: { 'test-upgrade': 1 },
    })
    expect(canBuyIn(state, u)).toBe(false)
  })

  it('returns true for unlimited upgrades already owned (with funds)', () => {
    const u = makeUpgrade({ cost: [{ r0: { baseCost: 10 } }], purchaseLimit: Infinity })
    const state = makeState({
      resources: { r0: 9999, r1: 0 },
      upgrades: { 'test-upgrade': 3 },
    })
    expect(canBuyIn(state, u)).toBe(true)
  })

  it('returns false for a coming-soon upgrade even when free and unlocked', () => {
    const u = makeUpgrade({ cost: [{}], comingSoon: true })
    const state = makeState({ resources: { r0: 9999, r1: 9999 } })
    expect(canBuyIn(state, u)).toBe(false)
  })

  it('returns false for the sibling of an owned choice', () => {
    const a = makeUpgrade({ id: 'fork-a', choiceGroup: 'fork' })
    const b = makeUpgrade({ id: 'fork-b', choiceGroup: 'fork' })
    const state = { ...makeState({ upgrades: { 'fork-a': 1 } }), upgrades: [a, b] }
    expect(canBuy(state, b)).toBe(false)
  })
})

// ─── formatUpgradesPurchased ─────────────────────────────────────────

describe('formatUpgradesPurchased', () => {
  const testFlavor: ModeFlavor = {
    id: 'test',
    displayName: 'Test',
    themeClass: 'theme-test',
    scoreLabel: 'Score',
    showClickStats: false,
    resources: [],
    upgrades: [
      { id: 'u0', name: '🍻 Tavern Recruits', icon: '🍻', description: '' },
      { id: 'u1', name: '🪓 Sharpened Axes', icon: '🪓', description: '' },
      { id: 'u2', name: '🏗️ Lumber Mill', icon: '🏗️', description: '' },
    ],
    generators: [],
    attacks: [],
    pacts: [],
  }

  it('returns "none" for an empty list', () => {
    expect(formatUpgradesPurchased([], testFlavor)).toBe('none')
  })

  it('shows a single non-repeated purchase as just the name', () => {
    expect(formatUpgradesPurchased(['u1'], testFlavor)).toBe('🪓 Sharpened Axes')
  })

  it('aggregates repeats with ×N suffix', () => {
    expect(formatUpgradesPurchased(['u0', 'u0', 'u0'], testFlavor)).toBe('🍻 Tavern Recruits ×3')
  })

  it('preserves first-purchase order across distinct ids', () => {
    expect(formatUpgradesPurchased(['u0', 'u1', 'u0', 'u2'], testFlavor)).toBe(
      '🍻 Tavern Recruits ×2, 🪓 Sharpened Axes, 🏗️ Lumber Mill',
    )
  })

  it('falls back to the raw id for unknown upgrades', () => {
    expect(formatUpgradesPurchased(['ghost', 'ghost'], testFlavor)).toBe('ghost ×2')
  })
})
