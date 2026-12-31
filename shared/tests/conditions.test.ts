// Conditions and conditional effects: reading each condition kind, the branch
// a conditional holds, the owned-count compounding of a branch effect, a
// `production` condition measured with conditionals suspended, typed walks
// looking inside a conditional, conditionals on perks and milestones, and the
// boot checks. Mechanics run on the `test` tree's `c9` island:
// `cond-gens` (3 generators → b0 ×2, otherwise b0 ×0.5 drawback; limit 2),
// `cond-prod` (r0 at 5/s → b1 ×2), `cond-self` (r0 at 5/s → b0 ×0.5
// drawback), `cond-cost` (hold 100 r0 → g0 costs half) and `cond-cps` (peak
// CPS 5 → +1 click power).

import { describe, expect, it } from 'vitest'
import type { ModeDefinition } from '../src/modes/types.js'
import type { Condition, EffectRef, PlayerState, UpgradeDefinition } from '../src/types.js'
import {
  collectHeldConditionals,
  collectModifiers,
  createInitialState,
  getModeDefinition,
  validateModeDefinition,
} from '../src/modes/index.js'
import { computeClickIncome, computePassiveRates } from '../src/modifiers/pipeline.js'
import {
  conditionProgress,
  conditionalsSuspended,
  isConditionMet,
  isMilestoneCondition,
} from '../src/conditions.js'
import { collectGeneratorCostFactors } from '../src/generators.js'
import { applyEffect } from '../src/effects/index.js'
import { applyMilestoneClaim } from '../src/milestones.js'
import { simulate, type QueueStrategy } from '../src/simulation/index.js'

const mode = getModeDefinition('test')
const fresh = (): PlayerState => createInitialState(mode)
const rates = (state: PlayerState, m: ModeDefinition = mode): Record<string, number> =>
  computePassiveRates(collectModifiers(state, m), m.resources)

/** A state that owns `upgrades` (id → level) and nothing else of note. */
function owning(upgrades: Record<string, number>, generators: Record<string, number> = {}) {
  const state = fresh()
  Object.assign(state.upgrades, upgrades)
  Object.assign(state.generators, generators)
  return state
}

// ─── Reading a condition ─────────────────────────────────────────────

describe('conditionProgress', () => {
  it('reads a holding condition off the stockpile', () => {
    const state = fresh()
    state.resources.r0 = 70
    expect(
      conditionProgress(state, { type: 'holding', resource: 'r0', amount: 100 }, mode),
    ).toEqual({ current: 70, target: 100 })
  })

  it('reads peak CPS off the server-stamped meta value', () => {
    const state = fresh()
    expect(conditionProgress(state, { type: 'peakCps', amount: 5 }, mode).current).toBe(0)
    state.meta.peakCps = 6
    expect(isConditionMet(state, { type: 'peakCps', amount: 5 }, mode)).toBe(true)
  })

  it('reads production as the passive rate', () => {
    const state = fresh()
    const r0 = rates(state).r0
    expect(
      conditionProgress(state, { type: 'production', resource: 'r0', amount: 5 }, mode),
    ).toEqual({ current: r0, target: 5 })
  })

  it('reads the milestone kinds the same way milestones do', () => {
    const state = owning({}, { g0: 2, g1: 1 })
    expect(conditionProgress(state, { type: 'generators', count: 3 })).toEqual({
      current: 3,
      target: 3,
    })
  })

  it('tells milestone kinds from live ones', () => {
    const live: Condition[] = [
      { type: 'holding', resource: 'r0', amount: 1 },
      { type: 'production', resource: 'r0', amount: 1 },
      { type: 'peakCps', amount: 1 },
    ]
    for (const c of live) expect(isMilestoneCondition(c)).toBe(false)
    expect(isMilestoneCondition({ type: 'clicks', count: 1 })).toBe(true)
  })
})

// ─── The branch in force ─────────────────────────────────────────────

describe('a conditional effect', () => {
  it('holds its otherwise effects while the condition fails, its then effects once it holds', () => {
    const base = rates(fresh()).r0
    const below = owning({ 'cond-gens': 1 }, { g1: 2 })
    expect(rates(below).r0).toBeCloseTo(base * 0.5)
    const met = owning({ 'cond-gens': 1 }, { g1: 3 })
    expect(rates(met).r0).toBeCloseTo(base * 2)
  })

  it('switches back the moment the condition stops holding (no latch)', () => {
    const state = owning({ 'cond-gens': 1 }, { g1: 3 })
    const met = rates(state).r0
    state.generators.g1 = 2
    expect(rates(state).r0).toBeCloseTo(met / 4)
  })

  it('compounds a branch effect by the owning upgrade level', () => {
    const base = rates(fresh()).r0
    expect(rates(owning({ 'cond-gens': 2 }, { g1: 3 })).r0).toBeCloseTo(base * 4)
    expect(rates(owning({ 'cond-gens': 2 })).r0).toBeCloseTo(base * 0.25)
  })

  it('emits nothing while its condition fails and it has no otherwise effects', () => {
    const ref = mode.upgrades.find((u) => u.id === 'cond-cps')!.effects![0]
    expect(applyEffect(ref, fresh(), mode)).toBeNull()
  })

  it('reaches a typed walk: a branch generatorCost discounts only while it holds', () => {
    const state = owning({ 'cond-cost': 1 })
    state.resources.r0 = 99
    expect(collectGeneratorCostFactors(state, mode, 'own').get('g0')).toBeUndefined()
    state.resources.r0 = 100
    expect(collectGeneratorCostFactors(state, mode, 'own').get('g0')?.costFactor).toBe(0.5)
  })

  it('pays a peak-CPS bonus to clicks once the peak is reached', () => {
    const click = (s: PlayerState): number => computeClickIncome(collectModifiers(s, mode))
    const state = owning({ 'cond-cps': 1, 'sc-unlock': 1 })
    const before = click(state)
    state.meta.peakCps = 5
    expect(click(state)).toBe(before + 1)
  })
})

// ─── Production, measured without conditionals ───────────────────────

describe('a production condition', () => {
  /** g2 makes 5 r0/s each, so one puts r0 production past the 5/s mark. */
  const producing = (upgrades: Record<string, number>): PlayerState => owning(upgrades, { g2: 1 })

  it('holds once the rate reaches the amount', () => {
    expect(rates(owning({ 'cond-prod': 1 })).r1).toBeCloseTo(rates(fresh()).r1)
    expect(rates(producing({ 'cond-prod': 1 })).r1).toBeCloseTo(rates(fresh()).r1 * 2)
  })

  it('reads the rate before any conditional bonus, so a self-penalty stays put', () => {
    // `cond-self` halves base r0 once r0 reaches 5/s. Judged on its own
    // output it would fall back under 5/s and flip every read; measured with
    // conditionals suspended, it stays on.
    const state = producing({ 'cond-self': 1 })
    const plain = rates(producing({})).r0
    expect(plain).toBeGreaterThanOrEqual(5)
    const after = rates(state).r0
    expect(after).toBeLessThan(plain)
    expect(rates(state).r0).toBe(after)
    const [held] = collectHeldConditionals(state, mode)
    expect(held.progress.current).toBeCloseTo(plain)
    expect(held.side).toBe('then')
  })

  it("doesn't count one conditional's bonus toward another's condition", () => {
    // `cond-gens` doubles base r0 at 3 generators; `cond-prod` reads r0.
    // Without generators r0 sits under 5/s, and doubling it must not tip it.
    const state = owning({ 'cond-gens': 1, 'cond-prod': 1 }, { g1: 3 })
    const plain = rates(owning({}, { g1: 3 }))
    expect(plain.r0 * 2).toBeLessThan(5)
    expect(rates(state).r1).toBeCloseTo(plain.r1)
  })

  it('leaves conditionals switched on once the measure is done', () => {
    rates(producing({ 'cond-prod': 1 }))
    expect(conditionalsSuspended()).toBe(false)
  })
})

// ─── Held conditionals, for display ──────────────────────────────────

describe('collectHeldConditionals', () => {
  it('lists the conditionals of owned upgrades with their progress and side', () => {
    const held = collectHeldConditionals(owning({ 'cond-gens': 1 }, { g0: 1 }), mode)
    expect(held).toHaveLength(1)
    expect(held[0]).toMatchObject({
      source: { kind: 'upgrade', id: 'cond-gens' },
      progress: { current: 1, target: 3 },
      side: 'otherwise',
    })
  })

  it('leaves out an upgrade not owned', () => {
    expect(collectHeldConditionals(fresh(), mode)).toEqual([])
  })
})

// ─── On a perk or a milestone ────────────────────────────────────────

/** A conditional: own 3 generators → clicks ×2. */
const clicksAtThree: EffectRef = {
  type: 'conditional',
  condition: { type: 'generators', count: 3 },
  then: [{ type: 'baseModifier', stage: 'multiplicative', field: 'clickIncome', value: 2 }],
}

describe('a conditional on a perk or a milestone', () => {
  const withPerk = (effects: EffectRef[]): ModeDefinition => ({
    ...mode,
    perks: [...(mode.perks ?? []), { id: 'cond-perk', effects }],
    flavors: mode.flavors.map((f) => ({
      ...f,
      perks: [...(f.perks ?? []), { id: 'cond-perk', name: 'p', icon: '🎁', description: '' }],
    })),
  })
  const withMilestone = (effects: EffectRef[]): ModeDefinition => ({
    ...mode,
    milestones: [
      ...(mode.milestones ?? []),
      { id: 'cond-ms', condition: { type: 'clicks', count: 1 }, reward: { effects } },
    ],
    flavors: mode.flavors.map((f) => ({
      ...f,
      milestones: [
        ...(f.milestones ?? []),
        { id: 'cond-ms', name: 'm', icon: '🏆', description: '' },
      ],
    })),
  })

  it('works on a perk', () => {
    const m = withPerk([clicksAtThree])
    validateModeDefinition('test', m)
    const state = createInitialState(m)
    state.perks = ['cond-perk']
    state.upgrades['sc-unlock'] = 1
    const click = (): number => computeClickIncome(collectModifiers(state, m))
    const before = click()
    state.generators.g0 = 3
    expect(click()).toBeCloseTo(before * 2)
    expect(collectHeldConditionals(state, m)[0].source).toEqual({ kind: 'perk', id: 'cond-perk' })
  })

  it('works on a claimed milestone', () => {
    const m = withMilestone([clicksAtThree])
    validateModeDefinition('test', m)
    const state = createInitialState(m)
    state.upgrades['sc-unlock'] = 1
    state.generators.g0 = 3
    const before = computeClickIncome(collectModifiers(state, m))
    applyMilestoneClaim(state, 'cond-ms', m)
    expect(computeClickIncome(collectModifiers(state, m))).toBeCloseTo(before * 2)
  })

  it("rejects a branch effect the conditional's own host can't hold", () => {
    const relative: EffectRef = {
      ...clicksAtThree,
      then: [
        { type: 'relativeModifier', source: 'generators', field: 'clickIncome', stage: 'additive' },
      ],
    }
    expect(() => {
      validateModeDefinition('test', withPerk([relative]))
    }).toThrow(/can't sit on a perk/u)
  })
})

// ─── Determinism ─────────────────────────────────────────────────────

describe('a conditional in the simulator', () => {
  const run = (withConditional: boolean): number => {
    const strategy: QueueStrategy = {
      version: 1,
      name: 'cond',
      mode: 'test',
      actions: [
        { kind: 'buy', upgradeId: 'g1-g2' },
        { kind: 'buy_generator', generatorId: 'g0', count: 3 },
        ...(withConditional ? [{ kind: 'buy' as const, upgradeId: 'cond-gens' }] : []),
      ],
    }
    return simulate(strategy, { roundDurationSec: 120 }).finalScore
  }

  it('pays the branch in force, the same on every run', () => {
    expect(run(true)).toBe(run(true))
    expect(run(true)).toBeGreaterThan(run(false))
  })
})

// ─── Boot checks ─────────────────────────────────────────────────────

describe('validateModeDefinition — conditionals', () => {
  /** The test mode with one extra upgrade holding `effects`. */
  const withUpgrade = (effects: EffectRef[]): ModeDefinition => {
    const base = mode.upgrades.find((u) => u.id === 'cond-cps')!
    const upgrade: UpgradeDefinition = {
      ...base,
      id: 'cond-x',
      effects,
      position: { x: 2520, y: 240 },
    }
    return {
      ...mode,
      upgrades: [...mode.upgrades, upgrade],
      flavors: mode.flavors.map((f) => ({
        ...f,
        upgrades: [...f.upgrades, { id: 'cond-x', name: 'x', icon: '🔀', description: '' }],
      })),
    }
  }
  const conditional = (over: Record<string, unknown>): EffectRef => ({ ...clicksAtThree, ...over })

  it('accepts the test tree', () => {
    expect(() => {
      validateModeDefinition('test', mode)
    }).not.toThrow()
  })

  it.each([
    [{ type: 'holding', resource: 'nope', amount: 1 }, /unknown resource 'nope'/u],
    [{ type: 'production', resource: 'nope', amount: 1 }, /unknown resource 'nope'/u],
    [{ type: 'generators', generator: 'nope', count: 1 }, /unknown generator 'nope'/u],
    [{ type: 'upgradesBought', upgrade: 'nope', count: 1 }, /unknown upgrade 'nope'/u],
  ] as const)('rejects the condition %j', (condition, error) => {
    expect(() => {
      validateModeDefinition('test', withUpgrade([conditional({ condition })]))
    }).toThrow(error)
  })

  it('rejects a conditional with no then effects', () => {
    expect(() => {
      validateModeDefinition('test', withUpgrade([conditional({ then: [] })]))
    }).toThrow()
  })

  it("rejects a branch effect a conditional can't hold", () => {
    expect(() => {
      validateModeDefinition(
        'test',
        withUpgrade([conditional({ then: [{ type: 'panelUnlock', panel: 'generators' }] })]),
      )
    }).toThrow(/a conditional can't hold/u)
  })

  it('rejects a malformed branch effect', () => {
    expect(() => {
      validateModeDefinition(
        'test',
        withUpgrade([conditional({ then: [{ type: 'baseModifier', stage: 'additive' }] })]),
      )
    }).toThrow()
  })

  it('rejects a hurting otherwise effect without its drawback flag', () => {
    const hurt = { type: 'baseModifier', stage: 'multiplicative', field: 'b0', value: 0.5 }
    expect(() => {
      validateModeDefinition('test', withUpgrade([conditional({ otherwise: [hurt] })]))
    }).toThrow(/drawback/u)
    expect(() => {
      validateModeDefinition(
        'test',
        withUpgrade([conditional({ otherwise: [{ ...hurt, drawback: true }] })]),
      )
    }).not.toThrow()
  })

  it('checks a branch effect like one authored on the upgrade', () => {
    expect(() => {
      validateModeDefinition(
        'test',
        withUpgrade([
          conditional({
            then: [{ type: 'baseModifier', stage: 'additive', field: 'b9', value: 1 }],
          }),
        ]),
      )
    }).toThrow(/unknown production field 'b9'/u)
  })

  it('rejects a branch generatorCost scalingFactor', () => {
    expect(() => {
      validateModeDefinition(
        'test',
        withUpgrade([
          conditional({ then: [{ type: 'generatorCost', generator: 'g0', scalingFactor: 0.9 }] }),
        ]),
      )
    }).toThrow(/scalingFactor/u)
  })

  it('rejects a conditional on an attack', () => {
    const attacks = mode.attacks.map((a, i) =>
      i === 0 ? { ...a, effects: [...(a.effects ?? []), clicksAtThree] } : a,
    )
    expect(() => {
      validateModeDefinition('test', { ...mode, attacks })
    }).toThrow(/'conditional' effect/u)
  })

  it('rejects a live condition on a milestone', () => {
    const milestones = [
      ...(mode.milestones ?? []),
      {
        id: 'hold',
        condition: { type: 'holding', resource: 'r0', amount: 10 } as never,
        reward: { effects: [], grant: { resources: { r1: 1 } } },
      },
    ]
    const m: ModeDefinition = {
      ...mode,
      milestones,
      flavors: mode.flavors.map((f) => ({
        ...f,
        milestones: [
          ...(f.milestones ?? []),
          { id: 'hold', name: 'h', icon: '🏆', description: '' },
        ],
      })),
    }
    expect(() => {
      validateModeDefinition('test', m)
    }).toThrow(/'holding' condition, which a milestone can't/u)
  })
})
