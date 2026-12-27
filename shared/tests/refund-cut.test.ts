import { describe, expect, it } from 'vitest'
import {
  applyEffect,
  applyGeneratorPurchase,
  applyGeneratorSell,
  collectEnemyCostFactors,
  collectEnemyRefundFactor,
  getGeneratorSellRefund,
  incomingRefundFactor,
  MIN_DEBUFF_FACTOR,
  resolveGeneratorDef,
  validateModeDefinition,
} from '../src/index.js'
import type {
  AttackDefinition,
  GeneratorDefinition,
  ModeDefinition,
  PlayerState,
  UpgradeDefinition,
} from '../src/index.js'

// ─── Fixtures ────────────────────────────────────────────────────────
//
// One generator with exact, small prices (100 / 200 / 400 …), so the usual
// refund of the last copy is a clean half and a cut shows up as an integer.

const G0: GeneratorDefinition = {
  id: 'g0',
  cost: { r0: { baseCost: 100, scaleType: 'exponential', scaleFactor: 2 } },
  production: { resource: 'r0', rate: 1 },
}

/** Halves the victim's refund. */
const HALF_REFUND: AttackDefinition = {
  id: 'a-half',
  kind: 'passive',
  effects: [{ type: 'enemyRefundModifier', refundFactor: 0.5 }],
}

/** Cuts the victim's refund by a fifth. */
const FIFTH_OFF: AttackDefinition = {
  id: 'a-fifth',
  kind: 'passive',
  effects: [{ type: 'enemyRefundModifier', refundFactor: 0.8 }],
}

/** Doubles a generator's price, so the cut can be checked against inflation. */
const TARIFF_G0: AttackDefinition = {
  id: 'a-tariff',
  kind: 'passive',
  effects: [{ type: 'enemyCostModifier', target: 'generator:g0', costFactor: 2 }],
}

const ATTACKS = [HALF_REFUND, FIFTH_OFF, TARIFF_G0]

/** Doubles `a-fifth`'s strength per level, by the distance from neutral. */
const POWER_UP: UpgradeDefinition = {
  id: 'u-power',
  cost: [{ r0: { baseCost: 0 } }],
  purchaseLimit: 3,
  effects: [{ type: 'attackStat', attack: 'a-fifth', stat: 'power', op: 'mult', value: 2 }],
}

function gate(attackId: string): UpgradeDefinition {
  return {
    id: `unlock-${attackId}`,
    cost: [{ r0: { baseCost: 0 } }],
    purchaseLimit: 1,
    effects: [{ type: 'unlockAttack', attack: attackId }],
  }
}

function makeMode(attacks: AttackDefinition[] = ATTACKS): ModeDefinition {
  // The power upgrade names `a-fifth`, so it only comes along with it.
  const power = attacks.includes(FIFTH_OFF) ? [POWER_UP] : []
  const upgrades = [...power, ...attacks.map((a) => gate(a.id))]
  return {
    resources: ['r0'],
    scoreResource: 'r0',
    upgrades,
    goals: [{ type: 'timed', label: '⏱ Timed', durationSec: 30 }],
    clicksEnabled: false,
    highlightEnabled: false,
    initialResources: { r0: 0 },
    initialMeta: {},
    generators: [G0],
    attacks,
    pacts: [],
    flavors: [
      {
        id: 'test',
        displayName: 'Test',
        themeClass: 'test',
        scoreLabel: 'Score',
        showClickStats: false,
        resources: [{ key: 'r0', displayName: 'Res', icon: '🔵' }],
        upgrades: upgrades.map((u) => ({ id: u.id, name: u.id, icon: '🔧', description: '' })),
        generators: [{ id: 'g0', name: 'Gen', icon: '🏭' }],
        attacks: attacks.map((a) => ({ id: a.id, name: a.id, icon: '🪙', description: '' })),
        pacts: [],
      },
    ],
  }
}

function makeState(overrides?: Partial<PlayerState>): PlayerState {
  return {
    score: 0,
    resources: { r0: 0 },
    upgrades: {},
    generators: {},
    pendingAttacks: [],
    meta: {},
    ...overrides,
  }
}

/** An attacker holding the named attacks (their gating upgrades owned). */
function attacker(...attackIds: string[]): PlayerState {
  const upgrades: Record<string, number> = {}
  for (const id of attackIds) upgrades[`unlock-${id}`] = 1
  return makeState({ upgrades })
}

/** A victim owning `owned` copies of `g0`, stamped with what `from` inflicts, as the server does. */
function victimOf(mode: ModeDefinition, from: PlayerState, owned = 3): PlayerState {
  const state = makeState({ generators: { g0: owned } })
  const cut = collectEnemyRefundFactor(from, mode)
  if (cut < 1) state.incomingRefundFactor = cut
  const inflation = collectEnemyCostFactors(from, mode)
  if (inflation.length > 0) state.incomingCostFactors = inflation
  return state
}

// ─── The effect ──────────────────────────────────────────────────────

describe('enemyRefundModifier params', () => {
  const mode = makeMode()
  const apply = (params: Record<string, unknown>): unknown =>
    applyEffect({ type: 'enemyRefundModifier', ...params }, makeState(), mode)

  it('echoes the authored factor as an enemyRefund output', () => {
    expect(apply({ refundFactor: 0.5 })).toEqual({ kind: 'enemyRefund', refundFactor: 0.5 })
  })

  it.each([0, 1, 1.5, -0.2])('rejects a refundFactor of %s', (refundFactor) => {
    expect(() => apply({ refundFactor })).toThrow()
  })

  it('rejects a ref with no factor', () => {
    expect(() => apply({})).toThrow()
  })
})

describe('enemyRefundModifier placement', () => {
  it('loads on a passive attack', () => {
    expect(() => {
      validateModeDefinition('test', makeMode([HALF_REFUND]))
    }).not.toThrow()
  })

  it('throws on an active attack, where nothing would collect it', () => {
    const active: AttackDefinition = {
      id: 'a-active',
      kind: 'active',
      prepareCost: { r0: { baseCost: 10 } },
      prepareTimeSec: 1,
      effects: [{ type: 'enemyRefundModifier', refundFactor: 0.5 }],
    }
    expect(() => {
      validateModeDefinition('test', makeMode([active]))
    }).toThrow(/'enemyRefundModifier' effect, which only applies on a passive attack/u)
  })
})

// ─── collectEnemyRefundFactor ────────────────────────────────────────

describe('collectEnemyRefundFactor', () => {
  const mode = makeMode()

  it('is neutral when the attacker holds no refund attack', () => {
    expect(collectEnemyRefundFactor(makeState(), mode)).toBe(1)
    expect(collectEnemyRefundFactor(attacker('a-tariff'), mode)).toBe(1)
  })

  it('carries an unlocked passive attack’s factor', () => {
    expect(collectEnemyRefundFactor(attacker('a-half'), mode)).toBe(0.5)
  })

  it('multiplies several cuts', () => {
    expect(collectEnemyRefundFactor(attacker('a-half', 'a-fifth'), mode)).toBeCloseTo(0.4)
  })

  it('does not compound with extra levels of the gating upgrade', () => {
    const state = attacker('a-half')
    state.upgrades['unlock-a-half'] = 3
    expect(collectEnemyRefundFactor(state, mode)).toBe(0.5)
  })

  it('scales with the attacker’s power, by the distance from neutral, floored', () => {
    const state = attacker('a-fifth')
    state.upgrades['u-power'] = 1 // power 2: 20% off → 40% off
    expect(collectEnemyRefundFactor(state, mode)).toBeCloseTo(0.6)
    state.upgrades['u-power'] = 3 // power 8: 160% off → floored
    expect(collectEnemyRefundFactor(state, mode)).toBe(MIN_DEBUFF_FACTOR)
  })
})

// ─── The refund math ─────────────────────────────────────────────────

describe('refund under a cut', () => {
  const mode = makeMode()

  it('reads 1 off a state with no stamp', () => {
    expect(incomingRefundFactor(makeState())).toBe(1)
    expect(incomingRefundFactor(makeState({ incomingRefundFactor: 0.5 }))).toBe(0.5)
  })

  it('multiplies the usual half refund, floored', () => {
    // Last of three copies costs 400; the usual refund is 200.
    expect(getGeneratorSellRefund(G0, 3, 0.5, 1)).toBe(200)
    expect(getGeneratorSellRefund(G0, 3, 0.5, 0.5)).toBe(100)
    expect(getGeneratorSellRefund(G0, 1, 0.5, 0.33)).toBe(16) // 100 × 0.5 × 0.33 = 16.5
    expect(getGeneratorSellRefund(G0, 0, 0.5, 0.5)).toBe(0)
  })

  it('credits the cut refund on a sell, and the full one without the attack', () => {
    const cut = victimOf(mode, attacker('a-half'))
    applyGeneratorSell(cut, 'g0', mode)
    expect(cut.resources.r0).toBe(100)
    expect(cut.generators.g0).toBe(2)

    const free = victimOf(mode, makeState())
    applyGeneratorSell(free, 'g0', mode)
    expect(free.resources.r0).toBe(200)
  })

  it('never adds to score', () => {
    const victim = victimOf(mode, attacker('a-half'))
    applyGeneratorSell(victim, 'g0', mode)
    expect(victim.score).toBe(0)
  })

  it('cuts the uninflated refund when the attacker also inflates the price', () => {
    const victim = victimOf(mode, attacker('a-half', 'a-tariff'))
    // Buying pays the doubled price; the refund ignores it and only takes the cut.
    expect(resolveGeneratorDef(G0, victim, mode, 'buy').cost.r0.baseCost).toBe(200)
    applyGeneratorSell(victim, 'g0', mode)
    expect(victim.resources.r0).toBe(100)
  })

  it('makes a buy-then-sell round trip lose more', () => {
    const victim = victimOf(mode, attacker('a-half'), 0)
    victim.resources.r0 = 100
    applyGeneratorPurchase(victim, 'g0', mode)
    applyGeneratorSell(victim, 'g0', mode)
    expect(victim.resources.r0).toBe(25) // paid 100, got 25 back instead of 50
  })
})
