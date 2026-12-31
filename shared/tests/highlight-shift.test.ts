import { describe, expect, it } from 'vitest'

import { resolveAttackStrike, shiftHighlight } from '../src/attacks.js'
import { DEFAULT_MODE, getModeDefinition, validateModeDefinition } from '../src/modes/index.js'
import type { ModeDefinition } from '../src/modes/types.js'
import { simulate } from '../src/simulation/index.js'
import type { AttackDefinition, PlayerState, UpgradeDefinition } from '../src/types.js'

// ─── Fixtures ────────────────────────────────────────────────────────
//
// Three resources, so "next in order" and "wrap round" are distinct cases, and a
// mode-level ×2 highlight so a replay can read the highlight off the rates.

const SHIFT: AttackDefinition = {
  id: 'shift',
  kind: 'active',
  prepareCost: { r0: { baseCost: 10 } },
  prepareTimeSec: 1,
  stealthPoints: 1,
  cooldownSec: 5,
  effects: [{ type: 'shiftEnemyHighlight' }],
}

/** Gates the highlight behind an upgrade, for the locked-victim case. */
const HIGHLIGHT_GATE: UpgradeDefinition = {
  id: 'sh-unlock',
  cost: [{ r0: { baseCost: 0 } }],
  purchaseLimit: 1,
  effects: [{ type: 'systemUnlock', system: 'highlight' }],
}

function makeMode(
  opts: {
    resources?: string[]
    gated?: boolean
    attack?: AttackDefinition
    upgrades?: UpgradeDefinition[]
  } = {},
): ModeDefinition {
  const resources = opts.resources ?? ['r0', 'r1', 'r2']
  const attack = opts.attack ?? SHIFT
  const upgrades = [...(opts.gated ? [HIGHLIGHT_GATE] : []), ...(opts.upgrades ?? [])]
  return {
    resources,
    scoreResource: 'r0',
    upgrades,
    goals: [{ type: 'timed', label: '⏱ Timed', durationSec: 30 }],
    effects: [
      ...resources.map((r) => ({ type: 'baseModifier', stage: 'additive', field: r, value: 1 })),
      { type: 'highlightMultiplier', multiplier: 2 },
      { type: 'unlockAttack', attack: attack.id },
    ],
    clicksEnabled: false,
    highlightEnabled: true,
    initialResources: {},
    initialMeta: { highlight: 'r0' },
    generators: [],
    attacks: [attack],
    pacts: [],
    flavors: [
      {
        id: 'test',
        displayName: 'Test',
        themeClass: 'test',
        scoreLabel: 'Score',
        showClickStats: false,
        resources: resources.map((key) => ({ key, displayName: key, icon: '🔵' })),
        upgrades: upgrades.map((u) => ({ id: u.id, name: u.id, icon: '⚙️', description: '' })),
        generators: [],
        attacks: [{ id: attack.id, name: 'Shift', icon: '🔀', description: '' }],
        pacts: [],
      },
    ],
  }
}

function makeState(highlight: string | null, overrides: Partial<PlayerState> = {}): PlayerState {
  return {
    score: 0,
    resources: { r0: 100 },
    upgrades: {},
    generators: {},
    pendingAttacks: [],
    meta: { highlight, gameSec: 10 },
    ...overrides,
  }
}

// ─── shiftHighlight ──────────────────────────────────────────────────

describe('shiftHighlight', () => {
  it('moves the highlight to the next resource in order', () => {
    const victim = makeState('r0')
    expect(shiftHighlight(victim, makeMode())).toEqual({ kind: 'highlight', from: 'r0', to: 'r1' })
    expect(victim.meta.highlight).toBe('r1')
  })

  it('wraps from the last resource to the first', () => {
    const victim = makeState('r2')
    expect(shiftHighlight(victim, makeMode())).toEqual({ kind: 'highlight', from: 'r2', to: 'r0' })
    expect(victim.meta.highlight).toBe('r0')
  })

  it('lights the first resource when nothing is highlighted', () => {
    const victim = makeState(null)
    expect(shiftHighlight(victim, makeMode())).toEqual({ kind: 'highlight', from: null, to: 'r0' })
    expect(victim.meta.highlight).toBe('r0')
  })

  it('leaves a victim whose highlight is still locked alone', () => {
    const victim = makeState('r0')
    expect(shiftHighlight(victim, makeMode({ gated: true }))).toBeNull()
    expect(victim.meta.highlight).toBe('r0')
  })

  it('moves nothing in a one-resource mode', () => {
    const victim = makeState('r0')
    expect(shiftHighlight(victim, makeMode({ resources: ['r0'] }))).toBeNull()
    expect(victim.meta.highlight).toBe('r0')
  })
})

// ─── resolveAttackStrike ─────────────────────────────────────────────

describe('resolveAttackStrike — shiftEnemyHighlight', () => {
  it("moves the victim's highlight, takes nothing, and starts the cooldown", () => {
    const mode = makeMode()
    const attacker = makeState('r2')
    const victim = makeState('r1')
    const results = resolveAttackStrike(attacker, victim, SHIFT, mode)
    expect(results).toEqual([{ kind: 'highlight', from: 'r1', to: 'r2' }])
    expect(victim.meta.highlight).toBe('r2')
    expect(attacker.meta.highlight).toBe('r2')
    expect(victim.resources).toEqual({ r0: 100 })
    expect(attacker.resources).toEqual({ r0: 100 })
    expect(attacker.activeDebuffs).toBeUndefined()
    expect(attacker.cooldowns).toEqual([{ kind: 'attack', id: 'shift', untilSec: 15 }])
  })

  it('reports nothing against a victim whose highlight is locked', () => {
    const mode = makeMode({ gated: true })
    const victim = makeState('r0')
    expect(resolveAttackStrike(makeState('r0'), victim, SHIFT, mode)).toEqual([])
    expect(victim.meta.highlight).toBe('r0')
  })
})

// ─── Authoring ───────────────────────────────────────────────────────

describe('shiftEnemyHighlight authoring', () => {
  it('is legal on an active attack', () => {
    expect(() => {
      validateModeDefinition('t', makeMode())
    }).not.toThrow()
  })

  it('is refused on a passive attack', () => {
    const passive: AttackDefinition = {
      id: 'shift',
      kind: 'passive',
      effects: [{ type: 'shiftEnemyHighlight' }],
    }
    expect(() => {
      validateModeDefinition('t', makeMode({ attack: passive }))
    }).toThrow(/shiftEnemyHighlight/)
  })

  it("refuses a 'power' stat on an attack that only shifts the highlight", () => {
    const mode = makeMode({
      upgrades: [
        {
          id: 'shift-power',
          cost: [{ r0: { baseCost: 0 } }],
          purchaseLimit: 1,
          effects: [{ type: 'attackStat', attack: 'shift', stat: 'power', op: 'mult', value: 2 }],
        },
      ],
    })
    expect(() => {
      validateModeDefinition('t', mode)
    }).toThrow(/purchase locks or highlight shifts/)
  })

  it('ships in the idler as a cheap, quick active attack', () => {
    const idler = getModeDefinition(DEFAULT_MODE)
    const attack = idler.attacks.find((a) =>
      a.effects?.some((e) => e.type === 'shiftEnemyHighlight'),
    )
    expect(attack?.kind).toBe('active')
    expect(attack?.durationSec).toBeUndefined()
    expect(idler.upgrades.some((u) => u.effects?.some((e) => e.attack === attack?.id))).toBe(true)
  })
})

// ─── Replay ──────────────────────────────────────────────────────────

describe('simulate — an incoming highlight shift', () => {
  it("moves the replayed player's highlight when the strike lands", () => {
    const mode = makeMode()
    const result = simulate(
      {
        version: 1,
        name: 't',
        mode: 'test',
        actions: [],
        incoming: {
          strikes: [{ t: 5, attack: 'shift', power: 1, held: { resources: {}, generators: {} } }],
          inbound: [],
        },
      },
      { modeDef: mode, timing: 'timestamps', goal: { kind: 'timed', durationSec: 10 } },
    )
    const before = result.snapshots.find((s) => s.timeSec > 1 && s.timeSec < 5)!
    const after = result.snapshots.find((s) => s.timeSec > 6)!
    expect(before.incomePerSec.r0).toBeCloseTo(2, 9)
    expect(before.incomePerSec.r1).toBeCloseTo(1, 9)
    expect(after.incomePerSec.r0).toBeCloseTo(1, 9)
    expect(after.incomePerSec.r1).toBeCloseTo(2, 9)
  })
})
