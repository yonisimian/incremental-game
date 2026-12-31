import { describe, expect, it } from 'vitest'
import {
  PREVIEW_COST_COPIES,
  generatorGains,
  isEmptyPreview,
  previewPurchase,
} from '../src/purchase-preview.js'
import type { ModeDefinition } from '../src/modes/types.js'
import type {
  EffectRef,
  GeneratorDefinition,
  PlayerState,
  UpgradeDefinition,
} from '../src/types.js'

describe('previewPurchase — automatic clicks', () => {
  it('shows the clicks per second an auto-clicker adds, and what a copy of its generator adds', () => {
    const mode = makeMode({
      clicksEnabled: true,
      generators: [makeGen('g0', 'r0', 1)],
      upgrades: [
        makeUpgrade('flat', [{ type: 'autoClick', clicksPerSec: 2 }], 5),
        makeUpgrade('per-gen', [{ type: 'autoClick', clicksPerSec: 0.5, generator: 'g0' }]),
      ],
    })
    const state = makeState({ upgrades: { flat: 1, 'per-gen': 1 }, generators: { g0: 2 } })
    expect(previewPurchase(state, mode, { kind: 'upgrade', id: 'flat' }).autoClicks).toEqual({
      before: 3,
      after: 5,
    })
    const copy = previewPurchase(state, mode, { kind: 'generator', id: 'g0' })
    expect(copy.autoClicks).toEqual({ before: 3, after: 3.5 })
    // An auto-clicker alone is something to show.
    expect(isEmptyPreview({ resources: {}, autoClicks: { before: 0, after: 1 } })).toBe(false)
  })
})

// ─── Helpers ─────────────────────────────────────────────────────────

function makeGen(id: string, resource: string, rate: number): GeneratorDefinition {
  return {
    id,
    cost: { r0: { baseCost: 10, scaleType: 'exponential', scaleFactor: 1.5 } },
    production: { resource, rate },
  }
}

function makeUpgrade(id: string, effects: EffectRef[], purchaseLimit = 1): UpgradeDefinition {
  return {
    id,
    cost: [{ r0: { baseCost: 10, scaleType: 'exponential', scaleFactor: 1 } }],
    purchaseLimit,
    effects,
  }
}

function makeMode(overrides?: Partial<ModeDefinition>): ModeDefinition {
  const resources = overrides?.resources ?? ['r0']
  const generators = overrides?.generators ?? []
  const upgrades = overrides?.upgrades ?? []
  return {
    resources,
    scoreResource: resources[0],
    upgrades,
    goals: [{ type: 'timed', label: '⏱ Timed', durationSec: 30 }],
    clicksEnabled: false,
    highlightEnabled: false,
    initialResources: {},
    initialMeta: {},
    generators,
    attacks: [],
    pacts: [],
    flavors: [
      {
        id: 'test',
        displayName: 'Test',
        themeClass: 'test',
        scoreLabel: 'Score',
        showClickStats: false,
        resources: resources.map((key) => ({ key, displayName: key, icon: '🔵' })),
        upgrades: upgrades.map((u) => ({ id: u.id, name: u.id, icon: '⬆️', description: '' })),
        generators: generators.map((g) => ({ id: g.id, name: g.id, icon: '⚙️' })),
        attacks: [],
        pacts: [],
      },
    ],
    ...overrides,
  }
}

function makeState(overrides?: Partial<PlayerState>): PlayerState {
  return {
    score: 0,
    resources: { r0: 100 },
    upgrades: {},
    generators: {},
    pendingAttacks: [],
    meta: {},
    ...overrides,
  }
}

/** Base producer of 10/s plus one generator of 30/s: base 10, total 40. */
const BASE_10: EffectRef = { type: 'baseModifier', stage: 'additive', field: 'b0', value: 10 }

// ─── Tests ───────────────────────────────────────────────────────────

describe('previewPurchase', () => {
  it('shows a base multiplier on base and total (10 → 15, 40 → 45)', () => {
    const u0 = makeUpgrade('u0', [
      { type: 'baseModifier', stage: 'multiplicative', field: 'b0', value: 1.5 },
    ])
    const mode = makeMode({
      effects: [BASE_10],
      generators: [makeGen('g0', 'r0', 30)],
      upgrades: [u0],
    })
    const p = previewPurchase(makeState({ generators: { g0: 1 } }), mode, {
      kind: 'upgrade',
      id: 'u0',
    })
    expect(p.resources.r0).toEqual({
      base: { before: 10, after: 15 },
      total: { before: 40, after: 45 },
    })
    expect(p.click).toBeUndefined()
  })

  it('shows a resource-wide multiplier on the total alone', () => {
    const u0 = makeUpgrade('u0', [
      { type: 'baseModifier', stage: 'multiplicative', field: 'r0', value: 2 },
    ])
    const mode = makeMode({
      effects: [BASE_10],
      generators: [makeGen('g0', 'r0', 30)],
      upgrades: [u0],
    })
    const p = previewPurchase(makeState({ generators: { g0: 1 } }), mode, {
      kind: 'upgrade',
      id: 'u0',
    })
    expect(p.resources.r0).toEqual({ total: { before: 40, after: 80 } })
  })

  it('shows a generator boost on that generator, all generators and the total', () => {
    const u0 = makeUpgrade('u0', [
      { type: 'baseModifier', stage: 'multiplicative', field: 'g0', value: 2 },
    ])
    const mode = makeMode({
      effects: [BASE_10],
      generators: [makeGen('g0', 'r0', 3), makeGen('g1', 'r0', 5)],
      upgrades: [u0],
    })
    const p = previewPurchase(makeState({ generators: { g0: 2, g1: 1 } }), mode, {
      kind: 'upgrade',
      id: 'u0',
    })
    expect(p.resources.r0).toEqual({
      byGenerator: { g0: { before: 6, after: 12 } },
      generators: { before: 11, after: 17 },
      total: { before: 21, after: 27 },
    })
  })

  it('lists every generator an all-generators boost moves', () => {
    const u0 = makeUpgrade('u0', [
      { type: 'baseModifier', stage: 'multiplicative', field: 'allGenerators', value: 2 },
    ])
    const mode = makeMode({
      generators: [makeGen('g0', 'r0', 3), makeGen('g1', 'r0', 5)],
      upgrades: [u0],
    })
    const p = previewPurchase(makeState({ generators: { g0: 1, g1: 1 } }), mode, {
      kind: 'upgrade',
      id: 'u0',
    })
    expect(p.resources.r0.byGenerator).toEqual({
      g0: { before: 3, after: 6 },
      g1: { before: 5, after: 10 },
    })
    expect(p.resources.r0.generators).toEqual({ before: 8, after: 16 })
  })

  it('shows a generator boost after a global multiplier, as delivered', () => {
    const u0 = makeUpgrade('u0', [
      { type: 'baseModifier', stage: 'additive', field: 'g0', value: 1 },
    ])
    const mode = makeMode({
      effects: [{ type: 'baseModifier', stage: 'multiplicative', field: 'r0', value: 2 }],
      generators: [makeGen('g0', 'r0', 3)],
      upgrades: [u0],
    })
    const p = previewPurchase(makeState({ generators: { g0: 1 } }), mode, {
      kind: 'upgrade',
      id: 'u0',
    })
    expect(p.resources.r0.byGenerator).toEqual({ g0: { before: 6, after: 8 } })
  })

  it('shows a generator buy on that generator, bonuses included', () => {
    const u0 = makeUpgrade('u0', [
      { type: 'baseModifier', stage: 'multiplicative', field: 'g0', value: 2 },
    ])
    const mode = makeMode({
      effects: [BASE_10],
      generators: [makeGen('g0', 'r0', 3)],
      upgrades: [u0],
    })
    const state = makeState({ generators: { g0: 2 }, upgrades: { u0: 1 } })
    const p = previewPurchase(state, mode, { kind: 'generator', id: 'g0' })
    // 3·2·2 → 3·3·2
    expect(p.resources.r0).toEqual({
      byGenerator: { g0: { before: 12, after: 18 } },
      generators: { before: 12, after: 18 },
      total: { before: 22, after: 28 },
    })
  })

  it('previews several generator copies at once', () => {
    const mode = makeMode({ generators: [makeGen('g0', 'r0', 3)] })
    const p = previewPurchase(makeState(), mode, { kind: 'generator', id: 'g0', count: 4 })
    expect(p.resources.r0.generators).toEqual({ before: 0, after: 12 })
  })

  it('picks up synergies that read owned counts', () => {
    // Each lower-tier unit boosts higher tiers: the new g1 produces 5 × (1 + 0.5 × 4 g0s).
    const mode = makeMode({
      generators: [makeGen('g0', 'r0', 1), makeGen('g1', 'r0', 5)],
      effects: [{ type: 'lowerTierBoost', perUnit: 0.5 }],
    })
    const state = makeState({ generators: { g0: 4, g1: 0 } })
    const p = previewPurchase(state, mode, { kind: 'generator', id: 'g1' })
    expect(p.resources.r0.byGenerator).toEqual({ g1: { before: 0, after: 15 } })
    expect(p.resources.r0.generators).toEqual({ before: 4, after: 19 })
  })

  it('shows a click upgrade on click income only', () => {
    const u0 = makeUpgrade('u0', [
      { type: 'baseModifier', stage: 'additive', field: 'clickIncome', value: 2 },
    ])
    const mode = makeMode({
      clicksEnabled: true,
      effects: [
        BASE_10,
        { type: 'baseModifier', stage: 'additive', field: 'clickIncome', value: 1 },
      ],
      upgrades: [u0],
    })
    const p = previewPurchase(makeState(), mode, { kind: 'upgrade', id: 'u0' })
    expect(p.click).toEqual({ before: 1, after: 3 })
    expect(p.resources).toEqual({})
  })

  it('shows moving the highlight onto clicks: production down, every click up', () => {
    const u0 = makeUpgrade('u0', [{ type: 'systemUnlock', system: 'highlightOnClicks' }])
    const mode = makeMode({
      clicksEnabled: true,
      highlightEnabled: true,
      initialMeta: { highlight: 'r0' },
      effects: [
        BASE_10,
        { type: 'baseModifier', stage: 'additive', field: 'clickIncome', value: 1 },
        { type: 'highlightMultiplier', multiplier: 2 },
      ],
      upgrades: [u0],
    })
    const state = makeState({ meta: { highlight: 'r0' } })
    const p = previewPurchase(state, mode, { kind: 'upgrade', id: 'u0' })
    expect(p.click).toEqual({ before: 1, after: 2 })
    expect(p.resources.r0.total).toEqual({ before: 20, after: 10 })

    const released = previewPurchase(makeState({ meta: { highlight: null } }), mode, {
      kind: 'upgrade',
      id: 'u0',
    })
    expect(released.click).toEqual({ before: 1, after: 2 })
    expect(released.resources).toEqual({})
  })

  it('previews empty for an upgrade with no production effect', () => {
    const u0 = makeUpgrade('u0', [{ type: 'panelUnlock', panel: 'generators' }])
    const mode = makeMode({ clicksEnabled: true, effects: [BASE_10], upgrades: [u0] })
    const p = previewPurchase(makeState(), mode, { kind: 'upgrade', id: 'u0' })
    expect(isEmptyPreview(p)).toBe(true)
  })

  it('previews empty for a generator multiplier with no generators owned', () => {
    const u0 = makeUpgrade('u0', [
      { type: 'baseModifier', stage: 'multiplicative', field: 'allGenerators', value: 3 },
    ])
    const mode = makeMode({
      effects: [BASE_10],
      generators: [makeGen('g0', 'r0', 1)],
      upgrades: [u0],
    })
    const p = previewPurchase(makeState(), mode, { kind: 'upgrade', id: 'u0' })
    expect(isEmptyPreview(p)).toBe(true)
  })

  it('compounds the next level of a repeatable upgrade', () => {
    const u0 = makeUpgrade(
      'u0',
      [{ type: 'baseModifier', stage: 'multiplicative', field: 'b0', value: 2 }],
      5,
    )
    const mode = makeMode({ effects: [BASE_10], upgrades: [u0] })
    const p = previewPurchase(makeState({ upgrades: { u0: 2 } }), mode, {
      kind: 'upgrade',
      id: 'u0',
    })
    expect(p.resources.r0.total).toEqual({ before: 40, after: 80 })
  })

  it('applies external modifiers to both sides', () => {
    const u0 = makeUpgrade('u0', [
      { type: 'baseModifier', stage: 'additive', field: 'b0', value: 10 },
    ])
    const mode = makeMode({ effects: [BASE_10], upgrades: [u0] })
    const halve = () => [{ stage: 'multiplicative' as const, field: 'r0', value: 0.5 }]
    const p = previewPurchase(makeState(), mode, { kind: 'upgrade', id: 'u0' }, halve)
    expect(p.resources.r0.total).toEqual({ before: 5, after: 10 })
  })

  it('leaves the state untouched and charges nothing', () => {
    const u0 = makeUpgrade('u0', [
      { type: 'baseModifier', stage: 'additive', field: 'b0', value: 1 },
    ])
    const mode = makeMode({ upgrades: [u0], generators: [makeGen('g0', 'r0', 1)] })
    const state = makeState()
    const snapshot = structuredClone(state)
    previewPurchase(state, mode, { kind: 'upgrade', id: 'u0' })
    previewPurchase(state, mode, { kind: 'generator', id: 'g0' })
    expect(state).toEqual(snapshot)
  })
})

describe('previewPurchase — generator costs', () => {
  const gens = [makeGen('g0', 'r0', 1), makeGen('g1', 'r0', 2)]
  const tenCopies = (owned: number) =>
    Array.from({ length: PREVIEW_COST_COPIES }, (_, i) =>
      Math.floor(10 * 1.5 ** (owned + i)),
    ).reduce((a, b) => a + b, 0)

  it('prices a cost cut over the next copies of that generator only', () => {
    const u0 = makeUpgrade('u0', [{ type: 'generatorCost', generator: 'g0', costFactor: 0.5 }])
    const mode = makeMode({ generators: gens, upgrades: [u0] })
    const p = previewPurchase(makeState({ generators: { g0: 2 } }), mode, {
      kind: 'upgrade',
      id: 'u0',
    })
    expect(p.resources).toEqual({})
    expect(Object.keys(p.generatorCosts!)).toEqual(['g0'])
    expect(p.generatorCosts!.g0.currency).toBe('r0')
    expect(p.generatorCosts!.g0.before).toBe(tenCopies(2))
    expect(p.generatorCosts!.g0.after).toBeLessThan(p.generatorCosts!.g0.before)
  })

  it('prices a curve-only cut, which leaves the next copy alone', () => {
    const u0 = makeUpgrade('u0', [{ type: 'generatorCost', generator: 'g0', scalingFactor: 0.5 }])
    const mode = makeMode({ generators: gens, upgrades: [u0] })
    const p = previewPurchase(makeState({ generators: { g0: 3 } }), mode, {
      kind: 'upgrade',
      id: 'u0',
    })
    expect(p.generatorCosts!.g0.after).toBeLessThan(p.generatorCosts!.g0.before)
  })

  it('shows no cost change for a generator buy', () => {
    const mode = makeMode({ generators: gens })
    const p = previewPurchase(makeState(), mode, { kind: 'generator', id: 'g0' })
    expect(p.generatorCosts).toBeUndefined()
  })
})

describe('generatorGains', () => {
  it('matches the production change previewPurchase reports, per query', () => {
    const mode = makeMode({
      resources: ['r0', 'r1'],
      generators: [makeGen('g0', 'r0', 1), makeGen('g1', 'r0', 5), makeGen('g2', 'r1', 2)],
      effects: [BASE_10, { type: 'lowerTierBoost', perUnit: 0.5 }],
    })
    const state = makeState({ generators: { g0: 4, g1: 1 } })
    const queries = mode.generators.flatMap((g) => [
      { id: g.id, count: 1 },
      { id: g.id, count: 3 },
    ])
    const gains = generatorGains(state, mode, queries)
    queries.forEach((q, i) => {
      const gen = mode.generators.find((g) => g.id === q.id)!
      const p = previewPurchase(state, mode, { kind: 'generator', ...q })
      const { before, after } = p.resources[gen.production.resource].generators!
      expect(gains[i]).toBeCloseTo(after - before)
    })
  })
})
