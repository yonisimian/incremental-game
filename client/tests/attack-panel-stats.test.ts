/**
 * The attack panel's derived stat line, timing chips and params-aware cost row.
 *
 * Node tier, not DOM: the panel renders by assigning one `innerHTML` string, so
 * a stub container is enough to fail truthfully — a happy-dom mount would only
 * re-test string rendering (see testing.instructions.md).
 *
 * The test tree authors no `attackStat` node, so this file
 * re-registers `test` with a few synthetic stat upgrades bolted on. Vitest
 * isolates test files, so the augmented registration cannot leak into any other
 * suite.
 */

import { describe, expect, it } from 'vitest'
import {
  COUNTDOWN_SEC,
  ROUND_DURATION_SEC,
  createInitialState,
  getAttackPrepareCost,
  getModeDefinition,
  NEUTRAL_ATTACK_PARAMS,
  registerMode,
} from '@game/shared'
import type { UpgradeDefinition } from '@game/shared'
import type { GameState } from '../src/game.js'
import { attackPanel } from '../src/ui/panels/attack-panel.js'
import { formatNumber } from '../src/ui/format-number.js'

// ─── Mode with synthetic stat upgrades ───────────────────────────────

/** An `attackStat` upgrade over a0 (unless `params` names another), buyable up to three times. */
function statUpgrade(id: string, params: Record<string, unknown>): UpgradeDefinition {
  return {
    id,
    cost: [{ r0: { baseCost: 0 } }],
    purchaseLimit: 3,
    effects: [{ type: 'attackStat', attack: 'a0', ...params }],
  }
}

const POWER_UP = statUpgrade('t-power', { stat: 'power', op: 'mult', value: 2 })
const CHEAPER = statUpgrade('t-cheap', { stat: 'prepareCost', op: 'mult', value: 0.5 })
const FASTER = statUpgrade('t-fast', { stat: 'prepareTime', op: 'mult', value: 0.5 })
/** The absolute op: one literal second off the delay, per level. */
const SOONER = statUpgrade('t-sooner', { stat: 'prepareTime', op: 'offset', value: -1 })

const base = getModeDefinition('test')
/** A power buff aimed at the tree's first passive attack. */
const PASSIVE_POWER = statUpgrade('t-passive-power', {
  attack: base.attacks.find((a) => a.kind === 'passive')!.id,
  stat: 'power',
  op: 'mult',
  value: 2,
})

registerMode('test', {
  ...base,
  upgrades: [...base.upgrades, POWER_UP, CHEAPER, FASTER, SOONER, PASSIVE_POWER],
})
const modeDef = getModeDefinition('test')

const panelUpgrade = modeDef.upgrades.find((u) =>
  u.effects?.some((e) => e.type === 'panelUnlock' && (e as { panel?: string }).panel === 'attack'),
)!
const a0Upgrade = modeDef.upgrades.find((u) =>
  u.effects?.some((e) => e.type === 'unlockAttack' && (e as { attack?: string }).attack === 'a0'),
)!

/** The first passive attack the tree declares, and the upgrade that unlocks it. */
const passiveAttack = modeDef.attacks.find((a) => a.kind === 'passive')!
const passiveUpgrade = modeDef.upgrades.find((u) =>
  u.effects?.some(
    (e) => e.type === 'unlockAttack' && (e as { attack?: string }).attack === passiveAttack.id,
  ),
)!

const a0 = modeDef.attacks.find((a) => a.id === 'a0')!

/** a0's authored Wood prepare cost, read from the tree rather than pinned here. */
const a0Cost = getAttackPrepareCost(a0, NEUTRAL_ATTACK_PARAMS).r0

/** a0's authored strike delay and rest. */
const a0Delay = a0.prepareTimeSec!
const a0Rest = a0.cooldownSec!

/** A timing chip as the card spells it: `⏳ 3s`. */
const ICON = { prepare: '⏳', duration: '⏱️', cooldown: '❄️' } as const
type Timing = keyof typeof ICON

/** The `kind` timing chip in `html` (first match), or `undefined` when there is none. */
function chipOf(html: string, kind: Timing): { text: string; changed: boolean } | undefined {
  const m = new RegExp(`<span class="([^"]*)" data-timing="${kind}"[^>]*>([^<]*)</span>`).exec(html)
  return m ? { text: m[2], changed: m[1].includes('timing-chip--changed') } : undefined
}

/** The chip text for `seconds` of `kind`, at one decimal, trailing zeros trimmed. */
const chipText = (kind: Timing, seconds: number): string =>
  `${ICON[kind]} ${String(Math.round(seconds * 10) / 10)}s`

/** A playing state with the attack panel + a0 unlocked, `wood` held, `stats` owned. */
function makeState(wood: number, stats: Record<string, number> = {}): GameState {
  const player = createInitialState(modeDef)
  player.resources.r0 = wood
  player.upgrades[panelUpgrade.id] = 1
  player.upgrades[a0Upgrade.id] = 1
  Object.assign(player.upgrades, stats)
  return {
    screen: 'playing',
    mode: 'test',
    goal: { type: 'timed', label: '⏱ Timed', durationSec: ROUND_DURATION_SEC },
    player,
    opponent: { score: 0, resources: {}, rates: {} },
    opponentPurchaseFeed: [],
    incomingAttacks: [],
    pactBonuses: [],
    opponentPacts: [],
    opponentPactWindows: [],
    incomingAutoClicksPerSec: 0,
    debuffs: [],
    timeLeft: ROUND_DURATION_SEC,
    paused: false,
    resigning: false,
    vsBot: false,
    matchId: 'test-match',
    seatToken: null,
    upgrades: modeDef.upgrades,
    countdown: COUNTDOWN_SEC,
    endData: null,
    playerName: '',
    quickGoal: 'random',
    queuedGoal: null,
    opponentName: '',
    roomCode: null,
    roomSettings: null,
    roomPlayers: [],
    isRoomCreator: false,
    roomSeatToken: null,
    roomOpponentAway: false,
    serverActiveRooms: 0,
    onlinePlayers: 0,
    queuedGoals: [],
    roomError: null,
    publicRooms: null,
  }
}

function renderHtml(state: GameState): string {
  const container = { innerHTML: '' } as HTMLElement
  attackPanel.render(container, state)
  return container.innerHTML
}

// ─── Tests ───────────────────────────────────────────────────────────

describe('attackPanel — attackStat reporting', () => {
  it('shows no derived line while no stat upgrade is owned', () => {
    const html = renderHtml(makeState(a0Cost))
    expect(html).toContain('data-attack="a0"')
    expect(html).not.toContain('attack-stats')
    expect(html).not.toContain('Power ×')
  })

  it('reports a power buff as its own line, compounded by owned count', () => {
    expect(renderHtml(makeState(a0Cost, { 't-power': 1 }))).toContain('Power ×2')
    expect(renderHtml(makeState(a0Cost, { 't-power': 3 }))).toContain('Power ×8')
  })

  it('reports the delay as resolved seconds, and never a cost factor (the cost row has it)', () => {
    const html = renderHtml(makeState(a0Cost, { 't-fast': 1, 't-cheap': 1 }))
    expect(chipOf(html, 'prepare')).toEqual({
      text: chipText('prepare', a0Delay / 2),
      changed: true,
    })
    expect(html).not.toContain('attack-stats')
    expect(html).not.toContain('Cost ×')
  })

  it('reports an offset in the seconds it removes, not as a factor', () => {
    // The whole point of the absolute op: one level is one second, and the card
    // says so — a multiplier could not express it.
    const prep = (stats: Record<string, number>): string | undefined =>
      chipOf(renderHtml(makeState(a0Cost, stats)), 'prepare')?.text
    expect(prep({ 't-sooner': 1 })).toBe(chipText('prepare', a0Delay - 1))
    expect(prep({ 't-sooner': 2 })).toBe(chipText('prepare', a0Delay - 2))
    // Scaled first, then shifted — the same order the server stamps.
    expect(prep({ 't-fast': 1, 't-sooner': 1 })).toBe(chipText('prepare', a0Delay / 2 - 1))
  })

  it('quotes the discounted price in the cost row', () => {
    const full = renderHtml(makeState(a0Cost * 4))
    const halved = renderHtml(makeState(a0Cost * 4, { 't-cheap': 1 }))
    expect(full).toContain(`>${formatNumber(a0Cost)} `)
    expect(halved).toContain(`>${formatNumber(a0Cost / 2)} `)
    expect(halved).not.toContain(`>${formatNumber(a0Cost)} `)
  })

  it('reports power on a passive card', () => {
    const state = makeState(a0Cost, {
      [passiveUpgrade.id]: 1,
      't-passive-power': 1,
    })
    const html = renderHtml(state)
    const passiveCard = html.slice(html.indexOf('Passive'))
    expect(passiveCard).toContain('Power ×2')
    // Never activated, so no timing to quote.
    expect(passiveCard).not.toContain('timing-chip')
  })

  it('enables the button at a price only the discount makes affordable', () => {
    // Half the authored cost held: blocked at the authored price, armed at the
    // discounted one — the panel and `attackBlockReason` agreeing on one figure.
    const broke = renderHtml(makeState(a0Cost / 2))
    expect(broke).toContain(`${formatNumber(a0Cost / 2)}</span>/${formatNumber(a0Cost)} `)
    expect(broke).toContain('disabled')

    const discounted = renderHtml(makeState(a0Cost / 2, { 't-cheap': 1 }))
    expect(discounted).not.toContain('attack-status--blocked')
    expect(discounted).toContain('attack-cost')
  })
})

// ─── Timing chips ────────────────────────────────────────────────────

describe('attackPanel — timing chips', () => {
  it('quotes the authored timings while idle, unmarked, with no stat upgrade owned', () => {
    const html = renderHtml(makeState(a0Cost))
    expect(chipOf(html, 'prepare')).toEqual({ text: chipText('prepare', a0Delay), changed: false })
    expect(chipOf(html, 'cooldown')).toEqual({ text: chipText('cooldown', a0Rest), changed: false })
    expect(html).not.toContain('timing-chip--changed')
  })

  it('shows only the timings the attack has: a0 opens no window', () => {
    expect(a0.durationSec).toBeUndefined()
    expect(chipOf(renderHtml(makeState(a0Cost)), 'duration')).toBeUndefined()
  })

  it('quotes no prepare time for an instant strike, nor a cooldown for one that never rests', () => {
    registerMode('test', {
      ...modeDef,
      attacks: modeDef.attacks.map((a) =>
        a.id === 'a0' ? { ...a, prepareTimeSec: undefined, cooldownSec: undefined } : a,
      ),
    })
    try {
      expect(renderHtml(makeState(a0Cost))).not.toContain('timing-chip')
    } finally {
      registerMode('test', modeDef)
    }
  })

  it('keeps the chips beside the live countdown while preparing and cooling', () => {
    const preparing = makeState(a0Cost)
    preparing.player.meta.gameSec = 10
    preparing.player.pendingAttacks = [{ attack: 'a0', readyAtSec: 12, stealthPoints: 1 }]
    const prepHtml = renderHtml(preparing)
    expect(prepHtml).toContain('Striking in 2.0s')
    expect(chipOf(prepHtml, 'prepare')?.text).toBe(chipText('prepare', a0Delay))

    const cooling = makeState(a0Cost)
    cooling.player.meta.gameSec = 10
    cooling.player.cooldowns = [{ kind: 'attack', id: 'a0', untilSec: 15 }]
    const coolHtml = renderHtml(cooling)
    expect(coolHtml).toContain('Ready in 5.0s')
    expect(chipOf(coolHtml, 'cooldown')?.text).toBe(chipText('cooldown', a0Rest))
  })

  it('names the authored value in a changed chip’s tooltip', () => {
    const html = renderHtml(makeState(a0Cost, { 't-fast': 1 }))
    expect(html).toContain(
      `title="Prepare time ${String(a0Delay / 2)}s, ${String(a0Delay)}s before upgrades"`,
    )
  })
})

// ─── Debuff windows ──────────────────────────────────────────────────

describe('attackPanel — debuff window status', () => {
  /** `makeState`, at `gameSec`, with a0's window open until `expiresAtSec`. */
  function windowState(gameSec: number, expiresAtSec: number): GameState {
    const state = makeState(a0Cost * 4)
    state.player.meta.gameSec = gameSec
    state.player.activeDebuffs = [{ attack: 'a0', expiresAtSec }]
    return state
  }

  /** The a0 card alone, so a passive card's markup can't satisfy an assertion. */
  const a0Card = (html: string): string => {
    const start = html.indexOf('data-attack="a0"')
    const end = html.indexOf('</li>', start)
    return html.slice(start, end)
  }

  it('shows the remaining window and disables the button while it is open', () => {
    const card = a0Card(renderHtml(windowState(10, 17.4)))
    expect(card).toContain('Active for 7.4s')
    expect(card).toContain('attack-status--active')
    expect(card).toContain('attack-btn active')
    expect(card).toContain('disabled')
    // The window replaces the price, as the preparing countdown does.
    expect(card).not.toContain('attack-cost')
    expect(card).not.toContain('attack-status--blocked')
  })

  it('goes back to quoting the price once the window has closed', () => {
    const card = a0Card(renderHtml(windowState(17.4, 17.4)))
    expect(card).not.toContain('Active for')
    expect(card).not.toContain('disabled')
    expect(card).toContain('attack-cost')
  })

  it('lets the preparing countdown win over an open window from the same attack', () => {
    // Can't happen in play (an open window blocks activation), but the order
    // is part of the contract: a pending strike is the more urgent state.
    const state = windowState(10, 17.4)
    state.player.pendingAttacks.push({ attack: 'a0', readyAtSec: 12, stealthPoints: 1 })
    const card = a0Card(renderHtml(state))
    expect(card).toContain('Striking in 2.0s')
    expect(card).not.toContain('Active for')
  })

  it('quotes the window as a chip, marked once a stat stretches it', () => {
    // a0 is a steal with no window, so the line stays off until the attack
    // authors one — patch a duration in and hand the player a duration stat.
    const patched = {
      ...modeDef,
      attacks: modeDef.attacks.map((a) =>
        a.id === 'a0'
          ? {
              ...a,
              durationSec: 10,
              effects: [
                ...(a.effects ?? []),
                {
                  type: 'enemyProductionModifier',
                  stage: 'multiplicative',
                  field: 'r0',
                  value: 0.5,
                },
              ],
            }
          : a,
      ),
      upgrades: [
        ...modeDef.upgrades,
        statUpgrade('t-longer', { stat: 'duration', op: 'mult', value: 1.5 }),
      ],
    }
    registerMode('test', patched)
    try {
      const window = (stats: Record<string, number> = {}) =>
        chipOf(renderHtml(makeState(a0Cost, stats)), 'duration')
      expect(window()).toEqual({ text: chipText('duration', 10), changed: false })
      expect(window({ 't-longer': 1 })).toEqual({ text: chipText('duration', 15), changed: true })
      expect(window({ 't-longer': 2 })).toEqual({ text: chipText('duration', 22.5), changed: true })
    } finally {
      registerMode('test', modeDef)
    }
  })
})

describe('attackPanel — cooldown status', () => {
  /** `makeState`, at `gameSec`, with a0 resting until `untilSec`. */
  function restingState(gameSec: number, untilSec: number): GameState {
    const state = makeState(a0Cost * 4)
    state.player.meta.gameSec = gameSec
    state.player.cooldowns = [{ kind: 'attack', id: 'a0', untilSec }]
    return state
  }

  const a0Card = (html: string): string => {
    const start = html.indexOf('data-attack="a0"')
    const end = html.indexOf('</li>', start)
    return html.slice(start, end)
  }

  it('counts down the rest and disables the button, though the player can pay', () => {
    const card = a0Card(renderHtml(restingState(10, 22.5)))
    expect(card).toContain('Ready in 12.5s')
    expect(card).toContain('attack-status--cooling')
    expect(card).toContain('attack-btn cooling')
    expect(card).toContain('disabled')
    expect(card).not.toContain('attack-cost')
    expect(card).not.toContain('attack-status--blocked')
  })

  it('goes back to quoting the price once the rest has lifted', () => {
    const card = a0Card(renderHtml(restingState(22.5, 22.5)))
    expect(card).not.toContain('Ready in')
    expect(card).not.toContain('disabled')
    expect(card).toContain('attack-cost')
  })

  it('shows the open window, not the rest queued behind it', () => {
    const state = restingState(10, 30)
    state.player.activeDebuffs = [{ attack: 'a0', expiresAtSec: 17.4 }]
    const card = a0Card(renderHtml(state))
    expect(card).toContain('Active for 7.4s')
    expect(card).not.toContain('Ready in')
  })

  it('quotes the cooldown as a chip, marked once a stat shortens it', () => {
    const patched = {
      ...modeDef,
      attacks: modeDef.attacks.map((a) => (a.id === 'a0' ? { ...a, cooldownSec: 20 } : a)),
      upgrades: [
        ...modeDef.upgrades,
        statUpgrade('t-rest', { stat: 'cooldown', op: 'offset', value: -4 }),
      ],
    }
    registerMode('test', patched)
    try {
      const rest = (stats: Record<string, number> = {}) =>
        chipOf(renderHtml(makeState(a0Cost, stats)), 'cooldown')
      expect(rest()).toEqual({ text: chipText('cooldown', 20), changed: false })
      expect(rest({ 't-rest': 1 })).toEqual({ text: chipText('cooldown', 16), changed: true })
      expect(rest({ 't-rest': 2 })).toEqual({ text: chipText('cooldown', 12), changed: true })
    } finally {
      registerMode('test', modeDef)
    }
  })
})

describe('attackPanel — slot cost badge', () => {
  it('shows ◼ N for a weighted attack of a capped kind, and nothing at weight 1', () => {
    expect(renderHtml(makeState(a0Cost))).not.toContain('slot-cost')
    registerMode('test', {
      ...modeDef,
      attacks: modeDef.attacks.map((a) => (a.id === 'a0' ? { ...a, slotCost: 2 } : a)),
    })
    try {
      // The test tree caps active attacks, so the weight shows.
      expect(renderHtml(makeState(a0Cost))).toContain(
        '<span class="slot-cost" title="Takes 2 active slots">◼ 2</span>',
      )
    } finally {
      registerMode('test', modeDef)
    }
  })

  it('hides the weight when the mode does not cap the kind', () => {
    registerMode('test', {
      ...modeDef,
      effects: (modeDef.effects ?? []).filter((e) => e.type !== 'attackSlots'),
      upgrades: modeDef.upgrades.map((u) => ({
        ...u,
        effects: u.effects?.filter((e) => e.type !== 'attackSlots'),
      })),
      attacks: modeDef.attacks.map((a) => (a.id === 'a0' ? { ...a, slotCost: 2 } : a)),
    })
    try {
      expect(renderHtml(makeState(a0Cost))).not.toContain('slot-cost')
    } finally {
      registerMode('test', modeDef)
    }
  })
})
