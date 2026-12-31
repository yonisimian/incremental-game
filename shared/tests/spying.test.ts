import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  applySpySend,
  createInitialState,
  getModeDefinition,
  isSpyOut,
  parseTree,
  registerMode,
  simulate,
  spyBlockReason,
  validateModeDefinition,
  validateStrategyForMode,
} from '../src/index.js'
import type { ModeDefinition, PlayerState, QueueStrategy } from '../src/index.js'
import testTreeFile from '../test-trees/test.json' with { type: 'json' }

const BASE = getModeDefinition('test')
const MODE: ModeDefinition = { ...BASE, spying: { cost: { r0: 100, r1: 5 }, travelSec: 8 } }

/** The test tree's free-standing upgrade that reveals the enemy's r0. */
const INTEL = 'e-se-mr'

function spymaster(patch: Partial<PlayerState> = {}): PlayerState {
  const state = createInitialState(MODE)
  state.resources = { r0: 250, r1: 50 }
  state.upgrades[INTEL] = 1
  state.meta.gameSec = 10
  return { ...state, ...patch }
}

describe('spying', () => {
  it('pays, stamps the return and leaves the score alone', () => {
    const state = spymaster()
    applySpySend(state, MODE)
    expect(state.resources).toEqual({ r0: 150, r1: 45 })
    expect(state.spyReturnsAtSec).toBe(18)
    expect(state.score).toBe(0)
  })

  it('sends one spy at a time, and the next as soon as it is back', () => {
    const state = spymaster()
    applySpySend(state, MODE)
    expect(isSpyOut(state)).toBe(true)
    expect(spyBlockReason(state, MODE)).toBe('spy-out')
    state.meta.gameSec = 18
    expect(isSpyOut(state)).toBe(false)
    expect(spyBlockReason(state, MODE)).toBeNull()
  })

  it('names what stops a spy from being sent', () => {
    expect(spyBlockReason(spymaster(), BASE)).toBe('no-spying')
    const blind = spymaster()
    blind.upgrades[INTEL] = 0
    expect(spyBlockReason(blind, MODE)).toBe('no-intel')
    // Short in one of the two currencies.
    expect(spyBlockReason(spymaster({ resources: { r0: 250, r1: 4 } }), MODE)).toBe('unaffordable')
  })

  it('is read from the tree file, and absent by default', () => {
    expect(parseTree(testTreeFile).spying).toBeUndefined()
    const spying = { cost: { r0: 30 }, travelSec: 5 }
    expect(parseTree({ ...testTreeFile, spying }).spying).toEqual(spying)
    expect(() => parseTree({ ...testTreeFile, spying: { cost: {}, travelSec: 0 } })).toThrow()
  })

  it('rejects settings that cannot work at boot', () => {
    const boot = (patch: Partial<ModeDefinition>) => () => {
      validateModeDefinition('test', { ...MODE, ...patch })
    }
    expect(boot({})).not.toThrow()
    expect(boot({ spying: { cost: {}, travelSec: 0 } })).toThrow(/travelSec above 0/)
    expect(boot({ spying: { cost: { gold: 1 }, travelSec: 5 } })).toThrow(/unknown resource 'gold'/)
    expect(boot({ spying: { cost: { r0: -1 }, travelSec: 5 } })).toThrow(/must be above 0/)
    const blind = BASE.upgrades.map((u) => ({
      ...u,
      effects: u.effects?.filter((e) => e.type !== 'accessEnemyData'),
    }))
    expect(boot({ upgrades: blind })).toThrow(/nothing to report/)
  })
})

describe('spying in the simulator', () => {
  beforeEach(() => {
    registerMode('test', MODE)
  })
  afterEach(() => {
    registerMode('test', BASE)
  })

  it('charges each spy, and holds the second until the first is back', () => {
    const strategy: QueueStrategy = {
      version: 1,
      name: 'spies',
      mode: 'test',
      actions: [{ kind: 'buy', upgradeId: INTEL }, { kind: 'send_spy' }, { kind: 'send_spy' }],
    }
    registerMode('test', { ...MODE, spying: { cost: { r0: 1 }, travelSec: 8 } })
    const result = simulate(strategy, { goal: { kind: 'timed', durationSec: 60 } })
    const sent = result.events.filter((e) => e.kind === 'send_spy').map((e) => e.timeSec)
    expect(sent).toHaveLength(2)
    expect(sent[1] - sent[0]).toBeCloseTo(8)
  })

  it('reports a queued spy in a mode without them', () => {
    const strategy: QueueStrategy = {
      version: 1,
      name: 'spies',
      mode: 'test',
      actions: [{ kind: 'send_spy' }],
    }
    expect(validateStrategyForMode(strategy, MODE)).toEqual([])
    expect(validateStrategyForMode(strategy, BASE)).toEqual([
      'action 0 (send_spy): this mode has no spies',
    ])
  })
})
