import { describe, expect, it } from 'vitest'

import type { MatchLog } from '../src/match-log.js'
import type { ModeDefinition } from '../src/modes/types.js'
import type { AttackDefinition, UpgradeDefinition } from '../src/types.js'
import {
  compareReplay,
  matchLogToStrategy,
  parseStrategy,
  serializeStrategy,
  simulate,
  validateStrategyForMode,
} from '../src/simulation/index.js'
import type { QueueStrategy, SimResult, SimTiming } from '../src/simulation/index.js'

// ─── Synthetic mode ──────────────────────────────────────────────────
//
// 2 r0/sec passive + 1 r0/click, a generator g0 (cost 10), a cheap upgrade cA
// (cost 5), and one active attack `raid` that steals a share of r0. Unlocked
// for its own player by a starting effect.

const RAID = 'raid'

function makeMode(opts: { fraction?: number; prepareCost?: number; clicks?: boolean } = {}) {
  const upgrades: UpgradeDefinition[] = [
    { id: 'cA', cost: [{ r0: { baseCost: 5 } }], purchaseLimit: 1 },
  ]
  const raid: AttackDefinition = {
    id: RAID,
    kind: 'active',
    prepareTimeSec: 1,
    prepareCost: { r0: { baseCost: opts.prepareCost ?? 4 } },
    effects: [{ type: 'stealResource', resource: 'r0', fraction: opts.fraction ?? 0.5 }],
  }
  const mode: ModeDefinition = {
    resources: ['r0'],
    scoreResource: 'r0',
    upgrades,
    goals: [{ type: 'timed', label: '⏱ Timed', durationSec: 30 }],
    effects: [
      { type: 'baseModifier', stage: 'additive', field: 'r0', value: 2 },
      { type: 'baseModifier', stage: 'additive', field: 'clickIncome', value: 1 },
      { type: 'unlockAttack', attack: RAID },
    ],
    clicksEnabled: opts.clicks ?? true,
    highlightEnabled: true,
    initialResources: { r0: 0 },
    initialMeta: {},
    generators: [
      {
        id: 'g0',
        cost: { r0: { baseCost: 10 } },
        production: { resource: 'r0', rate: 1 },
      },
    ],
    attacks: [raid],
    pacts: [],
    flavors: [
      {
        id: 'test',
        displayName: 'Test',
        themeClass: 'test',
        scoreLabel: 'Score',
        showClickStats: false,
        resources: [{ key: 'r0', displayName: 'Res', icon: '🔵' }],
        upgrades: [],
        generators: [{ id: 'g0', name: 'g0', icon: '⚙️' }],
        attacks: [{ id: RAID, name: 'Raid', icon: '⚔️', description: '' }],
        pacts: [],
      },
    ],
  }
  return mode
}

const mode = makeMode()

function strat(
  actions: QueueStrategy['actions'],
  extra: Partial<QueueStrategy> = {},
): QueueStrategy {
  return { version: 1, name: 't', mode: 'test', actions, ...extra }
}

function run(strategy: QueueStrategy, timing: SimTiming = 'timestamps', modeDef = mode): SimResult {
  return simulate(strategy, { modeDef, timing, goal: { kind: 'timed', durationSec: 20 } })
}

/** The snapshot at round time `sec`. */
function at(result: SimResult, sec: number) {
  const snap = result.snapshots.find((s) => Math.abs(s.timeSec - sec) < 1e-9)
  if (!snap) throw new Error(`no snapshot at ${sec}s`)
  return snap
}

function fireTime(result: SimResult, label: string): number | undefined {
  return result.events.find((e) => e.label === label)?.timeSec
}

/** A strike entry: `power` and holdings, nothing moved (the replay re-sizes it). */
function strike(t: number, power: number, held: number) {
  return { t, attack: RAID, power, held: { resources: { r0: held }, generators: {} } }
}

// ─── Timing ──────────────────────────────────────────────────────────

describe('simulate — timing', () => {
  it('holds an affordable action until its `at` under timestamps', () => {
    // cA (5 r0) is affordable at 2.5s.
    const s = strat([{ kind: 'buy', upgradeId: 'cA', at: 4 }])
    expect(fireTime(run(s), 'buy:cA')).toBe(4)
    expect(run(s).events[0].lateSec).toBeUndefined()
  })

  it('ignores `at` under asap', () => {
    const s = strat([{ kind: 'buy', upgradeId: 'cA', at: 4 }])
    expect(fireTime(run(s, 'asap'), 'buy:cA')).toBe(2.5)
  })

  it('reports how late an action fired past its `at`', () => {
    // g0 (10 r0) can't be afforded until 5s.
    const result = run(strat([{ kind: 'buy_generator', generatorId: 'g0', at: 2 }]))
    expect(result.events[0]).toMatchObject({ timeSec: 5, lateSec: 3 })
  })

  it('fires an action without `at` as soon as possible in both timings', () => {
    const s = strat([{ kind: 'buy', upgradeId: 'cA' }])
    expect(fireTime(run(s), 'buy:cA')).toBe(2.5)
    expect(fireTime(run(s, 'asap'), 'buy:cA')).toBe(2.5)
  })

  it('reports an action whose `at` never came as scheduled', () => {
    const result = run(strat([{ kind: 'buy', upgradeId: 'cA', at: 60 }]))
    expect(result.notReached).toEqual([expect.objectContaining({ index: 0, reason: 'scheduled' })])
  })
})

// ─── Recorded clicks ─────────────────────────────────────────────────

describe('simulate — recorded clicks', () => {
  const clicks = [{ t: 1, resource: 'r0', count: 10 }]

  it('credits each bucket on its tick, in both timings', () => {
    for (const timing of ['timestamps', 'asap'] as const) {
      const result = run(strat([], { clicks }), timing)
      expect(at(result, 0.75).score).toBeCloseTo(1.5, 9)
      expect(at(result, 1).score).toBeCloseTo(2 + 10, 9)
    }
  })

  it('drops and counts clicks made before clicking is unlocked', () => {
    const result = run(strat([], { clicks }), 'timestamps', makeMode({ clicks: false }))
    expect(result.wastedClicks).toBe(10)
    expect(at(result, 1).score).toBeCloseTo(2, 9)
  })
})

// ─── The player's own strikes ────────────────────────────────────────

describe('simulate — own strikes', () => {
  const activate = strat([{ kind: 'activate_attack', attackId: RAID }], {
    outcomes: [strike(99, 1, 100)],
  })

  it('pays on activation and lands the outcome when preparation elapses', () => {
    // 4 r0 at 2s pays the raid; it lands at 3s, taking half the 100 held.
    const result = run(activate)
    expect(fireTime(result, `attack:${RAID}`)).toBe(2)
    expect(fireTime(result, `strike:${RAID}`)).toBe(3)
    expect(at(result, 3).resources.r0).toBeCloseTo(2 + 50, 9)
    // A steal never counts as score.
    expect(at(result, 3).score).toBeCloseTo(6, 9)
  })

  it("sizes the steal with this run's balance, against the logged holdings", () => {
    const result = run(activate, 'timestamps', makeMode({ fraction: 0.25 }))
    expect(at(result, 3).resources.r0).toBeCloseTo(2 + 25, 9)
  })

  it('lands nothing when the activation never fires', () => {
    const result = run(activate, 'timestamps', makeMode({ prepareCost: 1e9 }))
    expect(fireTime(result, `strike:${RAID}`)).toBeUndefined()
    expect(result.notReached).toEqual([
      expect.objectContaining({ index: 0, reason: 'unaffordable' }),
    ])
  })
})

// ─── What the opponent did ───────────────────────────────────────────

describe('simulate — incoming', () => {
  it("re-sizes an incoming steal from the logged power and this run's stockpile", () => {
    // 10 r0 held at 5s; the raid takes half, whatever the real victim held.
    const s = strat([], { incoming: { strikes: [strike(5, 1, 9999)], inbound: [] } })
    const result = run(s)
    expect(at(result, 5).resources.r0).toBeCloseTo(5, 9)
    expect(at(result, 5).score).toBeCloseTo(10, 9)
    expect(fireTime(result, `hit:${RAID}`)).toBe(5)
  })

  it('reaches the result when the steal is rebalanced', () => {
    const s = strat([], { incoming: { strikes: [strike(5, 1, 0)], inbound: [] } })
    const result = run(s, 'timestamps', makeMode({ fraction: 0.25 }))
    expect(at(result, 5).resources.r0).toBeCloseTo(7.5, 9)
  })

  it('applies a debuff from its time on', () => {
    const debuffs = [{ stage: 'multiplicative' as const, field: 'r0', value: 0.5 }]
    const s = strat([], { incoming: { strikes: [], inbound: [{ t: 4, debuffs }] } })
    const result = run(s)
    // 2/s for the first 4s, then 1/s.
    expect(at(result, 10).score).toBeCloseTo(8 + 6, 9)
  })

  it('holds a buy while an embargo lock is in force', () => {
    const lock = { scope: 'generator' as const, id: 'g0', untilSec: 8 }
    const s = strat([{ kind: 'buy_generator', generatorId: 'g0' }], {
      incoming: {
        strikes: [],
        inbound: [
          { t: 0, incomingPurchaseLocks: [lock] },
          { t: 8, incomingPurchaseLocks: [] },
        ],
      },
    })
    // Affordable at 5s, bought the instant the lock lifts.
    expect(fireTime(run(s), 'gen:g0')).toBe(8)
  })

  it('refunds a sell at the logged refund cut', () => {
    const actions: QueueStrategy['actions'] = [
      { kind: 'buy_generator', generatorId: 'g0' },
      { kind: 'sell_generator', generatorId: 'g0', at: 6 },
    ]
    const cut = strat(actions, {
      incoming: { strikes: [], inbound: [{ t: 0, incomingRefundFactor: 0.5 }] },
    })
    // g0 costs 10: the usual refund is 5, the cut one floor(2.5) = 2.
    const uncut = at(run(strat(actions)), 10).resources.r0
    expect(uncut - at(run(cut), 10).resources.r0).toBeCloseTo(3, 9)
  })

  it('credits a pact bonus and gifted clicks', () => {
    const s = strat([], {
      incoming: {
        strikes: [],
        inbound: [
          {
            t: 0,
            pactBonuses: [{ pact: 'p', modifiers: [{ stage: 'additive', field: 'r0', value: 1 }] }],
            autoClicksPerSec: 2,
          },
        ],
      },
    })
    // 2 base + 1 pact + 2 gifted clicks of 1 = 5/s.
    expect(at(run(s), 10).score).toBeCloseTo(50, 9)
  })

  it("credits the player's own auto-clicker beside gifted clicks", () => {
    const auto: ModeDefinition = {
      ...mode,
      effects: [...(mode.effects ?? []), { type: 'autoClick', clicksPerSec: 3 }],
    }
    const s = strat([], {
      incoming: { strikes: [], inbound: [{ t: 0, autoClicksPerSec: 2 }] },
    })
    // 2 base + (3 own + 2 gifted) clicks of 1 = 7/s.
    const result = run(s, 'timestamps', auto)
    expect(at(result, 10).score).toBeCloseTo(70, 9)
  })

  it("rewinds this run's own stockpile for an incoming rewind, at the logged power", () => {
    const REWIND = 'rewind'
    const withRewind: ModeDefinition = {
      ...mode,
      attacks: [
        ...mode.attacks,
        {
          id: REWIND,
          kind: 'active',
          prepareTimeSec: 1,
          prepareCost: { r0: { baseCost: 1 } },
          effects: [{ type: 'revertResources', seconds: 4 }],
        },
      ],
      flavors: mode.flavors.map((f) => ({
        ...f,
        attacks: [...f.attacks, { id: REWIND, name: 'Rewind', icon: '⏪', description: '' }],
      })),
    }
    const rewindAt = (power: number) =>
      strat([], {
        incoming: {
          strikes: [{ t: 10, attack: REWIND, power, held: { resources: {}, generators: {} } }],
          inbound: [],
        },
      })
    // 2 r0/s: 20 held at 10s goes back to the 12 held at 6s; score keeps all 20.
    const result = run(rewindAt(1), 'timestamps', withRewind)
    expect(at(result, 10).resources.r0).toBeCloseTo(12, 9)
    expect(at(result, 10).score).toBeCloseTo(20, 9)
    // Power 2 reaches back 8s, to the 4 held at 2s.
    expect(at(run(rewindAt(2), 'timestamps', withRewind), 10).resources.r0).toBeCloseTo(4, 9)
  })

  it('lands every incoming strike, even one that takes nothing', () => {
    // Each still counts as an attack suffered, which gates defensive nodes.
    const s = strat([], {
      incoming: { strikes: [strike(0, 1, 0), strike(1, 1, 0)], inbound: [] },
    })
    const result = run(s)
    expect(result.events.filter((e) => e.kind === 'hit')).toHaveLength(2)
  })
})

// ─── Match log → strategy ────────────────────────────────────────────

function makeLog(): MatchLog {
  const empty = { actions: [], clicks: [], strikes: [], inbound: [], samples: [] }
  return {
    version: 1,
    mode: 'test',
    matchId: 'abcdef1234567890',
    goal: { type: 'timed', label: '⏱ Timed', durationSec: 20 },
    durationSec: 20,
    result: { winner: 0, reason: 'complete', scores: [40, 30] },
    players: [
      {
        ...empty,
        bot: false,
        actions: [{ t: 2.5, kind: 'buy', upgradeId: 'cA' }],
        clicks: [{ t: 1, resource: 'r0', count: 3 }],
        strikes: [strike(6, 1, 40)],
      },
      {
        ...empty,
        bot: true,
        actions: [{ t: 5, kind: 'activate_attack', attackId: RAID }],
        strikes: [strike(6, 1.5, 12)],
        inbound: [{ t: 3, autoClicksPerSec: 1 }],
      },
    ],
  }
}

describe('matchLogToStrategy', () => {
  it("replays a seat's actions at their times, with the opponent's strikes as incoming", () => {
    const log = makeLog()
    expect(matchLogToStrategy(log, 0)).toEqual({
      version: 1,
      name: 'abcdef12 P1',
      mode: 'test',
      actions: [{ kind: 'buy', upgradeId: 'cA', at: 2.5 }],
      clicks: log.players[0].clicks,
      outcomes: log.players[0].strikes,
      incoming: { strikes: log.players[1].strikes, inbound: [] },
    })
  })

  it('takes the other seat from the other side', () => {
    const log = makeLog()
    const strategy = matchLogToStrategy(log, 1)
    expect(strategy.name).toBe('abcdef12 bot')
    expect(strategy.actions).toEqual([{ kind: 'activate_attack', attackId: RAID, at: 5 }])
    expect(strategy.clicks).toBeUndefined()
    expect(strategy.incoming).toEqual({
      strikes: log.players[0].strikes,
      inbound: log.players[1].inbound,
    })
  })
})

describe('compareReplay', () => {
  it('reports the largest and final gap against the real samples', () => {
    const result = run(strat([]))
    // The replay earns 2/s: 20 at 10s, 40 at 20s.
    const gap = compareReplay(result, [
      { t: 0, score: 0 },
      { t: 10, score: 25 },
      { t: 20, score: 40 },
    ])
    expect(gap.maxGap).toBeCloseTo(5 / 25, 9)
    expect(gap.maxGapAtSec).toBe(10)
    expect(gap.finalGap).toBe(0)
  })
})

// ─── Save format ─────────────────────────────────────────────────────

describe('strategy format — recorded sections', () => {
  it('round-trips `at`, activations, clicks, outcomes and incoming', () => {
    const strategy = matchLogToStrategy(makeLog(), 0)
    strategy.actions.push({ kind: 'activate_pact', pactId: 'p0' })
    const parsed = parseStrategy(JSON.parse(serializeStrategy(strategy)))
    expect(parsed).toEqual(strategy)
  })

  it('reports unknown attacks and pacts against the mode', () => {
    const problems = validateStrategyForMode(
      strat([{ kind: 'activate_pact', pactId: 'nope' }], {
        outcomes: [{ ...strike(1, 1, 0), attack: 'ghost' }],
      }),
      mode,
    )
    expect(problems).toEqual([
      'action 0 (activate_pact): unknown pact "nope"',
      'strikes: unknown attack "ghost"',
    ])
  })
})

// ─── Perks ───────────────────────────────────────────────────────────

describe('simulate — perks', () => {
  // `rich` starts with the 10 r0 that g0 costs; `fast` doubles passive r0.
  const perked: ModeDefinition = {
    ...mode,
    perks: [
      { id: 'rich', start: { resources: { r0: 10 } } },
      {
        id: 'fast',
        effects: [{ type: 'baseModifier', stage: 'multiplicative', field: 'r0', value: 2 }],
      },
    ],
  }
  const buyG0 = [{ kind: 'buy_generator' as const, generatorId: 'g0' }]

  it('starts the run with the perks’ grants and effects', () => {
    expect(fireTime(run(strat(buyG0), 'asap', perked), 'gen:g0')).toBe(5)
    expect(fireTime(run(strat(buyG0, { perks: ['rich'] }), 'asap', perked), 'gen:g0')).toBe(0)
    expect(fireTime(run(strat(buyG0, { perks: ['fast'] }), 'asap', perked), 'gen:g0')).toBe(2.5)
  })

  it('carries a seat’s perks from the match log', () => {
    const log = makeLog()
    log.players[0].perks = ['rich']
    expect(matchLogToStrategy(log, 0).perks).toEqual(['rich'])
    expect(matchLogToStrategy(log, 1).perks).toBeUndefined()
  })

  it('round-trips perks through the save format, right after the mode', () => {
    const strategy = strat(buyG0, { perks: ['rich', 'fast'] })
    const json = serializeStrategy(strategy)
    expect(Object.keys(JSON.parse(json))).toEqual(['version', 'name', 'mode', 'perks', 'actions'])
    expect(parseStrategy(JSON.parse(json))).toEqual(strategy)
  })

  it('reports unknown and repeated perks against the mode', () => {
    expect(
      validateStrategyForMode(strat([], { perks: ['rich', 'ghost', 'rich'] }), perked),
    ).toEqual(['perks: unknown perk "ghost"', 'perks: "rich" listed twice'])
  })
})
