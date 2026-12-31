import { describe, expect, it } from 'vitest'
import {
  anchoredBaseCost,
  applyCostFactors,
  costEntryProblem,
  createInitialState,
  getModeDefinition,
  getUpgradeNextCost,
  isFlatCost,
  NEUTRAL_COST_FACTORS,
  parseTreeFile,
  rebaseCost,
  scaledCost,
  toModeDefinition,
  upgradeCostFactors,
  validateModeDefinition,
} from '../src/index.js'
import type { CostEntry, ModeDefinition } from '../src/index.js'
import testTreeFile from '../test-trees/test.json' with { type: 'json' }

// The power, logarithmic and table curves, on their own and on the test tree's
// three fixtures (island c8): `curve-power` (10 r0, ^2), `curve-log`
// (100 r0, log weight 1) and `curve-table` (10, 25, 60, 150 r0; limit 6).

const power: CostEntry = { baseCost: 10, scaleType: 'power', scaleFactor: 2 }
const log: CostEntry = { baseCost: 100, scaleType: 'logarithmic', scaleFactor: 1 }
const table: CostEntry = { baseCost: 10, scaleType: 'table', table: [25, 60, 150] }

const prices = (entry: CostEntry, levels: number): number[] =>
  Array.from({ length: levels }, (_, level) => scaledCost(entry, level))

describe('scaledCost', () => {
  it('grows a power curve as base · (1 + level)^f', () => {
    expect(prices(power, 4)).toEqual([10, 40, 90, 160])
    expect(scaledCost({ ...power, scaleFactor: 0.5 }, 3)).toBeCloseTo(20)
  })

  it('adds f × base per doubling of the level on a logarithmic curve', () => {
    expect(scaledCost(log, 0)).toBe(100)
    expect(scaledCost(log, 1)).toBe(200)
    expect(scaledCost(log, 3)).toBe(300)
    expect(scaledCost(log, 7)).toBe(400)
    expect(scaledCost(log, 2)).toBeCloseTo(100 * (1 + Math.log2(3)))
  })

  it('reads a table: base at level 0, the listed prices, then the last one held', () => {
    expect(prices(table, 7)).toEqual([10, 25, 60, 150, 150, 150, 150])
  })

  it('leaves linear and exponential as they were', () => {
    expect(scaledCost({ baseCost: 10, scaleType: 'linear', scaleFactor: 5 }, 3)).toBe(25)
    expect(scaledCost({ baseCost: 10, scaleType: 'exponential', scaleFactor: 2 }, 3)).toBe(80)
    expect(scaledCost({ baseCost: 10 }, 9)).toBe(10)
  })
})

describe('isFlatCost', () => {
  it('sees growth on the new curves', () => {
    expect(isFlatCost(power)).toBe(false)
    expect(isFlatCost(log)).toBe(false)
    expect(isFlatCost(table)).toBe(false)
  })

  it('calls a table of base-price repeats flat', () => {
    expect(isFlatCost({ baseCost: 10, scaleType: 'table', table: [10, 10] })).toBe(true)
  })
})

describe('costEntryProblem', () => {
  it('accepts every well-formed shape', () => {
    for (const entry of [power, log, table, { baseCost: 5 }, { ...table, table: [10, 10] }])
      expect(costEntryProblem(entry)).toBeNull()
  })

  it('wants a factor on a formula and none on a table or flat cost', () => {
    expect(costEntryProblem({ baseCost: 1, scaleType: 'power' })).toMatch(/needs a scaleFactor/u)
    expect(costEntryProblem({ ...table, scaleFactor: 2 })).toMatch(/must not set scaleFactor/u)
    expect(costEntryProblem({ baseCost: 1, scaleFactor: 2 })).toMatch(/flat cost/u)
  })

  it('keeps a table to its own scale type', () => {
    expect(costEntryProblem({ ...power, table: [20] })).toMatch(/must not set a table/u)
    expect(costEntryProblem({ baseCost: 1, table: [2] })).toMatch(/flat cost/u)
    expect(costEntryProblem({ baseCost: 1, scaleType: 'table' })).toMatch(/at least one price/u)
    expect(costEntryProblem({ baseCost: 1, scaleType: 'table', table: [] })).toMatch(
      /at least one price/u,
    )
  })

  it('refuses a table whose price falls', () => {
    expect(costEntryProblem({ ...table, table: [25, 20] })).toMatch(
      /level 2\) is 20, below level 1's 25/u,
    )
    expect(costEntryProblem({ ...table, table: [5] })).toMatch(/below baseCost 10/u)
    expect(costEntryProblem({ ...table, table: [25, Number.NaN] })).toMatch(/positive number/u)
  })
})

describe('applyCostFactors on the new curves', () => {
  const half = { costFactor: 0.5, scalingFactor: 1 }
  const slower = { costFactor: 1, scalingFactor: 0.5 }

  it('returns the entry itself for neutral factors', () => {
    expect(applyCostFactors(table, NEUTRAL_COST_FACTORS)).toBe(table)
  })

  it('scales every price by costFactor', () => {
    for (const entry of [power, log, table])
      for (let level = 0; level < 6; level++)
        expect(scaledCost(applyCostFactors(entry, half), level)).toBeCloseTo(
          scaledCost(entry, level) / 2,
        )
  })

  it('bends the growth by scalingFactor: the exponent, the log weight, the rise above base', () => {
    expect(applyCostFactors(power, slower).scaleFactor).toBe(1)
    expect(applyCostFactors(log, slower).scaleFactor).toBe(0.5)
    expect(applyCostFactors(table, slower).table).toEqual([17.5, 35, 80])
    // Both at once: the base halves and so does its rise.
    const both = applyCostFactors(table, { costFactor: 0.5, scalingFactor: 0.5 })
    expect(prices(both, 5)).toEqual([5, 8.75, 17.5, 40, 40])
  })
})

describe('rebaseCost and anchoredBaseCost', () => {
  it('moves a table with its base, keeping each rise', () => {
    expect(rebaseCost(table, 20)).toEqual({ ...table, baseCost: 20, table: [35, 70, 160] })
    expect(rebaseCost(power, 20)).toEqual({ ...power, baseCost: 20 })
  })

  it('finds the base that runs the bent curve through a price', () => {
    for (const entry of [power, log, table]) {
      for (const sf of [0.5, 1]) {
        const base = anchoredBaseCost(entry, sf, 3, 500)
        const bent = applyCostFactors(rebaseCost(entry, base), { costFactor: 1, scalingFactor: sf })
        expect(scaledCost(bent, 3)).toBeCloseTo(500)
      }
    }
  })
})

describe('the curve fixtures in the test tree', () => {
  const mode = getModeDefinition('test')
  const upgrade = (id: string) => mode.upgrades.find((u) => u.id === id)!
  const r0At = (id: string, level: number) =>
    getUpgradeNextCost(upgrade(id), level, NEUTRAL_COST_FACTORS, 0).r0

  it('prices a power-curve upgrade', () => {
    expect([0, 1, 2, 3].map((l) => r0At('curve-power', l))).toEqual([10, 40, 90, 160])
  })

  it('prices a logarithmic upgrade, rounded', () => {
    expect([0, 1, 2, 3, 7].map((l) => r0At('curve-log', l))).toEqual([100, 200, 258, 300, 400])
  })

  it('prices a table upgrade to its limit, the last price held', () => {
    expect([0, 1, 2, 3, 4, 5].map((l) => r0At('curve-table', l))).toEqual([
      10, 25, 60, 150, 150, 150,
    ])
  })

  it('applies an opponent inflation to every table price', () => {
    const state = createInitialState(mode)
    state.incomingCostFactors = [{ scope: 'upgrade', id: 'curve-table', costFactor: 2 }]
    const factors = upgradeCostFactors(state, mode, 'curve-table')
    expect(getUpgradeNextCost(upgrade('curve-table'), 2, factors, 0)).toEqual({ r0: 120 })
  })
})

describe('curve validation at the boundaries', () => {
  /** The test tree file with `entry` as `curve-table`'s r0 cost. */
  function withTableCost(entry: Record<string, unknown>): unknown {
    const file = structuredClone(testTreeFile) as unknown as {
      categories: { upgrades: { id: string; cost: unknown }[] }[]
    }
    const node = file.categories.flatMap((c) => c.upgrades).find((u) => u.id === 'curve-table')!
    node.cost = [{ r0: entry }]
    return file
  }

  it('loads the fixtures', () => {
    expect(() => toModeDefinition(parseTreeFile(testTreeFile))).not.toThrow()
  })

  it('rejects a malformed curve in the file', () => {
    const bad = [
      { baseCost: 10, scaleType: 'table', table: [25, 20] },
      { baseCost: 10, scaleType: 'table', table: [25], scaleFactor: 2 },
      { baseCost: 10, scaleType: 'table', table: [] },
      { baseCost: 10, scaleType: 'table', table: [25, -1] },
      { baseCost: 10, scaleType: 'power' },
      { baseCost: 10, scaleType: 'logarithmic', scaleFactor: 0 },
      { baseCost: 10, scaleType: 'cubic', scaleFactor: 3 },
    ]
    for (const entry of bad) expect(() => parseTreeFile(withTableCost(entry))).toThrow()
  })

  it('rejects a price table on a one-shot upgrade', () => {
    const file = withTableCost({ baseCost: 10, scaleType: 'table', table: [25] }) as {
      categories: { upgrades: { id: string; purchaseLimit: number | null }[] }[]
    }
    file.categories
      .flatMap((c) => c.upgrades)
      .find((u) => u.id === 'curve-table')!.purchaseLimit = 1
    expect(() => parseTreeFile(file)).toThrow(/remove scaleType\/scaleFactor\/table from 'r0'/u)
  })

  it('rejects a falling table in a mode built in code', () => {
    const mode = getModeDefinition('test')
    const broken: ModeDefinition = {
      ...mode,
      generators: mode.generators.map((g, i) =>
        i === 0 ? { ...g, cost: { r1: { baseCost: 10, scaleType: 'table', table: [8] } } } : g,
      ),
    }
    expect(() => {
      validateModeDefinition('broken', broken)
    }).toThrow(/generator 'g0' cost: table price 1 \(level 1\) is 8, below baseCost 10/u)
    const brokenUpgrade: ModeDefinition = {
      ...mode,
      upgrades: mode.upgrades.map((u) =>
        u.id === 'curve-power' ? { ...u, cost: [{ r0: { baseCost: 10, scaleType: 'power' } }] } : u,
      ),
    }
    expect(() => {
      validateModeDefinition('broken', brokenUpgrade)
    }).toThrow(/upgrade 'curve-power' cost in 'r0': a power cost needs a scaleFactor/u)
  })
})
