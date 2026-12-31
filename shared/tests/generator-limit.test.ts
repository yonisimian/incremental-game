// Generator limits: a generator's authored `limit` caps the copies a player may
// hold, a `generatorLimit` effect on an upgrade raises it, and every way a copy
// arrives — buying, Buy max, stealing — respects it.

import { describe, expect, it } from 'vitest'
import type { ModeDefinition } from '../src/modes/types.js'
import type {
  AttackDefinition,
  EffectRef,
  GeneratorDefinition,
  PlayerState,
  UpgradeDefinition,
} from '../src/types.js'
import { createInitialState, validateModeDefinition } from '../src/modes/index.js'
import { applyEffect } from '../src/effects/index.js'
import {
  applyGeneratorSell,
  generatorLimit,
  generatorRoom,
  getMaxAffordableGeneratorCount,
} from '../src/generators.js'
import { generatorBlockReason } from '../src/purchase-validation.js'
import { generatorStealCount, resolveAttackStrike } from '../src/attacks.js'
import { simulate } from '../src/simulation/index.js'

// ─── Fixtures ────────────────────────────────────────────────────────

/** Capped at 3 copies as authored. */
const MINE: GeneratorDefinition = {
  id: 'g0',
  limit: 3,
  cost: { r0: { baseCost: 10 } },
  production: { resource: 'r0', rate: 1 },
}
/** No limit. */
const FARM: GeneratorDefinition = {
  id: 'g1',
  cost: { r0: { baseCost: 10 } },
  production: { resource: 'r0', rate: 1 },
}

const raise = (generator: string, value = 1): EffectRef => ({
  type: 'generatorLimit',
  generator,
  value,
})

function upgrade(id: string, effects: EffectRef[], purchaseLimit = 1): UpgradeDefinition {
  return { id, cost: [{ r0: { baseCost: 10 } }], purchaseLimit, effects }
}

/** +1 copy of g0 per level, two levels. */
const SHAFTS = upgrade('shafts', [raise('g0')], 2)
/** +5 copies of g0 in one purchase. */
const DEEP = upgrade('deep', [raise('g0', 5)])

/** Steals two copies of g0. */
const RAID: AttackDefinition = {
  id: 'a0',
  kind: 'active',
  prepareCost: { r0: { baseCost: 4 } },
  prepareTimeSec: 1,
  stealthPoints: 1,
  effects: [{ type: 'stealGenerator', generator: 'g0', count: 2 }],
}

function makeMode(
  opts: {
    generators?: GeneratorDefinition[]
    upgrades?: UpgradeDefinition[]
    effects?: EffectRef[]
  } = {},
): ModeDefinition {
  const generators = opts.generators ?? [MINE, FARM]
  const upgrades = opts.upgrades ?? [SHAFTS, DEEP]
  return {
    resources: ['r0'],
    scoreResource: 'r0',
    upgrades,
    goals: [{ type: 'timed', label: '⏱ Timed', durationSec: 30 }],
    clicksEnabled: false,
    highlightEnabled: false,
    initialResources: { r0: 0 },
    initialMeta: {},
    generators,
    attacks: [RAID],
    pacts: [],
    effects: [
      { type: 'baseModifier', stage: 'additive', field: 'r0', value: 2 },
      { type: 'unlockAttack', attack: RAID.id },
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
        generators: generators.map((g) => ({ id: g.id, name: g.id, icon: '🏭' })),
        attacks: [{ id: RAID.id, name: 'Raid', icon: '⚔️', description: '' }],
        pacts: [],
      },
    ],
  }
}

const mode = makeMode()

/** A rich player owning `generators` and `upgrades`, so only the cap can block. */
function makeState(
  generators: Record<string, number> = {},
  upgrades: Record<string, number> = {},
): PlayerState {
  const state = createInitialState(mode)
  state.resources.r0 = 1e6
  Object.assign(state.generators, generators)
  Object.assign(state.upgrades, upgrades)
  return state
}

// ─── The effect ──────────────────────────────────────────────────────

describe('generatorLimit effect', () => {
  it('describes a raise for its target', () => {
    expect(applyEffect(raise('g0', 2), makeState(), mode)).toEqual({
      kind: 'generatorLimit',
      generator: 'g0',
      value: 2,
    })
  })

  it.each([0, -1, 1.5])('rejects a raise of %s', (value) => {
    expect(() => applyEffect(raise('g0', value), makeState(), mode)).toThrow()
  })
})

// ─── Limit and room ──────────────────────────────────────────────────

describe('generatorLimit / generatorRoom', () => {
  it('is unlimited for a generator with no limit', () => {
    expect(generatorLimit(makeState({ g1: 50 }), mode, FARM)).toBe(Infinity)
    expect(generatorRoom(makeState({ g1: 50 }), mode, FARM)).toBe(Infinity)
  })

  it('is the authored limit with no raise owned', () => {
    expect(generatorLimit(makeState(), mode, MINE)).toBe(3)
    expect(generatorRoom(makeState({ g0: 2 }), mode, MINE)).toBe(1)
  })

  it('adds each raise times the levels owned', () => {
    expect(generatorLimit(makeState({}, { shafts: 2 }), mode, MINE)).toBe(5)
    expect(generatorLimit(makeState({}, { shafts: 1, deep: 1 }), mode, MINE)).toBe(9)
  })

  it('never goes below zero room', () => {
    // A copy above the cap can only come from outside the rules (a test grant).
    expect(generatorRoom(makeState({ g0: 7 }), mode, MINE)).toBe(0)
  })
})

describe("generatorBlockReason — 'maxed'", () => {
  it('blocks a buy at the limit, however rich the player', () => {
    expect(generatorBlockReason(makeState({ g0: 2 }), 'g0', mode)).toBeNull()
    expect(generatorBlockReason(makeState({ g0: 3 }), 'g0', mode)).toBe('maxed')
  })

  it('lifts once a raise is owned', () => {
    expect(generatorBlockReason(makeState({ g0: 3 }, { shafts: 1 }), 'g0', mode)).toBeNull()
  })

  it('never blocks an unlimited generator', () => {
    expect(generatorBlockReason(makeState({ g1: 500 }), 'g1', mode)).toBeNull()
  })

  it('reports a locked generator as locked, not maxed', () => {
    const gated = makeMode({
      upgrades: [upgrade('open', [{ type: 'generatorUnlock', generator: 'g0' }])],
    })
    const state = createInitialState(gated)
    state.generators.g0 = 3
    expect(generatorBlockReason(state, 'g0', gated)).toBe('locked')
  })

  it('frees room when a copy is sold', () => {
    const state = makeState({ g0: 3 })
    applyGeneratorSell(state, 'g0', mode)
    expect(generatorRoom(state, mode, MINE)).toBe(1)
    expect(generatorBlockReason(state, 'g0', mode)).toBeNull()
  })
})

describe('getMaxAffordableGeneratorCount — room', () => {
  it('caps Buy max at the room left', () => {
    const state = makeState({ g0: 1 })
    expect(getMaxAffordableGeneratorCount(state, MINE)).toBeGreaterThan(2)
    expect(getMaxAffordableGeneratorCount(state, MINE, 2)).toBe(2)
  })

  it('caps a scaling cost curve the same way', () => {
    const scaling: GeneratorDefinition = {
      ...MINE,
      cost: { r0: { baseCost: 10, scaleType: 'exponential', scaleFactor: 1.1 } },
    }
    expect(getMaxAffordableGeneratorCount(makeState(), scaling, 3)).toBe(3)
  })

  it('is zero with no room, even when affordable', () => {
    expect(getMaxAffordableGeneratorCount(makeState(), MINE, 0)).toBe(0)
  })
})

// ─── Steals ──────────────────────────────────────────────────────────

describe('generator steals and the attacker’s limit', () => {
  it('clamps a steal to the room the attacker has', () => {
    const out = { kind: 'generatorSteal' as const, generator: 'g0', count: 2 }
    expect(generatorStealCount(out, 5, 1)).toBe(2)
    expect(generatorStealCount(out, 5, 1, 1)).toBe(1)
    expect(generatorStealCount(out, 5, 1, 0)).toBe(0)
  })

  it('moves only what fits, and leaves the rest with the victim', () => {
    const attacker = makeState({ g0: 2 })
    const victim = makeState({ g0: 3 })
    const results = resolveAttackStrike(attacker, victim, RAID, mode)
    expect(attacker.generators.g0).toBe(3)
    expect(victim.generators.g0).toBe(2)
    expect(results).toEqual([{ kind: 'generator', generator: 'g0', count: 1 }])
  })

  it('reports no room when the cap alone blocked the steal', () => {
    const attacker = makeState({ g0: 3 })
    const victim = makeState({ g0: 3 })
    const results = resolveAttackStrike(attacker, victim, RAID, mode)
    expect(attacker.generators.g0).toBe(3)
    expect(victim.generators.g0).toBe(3)
    expect(results).toEqual([{ kind: 'no-room', generator: 'g0' }])
  })

  it('reports nothing when the victim had nothing to take anyway', () => {
    const attacker = makeState({ g0: 3 })
    const victim = makeState()
    expect(resolveAttackStrike(attacker, victim, RAID, mode)).toEqual([])
  })
})

// ─── Replay ──────────────────────────────────────────────────────────

describe('simulate — an incoming steal against a capped attacker', () => {
  /** Buys two g0 (owned by 15s), then suffers the raid at 15s. */
  function incomeAfterRaid(room?: Record<string, number>): number {
    const strike = {
      t: 15,
      attack: RAID.id,
      power: 1,
      held: { resources: { r0: 0 }, generators: { g0: 2 } },
      ...(room ? { room } : {}),
    }
    const result = simulate(
      {
        version: 1,
        name: 't',
        mode: 'test',
        actions: [
          { kind: 'buy_generator', generatorId: 'g0' },
          { kind: 'buy_generator', generatorId: 'g0' },
        ],
        incoming: { strikes: [strike], inbound: [] },
      },
      { modeDef: mode, timing: 'timestamps', goal: { kind: 'timed', durationSec: 20 } },
    )
    const snap = result.snapshots.find((s) => Math.abs(s.timeSec - 15) < 1e-9)
    if (!snap) throw new Error('no snapshot at 15s')
    return snap.incomePerSec.r0
  }

  it('loses both copies when the log carries no room (an unlimited attacker)', () => {
    expect(incomeAfterRaid()).toBeCloseTo(2, 9)
  })

  it('loses only what fit the logged room', () => {
    expect(incomeAfterRaid({ g0: 1 })).toBeCloseTo(3, 9)
    expect(incomeAfterRaid({ g0: 0 })).toBeCloseTo(4, 9)
  })
})

// ─── Boot validation ─────────────────────────────────────────────────

describe('validateModeDefinition — generator limits', () => {
  it('accepts a limited generator and its raises', () => {
    expect(() => {
      validateModeDefinition('t', mode)
    }).not.toThrow()
  })

  it.each([0, -2, 2.5])('rejects a limit of %s', (limit) => {
    const bad = makeMode({ generators: [{ ...MINE, limit }, FARM] })
    expect(() => {
      validateModeDefinition('t', bad)
    }).toThrow(/limit/)
  })

  it('rejects a raise of an unknown generator', () => {
    const bad = makeMode({ upgrades: [upgrade('x', [raise('g9')])] })
    expect(() => {
      validateModeDefinition('t', bad)
    }).toThrow(/g9/)
  })

  it('rejects a raise of a generator with no limit', () => {
    const bad = makeMode({ upgrades: [upgrade('x', [raise('g1')])] })
    expect(() => {
      validateModeDefinition('t', bad)
    }).toThrow(/no limit/)
  })

  it('rejects a raise authored on the mode rather than an upgrade', () => {
    const bad = makeMode({ effects: [raise('g0')] })
    expect(() => {
      validateModeDefinition('t', bad)
    }).toThrow(/generatorLimit/)
  })
})
