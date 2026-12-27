// Upgrade limit raises: an `upgradeLimit` effect on one upgrade lets the player
// buy more levels of another, enforced wherever `isMaxed` is asked.

import { describe, expect, it } from 'vitest'
import type { ModeDefinition } from '../src/modes/types.js'
import type { AttackDefinition, EffectRef, PlayerState, UpgradeDefinition } from '../src/types.js'
import { purchaseBlockReason } from '../src/purchase-validation.js'
import { applyPurchase, createInitialState, validateModeDefinition } from '../src/modes/index.js'
import { applyEffect, resolveEffect } from '../src/effects/index.js'
import { isMaxed, upgradeLimit, validateUpgradeLimits } from '../src/upgrade-limit.js'

// ─── Fixtures ────────────────────────────────────────────────────────

function upgrade(
  id: string,
  effects: EffectRef[] = [],
  extra: Partial<UpgradeDefinition> = {},
): UpgradeDefinition {
  return { id, cost: [{ r0: { baseCost: 10 } }], purchaseLimit: 1, effects, ...extra }
}

const raise = (target: string, value = 1): EffectRef => ({
  type: 'upgradeLimit',
  upgrade: target,
  value,
})

/** The raised upgrade: three levels as authored. */
const AXES = upgrade('axes', [], { purchaseLimit: 3 })
/** +1 level of `axes` per level, two levels. */
const MINES = upgrade('mines', [raise('axes')], { purchaseLimit: 2 })
/** +2 levels of `axes` in one purchase. */
const FORGE = upgrade('forge', [raise('axes', 2)])
const UPGRADES = [AXES, MINES, FORGE]

const ATTACK: AttackDefinition = {
  id: 'a0',
  kind: 'active',
  prepareCost: { r0: { baseCost: 100 } },
  prepareTimeSec: 5,
}

function makeMode(upgrades: UpgradeDefinition[] = UPGRADES, effects: EffectRef[] = []) {
  const mode: ModeDefinition = {
    resources: ['r0'],
    scoreResource: 'r0',
    upgrades,
    goals: [{ type: 'timed', label: '⏱ Timed', durationSec: 30 }],
    clicksEnabled: false,
    highlightEnabled: false,
    initialResources: { r0: 0 },
    initialMeta: {},
    generators: [],
    attacks: [ATTACK],
    pacts: [],
    effects,
    flavors: [
      {
        id: 'test',
        displayName: 'Test',
        themeClass: 'test',
        scoreLabel: 'Score',
        showClickStats: false,
        resources: [{ key: 'r0', displayName: 'Res', icon: '🔵' }],
        upgrades: upgrades.map((u) => ({ id: u.id, name: u.id, icon: '⚙️', description: '' })),
        generators: [],
        attacks: [{ id: 'a0', name: 'a0', icon: '⚔️', description: '' }],
        pacts: [],
      },
    ],
  }
  return mode
}

/** A rich player who owns `owned`, so only the limit can block a buy. */
function makeState(mode: ModeDefinition, owned: Record<string, number> = {}): PlayerState {
  const state = createInitialState(mode)
  state.resources.r0 = 1e6
  Object.assign(state.upgrades, owned)
  return state
}

const blockReason = (state: PlayerState, mode: ModeDefinition, id: string) =>
  purchaseBlockReason(state, id, new Map(mode.upgrades.map((u) => [u.id, u])), mode)

// ─── Effect ──────────────────────────────────────────────────────────

describe('upgradeLimit effect', () => {
  const schema = resolveEffect('upgradeLimit')!.schema

  it('accepts a positive whole raise', () => {
    expect(schema.safeParse({ upgrade: 'axes', value: 2 }).success).toBe(true)
  })

  it.each([0, -1, 1.5])('rejects a raise of %s', (value) => {
    expect(schema.safeParse({ upgrade: 'axes', value }).success).toBe(false)
  })

  it('echoes the raise as its output', () => {
    const mode = makeMode()
    expect(applyEffect(raise('axes', 2), makeState(mode), mode)).toEqual({
      kind: 'upgradeLimit',
      upgrade: 'axes',
      value: 2,
    })
  })
})

// ─── Runtime limit ───────────────────────────────────────────────────

describe('upgradeLimit', () => {
  it('is the authored limit when no raise is held', () => {
    const mode = makeMode()
    expect(upgradeLimit(makeState(mode), mode, AXES)).toBe(3)
  })

  it('adds value × owned for every raise held', () => {
    const mode = makeMode()
    expect(upgradeLimit(makeState(mode, { mines: 1 }), mode, AXES)).toBe(4)
    expect(upgradeLimit(makeState(mode, { mines: 2 }), mode, AXES)).toBe(5)
    expect(upgradeLimit(makeState(mode, { mines: 2, forge: 1 }), mode, AXES)).toBe(7)
  })

  it('leaves an upgrade nobody raises alone', () => {
    const mode = makeMode()
    expect(upgradeLimit(makeState(mode, { mines: 2 }), mode, FORGE)).toBe(1)
  })

  it('keeps an unlimited upgrade unlimited', () => {
    const endless = upgrade('endless', [], { purchaseLimit: Infinity })
    const mode = makeMode([...UPGRADES, endless])
    expect(upgradeLimit(makeState(mode), mode, endless)).toBe(Infinity)
  })
})

describe('buying past the authored limit', () => {
  it('is maxed at the authored limit until a raise is bought', () => {
    const mode = makeMode()
    const state = makeState(mode, { axes: 3 })
    expect(isMaxed(state, mode, AXES)).toBe(true)
    expect(blockReason(state, mode, 'axes')).toBe('maxed')

    applyPurchase(state, 'mines', mode, 0)
    expect(isMaxed(state, mode, AXES)).toBe(false)
    expect(blockReason(state, mode, 'axes')).toBeNull()
  })

  it('buys the extra level and stops at the raised limit', () => {
    const mode = makeMode()
    const state = makeState(mode, { axes: 3, mines: 1 })
    applyPurchase(state, 'axes', mode, 0)
    expect(state.upgrades.axes).toBe(4)
    expect(blockReason(state, mode, 'axes')).toBe('maxed')

    // `applyPurchase` itself refuses past the raised limit too.
    applyPurchase(state, 'axes', mode, 0)
    expect(state.upgrades.axes).toBe(4)
  })
})

// ─── Boot validation ─────────────────────────────────────────────────

describe('validateUpgradeLimits', () => {
  it('returns the greatest limit each upgrade could reach', () => {
    const limits = validateUpgradeLimits('test', makeMode())
    expect(limits.get('axes')).toBe(3 + 1 * 2 + 2 * 1)
    expect(limits.get('mines')).toBe(2)
  })

  it('counts a raised raiser at its own reachable limit', () => {
    const outer = upgrade('outer', [raise('mines')])
    const limits = validateUpgradeLimits('test', makeMode([...UPGRADES, outer]))
    expect(limits.get('mines')).toBe(3)
    expect(limits.get('axes')).toBe(3 + 1 * 3 + 2 * 1)
  })

  it('ignores a coming-soon raiser, which is never bought', () => {
    const soon = upgrade('soon', [raise('axes', 5)], { comingSoon: true })
    expect(validateUpgradeLimits('test', makeMode([...UPGRADES, soon])).get('axes')).toBe(7)
  })

  it('rejects a raise of an unknown upgrade', () => {
    const bad = upgrade('bad', [raise('nope')])
    expect(() => validateUpgradeLimits('test', makeMode([...UPGRADES, bad]))).toThrow(
      /unknown upgrade 'nope'/,
    )
  })

  it('rejects a raise of an unlimited upgrade', () => {
    const endless = upgrade('endless', [], { purchaseLimit: Infinity })
    const bad = upgrade('bad', [raise('endless')])
    expect(() => validateUpgradeLimits('test', makeMode([...UPGRADES, endless, bad]))).toThrow(
      /'endless', which has no limit/,
    )
  })

  it('rejects an upgrade raising itself', () => {
    const self = upgrade('self', [raise('self')], { purchaseLimit: 2 })
    expect(() => validateUpgradeLimits('test', makeMode([...UPGRADES, self]))).toThrow(
      /raises its own limit/,
    )
  })

  it('rejects a cycle of raises', () => {
    const a = upgrade('a', [raise('b')])
    const b = upgrade('b', [raise('a')])
    expect(() => validateUpgradeLimits('test', makeMode([a, b]))).toThrow(/form a cycle/)
  })
})

describe('validateModeDefinition with upgrade limit raises', () => {
  it('boots a mode with raises', () => {
    expect(() => {
      validateModeDefinition('test', makeMode())
    }).not.toThrow()
  })

  it('rejects a raise authored on the mode itself', () => {
    expect(() => {
      validateModeDefinition('test', makeMode(UPGRADES, [raise('axes')]))
    }).toThrow(/upgradeLimit/)
  })

  it('allows a prerequisite level only a raise makes reachable', () => {
    const gated = upgrade('gated', [], {
      prerequisites: { type: 'upgrade', id: 'axes', minLevel: 5 },
    })
    expect(() => {
      validateModeDefinition('test', makeMode([...UPGRADES, gated]))
    }).not.toThrow()
  })

  it('still rejects a prerequisite level beyond every raise', () => {
    const gated = upgrade('gated', [], {
      prerequisites: { type: 'upgrade', id: 'axes', minLevel: 8 },
    })
    expect(() => {
      validateModeDefinition('test', makeMode([...UPGRADES, gated]))
    }).toThrow(/minLevel 8 greater than max level 7/)
  })

  it('bounds an attackStat add by the raised limit', () => {
    // -0.25 per copy reaches a zero multiplier at 4 copies: fine at the
    // authored limit of 3, broken once a raise allows a fourth.
    const cheaper = upgrade(
      'cheaper',
      [{ type: 'attackStat', attack: 'a0', stat: 'prepareCost', op: 'add', value: -0.25 }],
      { purchaseLimit: 3 },
    )
    const unlock = upgrade('unlock', [{ type: 'unlockAttack', attack: 'a0' }])
    expect(() => {
      validateModeDefinition('test', makeMode([cheaper, unlock]))
    }).not.toThrow()

    const lift = upgrade('lift', [raise('cheaper')])
    expect(() => {
      validateModeDefinition('test', makeMode([cheaper, unlock, lift]))
    }).toThrow(/zero multiplier/)
  })
})
