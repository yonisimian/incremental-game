import { describe, expect, it } from 'vitest'
import {
  applyPurchase,
  applySimAction,
  createInitialState,
  getModeDefinition,
  getUpgradeNextCost,
  NEUTRAL_COST_FACTORS,
  parseTreeFile,
  pickUpgradeCost,
  purchaseBlockReason,
  upgradeCostFactors,
  validateModeDefinition,
} from '../src/index.js'
import type { ModeDefinition, PlayerState, UpgradeDefinition } from '../src/index.js'
import testTreeFile from '../test-trees/test.json' with { type: 'json' }

// The test tree's `pay-any-way` has three cost options:
//   0: 400 r0, doubling per level
//   1: 100 r0 + 100 r1, flat
//   2: 300 r1, +50 per level
const ID = 'pay-any-way'
const mode = getModeDefinition('test')
const def = mode.upgrades.find((u) => u.id === ID)!
const upgradeMap = new Map(mode.upgrades.map((u) => [u.id, u]))

function holding(resources: Record<string, number>, level = 0): PlayerState {
  const state = createInitialState(mode)
  state.resources = { ...state.resources, r0: 0, r1: 0, ...resources }
  if (level > 0) state.upgrades[ID] = level
  return state
}

describe('cost options', () => {
  it('prices each option with its own scaling', () => {
    const at = (level: number, option: number) =>
      getUpgradeNextCost(def, level, NEUTRAL_COST_FACTORS, option)
    expect([at(0, 0), at(0, 1), at(0, 2)]).toEqual([{ r0: 400 }, { r0: 100, r1: 100 }, { r1: 300 }])
    expect([at(2, 0), at(2, 1), at(2, 2)]).toEqual([
      { r0: 1600 },
      { r0: 100, r1: 100 },
      { r1: 400 },
    ])
  })

  it('applies the cost factors in force to every option', () => {
    const state = holding({})
    state.incomingCostFactors = [{ scope: 'upgrade', id: ID, costFactor: 1.5 }]
    const factors = upgradeCostFactors(state, mode, ID)
    expect(def.cost.map((_, option) => getUpgradeNextCost(def, 0, factors, option))).toEqual([
      { r0: 600 },
      { r0: 150, r1: 150 },
      { r1: 450 },
    ])
  })

  it('throws on an option the upgrade does not have, rather than price it free', () => {
    expect(() => getUpgradeNextCost(def, 0, NEUTRAL_COST_FACTORS, 3)).toThrow(/no cost option 3/u)
  })
})

describe('pickUpgradeCost', () => {
  it('picks the first affordable option, in order', () => {
    expect(pickUpgradeCost(holding({ r0: 500, r1: 500 }), mode, def)).toBe(0)
    expect(pickUpgradeCost(holding({ r0: 150, r1: 150 }), mode, def)).toBe(1)
    expect(pickUpgradeCost(holding({ r1: 300 }), mode, def)).toBe(2)
  })

  it('returns null when no option is affordable', () => {
    expect(pickUpgradeCost(holding({ r0: 399, r1: 99 }), mode, def)).toBeNull()
  })

  it('pays from the resources given instead of the stockpile', () => {
    expect(pickUpgradeCost(holding({ r0: 1000, r1: 1000 }), mode, def, { r1: 300 })).toBe(2)
  })
})

describe('purchaseBlockReason with cost options', () => {
  const reason = (state: PlayerState, option?: number) =>
    purchaseBlockReason(state, ID, upgradeMap, mode, option)

  it('without an option, is unaffordable only when no option is affordable', () => {
    expect(reason(holding({ r0: 150, r1: 150 }))).toBeNull()
    expect(reason(holding({ r0: 399, r1: 99 }))).toBe('unaffordable')
  })

  it('with an option, checks that option alone', () => {
    const state = holding({ r0: 150, r1: 150 })
    expect(reason(state, 0)).toBe('unaffordable')
    expect(reason(state, 1)).toBeNull()
  })

  it('refuses an option the upgrade does not have as unknown', () => {
    const state = holding({ r0: 10_000, r1: 10_000 })
    for (const option of [3, -1, 1.5, Number.NaN]) expect(reason(state, option)).toBe('unknown')
  })
})

describe('applyPurchase with cost options', () => {
  it('deducts the chosen option and grants a level', () => {
    const state = holding({ r0: 1000, r1: 1000 })
    applyPurchase(state, ID, mode, 2)
    expect(state.resources).toMatchObject({ r0: 1000, r1: 700 })
    expect(state.upgrades[ID]).toBe(1)
  })

  it('prices the next level on the level reached', () => {
    const state = holding({ r0: 1000, r1: 1000 }, 2)
    applyPurchase(state, ID, mode, 2)
    expect(state.resources.r1).toBe(600)
  })
})

describe('simulated buys with cost options', () => {
  it('pays the option a replayed buy names', () => {
    const state = holding({ r0: 1000, r1: 1000 })
    const action = { kind: 'buy', upgradeId: ID, costOption: 1 } as const
    expect(applySimAction(state, action, mode, upgradeMap).status).toBe('applied')
    expect(state.resources).toMatchObject({ r0: 900, r1: 900 })
  })

  it('pays the first affordable option when the buy names none', () => {
    const state = holding({ r1: 300 })
    const action = { kind: 'buy', upgradeId: ID } as const
    expect(applySimAction(state, action, mode, upgradeMap).status).toBe('applied')
    expect(state.resources.r1).toBe(0)
  })

  it('waits on a named option the player cannot afford, even when another is affordable', () => {
    const state = holding({ r0: 150, r1: 150 })
    const action = { kind: 'buy', upgradeId: ID, costOption: 0 } as const
    expect(applySimAction(state, action, mode, upgradeMap).status).not.toBe('applied')
    expect(state.resources).toMatchObject({ r0: 150, r1: 150 })
  })
})

describe('cost option validation', () => {
  function withCost(cost: UpgradeDefinition['cost']): ModeDefinition {
    return { ...mode, upgrades: mode.upgrades.map((u) => (u.id === ID ? { ...u, cost } : u)) }
  }

  it('rejects an option naming an unknown resource', () => {
    expect(() => {
      validateModeDefinition('test', withCost([...def.cost, { r9: { baseCost: 1 } }]))
    }).toThrow(/upgrade 'pay-any-way' cost references unknown resource 'r9'/u)
  })

  it('rejects an upgrade with no cost option', () => {
    expect(() => {
      validateModeDefinition('test', withCost([]))
    }).toThrow(/upgrade 'pay-any-way' has no cost option/u)
  })

  it('accepts a free option', () => {
    expect(() => {
      validateModeDefinition('test', withCost([{}]))
    }).not.toThrow()
  })
})

describe('cost options in the tree file', () => {
  /** The test tree file with `edit` applied to its `goal` node (a one-shot). */
  function withGoal(edit: (node: Record<string, unknown>) => void): unknown {
    const file = structuredClone(testTreeFile) as unknown as {
      categories: { upgrades: Record<string, unknown>[] }[]
    }
    const goal = file.categories.flatMap((c) => c.upgrades).find((u) => u.id === 'goal')!
    edit(goal)
    return file
  }

  it('rejects an empty cost list', () => {
    expect(() =>
      parseTreeFile(
        withGoal((node) => {
          node.cost = []
        }),
      ),
    ).toThrow()
  })

  it('rejects scaling on any option of a one-shot upgrade', () => {
    expect(() =>
      parseTreeFile(
        withGoal((node) => {
          node.cost = [
            { r0: { baseCost: 1 } },
            { r1: { baseCost: 1, scaleType: 'linear', scaleFactor: 2 } },
          ]
        }),
      ),
    ).toThrow(/must not scale cost; remove scaleType\/scaleFactor\/table from 'r1'/u)
  })

  it('rejects a version 6 file, whose costs were bare maps', () => {
    expect(() => parseTreeFile({ ...testTreeFile, version: 6 })).toThrow(
      /Unsupported tree file version: 6/u,
    )
  })
})
