// Perks: what a perk grants once at round start, the effects it holds all
// round, the `upgradeCost` discount, and the boot checks on both.

import { describe, expect, it } from 'vitest'
import type { ModeDefinition } from '../src/modes/types.js'
import type { EffectRef, PerkDefinition, UpgradeDefinition } from '../src/types.js'
import { collectModifiers, createInitialState, validateModeDefinition } from '../src/modes/index.js'
import { forEachHeldEffectSource } from '../src/effects/index.js'
import { readPurchaseTimes } from '../src/game-clock.js'
import { computeClickIncome, computePassiveRates } from '../src/modifiers/pipeline.js'
import { upgradeCostFactors } from '../src/upgrade-costs.js'

// ─── Fixtures ────────────────────────────────────────────────────────

const UNLOCK_GEN: UpgradeDefinition = {
  id: 'unlock-gen',
  category: 'c0',
  cost: [{ r0: { baseCost: 10 } }],
  purchaseLimit: 1,
  effects: [{ type: 'generatorUnlock', generator: 'g0' }],
}
const LEVELS: UpgradeDefinition = {
  id: 'levels',
  category: 'c0',
  cost: [{ r0: { baseCost: 100 } }],
  purchaseLimit: 3,
}
const OTHER: UpgradeDefinition = {
  id: 'other',
  category: 'c1',
  cost: [{ r0: { baseCost: 100 } }],
  purchaseLimit: 1,
}

const PERKS: PerkDefinition[] = [
  { id: 'rich', start: { resources: { r0: 200 } } },
  { id: 'workshop', start: { upgrades: { 'unlock-gen': 1 }, generators: { g0: 3 } } },
  {
    id: 'strong-arm',
    effects: [{ type: 'baseModifier', stage: 'multiplicative', field: 'clickIncome', value: 2 }],
  },
  {
    id: 'oiled',
    effects: [{ type: 'baseModifier', stage: 'multiplicative', field: 'allGenerators', value: 2 }],
  },
  {
    id: 'roots',
    effects: [{ type: 'baseModifier', stage: 'multiplicative', field: 'b0', value: 3 }],
  },
  { id: 'thrifty', effects: [{ type: 'upgradeCost', category: 'c0', costFactor: 0.5 }] },
]

function makeMode(
  opts: { perks?: PerkDefinition[]; upgrades?: UpgradeDefinition[]; effects?: EffectRef[] } = {},
): ModeDefinition {
  const perks = opts.perks ?? PERKS
  const upgrades = opts.upgrades ?? [UNLOCK_GEN, LEVELS, OTHER]
  return {
    resources: ['r0'],
    scoreResource: 'r0',
    upgrades,
    categories: [{ id: 'c0' }, { id: 'c1' }],
    goals: [{ type: 'timed', label: '⏱ Timed', durationSec: 30 }],
    clicksEnabled: true,
    highlightEnabled: false,
    initialResources: { r0: 50 },
    initialMeta: {},
    generators: [
      { id: 'g0', cost: { r0: { baseCost: 10 } }, production: { resource: 'r0', rate: 1 } },
    ],
    attacks: [],
    pacts: [],
    perks,
    effects: [
      { type: 'baseModifier', stage: 'additive', field: 'b0', value: 1 },
      { type: 'baseModifier', stage: 'additive', field: 'clickIncome', value: 1 },
      ...(opts.effects ?? []),
    ],
    flavors: [
      {
        id: 'test',
        displayName: 'Test',
        themeClass: 'test',
        scoreLabel: 'Score',
        showClickStats: false,
        resources: [{ key: 'r0', displayName: 'Res', icon: '🔵' }],
        upgrades: upgrades.map((u) => ({ id: u.id, name: u.id, icon: '⚙️', description: '' })),
        generators: [{ id: 'g0', name: 'g0', icon: '🏭' }],
        attacks: [],
        pacts: [],
        categories: [
          { id: 'c0', name: 'C0', icon: '📁', color: '#808080' },
          { id: 'c1', name: 'C1', icon: '📁', color: '#808080' },
        ],
        perks: perks.map((p) => ({ id: p.id, name: p.id, icon: '✨', description: '' })),
      },
    ],
  }
}

const mode = makeMode()

const rate = (perks: string[], generators: Record<string, number> = {}) => {
  const state = createInitialState(mode, perks)
  Object.assign(state.generators, generators)
  return computePassiveRates(collectModifiers(state, mode), mode.resources).r0
}
const click = (perks: string[]) =>
  computeClickIncome(collectModifiers(createInitialState(mode, perks), mode))

// ─── Start grants ────────────────────────────────────────────────────

describe('createInitialState — perks', () => {
  it('starts without perks as before', () => {
    const state = createInitialState(mode)
    expect(state.resources.r0).toBe(50)
    expect(state).not.toHaveProperty('perks')
  })

  it('records the perks it was given', () => {
    expect(createInitialState(mode, ['rich', 'oiled']).perks).toEqual(['rich', 'oiled'])
  })

  it('adds granted resources on top of the mode’s, without touching score', () => {
    const state = createInitialState(mode, ['rich'])
    expect(state.resources.r0).toBe(250)
    expect(state.score).toBe(0)
  })

  it('grants generator copies and owned upgrade levels', () => {
    const state = createInitialState(mode, ['workshop'])
    expect(state.generators.g0).toBe(3)
    expect(state.upgrades['unlock-gen']).toBe(1)
  })

  it('dates a granted upgrade at the round start, like a purchase', () => {
    const state = createInitialState(mode, ['workshop'])
    expect(readPurchaseTimes(state, 'unlock-gen')).toEqual([0])
  })

  it('stacks the grants of several perks', () => {
    const state = createInitialState(mode, ['rich', 'workshop'])
    expect(state.resources.r0).toBe(250)
    expect(state.generators.g0).toBe(3)
  })

  it('refuses an unknown perk', () => {
    expect(() => createInitialState(mode, ['nope'])).toThrow(/nope/)
  })
})

// ─── Held effects ────────────────────────────────────────────────────

describe('perk effects', () => {
  it('strengthens clicks', () => {
    expect(click(['strong-arm'])).toBe(2 * click([]))
  })

  it('strengthens every generator', () => {
    // b0 = 1, plus 2 generators at 1/s, doubled by the perk.
    expect(rate([], { g0: 2 })).toBe(3)
    expect(rate(['oiled'], { g0: 2 })).toBe(5)
  })

  it('strengthens base production', () => {
    expect(rate(['roots'])).toBe(3 * rate([]))
  })

  it('does nothing for a player who did not pick it', () => {
    expect(rate(['strong-arm'])).toBe(rate([]))
  })

  it('is visited once at level 1, after the mode and owned upgrades', () => {
    const state = createInitialState(mode, ['thrifty'])
    state.upgrades.levels = 2
    const seen: [string, number][] = []
    const withEffect = makeMode({
      upgrades: [
        UNLOCK_GEN,
        { ...LEVELS, effects: [{ type: 'upgradeCost', category: 'c1', costFactor: 0.9 }] },
        OTHER,
      ],
    })
    forEachHeldEffectSource(state, withEffect, (refs, owned) => {
      seen.push([refs[0].type, owned])
    })
    expect(seen).toEqual([
      ['baseModifier', 1],
      ['upgradeCost', 2],
      ['upgradeCost', 1],
    ])
  })
})

// ─── upgradeCost ─────────────────────────────────────────────────────

describe('upgradeCost', () => {
  it('discounts only its own category', () => {
    const state = createInitialState(mode, ['thrifty'])
    expect(upgradeCostFactors(state, mode, 'levels').costFactor).toBe(0.5)
    expect(upgradeCostFactors(state, mode, 'other').costFactor).toBe(1)
  })

  it('is neutral without the perk', () => {
    expect(upgradeCostFactors(createInitialState(mode), mode, 'levels').costFactor).toBe(1)
  })

  it('compounds with the owning upgrade’s level', () => {
    const owned = makeMode({
      upgrades: [
        UNLOCK_GEN,
        { ...LEVELS, effects: [{ type: 'upgradeCost', category: 'c1', costFactor: 0.9 }] },
        OTHER,
      ],
    })
    const state = createInitialState(owned)
    state.upgrades.levels = 2
    expect(upgradeCostFactors(state, owned, 'other').costFactor).toBeCloseTo(0.81)
  })

  it('composes with an opponent’s inflation', () => {
    const state = createInitialState(mode, ['thrifty'])
    state.incomingCostFactors = [{ scope: 'upgrade', costFactor: 2 }]
    expect(upgradeCostFactors(state, mode, 'levels').costFactor).toBe(1)
  })
})

// ─── Boot validation ─────────────────────────────────────────────────

describe('validateModeDefinition — perks', () => {
  const bad = (perks: PerkDefinition[]) => () => {
    validateModeDefinition('t', makeMode({ perks }))
  }

  it('accepts the fixture', () => {
    expect(() => {
      validateModeDefinition('t', mode)
    }).not.toThrow()
  })

  it('rejects a duplicate perk id', () => {
    expect(bad([PERKS[0], PERKS[0]])).toThrow(/duplicate perk/)
  })

  it('rejects a perk that does nothing', () => {
    expect(bad([{ id: 'empty' }])).toThrow(/grants nothing/)
  })

  it.each([
    [{ resources: { r9: 1 } }, /unknown resource 'r9'/],
    [{ resources: { r0: 0 } }, /must be positive/],
    [{ generators: { g9: 1 } }, /unknown generator 'g9'/],
    [{ generators: { g0: 1.5 } }, /positive whole number/],
    [{ upgrades: { u9: 1 } }, /unknown upgrade 'u9'/],
    [{ upgrades: { levels: 4 } }, /past its limit of 3/],
  ])('rejects the start grant %o', (start, message) => {
    expect(bad([{ id: 'x', start }])).toThrow(message)
  })

  it('rejects upgrade grants that pass the limit only between several perks', () => {
    const two = { upgrades: { levels: 2 } }
    expect(
      bad([
        { id: 'a', start: two },
        { id: 'b', start: two },
      ]),
    ).toThrow(/level 4 between them, past its limit of 3/)
  })

  it('rejects generator grants past the generator’s limit, summed over every perk', () => {
    const perks = makeMode({
      perks: [
        { id: 'a', start: { generators: { g0: 1 } } },
        { id: 'b', start: { generators: { g0: 2 } } },
      ],
    })
    const limited = { ...perks, generators: [{ ...perks.generators[0], limit: 2 }] }
    expect(() => {
      validateModeDefinition('t', limited)
    }).toThrow(/3 of generator 'g0' between them, past its limit of 2/)
  })

  it.each([[{ goalType: 'buy-upgrade' as const }], [{ comingSoon: true }]])(
    'rejects granting a %o upgrade',
    (flags) => {
      const special = { ...OTHER, ...flags }
      const perks = [{ id: 'x', start: { upgrades: { other: 1 } } }]
      expect(() => {
        validateModeDefinition('t', makeMode({ perks, upgrades: [UNLOCK_GEN, LEVELS, special] }))
      }).toThrow(/goal or coming-soon upgrade/)
    },
  )

  it('rejects an effect a perk cannot carry', () => {
    expect(bad([{ id: 'x', effects: [{ type: 'panelUnlock', panel: 'generators' }] }])).toThrow(
      /'panelUnlock' effect/,
    )
  })

  it('rejects a batteryStat drawback that floors its stat on the perk alone', () => {
    const ref = { type: 'batteryStat', stat: 'chargeRate', op: 'add', drawback: true }
    expect(bad([{ id: 'x', effects: [{ ...ref, value: -1 }] }])).toThrow(
      /perk 'x' batteryStat 'add' of -1 clamps 'chargeRate'/,
    )
    expect(bad([{ id: 'x', effects: [{ ...ref, value: -0.5 }] }])).not.toThrow()
  })

  it('rejects an upgradeCost on an unknown category', () => {
    expect(
      bad([{ id: 'x', effects: [{ type: 'upgradeCost', category: 'c9', costFactor: 0.5 }] }]),
    ).toThrow(/unknown category 'c9'/)
  })

  it('requires a flavor entry for every perk, and none for an unknown one', () => {
    const missing = makeMode()
    const flavor = { ...missing.flavors[0], perks: [] }
    expect(() => {
      validateModeDefinition('t', { ...missing, flavors: [flavor] })
    }).toThrow(/missing flavor for perk/)
    const orphan = makeMode({ perks: [] })
    const extra = {
      ...orphan.flavors[0],
      perks: [{ id: 'ghost', name: 'g', icon: 'g', description: '' }],
    }
    expect(() => {
      validateModeDefinition('t', { ...orphan, flavors: [extra] })
    }).toThrow(/unknown perk 'ghost'/)
  })
})
