import { describe, expect, it } from 'vitest'
import {
  computeIncome,
  computeClickIncome,
  computePassiveRates,
  applyPassiveTick,
} from '../src/modifiers/pipeline.js'
import type { Modifier } from '../src/modifiers/types.js'
import { INCOMING_CLICK_INCOME_FIELD } from '../src/modifiers/types.js'
import type { PlayerState } from '../src/types.js'

const NEUTRAL_CLICK = { own: { add: 0, inc: 0, mult: 1 }, incoming: { add: 0, inc: 0, mult: 1 } }

// ─── computeIncome ───────────────────────────────────────────────────

describe('computeIncome', () => {
  it('returns zeroed context with no modifiers', () => {
    const ctx = computeIncome([])
    expect(ctx.clickIncome).toEqual(NEUTRAL_CLICK)
    expect(ctx.resources).toEqual({})
  })

  it('sums additive modifiers into a resource global layer', () => {
    const mods: Modifier[] = [
      { stage: 'additive', field: 'currency', value: 3 },
      { stage: 'additive', field: 'currency', value: 2 },
    ]
    const ctx = computeIncome(mods, ['currency'])
    expect(ctx.resources.currency.global.add).toBe(5)
  })

  it('applies additive then multiplicative on the global layer', () => {
    const mods: Modifier[] = [
      { stage: 'additive', field: 'currency', value: 5 },
      { stage: 'multiplicative', field: 'currency', value: 3 },
    ]
    expect(computePassiveRates(mods, ['currency']).currency).toBe(15) // 5 * 3
  })

  it('routes own and incoming click modifiers into separate accumulators', () => {
    const mods: Modifier[] = [
      { stage: 'additive', field: 'clickIncome', value: 1 },
      { stage: 'additive', field: 'clickIncome', value: 1 },
      { stage: 'multiplicative', field: 'clickIncome', value: 2 },
      { stage: 'multiplicative', field: INCOMING_CLICK_INCOME_FIELD, value: 0.5 },
      { stage: 'additive', field: INCOMING_CLICK_INCOME_FIELD, value: -1 },
    ]
    expect(computeIncome(mods).clickIncome).toEqual({
      own: { add: 2, inc: 0, mult: 2 },
      incoming: { add: -1, inc: 0, mult: 0.5 },
    })
  })

  it('ignores globalMultiplier modifiers in the pipeline', () => {
    const mods: Modifier[] = [
      { stage: 'additive', field: 'globalMultiplier', value: 0.5 },
      { stage: 'multiplicative', field: 'globalMultiplier', value: 3 },
    ]
    const ctx = computeIncome(mods)
    expect(ctx.resources).toEqual({})
    expect(ctx.clickIncome).toEqual(NEUTRAL_CLICK)
  })

  it('multiplicative on empty rate creates the rate (0 * N = 0)', () => {
    const mods: Modifier[] = [{ stage: 'multiplicative', field: 'wood', value: 2 }]
    expect(computePassiveRates(mods, ['wood']).wood).toBe(0)
  })

  it('handles multiple independent resources', () => {
    const mods: Modifier[] = [
      { stage: 'additive', field: 'wood', value: 1 },
      { stage: 'additive', field: 'ale', value: 2 },
      { stage: 'multiplicative', field: 'wood', value: 3 },
    ]
    const rates = computePassiveRates(mods, ['wood', 'ale'])
    expect(rates.wood).toBe(3) // 1 * 3
    expect(rates.ale).toBe(2) // 2, no multiplier
  })

  it('ignores an unknown or out-of-range field', () => {
    const mods: Modifier[] = [
      { stage: 'additive', field: 'r5', value: 9 }, // undeclared resource
      { stage: 'additive', field: 'b9', value: 9 }, // out-of-range base producer
    ]
    const ctx = computeIncome(mods, ['r0'])
    expect(ctx.resources.r0).toEqual({
      base: { add: 0, inc: 0, mult: 1 },
      global: { add: 0, inc: 0, mult: 1 },
    })
  })
})

// ─── base vs global layering (the generator-leak fix) ────────────────

describe('base / global production layers', () => {
  // A generator's folded output arrives as an additive resource-id (global)
  // modifier — the same shape `collectModifiers` emits.
  const generatorOutput = (resource: string, value: number): Modifier => ({
    stage: 'additive',
    field: resource,
    value,
  })

  it('a base (`bK`) multiplier scales only base production, not generators', () => {
    const mods: Modifier[] = [
      { stage: 'additive', field: 'b0', value: 10 }, // base floor
      generatorOutput('r0', 100), // generator output (global layer)
      { stage: 'multiplicative', field: 'b0', value: 2 }, // "Sharpen Axe" — base only
    ]
    // (10 * 2) + 100 = 120 — the ×2 must NOT touch the 100 of generator output.
    expect(computePassiveRates(mods, ['r0']).r0).toBe(120)
  })

  it('a global (`rK`) multiplier scales base AND generators', () => {
    const mods: Modifier[] = [
      { stage: 'additive', field: 'b0', value: 10 },
      generatorOutput('r0', 100),
      { stage: 'multiplicative', field: 'r0', value: 2 }, // global — everything
    ]
    // (10 + 100) * 2 = 220.
    expect(computePassiveRates(mods, ['r0']).r0).toBe(220)
  })

  it('ignores globalMultiplier modifiers when computing passive rates', () => {
    const mods: Modifier[] = [
      { stage: 'additive', field: 'b0', value: 10 },
      generatorOutput('r0', 100),
      { stage: 'multiplicative', field: 'b0', value: 2 }, // base ×2 → 20
      { stage: 'multiplicative', field: 'r0', value: 3 }, // global ×3
      { stage: 'multiplicative', field: 'globalMultiplier', value: 5 },
    ]
    // ((10*2) + 100) * 3 = 360.
    expect(computePassiveRates(mods, ['r0']).r0).toBe(360)
  })
})

// ─── increased: summed percent buckets ───────────────────────────────

describe('increased stage', () => {
  it('sums increased fractions on one target instead of compounding them', () => {
    const mods: Modifier[] = [
      { stage: 'additive', field: 'r0', value: 100 },
      { stage: 'increased', field: 'r0', value: 0.1 },
      { stage: 'increased', field: 'r0', value: 0.2 },
    ]
    const ctx = computeIncome(mods, ['r0'])
    expect(ctx.resources.r0.global.inc).toBeCloseTo(0.3)
    // 100 × (1 + 0.1 + 0.2) = 130, not 100 × 1.1 × 1.2 = 132.
    expect(computePassiveRates(mods, ['r0']).r0).toBeCloseTo(130)
  })

  it('multiplies an increased bucket with multiplicative factors', () => {
    const mods: Modifier[] = [
      { stage: 'additive', field: 'r0', value: 100 },
      { stage: 'increased', field: 'r0', value: 0.5 },
      { stage: 'multiplicative', field: 'r0', value: 2 },
    ]
    // 100 × 1.5 × 2 = 300.
    expect(computePassiveRates(mods, ['r0']).r0).toBeCloseTo(300)
  })

  it('keeps the base and global buckets apart, and multiplies them', () => {
    const mods: Modifier[] = [
      { stage: 'additive', field: 'b0', value: 10 },
      { stage: 'additive', field: 'r0', value: 100 }, // generator output
      { stage: 'increased', field: 'b0', value: 1 }, // base +100%
      { stage: 'increased', field: 'r0', value: 0.5 }, // everything +50%
    ]
    // (10 × 2 + 100) × 1.5 = 180.
    expect(computePassiveRates(mods, ['r0']).r0).toBeCloseTo(180)
  })

  it('keeps each resource its own bucket', () => {
    const mods: Modifier[] = [
      { stage: 'additive', field: 'r0', value: 10 },
      { stage: 'additive', field: 'r1', value: 10 },
      { stage: 'increased', field: 'r0', value: 1 },
    ]
    expect(computePassiveRates(mods, ['r0', 'r1'])).toEqual({ r0: 20, r1: 10 })
  })

  it('applies to the own click track', () => {
    const mods: Modifier[] = [
      { stage: 'additive', field: 'clickIncome', value: 2 },
      { stage: 'increased', field: 'clickIncome', value: 0.25 },
      { stage: 'increased', field: 'clickIncome', value: 0.25 },
      { stage: 'multiplicative', field: 'clickIncome', value: 2 },
      { stage: 'multiplicative', field: INCOMING_CLICK_INCOME_FIELD, value: 0.5 },
    ]
    // 2 × 1.5 × 2 × 0.5 = 3.
    expect(computeClickIncome(mods)).toBeCloseTo(3)
  })

  it('floors a net-negative bucket at zero rather than going negative', () => {
    const mods: Modifier[] = [
      { stage: 'additive', field: 'r0', value: 100 },
      { stage: 'increased', field: 'r0', value: -1.5 },
    ]
    expect(computePassiveRates(mods, ['r0']).r0).toBe(0)
  })
})

// ─── computeClickIncome ──────────────────────────────────────────────

describe('computeClickIncome', () => {
  it('returns 0 with no modifiers', () => {
    expect(computeClickIncome([])).toBe(0)
  })

  it('ignores globalMultiplier modifiers when computing click income', () => {
    const mods: Modifier[] = [
      { stage: 'additive', field: 'clickIncome', value: 2 },
      { stage: 'multiplicative', field: 'globalMultiplier', value: 3 },
    ]
    expect(computeClickIncome(mods)).toBe(2)
  })

  it('chains additive → multiplicative for click income', () => {
    const mods: Modifier[] = [
      { stage: 'additive', field: 'clickIncome', value: 1 },
      { stage: 'multiplicative', field: 'clickIncome', value: 2 },
      { stage: 'multiplicative', field: 'globalMultiplier', value: 1.5 },
    ]
    expect(computeClickIncome(mods)).toBe(2) // 1 * 2
  })

  it('saturates click income at MAX_RESOURCE instead of Infinity', () => {
    const mods: Modifier[] = [
      { stage: 'additive', field: 'clickIncome', value: Number.MAX_VALUE },
      { stage: 'multiplicative', field: 'clickIncome', value: 2 },
    ]
    expect(computeClickIncome(mods)).toBe(Number.MAX_VALUE)
  })

  it('scales the finished own click power by an incoming multiplier', () => {
    const mods: Modifier[] = [
      { stage: 'additive', field: 'clickIncome', value: 4 },
      { stage: 'multiplicative', field: 'clickIncome', value: 2 },
      { stage: 'multiplicative', field: INCOMING_CLICK_INCOME_FIELD, value: 0.5 },
    ]
    expect(computeClickIncome(mods)).toBe(4) // (4 * 2) * 0.5
  })

  // "Flat means flat": the drain comes off last, scaled by nothing — neither the
  // victim's own multipliers nor the enemy's.
  it('takes an incoming flat drain off last, unscaled', () => {
    const drain: Modifier = { stage: 'additive', field: INCOMING_CLICK_INCOME_FIELD, value: -2 }
    const halve: Modifier = {
      stage: 'multiplicative',
      field: INCOMING_CLICK_INCOME_FIELD,
      value: 0.5,
    }
    const own = (mult: number): Modifier[] => [
      { stage: 'additive', field: 'clickIncome', value: 10 },
      { stage: 'multiplicative', field: 'clickIncome', value: mult },
    ]
    expect(computeClickIncome([...own(1), halve, drain])).toBe(3) // 10 * 0.5 - 2
    for (const mult of [1, 1.5, 3]) {
      const without = computeClickIncome([...own(mult), halve])
      expect(without - computeClickIncome([...own(mult), halve, drain])).toBeCloseTo(2, 9)
    }
  })

  // The regression this track had: `+=` and `*=` folded in array order, so the
  // same modifiers gave different income depending on tree JSON line order.
  it('is invariant under every ordering of its modifiers', () => {
    const mods: Modifier[] = [
      { stage: 'additive', field: 'clickIncome', value: 1 },
      { stage: 'multiplicative', field: 'clickIncome', value: 1.21 },
      { stage: 'additive', field: 'clickIncome', value: 4 },
      { stage: 'multiplicative', field: INCOMING_CLICK_INCOME_FIELD, value: 0.5 },
      { stage: 'additive', field: INCOMING_CLICK_INCOME_FIELD, value: -2 },
    ]
    const permutations = (xs: Modifier[]): Modifier[][] =>
      xs.length <= 1
        ? [xs]
        : xs.flatMap((x, i) =>
            permutations([...xs.slice(0, i), ...xs.slice(i + 1)]).map((p) => [x, ...p]),
          )
    const expected = 5 * 1.21 * 0.5 - 2
    for (const order of permutations(mods)) {
      expect(computeClickIncome(order)).toBeCloseTo(expected, 9)
    }
  })

  it('floors click income at 0 when an additive debuff overshoots', () => {
    const mods: Modifier[] = [
      { stage: 'additive', field: 'clickIncome', value: 3 },
      { stage: 'additive', field: 'clickIncome', value: -10 },
    ]
    expect(computeClickIncome(mods)).toBe(0)
  })
})

// ─── computePassiveRates ─────────────────────────────────────────────

describe('computePassiveRates', () => {
  it('returns zero rates for all declared resources when no modifiers', () => {
    const rates = computePassiveRates([], ['wood', 'ale'])
    expect(rates).toEqual({ wood: 0, ale: 0 })
  })

  it('ignores globalMultiplier modifiers when computing passive rates', () => {
    const mods: Modifier[] = [
      { stage: 'additive', field: 'wood', value: 2 },
      { stage: 'additive', field: 'ale', value: 1 },
      { stage: 'multiplicative', field: 'globalMultiplier', value: 2 },
    ]
    const rates = computePassiveRates(mods, ['wood', 'ale'])
    expect(rates.wood).toBe(2)
    expect(rates.ale).toBe(1)
  })

  it('only includes declared resources in the result', () => {
    const mods: Modifier[] = [
      { stage: 'additive', field: 'wood', value: 5 },
      { stage: 'additive', field: 'gems', value: 99 },
    ]
    const rates = computePassiveRates(mods, ['wood'])
    expect(rates).toEqual({ wood: 5 })
    expect(rates.gems).toBeUndefined()
  })
})

// ─── applyPassiveTick ────────────────────────────────────────────────

describe('applyPassiveTick', () => {
  function makeState(resources: Record<string, number>): PlayerState {
    return {
      score: 0,
      resources: { ...resources },
      upgrades: {},
      generators: {},
      pendingAttacks: [],
      meta: {},
    }
  }

  it('adds income for one tick', () => {
    const state = makeState({ wood: 0, ale: 0 })
    const mods: Modifier[] = [
      { stage: 'additive', field: 'wood', value: 4 },
      { stage: 'additive', field: 'ale', value: 2 },
    ]
    applyPassiveTick(state, ['wood', 'ale'], 'wood', mods, 0.25)
    expect(state.resources.wood).toBe(1) // 4 * 0.25
    expect(state.resources.ale).toBe(0.5) // 2 * 0.25
    expect(state.score).toBe(1) // wood is scoreResource
  })

  it('only adds scoreResource to score', () => {
    const state = makeState({ wood: 0, ale: 0 })
    const mods: Modifier[] = [{ stage: 'additive', field: 'ale', value: 10 }]
    applyPassiveTick(state, ['wood', 'ale'], 'wood', mods, 1)
    expect(state.resources.ale).toBe(10)
    expect(state.score).toBe(0) // ale is not scoreResource
  })

  it('accumulates across multiple ticks', () => {
    const state = makeState({ currency: 0 })
    const mods: Modifier[] = [{ stage: 'additive', field: 'currency', value: 1 }]
    applyPassiveTick(state, ['currency'], 'currency', mods, 0.25)
    applyPassiveTick(state, ['currency'], 'currency', mods, 0.25)
    expect(state.resources.currency).toBeCloseTo(0.5)
    expect(state.score).toBeCloseTo(0.5)
  })

  it('saturates the resource at MAX_RESOURCE when passive income overflows', () => {
    const state = makeState({ currency: Number.MAX_VALUE - 1 })
    const mods: Modifier[] = [{ stage: 'additive', field: 'currency', value: 2 }]
    applyPassiveTick(state, ['currency'], 'currency', mods, 1)
    expect(state.resources.currency).toBe(Number.MAX_VALUE)
    expect(state.score).toBe(2)
  })

  it('saturates score at MAX_RESOURCE when score itself overflows', () => {
    const state = makeState({ currency: 0 })
    state.score = Number.MAX_VALUE - 1
    const mods: Modifier[] = [{ stage: 'additive', field: 'currency', value: 2 }]
    applyPassiveTick(state, ['currency'], 'currency', mods, 1)
    expect(state.resources.currency).toBe(2)
    expect(state.score).toBe(Number.MAX_VALUE)
  })

  it('handles zero tick duration', () => {
    const state = makeState({ currency: 5 })
    const mods: Modifier[] = [{ stage: 'additive', field: 'currency', value: 100 }]
    applyPassiveTick(state, ['currency'], 'currency', mods, 0)
    expect(state.resources.currency).toBe(5)
    expect(state.score).toBe(0)
  })

  it('accumulates gameSec in state.meta', () => {
    const state = makeState({ currency: 0 })
    const mods: Modifier[] = [{ stage: 'additive', field: 'currency', value: 1 }]
    applyPassiveTick(state, ['currency'], 'currency', mods, 0.1)
    applyPassiveTick(state, ['currency'], 'currency', mods, 0.1)
    applyPassiveTick(state, ['currency'], 'currency', mods, 0.1)
    expect(state.meta.gameSec).toBeCloseTo(0.3)
  })
})
