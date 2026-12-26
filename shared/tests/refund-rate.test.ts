import { describe, expect, it } from 'vitest'
import {
  applyEffect,
  applyGeneratorSell,
  baseGeneratorRefundRate,
  DEFAULT_MODE,
  GENERATOR_SELL_REFUND_RATE,
  getGeneratorRefundRate,
  getGeneratorSellRefund,
  getModeDefinition,
  parseTreeFile,
  validateModeDefinition,
} from '../src/index.js'
import idlerTreeFile from '../trees/idler.json' with { type: 'json' }
import type {
  EffectRef,
  GeneratorDefinition,
  ModeDefinition,
  PlayerState,
  UpgradeDefinition,
} from '../src/index.js'

// ─── Fixtures ────────────────────────────────────────────────────────
//
// Two generators with exact prices (100 / 200 / 400 …), so every refund is an
// integer and a raised rate shows up exactly.

const curve = { baseCost: 100, scaleType: 'exponential', scaleFactor: 2 } as const
const G0: GeneratorDefinition = {
  id: 'g0',
  cost: { r0: curve },
  production: { resource: 'r0', rate: 1 },
}
const G1: GeneratorDefinition = {
  id: 'g1',
  cost: { r0: curve },
  production: { resource: 'r0', rate: 1 },
}

function upgrade(id: string, effects: EffectRef[], purchaseLimit = 5): UpgradeDefinition {
  return { id, cost: { r0: { baseCost: 0 } }, purchaseLimit, effects }
}

/** +10% on every generator per level. */
const ALL_UP = upgrade('u-all', [{ type: 'generatorRefund', generator: 'all', add: 0.1 }])
/** +20% on g0 only. */
const G0_UP = upgrade('u-g0', [{ type: 'generatorRefund', generator: 'g0', add: 0.2 }], 1)

function makeMode(
  sellRefund: ModeDefinition['sellRefund'] | null = { rate: 0.5, max: 0.8 },
  upgrades: UpgradeDefinition[] = [ALL_UP, G0_UP],
): ModeDefinition {
  return {
    resources: ['r0'],
    scoreResource: 'r0',
    upgrades,
    goals: [{ type: 'timed', label: '⏱ Timed', durationSec: 30 }],
    clicksEnabled: false,
    highlightEnabled: false,
    initialResources: { r0: 0 },
    initialMeta: {},
    generators: [G0, G1],
    ...(sellRefund ? { sellRefund } : {}),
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

function makeState(overrides?: Partial<PlayerState>): PlayerState {
  return {
    score: 0,
    resources: { r0: 0 },
    upgrades: {},
    generators: { g0: 3, g1: 3 },
    pendingAttacks: [],
    meta: {},
    ...overrides,
  }
}

// ─── The effect ──────────────────────────────────────────────────────

describe('generatorRefund params', () => {
  const mode = makeMode()
  const apply = (params: Record<string, unknown>): unknown =>
    applyEffect({ type: 'generatorRefund', ...params }, makeState(), mode)

  it('echoes the raise, for one generator or all', () => {
    expect(apply({ generator: 'all', add: 0.1 })).toEqual({
      kind: 'generatorRefund',
      generator: 'all',
      add: 0.1,
    })
    expect(apply({ generator: 'g0', add: 0.1 })).toEqual({
      kind: 'generatorRefund',
      generator: 'g0',
      add: 0.1,
    })
  })

  it('rejects a raise outside (0, 1)', () => {
    expect(() => apply({ generator: 'all', add: 0 })).toThrow()
    expect(() => apply({ generator: 'all', add: 1 })).toThrow()
  })

  it('requires a generator, so "all" is said outright', () => {
    expect(() => apply({ add: 0.1 })).toThrow()
  })
})

// ─── The rate ────────────────────────────────────────────────────────

describe('getGeneratorRefundRate', () => {
  const mode = makeMode()

  it('is the mode base rate with no upgrade', () => {
    expect(getGeneratorRefundRate(makeState(), mode, 'g0')).toBe(0.5)
  })

  it('adds per level owned', () => {
    const state = makeState({ upgrades: { 'u-all': 2 } })
    expect(getGeneratorRefundRate(state, mode, 'g0')).toBeCloseTo(0.7)
    expect(getGeneratorRefundRate(state, mode, 'g1')).toBeCloseTo(0.7)
  })

  it('a per-generator raise touches only its generator, and stacks with an all-generator one', () => {
    const state = makeState({ upgrades: { 'u-all': 1, 'u-g0': 1 } })
    expect(getGeneratorRefundRate(state, mode, 'g0')).toBeCloseTo(0.8)
    expect(getGeneratorRefundRate(state, mode, 'g1')).toBeCloseTo(0.6)
  })

  it('is capped at the mode max', () => {
    const state = makeState({ upgrades: { 'u-all': 5, 'u-g0': 1 } })
    expect(getGeneratorRefundRate(state, mode, 'g0')).toBe(0.8)
    expect(getGeneratorRefundRate(state, mode, 'g1')).toBe(0.8)
  })

  it('falls back to the default rate, not raisable, without sellRefund', () => {
    const bare = makeMode(null, [])
    expect(baseGeneratorRefundRate(bare)).toBe(GENERATOR_SELL_REFUND_RATE)
    expect(getGeneratorRefundRate(makeState(), bare, 'g0')).toBe(GENERATOR_SELL_REFUND_RATE)
  })
})

// ─── The sale ────────────────────────────────────────────────────────

describe('selling at a raised rate', () => {
  const mode = makeMode()

  it('prices the refund at rate × cut, floored', () => {
    // Third copy costs 400: 400 × 0.7 = 280, cut by 0.33 → 92.4.
    expect(getGeneratorSellRefund(G0, 3, 0.7, 1)).toBe(280)
    expect(getGeneratorSellRefund(G0, 3, 0.7, 0.33)).toBe(92)
  })

  it('applyGeneratorSell credits and records the raised refund', () => {
    const state = makeState({ upgrades: { 'u-all': 1, 'u-g0': 1 } })
    applyGeneratorSell(state, 'g0', mode)
    expect(state.resources.r0).toBe(320) // 400 × 0.8
    expect(state.generatorSales?.g0).toEqual({ sold: 1, refunded: 320 })
  })

  it('the enemy cut still applies on top', () => {
    const state = makeState({ upgrades: { 'u-all': 2 }, incomingRefundFactor: 0.5 })
    applyGeneratorSell(state, 'g1', mode)
    expect(state.resources.r0).toBe(140) // 400 × 0.7 × 0.5
  })
})

// ─── Validation ──────────────────────────────────────────────────────

describe('sellRefund validation', () => {
  it('accepts the fixture', () => {
    expect(() => {
      validateModeDefinition('test', makeMode())
    }).not.toThrow()
  })

  it.each([[{ rate: 0.6, max: 0.5 }], [{ rate: 0.5, max: 1 }], [{ rate: 0, max: 0.5 }]])(
    'rejects %o',
    (sellRefund) => {
      expect(() => {
        validateModeDefinition('test', makeMode(sellRefund, []))
      }).toThrow(/sellRefund needs/u)
    },
  )

  it('rejects a generatorRefund with no room under the cap', () => {
    expect(() => {
      validateModeDefinition('test', makeMode(null))
    }).toThrow(/no room to raise the refund/u)
    expect(() => {
      validateModeDefinition('test', makeMode({ rate: 0.5, max: 0.5 }))
    }).toThrow(/no room to raise the refund/u)
  })

  it('rejects a generator with the reserved id "all"', () => {
    const mode = makeMode({ rate: 0.5, max: 0.8 }, [])
    const def: ModeDefinition = {
      ...mode,
      generators: [...mode.generators, { ...G0, id: 'all' }],
      flavors: mode.flavors.map((f) => ({
        ...f,
        generators: [...f.generators, { id: 'all', name: 'All', icon: '?' }],
      })),
    }
    expect(() => {
      validateModeDefinition('test', def)
    }).toThrow(/reserved/u)
  })

  it('rejects a generatorRefund naming an unknown generator', () => {
    const bad = upgrade('u-bad', [{ type: 'generatorRefund', generator: 'g9', add: 0.1 }])
    expect(() => {
      validateModeDefinition('test', makeMode({ rate: 0.5, max: 0.8 }, [bad]))
    }).toThrow(/unknown generator 'g9'/u)
  })

  it('the tree schema bounds sellRefund', () => {
    const idler = getModeDefinition(DEFAULT_MODE)
    expect(idler.sellRefund).toEqual({ rate: 0.5, max: 0.8 })
    const file = (sellRefund: unknown): unknown => ({ ...idlerTreeFile, sellRefund })
    expect(() => parseTreeFile(file({ rate: 0.5, max: 1.2 }))).toThrow()
    expect(() => parseTreeFile(file({ rate: 0.5 }))).toThrow()
  })
})
