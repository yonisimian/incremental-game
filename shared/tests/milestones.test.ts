// Milestones: the round's earned totals, reading a condition, claiming, the
// reward held through the held-effect walk, the boot checks, and the
// simulator's claims. Mechanics run on the `test` tree's milestones:
// `earn-r0` (earn 100 r0 → clicks ×2), `own-g0` (own 2 g0 → g0 ×2),
// `own-generators` (own 3 generators → all generators ×1.5) and
// `own-upgrades` (own 2 upgrade levels → b0 ×2).

import { describe, expect, it } from 'vitest'
import type { ModeDefinition } from '../src/modes/types.js'
import type { MilestoneDefinition, PlayerState } from '../src/types.js'
import {
  collectModifiers,
  createInitialState,
  getModeDefinition,
  validateModeDefinition,
} from '../src/modes/index.js'
import {
  computeClickIncome,
  computePassiveRates,
  creditResource,
} from '../src/modifiers/pipeline.js'
import {
  applyMilestoneClaim,
  claimableMilestones,
  isMilestoneClaimable,
  isValidMilestoneClaim,
  milestoneBlockReason,
  milestoneProgress,
} from '../src/milestones.js'
import { parseStrategy, serializeStrategy, simulate } from '../src/simulation/index.js'
import type { QueueStrategy } from '../src/simulation/index.js'

const mode = getModeDefinition('test')
const milestone = (id: string): MilestoneDefinition => mode.milestones!.find((m) => m.id === id)!

const fresh = (): PlayerState => createInitialState(mode)
const click = (state: PlayerState): number => computeClickIncome(collectModifiers(state, mode))
const rates = (state: PlayerState): Record<string, number> =>
  computePassiveRates(collectModifiers(state, mode), mode.resources)

// ─── Earned totals ───────────────────────────────────────────────────

describe('earned', () => {
  it('starts absent: starting resources are not earned', () => {
    expect(fresh()).not.toHaveProperty('earned')
  })

  it('adds every credit, and spending never lowers it', () => {
    const state = fresh()
    creditResource(state, 'r0', 30, mode.scoreResource)
    creditResource(state, 'r1', 5, mode.scoreResource)
    state.resources.r0 = 0
    creditResource(state, 'r0', 10, mode.scoreResource)
    expect(state.earned).toEqual({ r0: 40, r1: 5 })
  })

  it('counts a credit outside the score, such as a steal', () => {
    const state = fresh()
    creditResource(state, 'r0', 7, '')
    expect(state.earned?.r0).toBe(7)
    expect(state.score).toBe(0)
  })
})

// ─── Reading a condition ─────────────────────────────────────────────

describe('milestoneProgress', () => {
  it('reads an earned total against its amount', () => {
    const state = fresh()
    creditResource(state, 'r0', 60, mode.scoreResource)
    expect(milestoneProgress(state, milestone('earn-r0'))).toEqual({ current: 60, target: 100 })
  })

  it('counts one generator, or every generator', () => {
    const state = fresh()
    state.generators.g0 = 1
    state.generators.g1 = 4
    expect(milestoneProgress(state, milestone('own-g0'))).toEqual({ current: 1, target: 2 })
    expect(milestoneProgress(state, milestone('own-generators'))).toEqual({
      current: 5,
      target: 3,
    })
  })

  it('counts the levels of every upgrade', () => {
    const state = fresh()
    const [a, b] = mode.upgrades.filter((u) => !u.startOwned)
    const before = milestoneProgress(state, milestone('own-upgrades')).current
    state.upgrades[a.id] = 1
    state.upgrades[b.id] = 1
    expect(milestoneProgress(state, milestone('own-upgrades')).current).toBe(before + 2)
  })
})

// ─── Claiming ────────────────────────────────────────────────────────

describe('claiming a milestone', () => {
  it('refuses an unknown milestone, and one not met yet', () => {
    const state = fresh()
    expect(milestoneBlockReason(state, 'nope', mode)).toBe('unknown')
    expect(milestoneBlockReason(state, 'earn-r0', mode)).toBe('unmet')
    expect(isValidMilestoneClaim(state, 'earn-r0', mode)).toBe(false)
  })

  it('accepts one that is met, once', () => {
    const state = fresh()
    creditResource(state, 'r0', 100, mode.scoreResource)
    expect(isValidMilestoneClaim(state, 'earn-r0', mode)).toBe(true)
    applyMilestoneClaim(state, 'earn-r0')
    expect(state.milestones).toEqual(['earn-r0'])
    expect(milestoneBlockReason(state, 'earn-r0', mode)).toBe('claimed')
  })

  it('holds a claimed reward, and not an unclaimed one', () => {
    const state = fresh()
    const base = click(state)
    creditResource(state, 'r0', 100, mode.scoreResource)
    expect(click(state)).toBe(base)
    applyMilestoneClaim(state, 'earn-r0')
    expect(click(state)).toBe(base * 2)
  })

  it('reaches production through the held-effect walk', () => {
    const state = fresh()
    const base = rates(state).r0
    applyMilestoneClaim(state, 'own-upgrades')
    expect(rates(state).r0).toBe(base * 2)
  })

  it('selling back under the target makes an unclaimed card unclaimable, a claimed one stays held', () => {
    const state = fresh()
    state.generators.g0 = 2
    expect(isMilestoneClaimable(state, milestone('own-g0'))).toBe(true)
    state.generators.g0 = 1
    expect(isMilestoneClaimable(state, milestone('own-g0'))).toBe(false)

    state.generators.g0 = 3
    applyMilestoneClaim(state, 'own-g0')
    state.generators.g0 = 1
    // The one copy left still produces at the doubled rate.
    const unclaimed = fresh()
    unclaimed.generators.g0 = 1
    expect(rates(state).r0).toBeCloseTo(rates(unclaimed).r0 + mode.generators[0].production.rate, 9)
  })

  it('lists what is claimable now, in authored order', () => {
    const state = fresh()
    state.generators.g0 = 2
    state.generators.g1 = 1
    expect(claimableMilestones(state, mode).map((m) => m.id)).toEqual(['own-g0', 'own-generators'])
    applyMilestoneClaim(state, 'own-g0')
    expect(claimableMilestones(state, mode).map((m) => m.id)).toEqual(['own-generators'])
  })
})

// ─── Boot checks ─────────────────────────────────────────────────────

describe('validateModeDefinition — milestones', () => {
  /** The test mode with its milestones swapped for `milestones`, flavor kept in step. */
  const withMilestones = (milestones: MilestoneDefinition[]): ModeDefinition => ({
    ...mode,
    milestones,
    flavors: mode.flavors.map((f) => ({
      ...f,
      milestones: milestones.map((m) => ({ id: m.id, name: m.id, icon: '🏆', description: '' })),
    })),
  })
  const reward = milestone('earn-r0').reward

  it('accepts the test tree', () => {
    expect(() => {
      validateModeDefinition('test', mode)
    }).not.toThrow()
  })

  it('rejects a duplicate id', () => {
    const m = milestone('earn-r0')
    expect(() => {
      validateModeDefinition('test', withMilestones([m, m]))
    }).toThrow(/duplicate milestone id 'earn-r0'/u)
  })

  it.each([
    [{ type: 'earned', resource: 'nope', amount: 1 }, /unknown resource 'nope'/u],
    [{ type: 'generators', generator: 'nope', count: 1 }, /unknown generator 'nope'/u],
    [{ type: 'upgrades', upgrade: 'nope', count: 1 }, /unknown upgrade 'nope'/u],
    [{ type: 'generators', count: 0 }, /must be positive/u],
    [{ type: 'upgrades', count: 1.5 }, /whole number/u],
  ] as const)('rejects the condition %j', (condition, error) => {
    expect(() => {
      validateModeDefinition('test', withMilestones([{ id: 'm', condition, reward }]))
    }).toThrow(error)
  })

  it('rejects a reward with no effect', () => {
    const condition = milestone('earn-r0').condition
    expect(() => {
      validateModeDefinition(
        'test',
        withMilestones([{ id: 'm', condition, reward: { effects: [] } }]),
      )
    }).toThrow(/rewards nothing/u)
  })

  it('rejects an effect a milestone may not carry', () => {
    const condition = milestone('earn-r0').condition
    const unlock = { type: 'panelUnlock', panel: 'attack' }
    expect(() => {
      validateModeDefinition(
        'test',
        withMilestones([{ id: 'm', condition, reward: { effects: [unlock] } }]),
      )
    }).toThrow(/carries a 'panelUnlock' effect/u)
  })

  it('rejects a milestone with no flavor, and a flavor with no milestone', () => {
    const noFlavor = { ...withMilestones(mode.milestones!.slice()) }
    const flavors = noFlavor.flavors.map((f) => ({ ...f, milestones: f.milestones!.slice(1) }))
    expect(() => {
      validateModeDefinition('test', { ...noFlavor, flavors })
    }).toThrow(/missing flavor for milestone 'earn-r0'/u)
    expect(() => {
      validateModeDefinition('test', { ...noFlavor, milestones: mode.milestones!.slice(1) })
    }).toThrow(/unknown milestone 'earn-r0'/u)
  })
})

// ─── Simulator ───────────────────────────────────────────────────────

describe('milestones in the simulator', () => {
  const strategy = (over: Partial<QueueStrategy>): QueueStrategy => ({
    version: 1,
    name: 'milestones',
    mode: 'test',
    actions: [],
    ...over,
  })

  it('waits on a queued claim until its condition is met, then claims it', () => {
    const result = simulate(
      strategy({ actions: [{ kind: 'claim_milestone', milestoneId: 'earn-r0' }] }),
      { roundDurationSec: 300 },
    )
    const claim = result.events.find((e) => e.kind === 'claim_milestone')
    expect(claim).toBeDefined()
    expect(claim!.timeSec).toBeGreaterThan(0)
    expect(result.notReached).toEqual([])
  })

  it('claims everything reached with autoClaimMilestones, and nothing without it', () => {
    // Clicking, so the click reward of `earn-r0` shows in the score.
    const actions: QueueStrategy['actions'] = [{ kind: 'set_click_rate', cps: 5 }]
    const run = (autoClaimMilestones?: boolean) =>
      simulate(strategy({ actions, ...(autoClaimMilestones ? { autoClaimMilestones } : {}) }), {
        roundDurationSec: 300,
      }).finalScore
    expect(run(true)).toBeGreaterThan(run())
  })

  it('round-trips autoClaimMilestones and a claim through save files', () => {
    const s = strategy({
      autoClaimMilestones: true,
      actions: [{ kind: 'claim_milestone', milestoneId: 'earn-r0' }],
    })
    expect(parseStrategy(JSON.parse(serializeStrategy(s)))).toEqual(s)
  })
})
