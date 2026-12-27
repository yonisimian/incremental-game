import { describe, expect, it } from 'vitest'
import {
  applyHighlightSelection,
  BATTERY_CHARGE_KEY,
  batteryFactor,
  collectModifiers,
  computeClickIncome,
  computePassiveRates,
  createInitialState,
  getHighlightMultiplier,
  getHighlightTarget,
  getModeDefinition,
  isHighlightOnClicks,
  isValidPurchase,
  resolveEnemyDebuffs,
  shiftHighlight,
} from '../src/index.js'
import type {
  EffectRef,
  ModeDefinition,
  Modifier,
  PlayerState,
  UpgradeDefinition,
} from '../src/index.js'

// The `highlightOnClicks` switch moves every highlight bonus off the highlighted
// resource's production and onto every click.

// ─── Helpers ─────────────────────────────────────────────────────────

function makeUpgrade(id: string, effects: EffectRef[], purchaseLimit = 1): UpgradeDefinition {
  return {
    id,
    cost: [{ r0: { baseCost: 10, scaleType: 'exponential', scaleFactor: 1 } }],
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

/** Production rates and per-click income, with `extra` modifiers merged in. */
function income(
  state: PlayerState,
  mode: ModeDefinition,
  extra: readonly Modifier[] = [],
): { rates: Record<string, number>; click: number } {
  const modifiers = [...collectModifiers(state, mode), ...extra]
  return {
    rates: computePassiveRates(modifiers, mode.resources),
    click: computeClickIncome(modifiers),
  }
}

// ─── Tests ───────────────────────────────────────────────────────────

describe('highlight on production (no switch)', () => {
  it('boosts the highlighted production and leaves clicks plain', () => {
    const { rates, click } = income(makeState({ hl: 1 }), makeMode())
    expect(rates).toEqual({ r0: 2, r1: 1 })
    expect(click).toBe(3)
  })

  it('boosts nothing while released', () => {
    const state = makeState({ hl: 1 }, null)
    expect(income(state, makeMode())).toEqual({ rates: { r0: 1, r1: 1 }, click: 3 })
    expect(getHighlightMultiplier(state, makeMode())).toBe(1)
  })
})

describe('highlight on clicks', () => {
  it('moves the bonus from production onto every click', () => {
    const { rates, click } = income(makeState({ hl: 1, hand: 1 }), makeMode())
    expect(rates).toEqual({ r0: 1, r1: 1 })
    expect(click).toBe(6)
  })

  it('ignores which resource is highlighted, or whether one is', () => {
    for (const held of ['r1', null]) {
      const state = makeState({ hl: 1, hand: 1 }, held)
      expect(income(state, makeMode())).toEqual({ rates: { r0: 1, r1: 1 }, click: 6 })
      expect(getHighlightMultiplier(state, makeMode())).toBe(2)
    }
  })

  it('carries every highlight multiplier, compounded by owned count', () => {
    const { click } = income(makeState({ hl: 1, lens: 2, hand: 1 }), makeMode())
    expect(click).toBeCloseTo(3 * 2 * 1.5 ** 2)
  })

  it('carries a mode-level highlight multiplier too', () => {
    const mode = makeMode({
      effects: [...makeMode().effects!, { type: 'highlightMultiplier', multiplier: 4 }],
    })
    expect(income(makeState({ hand: 1 }), mode).click).toBe(12)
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
    expect(click).toBeCloseTo(3 * 2 * lantern)
  })
})

describe('getHighlightTarget / isHighlightOnClicks', () => {
  it('names the highlighted resource until the switch is owned, then every click', () => {
    const mode = makeMode()
    expect(isHighlightOnClicks(makeState({ hl: 1 }), mode)).toBe(false)
    expect(getHighlightTarget(makeState({ hl: 1 }), mode)).toBe('r0')
    expect(getHighlightTarget(makeState({ hl: 1 }, null), mode)).toBeNull()
    expect(isHighlightOnClicks(makeState({ hand: 1 }), mode)).toBe(true)
    expect(getHighlightTarget(makeState({ hand: 1 }, null), mode)).toBe('clickIncome')
  })

  it('is off while the highlight itself is locked', () => {
    const mode = makeMode({ highlightEnabled: false })
    expect(isHighlightOnClicks(makeState({ hand: 1 }), mode)).toBe(false)
  })
})

describe('the highlight pick while on clicks', () => {
  it('refuses a selection, so the held resource stays put', () => {
    const state = makeState({ hl: 1, hand: 1 })
    expect(applyHighlightSelection(state, makeMode(), 'r1')).toBe(false)
    expect(applyHighlightSelection(state, makeMode(), null)).toBe(false)
    expect(state.meta.highlight).toBe('r0')
  })

  it('leaves a Misdirection strike nothing to move', () => {
    const state = makeState({ hl: 1, hand: 1 })
    expect(shiftHighlight(state, makeMode())).toBeNull()
    expect(state.meta.highlight).toBe('r0')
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
    expect(click).toBe(4.5)
  })

  it('can cancel the bonus but never push the click below a plain one', () => {
    const { click } = withIncoming([{ stage: 'additive', field: 'highlightFactor', value: -5 }])
    expect(click).toBe(3)
  })

  it('lands a pact boost on clicks too', () => {
    // A pact bonus goes through the same resolver: ×1.5 on the bonus → ×2.5.
    const { rates, click } = withIncoming([
      { stage: 'multiplicative', field: 'highlightFactor', value: 1.5 },
    ])
    expect(rates).toEqual({ r0: 1, r1: 1 })
    expect(click).toBeCloseTo(7.5)
  })

  it('applies an incoming click drain after the boosted own power', () => {
    const { click } = withIncoming([
      { stage: 'additive', field: 'clickIncome', value: -1 },
      { stage: 'multiplicative', field: 'clickIncome', value: 0.5 },
    ])
    expect(click).toBe(2)
  })
})

describe('tree: 👆 Guiding Hand', () => {
  const def = getModeDefinition('test')
  const upgradeMap = new Map(def.upgrades.map((u) => [u.id, u]))

  function owning(owned: Record<string, number>): PlayerState {
    const state = createInitialState(def)
    state.resources = { r0: 1e6, r1: 1e6 }
    state.upgrades = { ...state.upgrades, ...owned }
    state.meta.highlight = 'r0'
    return state
  }

  it('needs the highlight first', () => {
    expect(isValidPurchase(owning({}), 'sh-clicks', upgradeMap, def)).toBe(false)
    expect(isValidPurchase(owning({ 'sh-unlock': 1 }), 'sh-clicks', upgradeMap, def)).toBe(true)
  })

  it('and the Lantern exclude each other', () => {
    const withHand = owning({ 'sh-unlock': 1, 'sh-clicks': 1 })
    expect(isValidPurchase(withHand, 'shb-unlock', upgradeMap, def)).toBe(false)
    const withLantern = owning({ 'sh-unlock': 1, 'shb-unlock': 1 })
    expect(isValidPurchase(withLantern, 'sh-clicks', upgradeMap, def)).toBe(false)
  })

  it('turns the ×2 highlight from production into a ×2 on every click', () => {
    const before = income(owning({ 'sh-unlock': 1 }), def)
    const after = income(owning({ 'sh-unlock': 1, 'sh-clicks': 1 }), def)
    expect(after.rates.r0).toBeCloseTo(before.rates.r0 / 2)
    expect(after.rates.r1).toBeCloseTo(before.rates.r1)
    expect(after.click).toBeCloseTo(before.click * 2)
  })

  it('moves a 🎇 Flare surge onto every click too', () => {
    const state = owning({ 'sh-unlock': 1, 'sh-clicks': 1, 'sh-flare': 1 })
    state.meta.highlight = null
    state.meta.gameSec = 25
    state.meta.purchaseTimes = { 'sh-flare': [10] }
    const plain = income(owning({ 'sh-unlock': 1, 'sh-clicks': 1 }), def)
    const surged = income(state, def)
    expect(surged.click).toBeCloseTo(plain.click * 10)
    expect(surged.rates.r0).toBeCloseTo(plain.rates.r0)
    expect(getHighlightMultiplier(state, def)).toBeCloseTo(20)
  })
})
