import { describe, expect, it } from 'vitest'
import {
  activeHighlightSurges,
  applyPassiveTick,
  applyPurchase,
  BATTERY_CHARGE_KEY,
  collectDynamicBonuses,
  collectModifiers,
  createInitialState,
  debuffedHighlightFactor,
  DEFAULT_MODE,
  getHighlightMultiplier,
  getModeDefinition,
  HIGHLIGHT_FACTOR_TARGET,
  highlightSurgeEndsAt,
  timedUpgradeIds,
  validateModeDefinition,
} from '../src/index.js'
import type { ModeDefinition, PlayerState, UpgradeDefinition } from '../src/index.js'

// A minimal mode: `hl` unlocks a ×2 highlight, `flare` is a one-shot ×10 surge
// for 60s, `reflare` the same surge on a repeatable upgrade. Costs are free so a
// test can buy at an exact `gameSec` without modelling income.
function surgeMode(): ModeDefinition {
  const surge = (clock: string) => ({ type: 'highlightSurge', clock, factor: 10, durationSec: 60 })
  const upgrades: UpgradeDefinition[] = [
    {
      id: 'hl',
      cost: [{}],
      purchaseLimit: 1,
      effects: [
        { type: 'highlightMultiplier', multiplier: 2 },
        { type: 'systemUnlock', system: 'highlight' },
      ],
    },
    { id: 'flare', cost: [{}], purchaseLimit: 1, effects: [surge('flare')] },
    { id: 'reflare', cost: [{}], purchaseLimit: Infinity, effects: [surge('reflare')] },
  ]
  const { categories: _categories, ...test } = getModeDefinition('test')
  return {
    ...test,
    upgrades,
    flavors: [
      {
        ...test.flavors[0],
        upgrades: upgrades.map((u) => ({ id: u.id, name: u.id, icon: '🎇', description: u.id })),
        categories: [],
      },
    ],
  }
}

/** Buy `id` at game second `sec`. */
function buyAt(state: PlayerState, mode: ModeDefinition, id: string, sec: number): void {
  state.meta.gameSec = sec
  applyPurchase(state, id, mode, 0)
}

/** A state with the ×2 highlight held on `r0`. */
function highlighted(mode: ModeDefinition): PlayerState {
  const state = createInitialState(mode)
  buyAt(state, mode, 'hl', 0)
  state.meta.highlight = 'r0'
  return state
}

/** The product of the multiplicative modifiers on `resource`. */
function factorOn(state: PlayerState, mode: ModeDefinition, resource = 'r0'): number {
  return collectModifiers(state, mode)
    .filter((m) => m.field === resource && m.stage === 'multiplicative')
    .reduce((acc, m) => acc * m.value, 1)
}

describe('highlight surge window', () => {
  it('is closed until the clock upgrade is bought', () => {
    const mode = surgeMode()
    const state = highlighted(mode)
    state.meta.gameSec = 30
    expect(highlightSurgeEndsAt(state, 'flare', 60)).toBeNull()
    expect(getHighlightMultiplier(state, mode)).toBe(2)
    expect(activeHighlightSurges(state, mode)).toEqual([])
  })

  it('multiplies the whole highlight factor for durationSec after the purchase', () => {
    const mode = surgeMode()
    const state = highlighted(mode)
    buyAt(state, mode, 'flare', 30)
    expect(highlightSurgeEndsAt(state, 'flare', 60)).toBe(90)
    // ×2 highlight × 10 = ×20, on the tick it is bought and to the last one.
    expect(getHighlightMultiplier(state, mode)).toBe(20)
    expect(factorOn(state, mode)).toBe(20)
    state.meta.gameSec = 89.75
    expect(getHighlightMultiplier(state, mode)).toBe(20)
    expect(activeHighlightSurges(state, mode)).toEqual([
      { clock: 'flare', factor: 10, endsAtSec: 90 },
    ])
  })

  it('pays nothing once the window closes', () => {
    const mode = surgeMode()
    const state = highlighted(mode)
    buyAt(state, mode, 'flare', 30)
    for (const sec of [90, 200]) {
      state.meta.gameSec = sec
      expect(highlightSurgeEndsAt(state, 'flare', 60)).toBeNull()
      expect(getHighlightMultiplier(state, mode)).toBe(2)
      expect(factorOn(state, mode)).toBe(2)
      expect(activeHighlightSurges(state, mode)).toEqual([])
    }
  })

  it('credits exactly durationSec of boosted income over the server tick loop', () => {
    const mode = surgeMode()
    const boosted = highlighted(mode)
    const plain = highlighted(mode)
    buyAt(boosted, mode, 'flare', 0)
    const run = (state: PlayerState): void => {
      // The server's order: modifiers from the state at the tick's start, then the tick.
      for (let i = 0; i < 400; i++) {
        applyPassiveTick(
          state,
          mode.resources,
          mode.scoreResource,
          collectModifiers(state, mode),
          0.25,
        )
      }
    }
    const start = plain.resources.r0
    run(boosted)
    run(plain)
    // Only r0's highlight bonus moves: the extra is 60s at ×20 instead of ×2.
    const rate = (plain.resources.r0 - start) / 100
    expect(boosted.resources.r0 - plain.resources.r0).toBeCloseTo(rate * 9 * 60, 6)
    expect(boosted.resources.r1).toBeCloseTo(plain.resources.r1, 6)
  })

  it('emits nothing while released, but the window keeps running', () => {
    const mode = surgeMode()
    const state = highlighted(mode)
    buyAt(state, mode, 'flare', 0)
    state.meta.highlight = null
    state.meta.gameSec = 20
    expect(getHighlightMultiplier(state, mode)).toBe(1)
    expect(factorOn(state, mode)).toBe(1)
    expect(activeHighlightSurges(state, mode)).toEqual([
      { clock: 'flare', factor: 10, endsAtSec: 60 },
    ])
    // Re-highlighting later gets only what is left of the minute.
    state.meta.highlight = 'r1'
    expect(factorOn(state, mode, 'r1')).toBe(20)
    state.meta.gameSec = 60
    expect(factorOn(state, mode, 'r1')).toBe(2)
  })

  it('follows the highlight to whichever resource is held', () => {
    const mode = surgeMode()
    const state = highlighted(mode)
    buyAt(state, mode, 'flare', 0)
    state.meta.highlight = 'r1'
    expect(factorOn(state, mode, 'r1')).toBe(20)
    expect(factorOn(state, mode, 'r0')).toBe(1)
  })

  it('restarts the window on a rebuy instead of stacking the factor', () => {
    const mode = surgeMode()
    expect(timedUpgradeIds(mode).has('reflare')).toBe(true)
    const state = highlighted(mode)
    buyAt(state, mode, 'reflare', 0)
    buyAt(state, mode, 'reflare', 50)
    expect(highlightSurgeEndsAt(state, 'reflare', 60)).toBe(110)
    expect(getHighlightMultiplier(state, mode)).toBe(20)
    state.meta.gameSec = 100
    expect(getHighlightMultiplier(state, mode)).toBe(20)
    state.meta.gameSec = 110
    expect(getHighlightMultiplier(state, mode)).toBe(2)
  })

  it('stacks multiplicatively with the lantern', () => {
    const mode = surgeMode()
    const state = highlighted(mode)
    buyAt(state, mode, 'flare', 0)
    // A lit lantern at its default ×1.5: ×2 × 1.5 × 10.
    state.meta[BATTERY_CHARGE_KEY] = 5
    expect(getHighlightMultiplier(state, mode)).toBeCloseTo(30, 10)
    expect(factorOn(state, mode)).toBeCloseTo(30, 10)
  })

  it('lets a highlight debuff scale the surged bonus', () => {
    const mode = surgeMode()
    const state = highlighted(mode)
    buyAt(state, mode, 'flare', 0)
    const factor = getHighlightMultiplier(state, mode)
    // F = 20, bonus 19 halved: 1 + 9.5.
    const debuff = { stage: 'multiplicative' as const, field: HIGHLIGHT_FACTOR_TARGET, value: 0.5 }
    expect(debuffedHighlightFactor(factor, [debuff])).toBeCloseTo(10.5, 10)
  })

  it('reports its live worth as a dynamic bonus only while open', () => {
    const mode = surgeMode()
    const state = highlighted(mode)
    buyAt(state, mode, 'flare', 0)
    expect(collectDynamicBonuses(state, mode)).toEqual([
      { upgradeId: 'flare', modifiers: [{ stage: 'multiplicative', field: 'r0', value: 10 }] },
    ])
    state.meta.gameSec = 60
    expect(collectDynamicBonuses(state, mode)).toEqual([])
  })

  it.each([
    ['an unknown clock', 'nope', /unknown clock upgrade 'nope'/u],
    ["another upgrade's clock", 'reflare', /clock must be 'flare', not 'reflare'/u],
  ])('refuses to boot on %s', (_label, clock, error) => {
    const mode = surgeMode()
    const bad = {
      ...mode,
      upgrades: mode.upgrades.map((u) =>
        u.id === 'flare'
          ? { ...u, effects: [{ type: 'highlightSurge', clock, factor: 10, durationSec: 60 }] }
          : u,
      ),
    }
    expect(() => {
      validateModeDefinition('test', bad)
    }).toThrow(error)
  })

  it('refuses to boot on a mode-level surge', () => {
    const mode = surgeMode()
    const bad = {
      ...mode,
      effects: [{ type: 'highlightSurge', clock: 'flare', factor: 10, durationSec: 60 }],
    }
    expect(() => {
      validateModeDefinition('test', bad)
    }).toThrow(/highlightSurge/u)
  })

  it('rejects a factor that is not a boost and a non-positive duration', () => {
    const mode = surgeMode()
    for (const params of [
      { factor: 1, durationSec: 60 },
      { factor: 10, durationSec: 0 },
    ]) {
      const bad = {
        ...mode,
        upgrades: mode.upgrades.map((u) =>
          u.id === 'flare'
            ? { ...u, effects: [{ type: 'highlightSurge', clock: 'flare', ...params }] }
            : u,
        ),
      }
      expect(() => {
        validateModeDefinition('test', bad)
      }).toThrow()
    }
  })
})

describe('idler flare', () => {
  it('surges the highlight ×10 for a minute', () => {
    const mode = getModeDefinition(DEFAULT_MODE)
    const flare = mode.upgrades.find((u) => u.id === 'sh-flare')
    expect(flare?.purchaseLimit).toBe(1)
    expect(flare?.effects).toEqual([
      { type: 'highlightSurge', clock: 'sh-flare', factor: 10, durationSec: 60 },
    ])
  })
})
