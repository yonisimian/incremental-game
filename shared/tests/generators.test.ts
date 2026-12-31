import { describe, expect, it } from 'vitest'
import type { ModeDefinition } from '../src/modes/types.js'
import {
  getGeneratorCost,
  getGeneratorBulkCost,
  getMaxAffordableGeneratorCount,
  canAffordGenerator,
  getGeneratorSellRefund,
  canSellGenerator,
  applyGeneratorPurchase,
  applyGeneratorSell,
  isGeneratorUnlocked,
  collectGeneratorCostFactors,
  applyGeneratorCostFactors,
  resolveGeneratorDef,
} from '../src/generators.js'
import { getGeneratorSalesTotals } from '../src/generator-sales.js'
import type { GeneratorDefinition, PlayerState, UpgradeDefinition } from '../src/types.js'
import { MAX_RESOURCE } from '../src/game-config.js'
import { scaledCost } from '../src/cost.js'
import { applyPurchase, grantUpgradeLevel } from '../src/modes/index.js'

// ─── Helpers ─────────────────────────────────────────────────────────

interface GenOverrides {
  id?: string
  baseCost?: number
  costScaling?: number
  costCurrency?: string
  production?: { resource: string; rate: number }
}

function makeDef(overrides?: GenOverrides): GeneratorDefinition {
  const {
    id = 'g0',
    baseCost = 10,
    costScaling = 1.5,
    costCurrency = 'r0',
    production = { resource: 'r0', rate: 1 },
  } = overrides ?? {}
  return {
    id,
    cost: {
      [costCurrency]: { baseCost, scaleType: 'exponential', scaleFactor: costScaling },
    },
    production,
  }
}

/** The single cost entry of a (single-currency) generator definition. */
function entry(def: GeneratorDefinition) {
  return Object.values(def.cost)[0]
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

function makeMode(generators: GeneratorDefinition[]): ModeDefinition {
  return {
    resources: ['r0'],
    scoreResource: 'r0',
    upgrades: [],
    goals: [{ type: 'timed', label: '⏱ Timed', durationSec: 30 }],
    clicksEnabled: false,
    highlightEnabled: false,
    initialResources: { r0: 0 },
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
        resources: [{ key: 'r0', displayName: 'Res', icon: '🔵' }],
        upgrades: [],
        generators: generators.map((g) => ({ id: g.id, name: g.id, icon: '⚙️' })),
        attacks: [],
        pacts: [],
      },
    ],
  }
}

// ─── getGeneratorCost ────────────────────────────────────────────────

describe('getGeneratorCost', () => {
  it('returns baseCost when 0 owned', () => {
    expect(getGeneratorCost(makeDef({ baseCost: 10, costScaling: 1.5 }), 0)).toBe(10)
  })

  it('scales exponentially with owned count', () => {
    const def = makeDef({ baseCost: 10, costScaling: 2 })
    expect(getGeneratorCost(def, 1)).toBe(20) // 10 * 2^1
    expect(getGeneratorCost(def, 2)).toBe(40) // 10 * 2^2
    expect(getGeneratorCost(def, 3)).toBe(80) // 10 * 2^3
  })

  it('floors fractional costs', () => {
    const def = makeDef({ baseCost: 10, costScaling: 1.5 })
    // 10 * 1.5^1 = 15
    expect(getGeneratorCost(def, 1)).toBe(15)
    // 10 * 1.5^2 = 22.5 → 22
    expect(getGeneratorCost(def, 2)).toBe(22)
    // 10 * 1.5^3 = 33.75 → 33
    expect(getGeneratorCost(def, 3)).toBe(33)
  })

  it('handles costScaling of 1 (constant cost)', () => {
    const def = makeDef({ baseCost: 25, costScaling: 1 })
    expect(getGeneratorCost(def, 0)).toBe(25)
    expect(getGeneratorCost(def, 5)).toBe(25)
    expect(getGeneratorCost(def, 100)).toBe(25)
  })
})

describe('getGeneratorBulkCost', () => {
  it('sums the cost of the next N purchases', () => {
    const def = makeDef({ baseCost: 10, costScaling: 2 })
    expect(getGeneratorBulkCost(def, 0, 3)).toBe(10 + 20 + 40)
    expect(getGeneratorBulkCost(def, 2, 2)).toBe(40 + 80)
  })

  it('returns 0 for zero quantity', () => {
    const def = makeDef({ baseCost: 10, costScaling: 1.5 })
    expect(getGeneratorBulkCost(def, 0, 0)).toBe(0)
  })
})

describe('getMaxAffordableGeneratorCount', () => {
  it('returns 0 when the player cannot afford the next copy', () => {
    const def = makeDef({ baseCost: 50 })
    const state = makeState({ resources: { r0: 25 }, generators: {} })
    expect(getMaxAffordableGeneratorCount(state, def)).toBe(0)
  })

  it('computes maximum count for constant-cost generators', () => {
    const def = makeDef({ baseCost: 10, costScaling: 1 })
    const state = makeState({ resources: { r0: 45 }, generators: {} })
    expect(getMaxAffordableGeneratorCount(state, def)).toBe(4)
  })

  it('computes maximum count for scaling generators', () => {
    const def = makeDef({ baseCost: 10, costScaling: 2 })
    const state = makeState({ resources: { r0: 100 }, generators: {} })
    // costs: 10, 20, 40, 80 → can buy 3 copies for 70
    expect(getMaxAffordableGeneratorCount(state, def)).toBe(3)
  })

  it('terminates on a degenerate decreasing curve whose cost floors to 0', () => {
    // base 3, exp 0.5 → floored costs 3, 1, 0, 0, … A free copy would loop
    // forever without the zero-cost guard; counting stops when cost hits 0.
    const def = makeDef({ baseCost: 3, costScaling: 0.5 })
    const state = makeState({ resources: { r0: 1000 }, generators: {} })
    expect(getMaxAffordableGeneratorCount(state, def)).toBe(2) // 3 + 1, then 0
  })
})

// ─── canAffordGenerator ──────────────────────────────────────────────

describe('generators priced by a table', () => {
  const tableDef: GeneratorDefinition = {
    id: 'g0',
    cost: { r0: { baseCost: 10, scaleType: 'table', table: [20, 40] } },
    production: { resource: 'r0', rate: 1 },
  }

  it('prices each copy off the table, then holds the last price', () => {
    expect([0, 1, 2, 3, 4].map((n) => getGeneratorCost(tableDef, n))).toEqual([10, 20, 40, 40, 40])
    expect(getGeneratorBulkCost(tableDef, 1, 3)).toBe(100)
  })

  it('counts buy max along the table and its flat tail', () => {
    const state = makeState({ resources: { r0: 150 } })
    expect(getMaxAffordableGeneratorCount(state, tableDef)).toBe(5) // 10 + 20 + 40 + 40 + 40
    expect(getMaxAffordableGeneratorCount(state, tableDef, 2)).toBe(2)
  })

  it('charges the table price on a purchase', () => {
    const mode = makeMode([tableDef])
    const state = makeState({ resources: { r0: 100 }, generators: { g0: 1 } })
    applyGeneratorPurchase(state, 'g0', mode)
    expect(state.resources.r0).toBe(80)
    expect(state.generators.g0).toBe(2)
  })
})

describe('canAffordGenerator', () => {
  it('returns true when player has exactly enough', () => {
    const def = makeDef({ baseCost: 100 })
    const state = makeState({ resources: { r0: 100 } })
    expect(canAffordGenerator(state, def)).toBe(true)
  })

  it('returns true when player has more than enough', () => {
    const def = makeDef({ baseCost: 10 })
    const state = makeState({ resources: { r0: 999 } })
    expect(canAffordGenerator(state, def)).toBe(true)
  })

  it('returns false when player cannot afford', () => {
    const def = makeDef({ baseCost: 100 })
    const state = makeState({ resources: { r0: 99 } })
    expect(canAffordGenerator(state, def)).toBe(false)
  })

  it('accounts for owned count when checking affordability', () => {
    const def = makeDef({ baseCost: 10, costScaling: 2 })
    // Owns 2 → cost = 10 * 2^2 = 40
    const state = makeState({ resources: { r0: 39 }, generators: { g0: 2 } })
    expect(canAffordGenerator(state, def)).toBe(false)

    state.resources.r0 = 40
    expect(canAffordGenerator(state, def)).toBe(true)
  })

  it('treats missing resource as 0', () => {
    const def = makeDef({ baseCost: 1, costCurrency: 'r1' })
    const state = makeState({ resources: { r0: 100 } }) // no r1
    expect(canAffordGenerator(state, def)).toBe(false)
  })

  it('treats missing generator count as 0', () => {
    const def = makeDef({ baseCost: 10 })
    const state = makeState({ resources: { r0: 10 }, generators: {} })
    expect(canAffordGenerator(state, def)).toBe(true) // cost = baseCost when 0 owned
  })

  it('rejects a cost-curve overflow at the resource cap (NaN-cliff guard)', () => {
    // A geometric curve overflows a double at a high enough owned count, and
    // `Math.floor(Infinity)` is `Infinity`.
    const def = makeDef({ baseCost: 10, costScaling: 1.15 })
    expect(getGeneratorCost(def, 6000)).toBe(Infinity)
    // A stockpile capped at MAX_RESOURCE still cannot clear an Infinity price —
    // `MAX_RESOURCE >= Infinity` is false — so the buy is unaffordable rather
    // than debiting Infinity and poisoning the stockpile to NaN. This guard is
    // only sound *because* stockpiles are capped below Infinity.
    const state = makeState({ resources: { r0: MAX_RESOURCE }, generators: { g0: 6000 } })
    expect(canAffordGenerator(state, def)).toBe(false)
  })
})

// ─── applyGeneratorPurchase ──────────────────────────────────────────

describe('applyGeneratorPurchase', () => {
  it('deducts cost and increments owned count', () => {
    const def = makeDef({ baseCost: 10, costScaling: 1 })
    const mode = makeMode([def])
    const state = makeState({ resources: { r0: 50 }, generators: {} })

    applyGeneratorPurchase(state, 'g0', mode)

    expect(state.resources.r0).toBe(40) // 50 - 10
    expect(state.generators.g0).toBe(1)
  })

  it('scales cost for subsequent purchases', () => {
    const def = makeDef({ baseCost: 10, costScaling: 2 })
    const mode = makeMode([def])
    const state = makeState({ resources: { r0: 100 }, generators: { g0: 1 } })

    // Owned 1 → cost = 10 * 2^1 = 20
    applyGeneratorPurchase(state, 'g0', mode)

    expect(state.resources.r0).toBe(80) // 100 - 20
    expect(state.generators.g0).toBe(2)
  })

  it('does nothing when generator id is not found in mode', () => {
    const def = makeDef({ id: 'g0' })
    const mode = makeMode([def])
    const state = makeState({ resources: { r0: 100 } })

    applyGeneratorPurchase(state, 'g_nonexistent', mode)

    expect(state.resources.r0).toBe(100) // unchanged
    expect(state.generators).toEqual({}) // unchanged
  })

  it('handles first purchase when generators record is empty', () => {
    const def = makeDef({ baseCost: 5, costScaling: 1.5 })
    const mode = makeMode([def])
    const state = makeState({ resources: { r0: 20 }, generators: {} })

    applyGeneratorPurchase(state, 'g0', mode)

    expect(state.resources.r0).toBe(15) // 20 - 5
    expect(state.generators.g0).toBe(1)
  })
})

// ─── sell generator support ───────────────────────────────────────────

describe('getGeneratorSellRefund', () => {
  it('returns 0 when no generator is owned', () => {
    const def = makeDef({ baseCost: 10, costScaling: 2 })
    expect(getGeneratorSellRefund(def, 0, 0.5, 1)).toBe(0)
  })

  it('returns 50% of the copy being sold, floored', () => {
    const def = makeDef({ baseCost: 10, costScaling: 2 })
    expect(getGeneratorSellRefund(def, 1, 0.5, 1)).toBe(5) // sell first copy at cost 10
    expect(getGeneratorSellRefund(def, 2, 0.5, 1)).toBe(10) // sell second copy at cost 20
  })
})

describe('canSellGenerator', () => {
  it('returns false when no copies are owned', () => {
    const def = makeDef({ baseCost: 10, costScaling: 1 })
    const state = makeState({ generators: {} })
    expect(canSellGenerator(state, def)).toBe(false)
  })

  it('returns true when at least one copy is owned', () => {
    const def = makeDef({ baseCost: 10, costScaling: 1 })
    const state = makeState({ generators: { g0: 1 } })
    expect(canSellGenerator(state, def)).toBe(true)
  })
})

describe('applyGeneratorSell', () => {
  it('refunds resources and decrements owned count without changing score', () => {
    const def = makeDef({ baseCost: 10, costScaling: 2 })
    const mode = makeMode([def])
    const state = makeState({ score: 100, resources: { r0: 0 }, generators: { g0: 2 } })

    applyGeneratorSell(state, 'g0', mode)

    // Selling the second copy refunds floor(20 * 0.5) = 10
    expect(state.resources.r0).toBe(10)
    expect(state.generators.g0).toBe(1)
    expect(state.score).toBe(100)
  })

  it('counts each sold copy and its refund per generator', () => {
    const g0 = makeDef({ id: 'g0', baseCost: 10, costScaling: 2 })
    const g1 = makeDef({ id: 'g1', baseCost: 4, costScaling: 1 })
    const mode = makeMode([g0, g1])
    const state = makeState({ resources: { r0: 0 }, generators: { g0: 2, g1: 1 } })

    expect(state.generatorSales).toBeUndefined()
    applyGeneratorSell(state, 'g0', mode) // floor(20 * 0.5) = 10
    applyGeneratorSell(state, 'g0', mode) // floor(10 * 0.5) = 5
    applyGeneratorSell(state, 'g1', mode) // floor(4 * 0.5) = 2

    expect(state.generatorSales).toEqual({
      g0: { sold: 2, refunded: 15 },
      g1: { sold: 1, refunded: 2 },
    })
  })

  it('counts nothing when there is no copy to sell', () => {
    const mode = makeMode([makeDef()])
    const state = makeState({ generators: { g0: 0 } })

    applyGeneratorSell(state, 'g0', mode)

    expect(state.generatorSales).toBeUndefined()
  })

  it('replaces the sales entry rather than mutating it', () => {
    const mode = makeMode([makeDef({ baseCost: 10, costScaling: 1 })])
    const state = makeState({ generators: { g0: 2 } })
    applyGeneratorSell(state, 'g0', mode)
    const before = state.generatorSales?.g0

    applyGeneratorSell(state, 'g0', mode)

    expect(before).toEqual({ sold: 1, refunded: 5 })
    expect(state.generatorSales?.g0).toEqual({ sold: 2, refunded: 10 })
  })
})

describe('getGeneratorSalesTotals', () => {
  it('is empty before anything is sold', () => {
    const mode = makeMode([makeDef()])
    expect(getGeneratorSalesTotals(makeState(), mode)).toEqual({ sold: 0, refunded: {} })
  })

  it('sums copies sold and keeps refunds apart by currency', () => {
    const mode = makeMode([
      makeDef({ id: 'g0', costCurrency: 'r0' }),
      makeDef({ id: 'g1', costCurrency: 'r1' }),
      makeDef({ id: 'g2', costCurrency: 'r1' }),
    ])
    const state = makeState({
      generatorSales: {
        g0: { sold: 3, refunded: 30 },
        g1: { sold: 1, refunded: 7 },
        g2: { sold: 2, refunded: 11 },
      },
    })

    expect(getGeneratorSalesTotals(state, mode)).toEqual({ sold: 6, refunded: { r0: 30, r1: 18 } })
  })
})

// ─── isGeneratorUnlocked ─────────────────────────────────────────────

describe('isGeneratorUnlocked', () => {
  it('is always unlocked when no upgrade gates it', () => {
    const def = makeDef()
    expect(isGeneratorUnlocked(makeState({ upgrades: {} }), def, makeMode([def]))).toBe(true)
  })

  it('is locked until an upgrade with a generatorUnlock effect is owned', () => {
    const def = makeDef()
    const mode = makeModeWithUpgrades(
      [def],
      [makeUpgrade({ id: 'u-gen', effects: [{ type: 'generatorUnlock', generator: 'g0' }] })],
    )
    expect(isGeneratorUnlocked(makeState({ upgrades: {} }), def, mode)).toBe(false)
    expect(isGeneratorUnlocked(makeState({ upgrades: { 'u-gen': 1 } }), def, mode)).toBe(true)
  })

  it('unlocks when any upgrade naming it is owned', () => {
    const def = makeDef()
    const mode = makeModeWithUpgrades(
      [def],
      [
        makeUpgrade({ id: 'u-a', effects: [{ type: 'generatorUnlock', generator: 'g0' }] }),
        makeUpgrade({ id: 'u-b', effects: [{ type: 'generatorUnlock', generator: 'g0' }] }),
      ],
    )
    expect(isGeneratorUnlocked(makeState({ upgrades: {} }), def, mode)).toBe(false)
    expect(isGeneratorUnlocked(makeState({ upgrades: { 'u-b': 1 } }), def, mode)).toBe(true)
  })
})

// ─── Generator cost factors (dp / dpf) ───────────────────────────────

function makeUpgrade(overrides: Partial<UpgradeDefinition>): UpgradeDefinition {
  return {
    id: 'u0',
    cost: [{ r0: { baseCost: 10 } }],
    purchaseLimit: 1,
    ...overrides,
  }
}

function makeModeWithUpgrades(
  generators: GeneratorDefinition[],
  upgrades: UpgradeDefinition[],
): ModeDefinition {
  return { ...makeMode(generators), upgrades }
}

describe('applyGeneratorCostFactors', () => {
  it('returns the same definition for neutral factors', () => {
    const def = makeDef()
    expect(applyGeneratorCostFactors(def)).toBe(def)
    expect(applyGeneratorCostFactors(def, { costFactor: 1, scalingFactor: 1 })).toBe(def)
  })

  it('scales base cost by costFactor', () => {
    const def = makeDef({ baseCost: 100, costScaling: 1.5 })
    const adjusted = applyGeneratorCostFactors(def, { costFactor: 0.95, scalingFactor: 1 })
    expect(entry(adjusted).baseCost).toBeCloseTo(95)
    expect(entry(adjusted).scaleFactor).toBe(1.5)
  })

  it('scales the growth portion of costScaling by scalingFactor', () => {
    const def = makeDef({ baseCost: 100, costScaling: 1.5 })
    // growth 0.5 * 0.98 = 0.49 → scaling 1.49
    const adjusted = applyGeneratorCostFactors(def, { costFactor: 1, scalingFactor: 0.98 })
    expect(entry(adjusted).scaleFactor).toBeCloseTo(1.49)
    expect(entry(adjusted).baseCost).toBe(100)
  })
})

describe('collectGeneratorCostFactors', () => {
  it('returns an empty map when no owned upgrade reduces cost', () => {
    const mode = makeModeWithUpgrades(
      [makeDef()],
      [
        makeUpgrade({
          id: 'u0',
          effects: [{ type: 'generatorCost', generator: 'g0', costFactor: 0.9 }],
        }),
      ],
    )
    const state = makeState({ upgrades: {} }) // u0 not owned
    expect(collectGeneratorCostFactors(state, mode, 'buy').size).toBe(0)
  })

  it('aggregates factors from an owned upgrade', () => {
    const mode = makeModeWithUpgrades(
      [makeDef()],
      [
        makeUpgrade({
          id: 'u0',
          effects: [
            { type: 'generatorCost', generator: 'g0', costFactor: 0.9, scalingFactor: 0.98 },
          ],
        }),
      ],
    )
    const state = makeState({ upgrades: { u0: 1 } })
    const factors = collectGeneratorCostFactors(state, mode, 'buy').get('g0')!
    expect(factors.costFactor).toBeCloseTo(0.9)
    expect(factors.scalingFactor).toBeCloseTo(0.98)
  })

  it('compounds a repeatable upgrade by owned count (factor ** owned)', () => {
    const mode = makeModeWithUpgrades(
      [makeDef()],
      [
        makeUpgrade({
          id: 'u0',
          purchaseLimit: Infinity,
          effects: [{ type: 'generatorCost', generator: 'g0', costFactor: 0.9 }],
        }),
      ],
    )
    const state = makeState({ upgrades: { u0: 3 } })
    const factors = collectGeneratorCostFactors(state, mode, 'buy').get('g0')!
    expect(factors.costFactor).toBeCloseTo(0.9 ** 3)
  })

  it('stacks factors across multiple owned upgrades', () => {
    const mode = makeModeWithUpgrades(
      [makeDef()],
      [
        makeUpgrade({
          id: 'u0',
          effects: [{ type: 'generatorCost', generator: 'g0', costFactor: 0.9 }],
        }),
        makeUpgrade({
          id: 'u1',
          effects: [{ type: 'generatorCost', generator: 'g0', costFactor: 0.5 }],
        }),
      ],
    )
    const state = makeState({ upgrades: { u0: 1, u1: 1 } })
    const factors = collectGeneratorCostFactors(state, mode, 'buy').get('g0')!
    expect(factors.costFactor).toBeCloseTo(0.45)
  })

  it('applies a mode-level generatorCost starting effect with no upgrade owned', () => {
    const mode = {
      ...makeModeWithUpgrades([makeDef()], []),
      effects: [{ type: 'generatorCost', generator: 'g0', costFactor: 0.8 }],
    }
    const factors = collectGeneratorCostFactors(makeState(), mode, 'buy').get('g0')!
    expect(factors.costFactor).toBeCloseTo(0.8)
  })
})

describe('resolveGeneratorDef', () => {
  it('applies the cost reduction granted by an owned upgrade', () => {
    const def = makeDef({ baseCost: 100, costScaling: 1.5 })
    const mode = makeModeWithUpgrades(
      [def],
      [
        makeUpgrade({
          id: 'u0',
          effects: [
            { type: 'generatorCost', generator: 'g0', costFactor: 0.95, scalingFactor: 0.98 },
          ],
        }),
      ],
    )
    const resolved = resolveGeneratorDef(def, makeState({ upgrades: { u0: 1 } }), mode, 'buy')
    expect(entry(resolved).baseCost).toBeCloseTo(95)
    expect(entry(resolved).scaleFactor).toBeCloseTo(1.49)
  })

  it('returns the original definition when no reduction applies', () => {
    const def = makeDef()
    const mode = makeModeWithUpgrades([def], [])
    expect(resolveGeneratorDef(def, makeState(), mode, 'buy')).toBe(def)
  })
})

describe('applyGeneratorPurchase with cost reductions', () => {
  it('charges the reduced base cost when a discount upgrade is owned', () => {
    const def = makeDef({ baseCost: 100, costScaling: 1 })
    const mode = makeModeWithUpgrades(
      [def],
      [
        makeUpgrade({
          id: 'u0',
          effects: [{ type: 'generatorCost', generator: 'g0', costFactor: 0.5 }],
        }),
      ],
    )
    const state = makeState({ resources: { r0: 100 }, upgrades: { u0: 1 }, generators: {} })

    applyGeneratorPurchase(state, 'g0', mode)

    expect(state.resources.r0).toBe(50) // 100 - (100 * 0.5)
    expect(state.generators.g0).toBe(1)
  })
})

// ─── Forward-only cost scaling ───────────────────────────────────────

describe('forward-only cost scaling', () => {
  // Authored growth 0.5 (×1.5); each level of `u-dpf` halves it (×1.25, ×1.125, …).
  const expDef = makeDef({ baseCost: 10, costScaling: 1.5 })
  const dpf = makeUpgrade({
    id: 'u-dpf',
    purchaseLimit: Infinity,
    effects: [{ type: 'generatorCost', generator: 'g0', scalingFactor: 0.5 }],
  })
  const dp = makeUpgrade({
    id: 'u-dp',
    effects: [{ type: 'generatorCost', generator: 'g0', costFactor: 0.5 }],
  })

  /** Unfloored own price of copy `n` (no stamped factors). */
  function price(def: GeneratorDefinition, state: PlayerState, mode: ModeDefinition, n: number) {
    return scaledCost(entry(resolveGeneratorDef(def, state, mode, 'own')), n)
  }

  it('is identical to today when bought with no copies owned', () => {
    const mode = makeModeWithUpgrades([expDef], [dpf])
    const state = makeState()
    grantUpgradeLevel(state, 'u-dpf', mode)
    expect(state.generatorCostBases).toBeUndefined()
    expect(price(expDef, state, mode, 3)).toBeCloseTo(10 * 1.25 ** 3)
  })

  it('keeps the current price and bends only later copies', () => {
    const mode = makeModeWithUpgrades([expDef], [dpf])
    const state = makeState({ generators: { g0: 4 } })
    const before = price(expDef, state, mode, 4) // 10 · 1.5⁴ = 50.625
    grantUpgradeLevel(state, 'u-dpf', mode)
    expect(price(expDef, state, mode, 4)).toBeCloseTo(before)
    expect(price(expDef, state, mode, 5)).toBeCloseTo(before * 1.25)
  })

  it('anchors through applyPurchase', () => {
    const mode = makeModeWithUpgrades([expDef], [dpf])
    const state = makeState({ resources: { r0: 100 }, generators: { g0: 4 } })
    applyPurchase(state, 'u-dpf', mode, 0)
    expect(state.upgrades['u-dpf']).toBe(1)
    expect(price(expDef, state, mode, 4)).toBeCloseTo(50.625)
  })

  it('chains anchors across levels bought at different counts', () => {
    const mode = makeModeWithUpgrades([expDef], [dpf])
    const state = makeState({ generators: { g0: 2 } })
    grantUpgradeLevel(state, 'u-dpf', mode) // anchored at 22.5, then ×1.25
    state.generators.g0 = 4
    const atFour = 22.5 * 1.25 ** 2
    expect(price(expDef, state, mode, 4)).toBeCloseTo(atFour)
    grantUpgradeLevel(state, 'u-dpf', mode) // anchored at atFour, then ×1.125
    expect(price(expDef, state, mode, 4)).toBeCloseTo(atFour)
    expect(price(expDef, state, mode, 6)).toBeCloseTo(atFour * 1.125 ** 2)
  })

  it('anchors a linear curve the same way', () => {
    const linDef: GeneratorDefinition = {
      id: 'g0',
      cost: { r0: { baseCost: 10, scaleType: 'linear', scaleFactor: 5 } },
      production: { resource: 'r0', rate: 1 },
    }
    const mode = makeModeWithUpgrades([linDef], [dpf])
    const state = makeState({ generators: { g0: 4 } })
    grantUpgradeLevel(state, 'u-dpf', mode)
    expect(price(linDef, state, mode, 4)).toBeCloseTo(30)
    expect(price(linDef, state, mode, 5)).toBeCloseTo(32.5)
  })

  it('anchors a power curve: the exponent bends from the current copy on', () => {
    const powDef: GeneratorDefinition = {
      id: 'g0',
      cost: { r0: { baseCost: 10, scaleType: 'power', scaleFactor: 2 } },
      production: { resource: 'r0', rate: 1 },
    }
    const mode = makeModeWithUpgrades([powDef], [dpf])
    const state = makeState({ generators: { g0: 3 } })
    grantUpgradeLevel(state, 'u-dpf', mode) // 10 · 4² = 160 kept, exponent now 1
    expect(price(powDef, state, mode, 3)).toBeCloseTo(160)
    expect(price(powDef, state, mode, 4)).toBeCloseTo(160 * (5 / 4))
  })

  it('anchors a logarithmic curve the same way', () => {
    const logDef: GeneratorDefinition = {
      id: 'g0',
      cost: { r0: { baseCost: 100, scaleType: 'logarithmic', scaleFactor: 2 } },
      production: { resource: 'r0', rate: 1 },
    }
    const mode = makeModeWithUpgrades([logDef], [dpf])
    const state = makeState({ generators: { g0: 3 } })
    grantUpgradeLevel(state, 'u-dpf', mode) // 100 · (1 + 2·2) = 500 kept, weight now 1
    expect(price(logDef, state, mode, 3)).toBeCloseTo(500)
    expect(price(logDef, state, mode, 7)).toBeCloseTo((500 / 3) * 4)
  })

  it('anchors a price table: later rises shrink, the current price stays', () => {
    const tableDef: GeneratorDefinition = {
      id: 'g0',
      cost: { r0: { baseCost: 10, scaleType: 'table', table: [20, 40, 80] } },
      production: { resource: 'r0', rate: 1 },
    }
    const mode = makeModeWithUpgrades([tableDef], [dpf])
    const state = makeState({ generators: { g0: 2 } })
    grantUpgradeLevel(state, 'u-dpf', mode) // 40 kept; each rise above base halves
    expect(state.generatorCostBases).toEqual({ g0: 25 })
    expect([2, 3, 4].map((n) => price(tableDef, state, mode, n))).toEqual([40, 60, 60])
  })

  it('leaves costFactor retroactive (nothing stored)', () => {
    const mode = makeModeWithUpgrades([expDef], [dp])
    const state = makeState({ generators: { g0: 4 } })
    grantUpgradeLevel(state, 'u-dp', mode)
    expect(state.generatorCostBases).toBeUndefined()
    expect(price(expDef, state, mode, 4)).toBeCloseTo(0.5 * 50.625)
  })

  it('keeps a stamped enemy scaling out of the anchor', () => {
    const mode = makeModeWithUpgrades([expDef], [dpf])
    const inflation = [{ scope: 'generator' as const, id: 'g0', scalingFactor: 2 }]
    const state = makeState({ generators: { g0: 4 }, incomingCostFactors: inflation })
    grantUpgradeLevel(state, 'u-dpf', mode)

    // Under the stamp the ratio to the own price matches the un-anchored curve: (1.5 / 1.25)ⁿ.
    const bought = scaledCost(entry(resolveGeneratorDef(expDef, state, mode, 'buy')), 4)
    expect(bought / price(expDef, state, mode, 4)).toBeCloseTo((1.5 / 1.25) ** 4)

    delete state.incomingCostFactors
    const unstamped = scaledCost(entry(resolveGeneratorDef(expDef, state, mode, 'buy')), 5)
    expect(unstamped).toBeCloseTo(50.625 * 1.25)
  })

  it('shares the anchored curve between selling and rebuying', () => {
    const mode = makeModeWithUpgrades([expDef], [dpf])
    const state = makeState({ resources: { r0: 0 }, generators: { g0: 4 } })
    grantUpgradeLevel(state, 'u-dpf', mode)
    const bases = state.generatorCostBases

    applyGeneratorSell(state, 'g0', mode) // copy 3 extrapolated back: 50.625 / 1.25 = 40.5
    expect(state.resources.r0).toBe(20)
    expect(state.generatorCostBases).toEqual(bases)

    state.resources.r0 = 100
    applyGeneratorPurchase(state, 'g0', mode)
    expect(state.resources.r0).toBe(60)
    expect(state.generators.g0).toBe(4)
  })

  it('skips anchoring for an upgrade with no generatorCost effect', () => {
    const plain = makeUpgrade({ id: 'u-plain' })
    const mode = makeModeWithUpgrades([expDef], [plain])
    const state = makeState({ generators: { g0: 4 } })
    grantUpgradeLevel(state, 'u-plain', mode)
    expect(state.upgrades['u-plain']).toBe(1)
    expect(state.generatorCostBases).toBeUndefined()
  })
})
