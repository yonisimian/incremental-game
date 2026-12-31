// Conditional pacts: signing opens a watch on the enemy; what they spend in
// time opens the window, and a miss goes straight to the rest.

import { describe, expect, it } from 'vitest'
import {
  createInitialState,
  getModeDefinition,
  validateModeDefinition,
} from '../src/modes/index.js'
import type { ModeDefinition } from '../src/modes/types.js'
import {
  applyPactActivation,
  countEnemySpending,
  pactBlockReason,
  preparingPactOpensAtSec,
  resolvePactWatches,
  runningPactWatch,
} from '../src/pacts.js'
import { simulate } from '../src/simulation/index.js'
import type { QueueStrategy } from '../src/simulation/index.js'
import type { PactDefinition, PlayerState } from '../src/types.js'

const PACT = 'p3'
const PREPARE = 2
const WITHIN = 10
const WINDOW = 5
const REST = 7

/** `p3` as a bet that the enemy spends 100 r0 within 10s, unlocked from the start. */
function makeMode(patch: Partial<PactDefinition> = {}): ModeDefinition {
  const base = getModeDefinition('test')
  return {
    ...base,
    initialResources: { ...base.initialResources, r0: 50 },
    effects: [...(base.effects ?? []), { type: 'unlockPact', pact: PACT }],
    pacts: base.pacts.map((p) =>
      p.id === PACT
        ? {
            id: PACT,
            kind: 'active',
            activationCost: { r0: { baseCost: 10 } },
            prepareTimeSec: PREPARE,
            durationSec: WINDOW,
            cooldownSec: REST,
            condition: { type: 'enemySpent', resource: 'r0', amount: 100, withinSec: WITHIN },
            effects: [
              {
                type: 'pactProductionModifier',
                stage: 'multiplicative',
                field: 'clickIncome',
                value: 2,
              },
            ],
            ...patch,
          }
        : p,
    ),
  }
}

const mode = makeMode()

/** A player who signed the bet at 0s, with the clock at `gameSec`. */
function signed(gameSec = 0): PlayerState {
  const state = createInitialState(mode)
  state.meta.gameSec = 0
  applyPactActivation(state, PACT, mode)
  state.meta.gameSec = gameSec
  return state
}

describe('signing a conditional pact', () => {
  it('pays and opens a watch after the preparation, with no window and no rest yet', () => {
    const state = signed()
    expect(state.resources.r0).toBe(40)
    expect(state.pactWatches).toEqual([
      { pact: PACT, startsAtSec: PREPARE, endsAtSec: PREPARE + WITHIN, seen: 0 },
    ])
    expect(state.activePacts).toBeUndefined()
    expect(state.cooldowns).toBeUndefined()
    expect(preparingPactOpensAtSec(state, PACT)).toBe(PREPARE)
    expect(pactBlockReason(state, PACT, mode)).toBe('already-preparing')
  })

  it('refuses a second signing while it watches', () => {
    const state = signed(PREPARE)
    expect(runningPactWatch(state, PACT)).not.toBeNull()
    expect(pactBlockReason(state, PACT, mode)).toBe('watching')
  })
})

describe('the watch', () => {
  it('adds up the enemy spending of its resource, only while it runs', () => {
    const state = signed(PREPARE - 1)
    countEnemySpending(state, { r0: 30 }, mode)
    expect(state.pactWatches![0].seen).toBe(0)
    state.meta.gameSec = PREPARE
    countEnemySpending(state, { r0: 30, r1: 500 }, mode)
    countEnemySpending(state, { r0: 40 }, mode)
    expect(state.pactWatches![0].seen).toBe(70)
    state.meta.gameSec = PREPARE + WITHIN
    countEnemySpending(state, { r0: 30 }, mode)
    expect(state.pactWatches![0].seen).toBe(70)
  })

  it('opens the window the moment it is met, and rests after that window', () => {
    const state = signed(4)
    countEnemySpending(state, { r0: 100 }, mode)
    expect(resolvePactWatches(state, mode)).toEqual([PACT])
    expect(state.pactWatches).toBeUndefined()
    expect(state.activePacts).toEqual([{ pact: PACT, opensAtSec: 4, expiresAtSec: 4 + WINDOW }])
    expect(state.cooldowns).toEqual([{ kind: 'pact', id: PACT, untilSec: 4 + WINDOW + REST }])
    expect(pactBlockReason(state, PACT, mode)).toBe('already-active')
  })

  it('goes straight to the rest when time runs out', () => {
    const state = signed(PREPARE + WITHIN - 1)
    countEnemySpending(state, { r0: 99 }, mode)
    expect(resolvePactWatches(state, mode)).toEqual([])
    expect(state.pactWatches).toHaveLength(1)
    state.meta.gameSec = PREPARE + WITHIN
    expect(resolvePactWatches(state, mode)).toEqual([])
    expect(state.pactWatches).toBeUndefined()
    expect(state.activePacts).toBeUndefined()
    expect(state.cooldowns).toEqual([{ kind: 'pact', id: PACT, untilSec: PREPARE + WITHIN + REST }])
  })
})

describe('in the simulator', () => {
  const activateAgain: QueueStrategy = {
    version: 1,
    name: 't',
    mode: 'test',
    actions: [
      { kind: 'activate_pact', pactId: PACT },
      { kind: 'activate_pact', pactId: PACT },
    ],
  }
  /** When the second signing goes through: the first one's bet and rest are over. */
  const secondSigning = (strategy: QueueStrategy): number | undefined =>
    simulate(strategy, { modeDef: mode, goal: { kind: 'timed', durationSec: 40 } }).events.filter(
      (e) => e.label === `pact:${PACT}`,
    )[1]?.timeSec

  it('misses without a logged outcome, and opens at the logged time with one', () => {
    expect(secondSigning(activateAgain)).toBeCloseTo(PREPARE + WITHIN + REST, 6)
    const met = { ...activateAgain, pactsMet: [{ t: 3, pact: PACT }] }
    expect(secondSigning(met)).toBeCloseTo(3 + WINDOW + REST, 6)
  })
})

describe('boot checks', () => {
  const boot = (patch: Partial<PactDefinition>) => () => {
    validateModeDefinition('bet', makeMode(patch))
  }
  const condition = mode.pacts.find((p) => p.id === PACT)!.condition!

  it('accepts a condition on an active pact', () => {
    expect(boot({})).not.toThrow()
  })

  it.each<[string, Partial<PactDefinition>, RegExp]>([
    [
      'an unknown resource',
      { condition: { ...condition, resource: 'r9' } },
      /unknown resource 'r9'/u,
    ],
    ['no amount', { condition: { ...condition, amount: 0 } }, /above 0/u],
    ['no time', { condition: { ...condition, withinSec: 0 } }, /above 0/u],
    [
      'a passive pact',
      {
        kind: 'passive',
        activationCost: undefined,
        prepareTimeSec: undefined,
        durationSec: undefined,
        cooldownSec: undefined,
      },
      /passive pact/u,
    ],
  ])('rejects %s', (_what, patch, message) => {
    expect(boot(patch)).toThrow(message)
  })
})
