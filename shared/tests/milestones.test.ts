// Milestones: the round's earned totals, reading a condition, claiming, the
// reward held through the held-effect walk, the boot checks, and the
// simulator's claims. Mechanics run on the `test` tree's milestones:
// `earn-r0` (earn 100 r0 → clicks ×2), `own-g0` (own 2 g0 → g0 ×2),
// `own-generators` (own 3 generators → all generators ×1.5),
// `own-upgrades` (own 2 upgrade levels → b0 ×2), `click-grant` (3 clicks →
// grants 40 r0, a g0 and a level of `be-mr-bank`), the counted `attack-once`,
// `buy-g0` and `buy-upgrade`, the race `race-clicks` (5 clicks) and the timed
// `timed-r0` (earn 50 r0 before 30s → grants 10 r1).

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
  settleRaces,
} from '../src/milestones.js'
import { applyGeneratorPurchase } from '../src/generators.js'
import { applyAttackActivation } from '../src/attacks.js'
import { applyPurchase } from '../src/modes/index.js'
import { countClicks } from '../src/counts.js'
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
    applyMilestoneClaim(state, 'earn-r0', mode)
    expect(state.milestones).toEqual(['earn-r0'])
    expect(milestoneBlockReason(state, 'earn-r0', mode)).toBe('claimed')
  })

  it('holds a claimed reward, and not an unclaimed one', () => {
    const state = fresh()
    const base = click(state)
    creditResource(state, 'r0', 100, mode.scoreResource)
    expect(click(state)).toBe(base)
    applyMilestoneClaim(state, 'earn-r0', mode)
    expect(click(state)).toBe(base * 2)
  })

  it('reaches production through the held-effect walk', () => {
    const state = fresh()
    const base = rates(state).r0
    applyMilestoneClaim(state, 'own-upgrades', mode)
    expect(rates(state).r0).toBe(base * 2)
  })

  it('selling back under the target makes an unclaimed card unclaimable, a claimed one stays held', () => {
    const state = fresh()
    state.generators.g0 = 2
    expect(isMilestoneClaimable(state, milestone('own-g0'))).toBe(true)
    state.generators.g0 = 1
    expect(isMilestoneClaimable(state, milestone('own-g0'))).toBe(false)

    state.generators.g0 = 3
    applyMilestoneClaim(state, 'own-g0', mode)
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
    applyMilestoneClaim(state, 'own-g0', mode)
    expect(claimableMilestones(state, mode).map((m) => m.id)).toEqual(['own-generators'])
  })
})

// ─── Counted conditions ──────────────────────────────────────────────

describe('counted conditions', () => {
  it('counts clicks', () => {
    const state = fresh()
    countClicks(state, 2)
    expect(milestoneProgress(state, milestone('click-grant'))).toEqual({ current: 2, target: 3 })
    countClicks(state)
    expect(isMilestoneClaimable(state, milestone('click-grant'))).toBe(true)
  })

  it('counts attacks launched', () => {
    const state = fresh()
    state.resources.r0 = 10_000
    applyAttackActivation(state, 'a0', mode)
    expect(milestoneProgress(state, milestone('attack-once')).current).toBe(1)
  })

  it('counts generators bought, which selling does not undo', () => {
    const state = fresh()
    state.resources.r1 = 1_000
    applyGeneratorPurchase(state, 'g0', mode)
    applyGeneratorPurchase(state, 'g0', mode)
    state.generators.g0 = 0
    expect(milestoneProgress(state, milestone('buy-g0'))).toEqual({ current: 2, target: 2 })
    // Owning without buying doesn't count.
    const granted = fresh()
    granted.generators.g0 = 5
    expect(milestoneProgress(granted, milestone('buy-g0')).current).toBe(0)
  })

  it('counts upgrade levels bought, summed over every upgrade', () => {
    const state = fresh()
    state.resources.r0 = 1e9
    state.resources.r1 = 1e9
    const upgrade = mode.upgrades.find((u) => u.id === 'be-af-mr')!
    applyPurchase(state, upgrade.id, mode, 0)
    expect(milestoneProgress(state, milestone('buy-upgrade'))).toEqual({ current: 1, target: 1 })
  })
})

// ─── Grants ──────────────────────────────────────────────────────────

describe('a milestone grant', () => {
  it('credits resources as earned score, and gives generators and upgrade levels', () => {
    const state = fresh()
    countClicks(state, 3)
    const r0 = state.resources.r0
    applyMilestoneClaim(state, 'click-grant', mode)
    expect(state.resources.r0).toBe(r0 + 40)
    expect(state.score).toBe(40)
    expect(state.earned?.r0).toBe(40)
    expect(state.generators.g0).toBe(1)
    expect(state.upgrades['be-mr-bank']).toBe(1)
  })

  it('stops an upgrade grant at its limit', () => {
    const state = fresh()
    state.upgrades['be-mr-bank'] = 1
    applyMilestoneClaim(state, 'click-grant', mode)
    expect(state.upgrades['be-mr-bank']).toBe(1)
  })
})

// ─── Races ───────────────────────────────────────────────────────────

describe('race milestones', () => {
  const race = milestone('race-clicks')

  it('cannot be claimed until settled, even when met', () => {
    const state = fresh()
    expect(milestoneBlockReason(state, 'race-clicks', mode)).toBe('unmet')
    countClicks(state, 5)
    expect(milestoneBlockReason(state, 'race-clicks', mode)).toBe('not-reserved')
    expect(claimableMilestones(state, mode)).not.toContain(race)
  })

  it('goes to the first player to meet it; the other loses it', () => {
    const [a, b] = [fresh(), fresh()]
    expect(settleRaces([a, b], mode)).toBe(false)
    countClicks(a, 5)
    expect(settleRaces([a, b], mode)).toBe(true)
    expect(a.races).toEqual({ won: ['race-clicks'], lost: [] })
    expect(b.races).toEqual({ won: [], lost: ['race-clicks'] })
    expect(isValidMilestoneClaim(a, 'race-clicks', mode)).toBe(true)
    countClicks(b, 5)
    expect(settleRaces([a, b], mode)).toBe(false)
    expect(milestoneBlockReason(b, 'race-clicks', mode)).toBe('lost')
  })

  it('goes to both players on a tie', () => {
    const [a, b] = [fresh(), fresh()]
    countClicks(a, 5)
    countClicks(b, 6)
    settleRaces([a, b], mode)
    expect(a.races?.won).toEqual(['race-clicks'])
    expect(b.races?.won).toEqual(['race-clicks'])
  })

  it('stays claimable once won, even if the condition stops holding', () => {
    const state = fresh()
    countClicks(state, 5)
    settleRaces([state], mode)
    state.counts = {}
    expect(isValidMilestoneClaim(state, 'race-clicks', mode)).toBe(true)
  })
})

// ─── Timed ───────────────────────────────────────────────────────────

describe('timed milestones', () => {
  it('is claimable only before its deadline', () => {
    const state = fresh()
    creditResource(state, 'r0', 50, mode.scoreResource)
    state.meta.gameSec = 29.5
    expect(isValidMilestoneClaim(state, 'timed-r0', mode)).toBe(true)
    state.meta.gameSec = 30
    expect(milestoneBlockReason(state, 'timed-r0', mode)).toBe('expired')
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

  it('accepts a reward of grants alone', () => {
    const condition = milestone('earn-r0').condition
    const grant = { resources: { r1: 5 } }
    expect(() => {
      validateModeDefinition(
        'test',
        withMilestones([{ id: 'm', condition, reward: { effects: [], grant } }]),
      )
    }).not.toThrow()
  })

  it.each([
    [{ resources: { nope: 1 } }, /grants unknown resource 'nope'/u],
    [{ generators: { nope: 1 } }, /grants unknown generator 'nope'/u],
    [{ upgrades: { goal: 1 } }, /a goal or coming-soon upgrade/u],
    [{ generators: { g0: 1.5 } }, /positive whole number/u],
  ] as const)('rejects the grant %j', (grant, error) => {
    const condition = milestone('earn-r0').condition
    expect(() => {
      validateModeDefinition(
        'test',
        withMilestones([{ id: 'm', condition, reward: { effects: [], grant } }]),
      )
    }).toThrow(error)
  })

  it.each([
    [{ type: 'timed' }, /timed but has no untilSec/u],
    [{ type: 'race', untilSec: 10 }, /isn't timed/u],
    [{ untilSec: 10 }, /isn't timed/u],
    [{ type: 'timed', untilSec: -1 }, /must be positive/u],
  ] as const)('rejects the deadline %j', (over, error) => {
    const condition = milestone('earn-r0').condition
    expect(() => {
      validateModeDefinition('test', withMilestones([{ id: 'm', condition, reward, ...over }]))
    }).toThrow(error)
  })

  it.each([
    [{ type: 'generatorsBought', generator: 'nope', count: 1 }, /unknown generator 'nope'/u],
    [{ type: 'upgradesBought', upgrade: 'nope', count: 1 }, /unknown upgrade 'nope'/u],
    [{ type: 'clicks', count: 0.5 }, /whole number/u],
  ] as const)('rejects the counted condition %j', (condition, error) => {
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

  it('wins every race it meets when there is no opponent', () => {
    const result = simulate(
      strategy({
        actions: [
          { kind: 'set_click_rate', cps: 5 },
          { kind: 'claim_milestone', milestoneId: 'race-clicks' },
        ],
      }),
      { roundDurationSec: 300 },
    )
    expect(result.events.some((e) => e.kind === 'claim_milestone')).toBe(true)
  })

  it('takes the race results of a replay from the log', () => {
    const result = simulate(
      strategy({
        actions: [
          { kind: 'set_click_rate', cps: 5 },
          { kind: 'claim_milestone', milestoneId: 'race-clicks' },
        ],
        incoming: { strikes: [], inbound: [{ t: 0, races: { won: [], lost: ['race-clicks'] } }] },
      }),
      { roundDurationSec: 300 },
    )
    expect(result.events.some((e) => e.kind === 'claim_milestone')).toBe(false)
  })

  it('round-trips autoClaimMilestones and a claim through save files', () => {
    const s = strategy({
      autoClaimMilestones: true,
      actions: [{ kind: 'claim_milestone', milestoneId: 'earn-r0' }],
    })
    expect(parseStrategy(JSON.parse(serializeStrategy(s)))).toEqual(s)
  })
})
