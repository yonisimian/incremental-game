// Meta generators: a generator whose production is copies of another generator
// (`production: { generator, rate }`). The test tree's g4 (Guild Hall) produces
// g0 (Woodcutter) copies at 0.2 per second per copy.

import { describe, expect, it } from 'vitest'
import type { ModeDefinition } from '../src/modes/types.js'
import type { GeneratorDefinition, PlayerState } from '../src/types.js'
import {
  collectGeneratorOutputs,
  collectModifiers,
  createInitialState,
  getModeDefinition,
  validateModeDefinition,
} from '../src/modes/index.js'
import { applyEffect } from '../src/effects/index.js'
import {
  applyGeneratorPurchase,
  applyGeneratorSell,
  boughtGeneratorCount,
  canSellGenerator,
  getGeneratorCost,
  producedGeneratorCount,
  removeGeneratorCopies,
  resolveGeneratorDef,
} from '../src/generators.js'
import {
  isMetaGenerator,
  metaGenerators,
  producedGenerator,
  producedResource,
  resourceGenerators,
} from '../src/generator-production.js'
import { applyGeneratorYieldTick, generatorYieldRates } from '../src/generator-yield.js'
import { generatorSellBlockReason } from '../src/purchase-validation.js'
import { generatorGains } from '../src/purchase-preview.js'
import { simulate } from '../src/simulation/index.js'
import { parseTreeFile } from '../src/tree/index.js'
import testTree from '../test-trees/test.json' with { type: 'json' }

const mode = getModeDefinition('test')
const G0 = mode.generators.find((g) => g.id === 'g0')!
const G4 = mode.generators.find((g) => g.id === 'g4')!

/** A player holding `generators`, rich in both resources. */
function makeState(generators: Record<string, number> = {}): PlayerState {
  const state = createInitialState(mode)
  state.resources.r0 = 1e9
  state.resources.r1 = 1e9
  Object.assign(state.generators, generators)
  return state
}

/** The test mode with `generators` in place of its own (flavors kept in step). */
function withGenerators(generators: GeneratorDefinition[]): ModeDefinition {
  return {
    ...mode,
    generators,
    flavors: mode.flavors.map((f) => ({
      ...f,
      generators: generators.map((g) => ({ id: g.id, name: g.id, icon: '🏭' })),
    })),
  }
}

/** Run `seconds` of meta-generator production in 0.25 s ticks. */
function tick(state: PlayerState, seconds: number, m: ModeDefinition = mode): void {
  for (let t = 0; t < Math.round(seconds / 0.25); t++) applyGeneratorYieldTick(state, m, 0.25)
}

// ─── Shape helpers ───────────────────────────────────────────────────

describe('generator production helpers', () => {
  it('tells a meta generator from a resource generator', () => {
    expect(isMetaGenerator(G4)).toBe(true)
    expect(producedGenerator(G4)).toBe('g0')
    expect(producedResource(G4)).toBeNull()
    expect(isMetaGenerator(G0)).toBe(false)
    expect(producedResource(G0)).toBe('r0')
    expect(producedGenerator(G0)).toBeNull()
  })

  it('splits the mode into resource and meta generators', () => {
    expect(metaGenerators(mode).map((g) => g.id)).toEqual(['g4'])
    expect(resourceGenerators(mode).map((g) => g.id)).toEqual(['g0', 'g1', 'g2', 'g3'])
  })
})

// ─── Production ──────────────────────────────────────────────────────

describe('applyGeneratorYieldTick', () => {
  it('builds a partial copy, then credits it whole as a produced copy', () => {
    const state = makeState({ g4: 1 })
    tick(state, 4) // 0.2/s × 4 s = 0.8 of a copy
    expect(state.generators.g0).toBe(0)
    expect(state.generatorProgress?.g0).toBeCloseTo(0.8, 9)
    tick(state, 1)
    expect(state.generators.g0).toBe(1)
    expect(producedGeneratorCount(state, 'g0')).toBe(1)
    expect(boughtGeneratorCount(state, 'g0')).toBe(0)
  })

  it('scales with the copies held', () => {
    const state = makeState({ g4: 5 })
    tick(state, 10) // 5 × 0.2 × 10
    expect(state.generators.g0).toBe(10)
  })

  it('does nothing without a meta generator copy', () => {
    const state = makeState({ g0: 3 })
    tick(state, 10)
    expect(state.generators.g0).toBe(3)
    expect(state.producedGenerators).toBeUndefined()
    expect(state.generatorProgress).toBeUndefined()
  })

  it('is boosted by a modifier naming the meta generator', () => {
    const boosted: ModeDefinition = {
      ...mode,
      effects: [
        ...(mode.effects ?? []),
        { type: 'baseModifier', stage: 'multiplicative', field: 'g4', value: 3 },
      ],
    }
    expect(generatorYieldRates(makeState({ g4: 1 }), boosted).g0).toBeCloseTo(0.6, 9)
  })

  it('is not boosted by an allGenerators production bonus', () => {
    const boosted: ModeDefinition = {
      ...mode,
      effects: [
        ...(mode.effects ?? []),
        { type: 'baseModifier', stage: 'additive', field: 'allGenerators', value: 5 },
      ],
    }
    const state = makeState({ g4: 1, g0: 1 })
    expect(generatorYieldRates(state, boosted).g0).toBeCloseTo(0.2, 9)
    // ...while a resource generator does take it.
    expect(collectGeneratorOutputs(state, boosted).g0.additivePerUnit).toBe(5)
  })

  it('adds no resource income of its own', () => {
    const withMeta = collectModifiers(makeState({ g4: 3 }), mode)
    const without = collectModifiers(makeState(), mode)
    expect(withMeta).toEqual(without)
  })

  it('advances a chain one step per tick, whatever the declaration order', () => {
    const g5: GeneratorDefinition = {
      id: 'g5',
      cost: { r0: { baseCost: 1 } },
      production: { generator: 'g4', rate: 4 },
    }
    // g5 declared before g4 and after: the same result either way.
    for (const generators of [
      [g5, ...mode.generators],
      [...mode.generators, g5],
    ]) {
      const m = withGenerators(generators)
      const state = makeState({ g5: 1 })
      applyGeneratorYieldTick(state, m, 0.25) // g5 fills one g4; g4 had none to run
      expect(state.generators.g4).toBe(1)
      expect(state.generators.g0).toBe(0)
      applyGeneratorYieldTick(state, m, 0.25)
      expect(state.generators.g4).toBe(2)
      expect(state.generatorProgress?.g0).toBeCloseTo(0.05, 9)
    }
  })

  it('stops at the target’s limit and drops the copies past it', () => {
    const m = withGenerators(mode.generators.map((g) => (g.id === 'g0' ? { ...g, limit: 3 } : g)))
    const state = makeState({ g4: 10, g0: 1 })
    tick(state, 5, m) // 10 copies' worth
    expect(state.generators.g0).toBe(3)
    expect(producedGeneratorCount(state, 'g0')).toBe(2)
  })
})

// ─── Price, sale, loss ───────────────────────────────────────────────

describe('produced copies and the economy', () => {
  it('do not raise the next copy’s price', () => {
    const state = makeState({ g0: 2, g4: 1 })
    const price = getGeneratorCost(resolveGeneratorDef(G0, state, mode, 'buy'), 2)
    state.generators.g0 = 7
    state.producedGenerators = { g0: 5 }
    const before = state.resources.r1
    applyGeneratorPurchase(state, 'g0', mode)
    expect(before - state.resources.r1).toBe(price)
    expect(state.generators.g0).toBe(8)
    expect(boughtGeneratorCount(state, 'g0')).toBe(3)
  })

  it('cannot be sold', () => {
    const state = makeState({ g0: 4 })
    state.producedGenerators = { g0: 4 }
    expect(canSellGenerator(state, G0)).toBe(false)
    expect(generatorSellBlockReason(state, 'g0', mode)).toBe('produced-only')
    applyGeneratorSell(state, 'g0', mode)
    expect(state.generators.g0).toBe(4)
  })

  it('leave a sale to the bought copies, refunded at their place on the curve', () => {
    const state = makeState({ g0: 5 })
    state.producedGenerators = { g0: 3 }
    const r1 = state.resources.r1
    applyGeneratorSell(state, 'g0', mode)
    expect(state.generators.g0).toBe(4)
    expect(producedGeneratorCount(state, 'g0')).toBe(3)
    // The second bought copy (index 1) is the one taken back.
    const refund = Math.floor(
      getGeneratorCost(resolveGeneratorDef(G0, state, mode, 'sell'), 1) * 0.5,
    )
    expect(state.resources.r1 - r1).toBe(refund)
  })

  it('are lost only after the bought ones', () => {
    const state = makeState({ g0: 5 })
    state.producedGenerators = { g0: 3 }
    removeGeneratorCopies(state, 'g0', 1)
    expect(producedGeneratorCount(state, 'g0')).toBe(3)
    removeGeneratorCopies(state, 'g0', 2)
    expect(state.generators.g0).toBe(2)
    expect(state.producedGenerators.g0).toBe(2)
    removeGeneratorCopies(state, 'g0', 9)
    expect(state.generators.g0).toBe(0)
    expect(state.producedGenerators.g0).toBe(0)
  })
})

// ─── Synergies, gains ────────────────────────────────────────────────

describe('meta generators beside the synergies', () => {
  it('take no part in dominantGenerator', () => {
    const state = makeState({ g4: 9, g0: 2 })
    expect(applyEffect({ type: 'dominantGenerator', multiplier: 3 }, state, mode)).toEqual([
      { stage: 'multiplicative', field: 'g0', value: 3 },
    ])
  })

  it('take no part in lowerTierBoost', () => {
    const state = makeState({ g0: 2, g4: 3 })
    expect(applyEffect({ type: 'lowerTierBoost', perUnit: 0.1 }, state, mode)).toEqual([])
  })

  it('price a buy’s gain in copies per second', () => {
    const state = makeState({ g4: 2 })
    const [one, three] = generatorGains(state, mode, [
      { id: 'g4', count: 1 },
      { id: 'g4', count: 3 },
    ])
    expect(one).toBeCloseTo(0.2, 9)
    expect(three).toBeCloseTo(0.6, 9)
  })
})

// ─── Validation ──────────────────────────────────────────────────────

describe('meta generator validation', () => {
  const meta = (id: string, target: string, rate = 1): GeneratorDefinition => ({
    id,
    cost: { r0: { baseCost: 1 } },
    production: { generator: target, rate },
  })

  it('accepts the test tree’s meta generator', () => {
    expect(() => {
      validateModeDefinition('t', mode)
    }).not.toThrow()
  })

  it('rejects an unknown target', () => {
    expect(() => {
      validateModeDefinition('t', withGenerators([...mode.generators, meta('g5', 'g9')]))
    }).toThrow(/unknown generator 'g9'/)
  })

  it('rejects a generator producing itself', () => {
    expect(() => {
      validateModeDefinition('t', withGenerators([...mode.generators, meta('g5', 'g5')]))
    }).toThrow(/loop/)
  })

  it('rejects a loop through several meta generators', () => {
    const loop = [...mode.generators, meta('g5', 'g6'), meta('g6', 'g5')]
    expect(() => {
      validateModeDefinition('t', withGenerators(loop))
    }).toThrow(/loop/)
  })

  it('rejects a non-positive rate', () => {
    expect(() => {
      validateModeDefinition('t', withGenerators([...mode.generators, meta('g5', 'g0', 0)]))
    }).toThrow(/positive/)
  })

  it('rejects a resource generator producing an unknown resource', () => {
    const bad = mode.generators.map((g) =>
      g.id === 'g0' ? { ...g, production: { resource: 'r9', rate: 1 } } : g,
    )
    expect(() => {
      validateModeDefinition('t', withGenerators(bad))
    }).toThrow(/unknown resource 'r9'/)
  })

  it('rejects a non-positive meta rate in a tree file', () => {
    const tree = structuredClone(testTree) as { generators: { production: object }[] }
    tree.generators[4].production = { generator: 'g0', rate: 0 }
    expect(() => parseTreeFile(tree)).toThrow()
  })
})

// ─── Simulation ──────────────────────────────────────────────────────

describe('meta generators in the simulator', () => {
  it('turns a bought meta generator into income from produced copies', () => {
    const rich: ModeDefinition = { ...mode, initialResources: { r0: 1000, r1: 100 } }
    const result = simulate(
      {
        version: 1,
        name: 't',
        mode: 'test',
        actions: [
          { kind: 'buy', upgradeId: 'g1-g2' },
          { kind: 'buy', upgradeId: 'g3-g4' },
          { kind: 'buy_generator', generatorId: 'g4' },
        ],
      },
      { modeDef: rich, goal: { kind: 'timed', durationSec: 30 } },
    )
    const at = (sec: number): number =>
      result.snapshots.find((s) => Math.abs(s.timeSec - sec) < 1e-9)!.incomePerSec.r0
    // One Guild Hall: a Woodcutter every 5 s, each worth 0.5 r0/s.
    expect(at(29) - at(9)).toBeGreaterThanOrEqual(4 * 0.5)
  })
})
