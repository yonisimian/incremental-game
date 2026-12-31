// Scalable attacks: the scale a player picks at activation, what it does to the
// price, the delay, the strike, its window and its rest, and the boot checks.

import { describe, expect, it } from 'vitest'
import { attackScale } from '../src/attack-scaling.js'
import {
  applyAttackActivation,
  isValidAttackActivation,
  resolveAttackStrike,
  revertReachSec,
} from '../src/attacks.js'
import {
  collectEnemyDebuffs,
  createInitialState,
  getModeDefinition,
  validateModeDefinition,
} from '../src/modes/index.js'
import type { ModeDefinition } from '../src/modes/types.js'
import type { AttackDefinition, AttackScaling, PlayerState } from '../src/types.js'
import { simulate } from '../src/simulation/index.js'

const SCALING: AttackScaling = {
  max: 3,
  prepareCost: 1.5,
  prepareTime: 0.5,
  cooldown: 1,
  power: 1,
  duration: 0.5,
}

/** `a0` as a raid that steals 10% of r0 and cuts r0 production by 10% for 20s, scalable. */
function makeMode(patch: Partial<AttackDefinition> = {}): ModeDefinition {
  const base = getModeDefinition('test')
  return {
    ...base,
    effects: [...(base.effects ?? []), { type: 'unlockAttack', attack: 'a0' }],
    attacks: base.attacks.map((a) =>
      a.id === 'a0'
        ? {
            ...a,
            prepareCost: { r0: { baseCost: 100 } },
            prepareTimeSec: 4,
            cooldownSec: 10,
            durationSec: 20,
            scaling: SCALING,
            effects: [
              { type: 'stealResource', resource: 'r0', fraction: 0.1 },
              {
                type: 'enemyProductionModifier',
                stage: 'multiplicative',
                field: 'r0',
                value: 0.9,
              },
            ],
            ...patch,
          }
        : a,
    ),
  }
}

function attacker(mode: ModeDefinition, r0: number): PlayerState {
  const state = createInitialState(mode)
  state.resources.r0 = r0
  state.meta.gameSec = 0
  return state
}

describe('attackScale', () => {
  const def = makeMode().attacks.find((a) => a.id === 'a0')!

  it('holds a request inside the attack range, and reads nonsense as 1', () => {
    expect(attackScale(def, 2)).toBe(2)
    expect(attackScale(def, 99)).toBe(3)
    expect(attackScale(def, -5)).toBe(1)
    for (const bad of [undefined, null, NaN, '3', {}]) expect(attackScale(def, bad)).toBe(1)
  })

  it('is 1 for an attack that does not scale', () => {
    expect(attackScale({ ...def, scaling: undefined }, 3)).toBe(1)
  })
})

describe('a scaled activation', () => {
  const mode = makeMode()
  const def = mode.attacks.find((a) => a.id === 'a0')!

  it('charges the scaled price and delay, and stamps the scale', () => {
    const state = attacker(mode, 1000)
    applyAttackActivation(state, 'a0', mode, 2)
    // ×(1 + 1.5) the cost, ×(1 + 0.5) the delay.
    expect(state.resources.r0).toBe(750)
    expect(state.pendingAttacks).toMatchObject([{ attack: 'a0', readyAtSec: 6, scale: 2 }])
  })

  it('leaves an unscaled activation exactly as it was, with no stamp', () => {
    const state = attacker(mode, 1000)
    applyAttackActivation(state, 'a0', mode)
    expect(state.resources.r0).toBe(900)
    expect(state.pendingAttacks[0]).not.toHaveProperty('scale')
  })

  it('is refused when only the unscaled price is affordable', () => {
    const state = attacker(mode, 200)
    expect(isValidAttackActivation(state, 'a0', mode)).toBe(true)
    expect(isValidAttackActivation(state, 'a0', mode, 2)).toBe(false)
  })

  it('scales the strike, the window with its debuff, and the rest', () => {
    const state = attacker(mode, 0)
    const victim = attacker(mode, 1000)
    resolveAttackStrike(state, victim, def, mode, [], 2)
    // Double power takes 20%; the window is ×1.5 and the rest ×2 after it.
    expect(victim.resources.r0).toBe(800)
    expect(state.activeDebuffs).toEqual([{ attack: 'a0', expiresAtSec: 30, scale: 2 }])
    expect(state.cooldowns).toEqual([{ kind: 'attack', id: 'a0', untilSec: 50 }])
    // The window keeps the power it was thrown with: 0.9 → 0.8.
    expect(collectEnemyDebuffs(state, mode)[0].value).toBeCloseTo(0.8, 9)
  })

  it('keeps enough history for the hardest rewind', () => {
    const rewind = makeMode({
      durationSec: undefined,
      scaling: { max: 3, prepareCost: 1, power: 1 },
      effects: [{ type: 'revertResources', seconds: 4 }],
    })
    expect(revertReachSec(attacker(rewind, 0), rewind)).toBe(12)
  })

  it('is charged and stamped by the simulator', () => {
    const result = simulate(
      {
        version: 1,
        name: 't',
        mode: 'test',
        actions: [{ kind: 'activate_attack', attackId: 'a0', scale: 2 }],
      },
      {
        modeDef: { ...mode, initialResources: { ...mode.initialResources, r0: 260 } },
        goal: { kind: 'timed', durationSec: 10 },
      },
    )
    // Fires at once with 250 in hand, and strikes at 6s rather than 4s.
    expect(result.events.find((e) => e.label === 'attack:a0')?.timeSec).toBe(0)
    expect(result.events.find((e) => e.label === 'strike:a0')?.timeSec).toBeCloseTo(6, 6)
  })
})

describe('scaling boot checks', () => {
  const boot = (patch: Partial<AttackDefinition>) => () => {
    validateModeDefinition('scaled', makeMode(patch))
  }

  it('accepts a full block', () => {
    expect(boot({})).not.toThrow()
  })

  it.each<[string, Partial<AttackDefinition>, RegExp]>([
    ['no price', { scaling: { max: 2, power: 1 } }, /has no price/u],
    ['no gain', { scaling: { max: 2, prepareCost: 1 } }, /has no gain/u],
    ['a max of 1', { scaling: { ...SCALING, max: 1 } }, /needs a max above 1/u],
    ['a max off the step', { scaling: { ...SCALING, max: 2.25 } }, /not a multiple of/u],
    ['a negative growth', { scaling: { ...SCALING, power: -1 } }, /not above 0/u],
    ['a cooldown to grow', { cooldownSec: undefined }, /has no cooldown/u],
    ['a delay to grow', { prepareTimeSec: 0 }, /has no prepare delay/u],
    [
      'a window to grow',
      {
        durationSec: undefined,
        effects: [{ type: 'stealResource', resource: 'r0', fraction: 0.1 }],
      },
      /opens no debuff window/u,
    ],
    [
      'a magnitude to grow',
      { effects: [{ type: 'enemyPurchaseLock', target: 'upgrades' }] },
      /no effect with a magnitude/u,
    ],
  ])('rejects a block with %s missing or wrong', (_what, patch, message) => {
    expect(boot(patch)).toThrow(message)
  })
})
