// Attack alert: an early warning of enemy active strikes, granted by
// the `attackAlert` effect and read by the server for the *victim*.

import { describe, expect, it } from 'vitest'
import type { ModeDefinition } from '../src/modes/types.js'
import type { AttackDefinition, EffectRef, PlayerState, UpgradeDefinition } from '../src/types.js'
import {
  NEUTRAL_ATTACK_PARAMS,
  NO_ATTACK_ALERT,
  alertLeadSec,
  applyAttackActivation,
  collectAttackAlert,
  getAttackStealthPoints,
  incomingAttacksWithin,
} from '../src/attacks.js'
import { MIN_STEALTH_POINTS } from '../src/game-config.js'
import {
  createInitialState,
  DEFAULT_MODE,
  getModeDefinition,
  validateModeDefinition,
} from '../src/modes/index.js'
import { applyEffect, prepareEffect } from '../src/effects/index.js'
import { isPrerequisiteSatisfied } from '../src/prerequisites.js'

// ─── Fixtures ────────────────────────────────────────────────────────

const STEAL: AttackDefinition = {
  id: 'a0',
  kind: 'active',
  prepareCost: { r0: { baseCost: 10 } },
  prepareTimeSec: 6,
  stealthPoints: 3,
  effects: [{ type: 'stealResource', resource: 'r0', fraction: 0.1 }],
}

function upgrade(id: string, effects: EffectRef[], extra: Partial<UpgradeDefinition> = {}) {
  return { id, cost: [{ r0: { baseCost: 10 } }], purchaseLimit: 1, effects, ...extra }
}

/** The idler's shape: 10 perception, +2 per level up to five, and a reveal. */
const ALERT = upgrade('alert', [{ type: 'attackAlert', perception: 10 }])
const LONGER = upgrade('longer', [{ type: 'attackAlert', perception: 2 }], { purchaseLimit: 5 })
const REVEAL = upgrade('reveal', [{ type: 'attackAlert', revealAttack: true }])
/** Both in one node. */
const ALERT_AND_REVEAL = upgrade('alert-and-reveal', [
  { type: 'attackAlert', perception: 2, revealAttack: true },
])
const PLAIN = upgrade('plain', [{ type: 'baseModifier', stage: 'additive', field: 'r0', value: 1 }])

const UPGRADES = [ALERT, LONGER, REVEAL, ALERT_AND_REVEAL, PLAIN]

function makeMode(effects: EffectRef[] = [], upgrades = UPGRADES): ModeDefinition {
  return {
    resources: ['r0'],
    scoreResource: 'r0',
    upgrades,
    goals: [{ type: 'timed', label: '⏱ Timed', durationSec: 30 }],
    clicksEnabled: false,
    highlightEnabled: false,
    initialResources: { r0: 0 },
    initialMeta: {},
    generators: [],
    attacks: [STEAL],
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
        upgrades: upgrades.map((u) => ({ id: u.id, name: u.id, icon: '🛡️', description: '' })),
        generators: [],
        attacks: [{ id: 'a0', name: 'Steal', icon: '🪓', description: '' }],
        pacts: [],
      },
    ],
  }
}

function makeState(mode: ModeDefinition, owned: Record<string, number> = {}): PlayerState {
  const state = createInitialState(mode)
  Object.assign(state.upgrades, owned)
  return state
}

// ─── The effect ──────────────────────────────────────────────────────

describe('attackAlert effect', () => {
  it('echoes its grant, defaulting the absent half', () => {
    const mode = makeMode()
    const state = makeState(mode)
    expect(applyEffect({ type: 'attackAlert', perception: 10 }, state, mode)).toEqual({
      kind: 'attackAlert',
      perception: 10,
      revealAttack: false,
    })
    expect(applyEffect({ type: 'attackAlert', revealAttack: true }, state, mode)).toEqual({
      kind: 'attackAlert',
      perception: 0,
      revealAttack: true,
    })
  })

  it('rejects a grant of nothing, non-positive perception, and unknown keys', () => {
    expect(() => prepareEffect({ type: 'attackAlert' })).toThrow()
    expect(() => prepareEffect({ type: 'attackAlert', revealAttack: false })).toThrow()
    expect(() => prepareEffect({ type: 'attackAlert', perception: 0 })).toThrow()
    expect(() => prepareEffect({ type: 'attackAlert', perception: -1 })).toThrow()
    expect(() => prepareEffect({ type: 'attackAlert', perception: 5, lead: 5 })).toThrow()
    // The old names are gone, not aliased.
    expect(() => prepareEffect({ type: 'attackAlert', leadSec: 5 })).toThrow()
    expect(() => prepareEffect({ type: 'attackAlert', alertPoints: 5 })).toThrow()
  })
})

// ─── collectAttackAlert ──────────────────────────────────────────────

describe('collectAttackAlert', () => {
  it('is the no-alert sentinel with nothing owned', () => {
    const mode = makeMode()
    expect(collectAttackAlert(makeState(mode), mode)).toBe(NO_ATTACK_ALERT)
    expect(collectAttackAlert(makeState(mode, { plain: 1 }), mode)).toBe(NO_ATTACK_ALERT)
  })

  it('sums perception × owned across upgrades', () => {
    const mode = makeMode()
    expect(collectAttackAlert(makeState(mode, { alert: 1 }), mode)).toEqual({
      perception: 10,
      revealAttack: false,
    })
    expect(collectAttackAlert(makeState(mode, { alert: 1, longer: 3 }), mode)).toEqual({
      perception: 16,
      revealAttack: false,
    })
  })

  it('folds a mode-level grant in once', () => {
    const mode = makeMode([{ type: 'attackAlert', perception: 2 }])
    expect(collectAttackAlert(makeState(mode), mode).perception).toBe(2)
    expect(collectAttackAlert(makeState(mode, { longer: 2 }), mode).perception).toBe(6)
  })

  it('reveals when any owned grant says so, and a reveal alone grants no perception', () => {
    const mode = makeMode()
    // Reveal with no perception: nothing to reveal on — still the sentinel.
    expect(collectAttackAlert(makeState(mode, { reveal: 1 }), mode)).toBe(NO_ATTACK_ALERT)
    expect(collectAttackAlert(makeState(mode, { alert: 1, reveal: 1 }), mode)).toEqual({
      perception: 10,
      revealAttack: true,
    })
    // Both halves on one node.
    expect(collectAttackAlert(makeState(mode, { 'alert-and-reveal': 1 }), mode)).toEqual({
      perception: 2,
      revealAttack: true,
    })
  })
})

// ─── incomingAttacksWithin ───────────────────────────────────────────

describe('incomingAttacksWithin', () => {
  // One stealth point: a point of perception is one second of warning.
  const soon = { attack: 'a0', readyAtSec: 14, stealthPoints: 1 }
  const later = { attack: 'a0', readyAtSec: 30, stealthPoints: 1 }
  const attacker: PlayerState = {
    score: 0,
    resources: {},
    upgrades: {},
    generators: {},
    pendingAttacks: [soon, later],
    meta: { gameSec: 10 },
  }

  it('is empty with no perception, whatever is pending', () => {
    expect(incomingAttacksWithin(attacker, 10, NO_ATTACK_ALERT)).toEqual([])
    expect(incomingAttacksWithin(attacker, 10, { perception: 0, revealAttack: true })).toEqual([])
  })

  it('keeps the strikes due within the lead, inclusive at the boundary', () => {
    const alert = { perception: 4, revealAttack: false }
    expect(incomingAttacksWithin(attacker, 10, alert)).toEqual([soon]) // 4s left == lead
    expect(incomingAttacksWithin(attacker, 9, alert)).toEqual([]) // 5s left > lead
    expect(incomingAttacksWithin(attacker, 26, alert)).toEqual([soon, later])
  })

  it('gives each strike a lead of perception / its stealthPoints', () => {
    // Both land at 20; at 10 perception the loud one is seen 5s out, the quiet one 2s out.
    const loud = { attack: 'a0', readyAtSec: 20, stealthPoints: 2 }
    const quiet = { attack: 'a1', readyAtSec: 20, stealthPoints: 5 }
    const both: PlayerState = { ...attacker, pendingAttacks: [loud, quiet] }
    const alert = { perception: 10, revealAttack: false }
    expect(alertLeadSec(alert, loud)).toBe(5)
    expect(alertLeadSec(alert, quiet)).toBe(2)
    expect(incomingAttacksWithin(both, 14, alert)).toEqual([]) // 6s left
    expect(incomingAttacksWithin(both, 15, alert)).toEqual([loud]) // 5s left
    expect(incomingAttacksWithin(both, 17, alert)).toEqual([loud]) // 3s left
    expect(incomingAttacksWithin(both, 18, alert)).toEqual([loud, quiet]) // 2s left
  })

  it('is pure and preserves activation order', () => {
    const alert = { perception: 100, revealAttack: false }
    expect(incomingAttacksWithin(attacker, 0, alert)).toEqual([soon, later])
    expect(attacker.pendingAttacks).toHaveLength(2)
  })
})

// ─── Stealth on activation ───────────────────────────────────────────

describe('stealth points on an activated strike', () => {
  const stealthy = upgrade('stealthy', [
    { type: 'attackStat', attack: 'a0', stat: 'stealth', op: 'offset', value: 2 },
  ])
  const louder = upgrade('louder', [
    { type: 'attackStat', attack: 'a0', stat: 'stealth', op: 'mult', value: 0.1, drawback: true },
  ])

  function fire(owned: Record<string, number>): PlayerState {
    const mode = makeMode([], [...UPGRADES, stealthy, louder])
    const state = makeState(mode, owned)
    state.resources.r0 = 100
    state.meta.gameSec = 10
    applyAttackActivation(state, 'a0', mode)
    return state
  }

  it('stamps the authored stealth with no upgrade, and leaves the prepare time alone', () => {
    expect(fire({}).pendingAttacks).toEqual([{ attack: 'a0', readyAtSec: 16, stealthPoints: 3 }])
  })

  it('stamps the stealth the attacker’s attackStat upgrades resolve to', () => {
    const [strike] = fire({ stealthy: 1 }).pendingAttacks
    expect(strike).toEqual({ attack: 'a0', readyAtSec: 16, stealthPoints: 5 })
  })

  it('never stamps less than the minimum', () => {
    expect(fire({ louder: 1 }).pendingAttacks[0]?.stealthPoints).toBe(MIN_STEALTH_POINTS)
  })

  it('freezes the stamp: a stealth upgrade bought mid-flight does not change it', () => {
    const state = fire({})
    state.upgrades.stealthy = 1
    expect(state.pendingAttacks[0]?.stealthPoints).toBe(3)
  })

  it('resolves stealth from the authored value, scaled then shifted', () => {
    const params = { ...NEUTRAL_ATTACK_PARAMS, stealth: 2, stealthOffset: 1 }
    expect(getAttackStealthPoints(STEAL, params)).toBe(7)
    expect(getAttackStealthPoints(STEAL, NEUTRAL_ATTACK_PARAMS)).toBe(3)
  })
})

// ─── Idler authoring ─────────────────────────────────────────────────

describe('idler early-warning nodes', () => {
  const idler = getModeDefinition(DEFAULT_MODE)
  const byId = new Map(idler.upgrades.map((u) => [u.id, u]))

  it('locks d-alert behind being hit once', () => {
    expect(byId.get('d-alert')?.prerequisites).toEqual({
      type: 'meta',
      key: 'attacksSuffered',
      min: 1,
    })
    const fresh = createInitialState(idler)
    expect(isPrerequisiteSatisfied(byId.get('d-alert')!.prerequisites, fresh)).toBe(false)
    fresh.meta.attacksSuffered = 1
    expect(isPrerequisiteSatisfied(byId.get('d-alert')!.prerequisites, fresh)).toBe(true)
  })

  it('grants 10 perception, +2 per d-as level up to five, and a reveal from d-aa', () => {
    expect(byId.get('d-as')?.purchaseLimit).toBe(5)
    const state = createInitialState(idler)
    expect(collectAttackAlert(state, idler)).toBe(NO_ATTACK_ALERT)
    state.upgrades['d-alert'] = 1
    expect(collectAttackAlert(state, idler)).toEqual({ perception: 10, revealAttack: false })
    state.upgrades['d-as'] = 5
    state.upgrades['d-aa'] = 1
    expect(collectAttackAlert(state, idler)).toEqual({ perception: 20, revealAttack: true })
  })
})

// ─── Boot validation ─────────────────────────────────────────────────

describe('validateModeDefinition — attackAlert', () => {
  it('accepts a reveal when some grant in the mode gives perception', () => {
    expect(() => {
      validateModeDefinition('test', makeMode())
    }).not.toThrow()
    expect(() => {
      validateModeDefinition('test', makeMode([{ type: 'attackAlert', perception: 1 }], [REVEAL]))
    }).not.toThrow()
  })

  it('rejects a reveal in a mode where nothing grants perception', () => {
    expect(() => {
      validateModeDefinition('test', makeMode([], [REVEAL, PLAIN]))
    }).toThrow(
      /upgrade 'reveal' has an attackAlert reveal but no attackAlert in the mode grants perception/,
    )
  })
})

// ─── Stealth points validation ───────────────────────────────────────

describe('validateModeDefinition — stealthPoints', () => {
  const withAttack = (attack: AttackDefinition, upgrades = UPGRADES): ModeDefinition => ({
    ...makeMode([], upgrades),
    attacks: [attack],
  })

  it('requires stealthPoints on an active attack with effects', () => {
    const { stealthPoints: _omit, ...noStealth } = STEAL
    expect(() => {
      validateModeDefinition('test', withAttack(noStealth))
    }).toThrow(/active attack 'a0' carries effects but has no stealthPoints/)
  })

  it('rejects stealthPoints below the minimum of 1', () => {
    expect(() => {
      validateModeDefinition('test', withAttack({ ...STEAL, stealthPoints: 0.5 }))
    }).toThrow(/stealthPoints 0.5, below the minimum of 1/)
    expect(() => {
      validateModeDefinition('test', withAttack({ ...STEAL, stealthPoints: 1 }))
    }).not.toThrow()
  })

  it('rejects stealthPoints on a passive attack', () => {
    const passive: AttackDefinition = {
      id: 'a0',
      kind: 'passive',
      stealthPoints: 2,
      effects: [
        { type: 'enemyProductionModifier', stage: 'multiplicative', field: 'r0', value: 0.9 },
      ],
    }
    expect(() => {
      validateModeDefinition('test', withAttack(passive))
    }).toThrow(/passive attack 'a0' declares stealthPoints/)
  })

  it('rejects a stealth offset that floors the attack to the minimum at one copy', () => {
    const floored = upgrade('floored', [
      {
        type: 'attackStat',
        attack: 'a0',
        stat: 'stealth',
        op: 'offset',
        value: -2,
        drawback: true,
      },
    ])
    expect(() => {
      validateModeDefinition('test', withAttack(STEAL, [...UPGRADES, floored]))
    }).toThrow(/already floors attack 'a0's 3 stealth points to 1/)
  })

  it.each([
    ['mult', 0.3],
    ['add', -0.7],
  ])(
    'rejects a stealth %s drawback that floors the attack to the minimum at one copy',
    (op, value) => {
      const floored = upgrade('floored', [
        { type: 'attackStat', attack: 'a0', stat: 'stealth', op, value, drawback: true },
      ])
      expect(() => {
        validateModeDefinition('test', withAttack(STEAL, [...UPGRADES, floored]))
      }).toThrow(
        new RegExp(`'${op}' of ${value} already floors attack 'a0's 3 stealth points to 1`),
      )
    },
  )

  it('accepts a stealth drawback that stays above the minimum at one copy', () => {
    const louder = upgrade('louder', [
      { type: 'attackStat', attack: 'a0', stat: 'stealth', op: 'mult', value: 0.5, drawback: true },
    ])
    expect(() => {
      validateModeDefinition('test', withAttack(STEAL, [...UPGRADES, louder]))
    }).not.toThrow()
  })

  it('accepts a stealth stat on an active attack', () => {
    const quieter = upgrade('quieter', [
      { type: 'attackStat', attack: 'a0', stat: 'stealth', op: 'mult', value: 2 },
    ])
    expect(() => {
      validateModeDefinition('test', withAttack(STEAL, [...UPGRADES, quieter]))
    }).not.toThrow()
  })
})
