import { describe, expect, it } from 'vitest'

import {
  attackReverts,
  resolveAttackStrike,
  resourceRevertChanges,
  revertLookbackSec,
  revertReachSec,
} from '../src/attacks.js'
import { getModeDefinition, validateModeDefinition } from '../src/modes/index.js'
import type { ModeDefinition } from '../src/modes/types.js'
import { recordResourceSample, resourcesAt } from '../src/resource-history.js'
import type { ResourceSample } from '../src/resource-history.js'
import type { AttackDefinition, PlayerState, UpgradeDefinition } from '../src/types.js'

// ─── Fixtures ────────────────────────────────────────────────────────

/** Rewinds the victim's stockpile 10 seconds. */
const REWIND: AttackDefinition = {
  id: 'rewind',
  kind: 'active',
  prepareCost: { r0: { baseCost: 10 } },
  prepareTimeSec: 2,
  effects: [{ type: 'revertResources', seconds: 10 }],
}

/** Doubles the rewind's magnitude — and so how far back it reaches — per level. */
const REWIND_POWER: UpgradeDefinition = {
  id: 'rewind-power',
  cost: { r0: { baseCost: 0 } },
  purchaseLimit: 3,
  effects: [{ type: 'attackStat', attack: 'rewind', stat: 'power', op: 'mult', value: 2 }],
}

const UNLOCK_REWIND: UpgradeDefinition = {
  id: 'unlock-rewind',
  cost: { r0: { baseCost: 0 } },
  purchaseLimit: 1,
  effects: [{ type: 'unlockAttack', attack: 'rewind' }],
}

function makeMode(attacks: AttackDefinition[] = [REWIND]): ModeDefinition {
  const upgrades = [UNLOCK_REWIND, REWIND_POWER]
  return {
    resources: ['r0', 'r1'],
    scoreResource: 'r0',
    upgrades,
    goals: [{ type: 'timed', label: '⏱ Timed', durationSec: 30 }],
    clicksEnabled: false,
    highlightEnabled: false,
    initialResources: { r0: 0, r1: 0 },
    initialMeta: {},
    generators: [],
    attacks,
    pacts: [],
    flavors: [
      {
        id: 'test',
        displayName: 'Test',
        themeClass: 'test',
        scoreLabel: 'Score',
        showClickStats: false,
        resources: [
          { key: 'r0', displayName: 'Wood', icon: '🪵' },
          { key: 'r1', displayName: 'Ale', icon: '🍺' },
        ],
        upgrades: upgrades.map((u) => ({ id: u.id, name: u.id, icon: '⚙️', description: '' })),
        generators: [],
        attacks: attacks.map((a) => ({ id: a.id, name: a.id, icon: '⏪', description: '' })),
        pacts: [],
      },
    ],
  }
}

function makeState(overrides?: Partial<PlayerState>): PlayerState {
  return {
    score: 0,
    resources: { r0: 0, r1: 0 },
    upgrades: { 'unlock-rewind': 1 },
    generators: {},
    pendingAttacks: [],
    meta: {},
    ...overrides,
  }
}

/** A history sampled once per second, from `samples[0]` at t=0. */
function historyOf(samples: Record<string, number>[], keepSec = Infinity): ResourceSample[] {
  const history: ResourceSample[] = []
  samples.forEach((resources, t) => {
    recordResourceSample(history, t, resources, keepSec)
  })
  return history
}

// ─── The history ─────────────────────────────────────────────────────

describe('resource history', () => {
  it('reads the newest sample at or before the time asked', () => {
    const history = historyOf([{ r0: 0 }, { r0: 10 }, { r0: 20 }, { r0: 30 }])
    expect(resourcesAt(history, 2)).toEqual({ r0: 20 })
    expect(resourcesAt(history, 2.9)).toEqual({ r0: 20 })
    expect(resourcesAt(history, 99)).toEqual({ r0: 30 })
  })

  it('reads the oldest sample for a time before every sample', () => {
    const history = historyOf([{ r0: 5 }, { r0: 10 }])
    expect(resourcesAt(history, -8)).toEqual({ r0: 5 })
  })

  it('reads nothing from an empty history', () => {
    expect(resourcesAt([], 3)).toBeUndefined()
  })

  it('tolerates a round clock a hair short of the sample it means', () => {
    const history: ResourceSample[] = []
    recordResourceSample(history, 0.1 + 0.2, { r0: 1 }, Infinity)
    recordResourceSample(history, 1, { r0: 2 }, Infinity)
    expect(resourcesAt(history, 0.3)).toEqual({ r0: 1 })
  })

  it('keeps only what a look-back of `keepSec` can still read', () => {
    const history = historyOf(
      Array.from({ length: 30 }, (_, t) => ({ r0: t })),
      10,
    )
    // At t=29, ten seconds back is t=19: that sample is kept, older ones dropped.
    expect(history.map((s) => s.t)).toEqual(Array.from({ length: 11 }, (_, i) => 19 + i))
    expect(resourcesAt(history, 19)).toEqual({ r0: 19 })
  })

  it('copies the stockpile, so later spending never rewrites the past', () => {
    const resources = { r0: 50 }
    const history: ResourceSample[] = []
    recordResourceSample(history, 0, resources, Infinity)
    resources.r0 = 0
    expect(resourcesAt(history, 0)).toEqual({ r0: 50 })
  })
})

// ─── Sizing a rewind ─────────────────────────────────────────────────

describe('resourceRevertChanges', () => {
  const out = { kind: 'resourceRevert', seconds: 10 } as const

  it('takes back what was gained since the look-back', () => {
    const history = historyOf([{ r0: 0 }, { r0: 100, r1: 5 }])
    // At t=11, ten seconds back is t=1.
    expect(resourceRevertChanges(out, { r0: 400, r1: 25 }, history, 11, 1)).toEqual({
      lost: { r0: 300, r1: 20 },
      gained: {},
    })
  })

  it('refunds what was spent since — back to exactly what was held then', () => {
    const history = historyOf([{ r0: 0 }, { r0: 500, r1: 10 }])
    // r0 fell to 200 since (spent), r1 rose to 30: both go back to t=1.
    expect(resourceRevertChanges(out, { r0: 200, r1: 30 }, history, 11, 1)).toEqual({
      lost: { r1: 20 },
      gained: { r0: 300 },
    })
  })

  it('reads the starting amounts while the round is younger than the look-back', () => {
    const history = historyOf([{ r0: 50, r1: 20 }, { r0: 80 }, { r0: 120 }])
    expect(resourceRevertChanges(out, { r0: 300, r1: 20 }, history, 2, 1)).toEqual({
      lost: { r0: 250 },
      gained: {},
    })
  })

  it('takes all of a resource the victim did not hold back then', () => {
    const history = historyOf([{ r0: 10 }])
    expect(resourceRevertChanges(out, { r0: 10, r1: 7 }, history, 12, 1)).toEqual({
      lost: { r1: 7 },
      gained: {},
    })
  })

  it('takes nothing with no history to read', () => {
    expect(resourceRevertChanges(out, { r0: 400 }, [], 11, 1)).toEqual({ lost: {}, gained: {} })
  })

  it('reaches further back with power', () => {
    expect(revertLookbackSec(out, 1.5)).toBe(15)
    expect(revertLookbackSec(out, 0)).toBe(0)
    const history = historyOf(Array.from({ length: 21 }, (_, t) => ({ r0: t * 10 })))
    // At t=20: ten seconds back held 100, twenty seconds back held 0.
    expect(resourceRevertChanges(out, { r0: 200 }, history, 20, 1).lost).toEqual({ r0: 100 })
    expect(resourceRevertChanges(out, { r0: 200 }, history, 20, 2).lost).toEqual({ r0: 200 })
  })
})

// ─── The strike ──────────────────────────────────────────────────────

describe('resolveAttackStrike — revertResources', () => {
  const mode = makeMode()

  it('rewinds the victim and reports what they lost, crediting no one', () => {
    const attacker = makeState({ resources: { r0: 7, r1: 0 }, meta: { gameSec: 12 } })
    const victim = makeState({ score: 900, resources: { r0: 400, r1: 25 }, meta: { gameSec: 12 } })
    const history = historyOf([{ r0: 0 }, { r0: 50 }, { r0: 100, r1: 5 }])
    const results = resolveAttackStrike(attacker, victim, REWIND, mode, history)
    expect(results).toEqual([
      { kind: 'revert', lookbackSec: 10, lost: { r0: 300, r1: 20 }, gained: {} },
    ])
    expect(victim.resources).toEqual({ r0: 100, r1: 5 })
    // Score is everything ever earned: a rewind takes stockpile, never score.
    expect(victim.score).toBe(900)
    expect(attacker.resources).toEqual({ r0: 7, r1: 0 })
  })

  it('hands a victim who spent everything back what they held then', () => {
    const attacker = makeState({ meta: { gameSec: 12 } })
    const victim = makeState({ score: 900, resources: { r0: 0, r1: 0 }, meta: { gameSec: 12 } })
    const history = historyOf([{ r0: 0 }, { r0: 50 }, { r0: 500, r1: 50 }])
    expect(resolveAttackStrike(attacker, victim, REWIND, mode, history)).toEqual([
      { kind: 'revert', lookbackSec: 10, lost: {}, gained: { r0: 500, r1: 50 } },
    ])
    expect(victim.resources).toEqual({ r0: 500, r1: 50 })
    // Getting stockpile back earns nothing: score is untouched.
    expect(victim.score).toBe(900)
  })

  it('reports nothing when the victim holds just what they held then', () => {
    const attacker = makeState({ meta: { gameSec: 12 } })
    const victim = makeState({ resources: { r0: 50, r1: 0 }, meta: { gameSec: 12 } })
    const history = historyOf([{ r0: 0 }, { r0: 0 }, { r0: 50, r1: 0 }])
    expect(resolveAttackStrike(attacker, victim, REWIND, mode, history)).toEqual([])
    expect(victim.resources).toEqual({ r0: 50, r1: 0 })
  })

  it('takes nothing when the caller keeps no history', () => {
    const victim = makeState({ resources: { r0: 400, r1: 0 } })
    expect(resolveAttackStrike(makeState(), victim, REWIND, mode)).toEqual([])
    expect(victim.resources.r0).toBe(400)
  })

  it("scales the look-back by the attacker's power", () => {
    const attacker = makeState({
      upgrades: { 'unlock-rewind': 1, 'rewind-power': 1 },
      meta: { gameSec: 20 },
    })
    const victim = makeState({ resources: { r0: 200, r1: 0 }, meta: { gameSec: 20 } })
    const history = historyOf(Array.from({ length: 21 }, (_, t) => ({ r0: t * 10, r1: 0 })))
    const results = resolveAttackStrike(attacker, victim, REWIND, mode, history)
    expect(results).toEqual([{ kind: 'revert', lookbackSec: 20, lost: { r0: 200 }, gained: {} }])
  })

  it('starts the cooldown even when nothing was taken', () => {
    const resting: AttackDefinition = { ...REWIND, cooldownSec: 15 }
    const attacker = makeState({ meta: { gameSec: 4 } })
    resolveAttackStrike(attacker, makeState(), resting, makeMode([resting]), [])
    expect(attacker.cooldowns).toEqual([{ kind: 'attack', id: 'rewind', untilSec: 19 }])
  })
})

// ─── How much history to keep ────────────────────────────────────────

describe('revertReachSec', () => {
  it("is the furthest any of the mode's rewinds reaches, at the attacker's power", () => {
    const longer: AttackDefinition = {
      ...REWIND,
      id: 'deep-rewind',
      effects: [{ type: 'revertResources', seconds: 25 }],
    }
    expect(revertReachSec(makeState(), makeMode([REWIND, longer]))).toBe(25)
    const buffed = makeState({ upgrades: { 'rewind-power': 2 } })
    expect(revertReachSec(buffed, makeMode())).toBe(40)
  })

  it('counts a rewind the attacker has not unlocked yet', () => {
    expect(revertReachSec(makeState({ upgrades: {} }), makeMode())).toBe(10)
  })

  it('is zero in a mode with no rewind', () => {
    expect(revertReachSec(makeState(), makeMode([]))).toBe(0)
  })

  it('reads the authored rewind off an attack', () => {
    expect(attackReverts(REWIND, makeState(), makeMode())).toEqual([
      { kind: 'resourceRevert', seconds: 10 },
    ])
  })
})

// ─── Authoring ───────────────────────────────────────────────────────

describe('revertResources authoring', () => {
  it('loads on an active attack', () => {
    expect(() => {
      validateModeDefinition('test', makeMode())
    }).not.toThrow()
  })

  it('is refused on a passive attack', () => {
    const passive: AttackDefinition = {
      id: 'rewind',
      kind: 'passive',
      effects: [{ type: 'revertResources', seconds: 10 }],
    }
    expect(() => {
      validateModeDefinition('test', makeMode([passive]))
    }).toThrow(/revertResources/)
  })

  it('refuses a look-back that is not positive', () => {
    const zero: AttackDefinition = {
      ...REWIND,
      effects: [{ type: 'revertResources', seconds: 0 }],
    }
    expect(() => {
      validateModeDefinition('test', makeMode([zero]))
    }).toThrow()
  })

  it('ships in the idler tree as a 10-second rewind', () => {
    const idler = getModeDefinition('idler')
    const rewind = idler.attacks.find((a) => a.id === 'rewind')
    expect(rewind?.kind).toBe('active')
    expect(rewind?.effects).toEqual([{ type: 'revertResources', seconds: 10 }])
    expect(
      idler.upgrades.some((u) =>
        u.effects?.some((e) => e.type === 'unlockAttack' && e.attack === 'rewind'),
      ),
    ).toBe(true)
  })
})
