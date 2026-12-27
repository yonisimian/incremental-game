import { describe, expect, it } from 'vitest'
import {
  BATTERY_CHARGE_KEY,
  batteryFactor,
  clickIncomeOnField,
  collectModifiers,
  computeClickIncome,
  computePassiveRates,
  createInitialState,
  getHighlightTarget,
  getModeDefinition,
  isHighlightOnClicks,
  isValidPurchase,
  resolveEnemyDebuffs,
} from '../src/index.js'
import type {
  EffectRef,
  ModeDefinition,
  Modifier,
  PlayerState,
  UpgradeDefinition,
} from '../src/index.js'

// The `highlightOnClicks` switch moves every highlight bonus off the highlighted
// resource's production and onto clicks on that resource.

// ─── Helpers ─────────────────────────────────────────────────────────

function makeUpgrade(id: string, effects: EffectRef[], purchaseLimit = 1): UpgradeDefinition {
  return {
    id,
    cost: { r0: { baseCost: 10, scaleType: 'exponential', scaleFactor: 1 } },
    purchaseLimit,
    effects,
  }
}

const UPGRADES: UpgradeDefinition[] = [
  makeUpgrade('hl', [{ type: 'highlightMultiplier', multiplier: 2 }]),
  makeUpgrade('lens', [{ type: 'highlightMultiplier', multiplier: 1.5 }], 5),
  makeUpgrade('hand', [{ type: 'systemUnlock', system: 'highlightOnClicks' }]),
]

function makeMode(overrides?: Partial<ModeDefinition>): ModeDefinition {
  const upgrades = overrides?.upgrades ?? UPGRADES
  return {
    resources: ['r0', 'r1'],
    scoreResource: 'r0',
    upgrades,
    goals: [{ type: 'timed', label: '⏱ Timed', durationSec: 30 }],
    clicksEnabled: true,
    highlightEnabled: true,
    initialResources: {},
    initialMeta: { highlight: 'r0' },
    // Base production of 1/s and a click worth 3 on both resources.
    effects: [
      { type: 'baseModifier', stage: 'additive', field: 'b0', value: 1 },
      { type: 'baseModifier', stage: 'additive', field: 'b1', value: 1 },
      { type: 'baseModifier', stage: 'additive', field: 'clickIncome', value: 3 },
    ],
    generators: [],
    attacks: [],
    pacts: [],
    flavors: [
      {
        id: 'test',
        displayName: 'Test',
        themeClass: 'test',
        scoreLabel: 'Score',
        showClickStats: true,
        resources: [
          { key: 'r0', displayName: 'r0', icon: '🪵' },
          { key: 'r1', displayName: 'r1', icon: '🍺' },
        ],
        upgrades: upgrades.map((u) => ({ id: u.id, name: u.id, icon: '⬆️', description: '' })),
        generators: [],
        attacks: [],
        pacts: [],
      },
    ],
    ...overrides,
  }
}

function makeState(upgrades: Record<string, number>, highlight: string | null = 'r0'): PlayerState {
  return {
    score: 0,
    resources: {},
    upgrades,
    generators: {},
    pendingAttacks: [],
    meta: { highlight },
  }
}

/** Production rates and per-click income on each resource, with `extra` modifiers merged in. */
function income(
  state: PlayerState,
  mode: ModeDefinition,
  extra: readonly Modifier[] = [],
): { rates: Record<string, number>; click: Record<string, number>; plainClick: number } {
  const modifiers = [...collectModifiers(state, mode), ...extra]
  return {
    rates: computePassiveRates(modifiers, mode.resources),
    click: {
      r0: computeClickIncome(modifiers, 'r0'),
      r1: computeClickIncome(modifiers, 'r1'),
    },
    plainClick: computeClickIncome(modifiers),
  }
}

// ─── Tests ───────────────────────────────────────────────────────────

describe('computeClickIncome — per-resource click field', () => {
  const mods: Modifier[] = [
    { stage: 'additive', field: 'clickIncome', value: 2 },
    { stage: 'multiplicative', field: clickIncomeOnField('r1'), value: 3 },
  ]

  it('scales only clicks on the resource it names', () => {
    expect(computeClickIncome(mods, 'r1')).toBe(6)
    expect(computeClickIncome(mods, 'r0')).toBe(2)
  })

  it('is ignored by a plain click', () => {
    expect(computeClickIncome(mods)).toBe(2)
  })

  it('scales own power before an incoming flat drain', () => {
    const drained = [
      ...mods,
      { stage: 'additive' as const, field: 'clickIncome:incoming', value: -1 },
    ]
    expect(computeClickIncome(drained, 'r1')).toBe(5)
  })
})

describe('highlight on production (no switch)', () => {
  it('boosts the highlighted production and leaves clicks plain', () => {
    const { rates, click } = income(makeState({ hl: 1 }), makeMode())
    expect(rates).toEqual({ r0: 2, r1: 1 })
    expect(click).toEqual({ r0: 3, r1: 3 })
  })
})

describe('highlight on clicks', () => {
  it('moves the bonus from production onto clicks on the highlighted resource', () => {
    const { rates, click, plainClick } = income(makeState({ hl: 1, hand: 1 }), makeMode())
    expect(rates).toEqual({ r0: 1, r1: 1 })
    expect(click).toEqual({ r0: 6, r1: 3 })
    expect(plainClick).toBe(3)
  })

  it('follows a switch of the highlighted resource', () => {
    const { rates, click } = income(makeState({ hl: 1, hand: 1 }, 'r1'), makeMode())
    expect(rates).toEqual({ r0: 1, r1: 1 })
    expect(click).toEqual({ r0: 3, r1: 6 })
  })

  it('carries every highlight multiplier, compounded by owned count', () => {
    const { click } = income(makeState({ hl: 1, lens: 2, hand: 1 }), makeMode())
    expect(click.r0).toBeCloseTo(3 * 2 * 1.5 ** 2)
    expect(click.r1).toBe(3)
  })

  it('carries a mode-level highlight multiplier too', () => {
    const mode = makeMode({
      effects: [...makeMode().effects!, { type: 'highlightMultiplier', multiplier: 4 }],
    })
    expect(income(makeState({ hand: 1 }), mode).click.r0).toBe(12)
  })

  it('boosts nothing while released', () => {
    const { rates, click } = income(makeState({ hl: 1, hand: 1 }, null), makeMode())
    expect(rates).toEqual({ r0: 1, r1: 1 })
    expect(click).toEqual({ r0: 3, r1: 3 })
  })

  it('moves the lantern’s share along with the rest', () => {
    const mode = makeMode({
      effects: [...makeMode().effects!, { type: 'systemUnlock', system: 'highlightBattery' }],
    })
    const state = makeState({ hl: 1, hand: 1 })
    state.meta[BATTERY_CHARGE_KEY] = 5
    const lantern = batteryFactor(state, mode)
    expect(lantern).toBeGreaterThan(1)
    const { rates, click } = income(state, mode)
    expect(rates).toEqual({ r0: 1, r1: 1 })
    expect(click.r0).toBeCloseTo(3 * 2 * lantern)
  })
})

describe('getHighlightTarget / isHighlightOnClicks', () => {
  it('names the highlighted resource until the switch is owned', () => {
    const mode = makeMode()
    expect(isHighlightOnClicks(makeState({ hl: 1 }), mode)).toBe(false)
    expect(getHighlightTarget(makeState({ hl: 1 }), mode)).toBe('r0')
    expect(isHighlightOnClicks(makeState({ hand: 1 }), mode)).toBe(true)
    expect(getHighlightTarget(makeState({ hand: 1 }), mode)).toBe(clickIncomeOnField('r0'))
  })

  it('is null while released', () => {
    expect(getHighlightTarget(makeState({ hand: 1 }, null), makeMode())).toBeNull()
  })

  it('is off while the highlight itself is locked', () => {
    const mode = makeMode({ highlightEnabled: false })
    expect(isHighlightOnClicks(makeState({ hand: 1 }), mode)).toBe(false)
  })
})

describe('incoming highlight debuffs and pact boosts on clicks', () => {
  const owned = { hl: 1, hand: 1 }

  /** Resolve `authored` against the victim, then price their income with it. */
  const withIncoming = (authored: Modifier[]) => {
    const mode = makeMode()
    const state = makeState(owned)
    return income(state, mode, resolveEnemyDebuffs(authored, state, mode))
  }

  it('scales the highlight bonus where it now lands: clicks, not production', () => {
    // Halving the bonus of a ×2 highlight leaves ×1.5.
    const { rates, click } = withIncoming([
      { stage: 'multiplicative', field: 'highlightFactor', value: 0.5 },
    ])
    expect(rates).toEqual({ r0: 1, r1: 1 })
    expect(click).toEqual({ r0: 4.5, r1: 3 })
  })

  it('can cancel the bonus but never push the click below a plain one', () => {
    const { click } = withIncoming([{ stage: 'additive', field: 'highlightFactor', value: -5 }])
    expect(click).toEqual({ r0: 3, r1: 3 })
  })

  it('lands a pact boost on the highlighted clicks too', () => {
    // A pact bonus goes through the same resolver: ×1.5 on the bonus → ×2.5.
    const { rates, click } = withIncoming([
      { stage: 'multiplicative', field: 'highlightFactor', value: 1.5 },
    ])
    expect(rates).toEqual({ r0: 1, r1: 1 })
    expect(click.r0).toBeCloseTo(7.5)
  })

  it('keeps a click-income debuff on every click', () => {
    const { click } = withIncoming([{ stage: 'multiplicative', field: 'clickIncome', value: 0.5 }])
    expect(click).toEqual({ r0: 3, r1: 1.5 })
  })
})

describe('idler tree: 👆 Guiding Hand', () => {
  const def = getModeDefinition('idler')
  const upgradeMap = new Map(def.upgrades.map((u) => [u.id, u]))

  function idler(owned: Record<string, number>): PlayerState {
    const state = createInitialState(def)
    state.resources = { r0: 1e6, r1: 1e6 }
    state.upgrades = { ...state.upgrades, ...owned }
    state.meta.highlight = 'r0'
    return state
  }

  it('needs the highlight first', () => {
    expect(isValidPurchase(idler({}), 'sh-clicks', upgradeMap, def)).toBe(false)
    expect(isValidPurchase(idler({ 'sh-unlock': 1 }), 'sh-clicks', upgradeMap, def)).toBe(true)
  })

  it('and the Lantern exclude each other', () => {
    const withHand = idler({ 'sh-unlock': 1, 'sh-clicks': 1 })
    expect(isValidPurchase(withHand, 'shb-unlock', upgradeMap, def)).toBe(false)
    const withLantern = idler({ 'sh-unlock': 1, 'shb-unlock': 1 })
    expect(isValidPurchase(withLantern, 'sh-clicks', upgradeMap, def)).toBe(false)
  })

  it('turns the ×2 highlight from production into a ×2 on highlighted clicks', () => {
    const before = income(idler({ 'sh-unlock': 1 }), def)
    const after = income(idler({ 'sh-unlock': 1, 'sh-clicks': 1 }), def)
    expect(after.rates.r0).toBeCloseTo(before.rates.r0 / 2)
    expect(after.rates.r1).toBeCloseTo(before.rates.r1)
    expect(after.click.r0).toBeCloseTo(before.click.r0 * 2)
    expect(after.click.r1).toBeCloseTo(before.click.r1)
  })
})
