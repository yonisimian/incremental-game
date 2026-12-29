import { describe, expect, it } from 'vitest'
import {
  activeSellSurges,
  advanceGameSec,
  applyEffect,
  applyGeneratorSell,
  collectModifiers,
  computeClickIncome,
  readSellTimes,
  recordSellTime,
  SELL_TIMES_KEY,
  sellTimesRetention,
  validateModeDefinition,
} from '../src/index.js'
import type {
  EffectRef,
  GeneratorDefinition,
  ModeDefinition,
  PlayerState,
  UpgradeDefinition,
} from '../src/index.js'

// ─── Fixtures ────────────────────────────────────────────────────────

const flat = (id: string): GeneratorDefinition => ({
  id,
  cost: { r0: { baseCost: 10 } },
  production: { resource: 'r0', rate: 1 },
})

/** +1 click income per sale of any generator, 10 s each, at most 3. */
const CLICK_SURGE: EffectRef = {
  type: 'sellSurge',
  generator: 'allGenerators',
  field: 'clickIncome',
  stage: 'additive',
  perSold: 1,
  durationSec: 10,
  maxStacks: 3,
}

/** ×(1 + 0.1 per g1 sale) on r0, 30 s each, at most 5. */
const G1_SURGE: EffectRef = {
  type: 'sellSurge',
  generator: 'g1',
  field: 'r0',
  stage: 'multiplicative',
  perSold: 0.1,
  durationSec: 30,
  maxStacks: 5,
}

function upgrade(id: string, effects: EffectRef[]): UpgradeDefinition {
  return { id, cost: [{ r0: { baseCost: 0 } }], purchaseLimit: 1, effects }
}

function makeMode(upgrades: UpgradeDefinition[] = []): ModeDefinition {
  return {
    resources: ['r0'],
    scoreResource: 'r0',
    upgrades,
    goals: [{ type: 'timed', label: '⏱ Timed', durationSec: 300 }],
    clicksEnabled: true,
    highlightEnabled: false,
    initialResources: { r0: 0 },
    initialMeta: {},
    generators: [flat('g0'), flat('g1')],
    attacks: [],
    pacts: [],
    flavors: [
      {
        id: 'test',
        displayName: 'Test',
        themeClass: 'test',
        scoreLabel: 'Score',
        showClickStats: false,
        resources: [{ key: 'r0', displayName: 'Res', icon: '🔵' }],
        upgrades: upgrades.map((u) => ({ id: u.id, name: u.id, icon: '🔧', description: '' })),
        generators: [
          { id: 'g0', name: 'Gen 0', icon: '🏭' },
          { id: 'g1', name: 'Gen 1', icon: '🏭' },
        ],
        attacks: [],
        pacts: [],
      },
    ],
  }
}

const MODE = makeMode([upgrade('u-click', [CLICK_SURGE]), upgrade('u-g1', [G1_SURGE])])

function makeState(overrides?: Partial<PlayerState>): PlayerState {
  return {
    score: 0,
    resources: { r0: 0 },
    upgrades: { 'u-click': 1, 'u-g1': 1 },
    generators: { g0: 10, g1: 10 },
    pendingAttacks: [],
    meta: {},
    ...overrides,
  }
}

/** Sell `id` at game second `atSec` (the clock only moves forward). */
function sellAt(state: PlayerState, id: string, atSec: number, mode = MODE): void {
  const now = typeof state.meta.gameSec === 'number' ? state.meta.gameSec : 0
  advanceGameSec(state, atSec - now)
  applyGeneratorSell(state, id, mode)
}

function at(state: PlayerState, sec: number): PlayerState {
  return { ...state, meta: { ...state.meta, gameSec: sec } }
}

const clickIncome = (state: PlayerState): number =>
  computeClickIncome(collectModifiers(state, MODE))

// ─── Recording sale times ────────────────────────────────────────────

describe('recordSellTime', () => {
  it('dates each sale at the game clock', () => {
    const state = makeState()
    sellAt(state, 'g0', 2)
    sellAt(state, 'g0', 5)
    expect(readSellTimes(state, 'g0')).toEqual([2, 5])
    expect(readSellTimes(state, 'g1')).toEqual([])
  })

  it('drops sales past the window and keeps at most the newest few, for every generator', () => {
    const state = makeState()
    state.meta.gameSec = 100
    state.meta[SELL_TIMES_KEY] = { g0: [80, 95, 96, 97, 98], g1: [70] }
    recordSellTime(state, 'g0', 10, 3)
    expect(state.meta[SELL_TIMES_KEY]).toEqual({ g0: [97, 98, 100] })
  })

  it('builds a new record rather than mutating the old one', () => {
    const state = makeState()
    const before = { g0: [1] }
    state.meta[SELL_TIMES_KEY] = before
    recordSellTime(state, 'g0', 10, 3)
    expect(before).toEqual({ g0: [1] })
  })

  it('records nothing in a mode without a sell surge', () => {
    const state = makeState({ upgrades: {} })
    applyGeneratorSell(state, 'g0', makeMode())
    expect(state.meta[SELL_TIMES_KEY]).toBeUndefined()
  })
})

describe('sellTimesRetention', () => {
  it('keeps the longest window and the largest cap across upgrades and perks', () => {
    const perkSurge: EffectRef = { ...CLICK_SURGE, durationSec: 45, maxStacks: 2 }
    const mode = { ...MODE, perks: [{ id: 'p', effects: [perkSurge] }] }
    expect(sellTimesRetention(mode)).toEqual({ keepSec: 45, keepCount: 5 })
  })

  it('is null without a surge', () => {
    expect(sellTimesRetention(makeMode())).toBeNull()
  })
})

// ─── The effect ──────────────────────────────────────────────────────

describe('sellSurge', () => {
  it('is inactive before any sale', () => {
    expect(applyEffect(CLICK_SURGE, makeState(), MODE)).toBeNull()
    expect(clickIncome(makeState())).toBe(clickIncome(makeState({ upgrades: {} })))
  })

  it('gives each sale its own window, and stacks open ones', () => {
    const state = makeState()
    sellAt(state, 'g0', 0)
    sellAt(state, 'g1', 4)
    expect(applyEffect(CLICK_SURGE, at(state, 5), MODE)).toEqual({
      stage: 'additive',
      field: 'clickIncome',
      value: 2,
    })
    // The first sale's window closes at 10, the second's at 14.
    expect(applyEffect(CLICK_SURGE, at(state, 10), MODE)).toMatchObject({ value: 1 })
    expect(applyEffect(CLICK_SURGE, at(state, 14), MODE)).toBeNull()
  })

  it('counts at most maxStacks sales', () => {
    const state = makeState()
    for (let i = 0; i < 5; i += 1) sellAt(state, 'g0', i)
    expect(applyEffect(CLICK_SURGE, state, MODE)).toMatchObject({ value: 3 })
  })

  it('a per-generator surge ignores other generators, and multiplies', () => {
    const state = makeState()
    sellAt(state, 'g0', 0)
    expect(applyEffect(G1_SURGE, state, MODE)).toBeNull()
    sellAt(state, 'g1', 1)
    sellAt(state, 'g1', 2)
    const out = applyEffect(G1_SURGE, state, MODE) as { value: number }
    expect(out.value).toBeCloseTo(1.2)
  })

  it('an increased surge feeds the bare fraction, not 1 + fraction', () => {
    const state = makeState()
    sellAt(state, 'g1', 0)
    sellAt(state, 'g1', 1)
    const out = applyEffect({ ...G1_SURGE, stage: 'increased' }, state, MODE) as { value: number }
    expect(out.value).toBeCloseTo(0.2)
  })

  it('raises click income while a window is open', () => {
    const state = makeState()
    const base = clickIncome(state)
    sellAt(state, 'g0', 0)
    sellAt(state, 'g0', 1)
    expect(clickIncome(at(state, 5))).toBe(base + 2)
    expect(clickIncome(at(state, 11))).toBe(base)
  })
})

describe('activeSellSurges', () => {
  it('lists each open surge with its value and next drop', () => {
    const state = makeState()
    sellAt(state, 'g1', 0)
    sellAt(state, 'g1', 3)
    const surges = activeSellSurges(at(state, 4), MODE)
    expect(surges).toHaveLength(2)
    expect(surges[0]).toEqual({
      field: 'clickIncome',
      stage: 'additive',
      value: 2,
      stacks: 2,
      nextDropSec: 10,
    })
    expect(surges[1]).toMatchObject({ field: 'r0', stacks: 2, nextDropSec: 30 })
    expect(surges[1].value).toBeCloseTo(1.2)
  })

  it('is empty when every window has closed', () => {
    const state = makeState()
    sellAt(state, 'g0', 0)
    expect(activeSellSurges(at(state, 31), MODE)).toEqual([])
  })
})

// ─── Validation ──────────────────────────────────────────────────────

describe('sellSurge validation', () => {
  const withSurge = (ref: EffectRef): ModeDefinition => makeMode([upgrade('u', [ref])])

  it('accepts the fixture', () => {
    expect(() => {
      validateModeDefinition('test', MODE)
    }).not.toThrow()
  })

  it('rejects an unknown field', () => {
    expect(() => {
      validateModeDefinition('test', withSurge({ ...CLICK_SURGE, field: 'nope' }))
    }).toThrow(/sellSurge targets unknown production field 'nope'/u)
  })

  it('rejects an unknown generator', () => {
    expect(() => {
      validateModeDefinition('test', withSurge({ ...G1_SURGE, generator: 'g9' }))
    }).toThrow(/unknown generator 'g9'/u)
  })

  it('requires a whole, positive stack cap', () => {
    const { maxStacks: _, ...uncapped } = CLICK_SURGE
    expect(() => {
      validateModeDefinition('test', withSurge(uncapped))
    }).toThrow()
    expect(() => {
      validateModeDefinition('test', withSurge({ ...CLICK_SURGE, maxStacks: 1.5 }))
    }).toThrow()
  })
})
