// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  COUNTDOWN_SEC,
  ROUND_DURATION_SEC,
  getModeDefinition,
  registerMode,
  type Modifier,
  type PlayerState,
} from '@game/shared'
import type { GameState } from '../src/game.js'
import { roundStats } from '../src/stats/round-stats.js'
import { dataPanel } from '../src/ui/panels/data-panel.js'

// `sc-unlock` grants +1 clickIncome, so an un-debuffed click is worth 1.
function makeTestModeState(debuffs: Modifier[] = []): GameState {
  const goal = { type: 'timed' as const, label: '⏱ Timed', durationSec: ROUND_DURATION_SEC }
  return {
    screen: 'playing',
    mode: 'test',
    goal,
    player: {
      score: 0,
      resources: { r0: 0, r1: 0 },
      upgrades: { 'sc-unlock': 1 },
      generators: {},
      pendingAttacks: [],
      meta: { highlight: 'r0' },
    },
    opponent: { score: 0, resources: {}, rates: {} },
    opponentPurchaseFeed: [],
    debuffs,
    incomingAttacks: [],
    pactBonuses: [],
    opponentPacts: [],
    opponentPactWindows: [],
    incomingAutoClicksPerSec: 0,
    timeLeft: ROUND_DURATION_SEC,
    paused: false,
    vsBot: false,
    matchId: 'test-match',
    upgrades: [],
    countdown: COUNTDOWN_SEC,
    endData: null,
    playerName: '',
    opponentName: '',
    roomCode: null,
    roomSettings: null,
    roomPlayers: [],
    isRoomCreator: false,
    serverActiveRooms: 0,
    roomError: null,
  } as unknown as GameState
}

function render(state: GameState): HTMLElement {
  // One panel per document: the panel finds its elements by id.
  document.body.innerHTML = ''
  const container = document.createElement('div')
  document.body.appendChild(container)
  dataPanel.render(container, state)
  return container
}

afterEach(() => {
  document.body.innerHTML = ''
})

/** The `.data-section` card holding element `id`. */
function sectionOf(el: HTMLElement, id: string): HTMLElement {
  return el.querySelector(`#${id}`)!.closest<HTMLElement>('.data-section')!
}

/** A test-mode state owning `upgrades` (on top of `sc-unlock`), its clock at `gameSec`. */
function withUpgrades(
  upgrades: Record<string, number>,
  gameSec = 0,
  player: Partial<PlayerState> = {},
): GameState {
  const state = makeTestModeState()
  state.player = {
    ...state.player,
    ...player,
    upgrades: { ...state.player.upgrades, ...upgrades },
    meta: { ...state.player.meta, gameSec, ...player.meta },
  }
  return state
}

/** Run `fn` with the test mode stripped of its attacks and pacts. */
function withoutAttacksOrPacts(fn: () => void): void {
  const modeDef = getModeDefinition('test')
  registerMode('test', { ...modeDef, attacks: [], pacts: [] })
  try {
    fn()
  } finally {
    registerMode('test', modeDef)
  }
}

/** The first row of the per-item list `listId`. */
function firstRow(el: HTMLElement, listId: string): HTMLElement {
  return el.querySelector<HTMLElement>(`#${listId} .data-item`)!
}

describe('data panel — per-click income display', () => {
  it('shows a plain figure when no debuff is active', () => {
    const el = render(makeTestModeState()).querySelector('#data-click-income')!
    expect(el.textContent).toBe('1')
    expect(el.querySelector('.data-value-debuffed')).toBeNull()
    expect(el.querySelector('.data-value-base')).toBeNull()
  })

  it('shows the debuffed figure in red with the un-debuffed value in parentheses', () => {
    const debuffs: Modifier[] = [{ stage: 'multiplicative', field: 'clickIncome', value: 0.5 }]
    const el = render(makeTestModeState(debuffs)).querySelector('#data-click-income')!
    const debuffed = el.querySelector('.data-value-debuffed')
    const base = el.querySelector('.data-value-base')
    expect(debuffed?.textContent).toBe('0.5')
    expect(base?.textContent).toBe('(1)')
  })

  it('reflects a flat (additive) click debuff, flooring the figure at 0', () => {
    // `less-click-power-add` is a −2 additive clickIncome debuff; against a base
    // of 1 it floors the credit to 0, still shown as debuffed 0 vs base (1).
    const debuffs: Modifier[] = [{ stage: 'additive', field: 'clickIncome', value: -2 }]
    const el = render(makeTestModeState(debuffs)).querySelector('#data-click-income')!
    expect(el.querySelector('.data-value-debuffed')?.textContent).toBe('0')
    expect(el.querySelector('.data-value-base')?.textContent).toBe('(1)')
  })
})

describe('data panel — auto-clicks', () => {
  it('shows the own auto-click rate only to a player who has one', () => {
    const stat = (): HTMLElement =>
      render(makeTestModeState()).querySelector<HTMLElement>('#data-click-auto-stat')!
    expect(stat().hidden).toBe(true)

    const base = getModeDefinition('test')
    registerMode('test', {
      ...base,
      effects: [...(base.effects ?? []), { type: 'autoClick', clicksPerSec: 2.5 }],
    })
    try {
      const el = stat()
      expect(el.hidden).toBe(false)
      expect(el.querySelector('#data-click-auto')!.textContent).toBe('2.5/s')
    } finally {
      registerMode('test', base)
    }
  })
})

describe('data panel — highlight on clicks', () => {
  const HIGHLIGHT = { 'sh-unlock': 1 }
  const HAND = { 'sh-unlock': 1, 'sh-clicks': 1 }

  it('reports the highlight on production', () => {
    const el = render(withUpgrades(HIGHLIGHT))
    expect(el.querySelector('#data-hl-current')!.textContent).toBe('🪵 Wood')
    expect(el.querySelector('#data-click-income')!.textContent).toBe('1')
  })

  it('reports the highlight on every click, even while released', () => {
    const el = render(withUpgrades(HAND, 0, { meta: { highlight: null } }))
    expect(el.querySelector('#data-hl-current')!.textContent).toBe('👆 Every click')
    expect(el.querySelector('#data-hl-mult')!.textContent).toBe('×2')
    expect(el.querySelector('#data-click-income')!.textContent).toBe('2')
  })

  it('shows an incoming highlight debuff on the per-click figure', () => {
    const state = withUpgrades(HAND)
    state.debuffs = [{ stage: 'multiplicative', field: 'highlightFactor', value: 0.5 }]
    const el = render(state).querySelector('#data-click-income')!
    expect(el.querySelector('.data-value-debuffed')?.textContent).toBe('1.5')
    expect(el.querySelector('.data-value-base')?.textContent).toBe('(2)')
  })
})

describe('data panel — highlight surge', () => {
  /** The highlight unlocked and a Flare bought at game second 10. */
  const flare = (gameSec: number): GameState =>
    withUpgrades({ 'sh-unlock': 1, 'sh-flare': 1 }, gameSec, {
      meta: { purchaseTimes: { 'sh-flare': [10] } },
    })

  it('lists an open surge with its countdown and folds it into the multiplier', () => {
    const el = render(flare(25))
    expect(el.querySelector<HTMLElement>('#data-surge')!.hidden).toBe(false)
    const row = el.querySelector('#data-surge-list .data-bonus-row')!
    expect(row.querySelector('.data-bonus-name')!.textContent).toBe('🎇 Flare')
    expect(row.querySelector('.data-bonus-value')!.textContent).toBe('×10 for 45.0s')
    expect(row.querySelector<HTMLElement>('[data-until]')!.dataset.until).toBe('70')
    expect(el.querySelector('#data-hl-mult')!.textContent).toBe('×20')
    // Its live worth also shows among the live bonuses.
    expect(el.querySelector('#data-bonus-list')!.textContent).toContain('🎇 Flare')
  })

  it('hides the block once the window closes', () => {
    const el = render(flare(25))
    dataPanel.update?.(flare(70))
    expect(el.querySelector<HTMLElement>('#data-surge')!.hidden).toBe(true)
    expect(el.querySelector('#data-hl-mult')!.textContent).toBe('×2')
  })
})

describe('data panel — attacks section', () => {
  beforeEach(() => {
    roundStats.reset()
  })

  it('is hidden until the attack tab unlocks or an enemy strike lands', () => {
    expect(sectionOf(render(makeTestModeState()), 'data-attacks').style.display).toBe('none')
    const hit = withUpgrades({}, 0, { meta: { attacksSuffered: 1 } })
    const el = render(hit)
    expect(sectionOf(el, 'data-attacks').style.display).toBe('')
    // Being hit shows the incoming block, not the slots of a system not yet researched.
    expect(el.querySelector('#data-atk-slots')?.hasAttribute('hidden')).toBe(true)
    expect(el.querySelector('#data-atk-own')?.hasAttribute('hidden')).toBe(true)
  })

  it('reads a malformed strike count as none', () => {
    const el = render(withUpgrades({ 'a-unlock': 1 }, 0, { meta: { attacksSuffered: 'x' } }))
    expect(el.querySelector('#data-atk-in-strikes')?.textContent).toBe('0')
  })

  it('shows for enemy cost inflation alone, listing it as on the player now', () => {
    const state = withUpgrades({}, 0, {
      incomingCostFactors: [{ scope: 'upgrade', costFactor: 1.25 }],
    })
    const el = render(state)
    expect(sectionOf(el, 'data-attacks').style.display).toBe('')
    const now = el.querySelector('#data-atk-now')!.textContent.replace(/\s+/g, ' ')
    expect(now).toContain('💸 upgrades +25% cost')
  })

  it('shows for an enemy refund cut alone, listing it as on the player now', () => {
    const el = render(withUpgrades({}, 0, { incomingRefundFactor: 0.5 }))
    expect(sectionOf(el, 'data-attacks').style.display).toBe('')
    const now = el.querySelector('#data-atk-now')!.textContent.replace(/\s+/g, ' ')
    expect(now).toContain('🪙 Generator refunds −50% refund')
  })

  it('is left out of a mode without attacks, even with nothing gating the tab', () => {
    withoutAttacksOrPacts(() => {
      const el = render(withUpgrades({}, 0, { meta: { attacksSuffered: 1 } }))
      expect(el.querySelector('#data-attacks')).toBeNull()
      expect(el.querySelector('#data-pacts')).toBeNull()
    })
  })

  it('shows weighted slots and one row per held attack', () => {
    // `node` unlocks a0 (active), `node-3` unlocks a2 (passive).
    const el = render(withUpgrades({ 'a-unlock': 1, node: 1, 'node-3': 1 }))
    expect(sectionOf(el, 'data-attacks').style.display).toBe('')
    expect(el.querySelector('#data-atk-slots-active')?.textContent).toBe('1 / 3')
    expect(el.querySelector('#data-atk-slots-passive')?.textContent).toBe('1 / 4')
    expect(el.querySelectorAll('#data-atk-list .data-item')).toHaveLength(2)
  })

  it('reports an active attack cooling down, its resolved stats and its haul', () => {
    const a0 = getModeDefinition('test').attacks.find((a) => a.id === 'a0')!
    roundStats.recordAttackEvents([
      { attack: 'a0', direction: 'outgoing', kind: 'resource', resource: 'r0', amount: 120, t: 6 },
    ])
    const state = withUpgrades({ 'a-unlock': 1, node: 1 }, 8, {
      cooldowns: [{ kind: 'attack', id: 'a0', untilSec: 16 }],
    })
    const row = firstRow(render(state), 'data-atk-list')
    expect(row.querySelector('.data-item-status')?.textContent).toBe('Ready in 8.0s')
    const details = [...row.querySelectorAll('.data-item-detail')].map((d) => d.textContent)
    expect(details[0]).toContain(`prep ${a0.prepareTimeSec}s`)
    expect(details[0]).toContain(`stealth ${a0.stealthPoints}`)
    expect(details[0]).toContain(`cooldown ${a0.cooldownSec}s`)
    expect(details[1]).toMatch(/^1 strike · stole 120 /)
  })

  it('shows the perception held, and hides it while none is', () => {
    const hit = { meta: { attacksSuffered: 1 } }
    const perception = (el: HTMLElement) => el.querySelector<HTMLElement>('#data-atk-perception')!
    expect(perception(render(withUpgrades({}, 0, hit))).hidden).toBe(true)
    const el = render(withUpgrades({ 'd-alert': 1, 'd-as': 2 }, 0, hit))
    expect(perception(el).hidden).toBe(false)
    expect(el.querySelector('#data-atk-perception-value')?.textContent).toBe('14')
  })

  it("reports what a rewind's strikes took and gave back", () => {
    const unlock = getModeDefinition('test').upgrades.find((u) =>
      u.effects?.some((e) => e.type === 'unlockAttack' && e.attack === 'rewind'),
    )!
    roundStats.recordAttackEvents([
      {
        attack: 'rewind',
        direction: 'outgoing',
        kind: 'revert',
        lookbackSec: 10,
        lost: { r0: 300 },
        gained: { r1: 4 },
        t: 12,
      },
    ])
    const row = firstRow(
      render(withUpgrades({ 'a-unlock': 1, [unlock.id]: 1 }, 14)),
      'data-atk-list',
    )
    const details = [...row.querySelectorAll('.data-item-detail')].map((d) => d.textContent)
    expect(details[1]).toMatch(/^1 strike · rewound away 300 \S+ · gave back 4 /)
  })

  it('reports incoming totals and the debuffs and locks on the player now', () => {
    roundStats.recordAttackEvents([
      { attack: 'a1', direction: 'incoming', kind: 'resource', resource: 'r1', amount: 40, t: 3 },
      // A rewind's loss counts as lost too.
      {
        attack: 'rewind',
        direction: 'incoming',
        kind: 'revert',
        lookbackSec: 10,
        lost: { r1: 2 },
        gained: {},
        t: 4,
      },
    ])
    const state = withUpgrades({ 'a-unlock': 1 }, 5, {
      meta: { attacksSuffered: 2 },
      incomingPurchaseLocks: [{ scope: 'generator', untilSec: 9 }],
    })
    state.debuffs = [{ stage: 'multiplicative', field: 'clickIncome', value: 0.5 }]
    const el = render(state)
    expect(el.querySelector('#data-atk-in-strikes')?.textContent).toBe('2')
    expect(el.querySelector('#data-atk-in-lost-r1')?.textContent).toBe('42')
    expect(el.querySelector('#data-atk-in-lost-r0')?.textContent).toBe('0')
    const now = el.querySelector('#data-atk-now')!.textContent.replace(/\s+/g, ' ')
    expect(now).toContain('per click ×0.5')
    expect(now).toContain('🔒 generators 4.0s')
  })
})

describe('data panel — pacts section', () => {
  beforeEach(() => {
    roundStats.reset()
  })

  it('is hidden until the relations tab unlocks or an enemy treaty reaches the player', () => {
    expect(sectionOf(render(makeTestModeState()), 'data-pacts').style.display).toBe('none')
    const reached = makeTestModeState()
    reached.opponentPacts = ['p1']
    expect(sectionOf(render(reached), 'data-pacts').style.display).toBe('')
  })

  it('shows what a passive pact is worth now', () => {
    const state = withUpgrades({ 'ir-unlock': 1, 'pact-node': 1 })
    state.pactBonuses = [
      {
        pact: 'highlighted-clicks',
        modifiers: [{ stage: 'multiplicative', field: 'r0', value: 1.12 }],
      },
    ]
    const el = render(state)
    expect(el.querySelector('#data-pact-own')?.hasAttribute('hidden')).toBe(false)
    const row = firstRow(el, 'data-pact-list')
    expect(row.querySelector('.data-item-status')?.textContent).toBe('In force')
    expect(row.querySelector('.data-item-detail')?.textContent).toMatch(/^\+12% .* production$/)
  })

  it('shows an increased pact bonus as its fraction in percent', () => {
    const state = withUpgrades({ 'ir-unlock': 1, 'pact-node': 1 })
    state.pactBonuses = [
      { pact: 'highlighted-clicks', modifiers: [{ stage: 'increased', field: 'r0', value: 0.12 }] },
    ]
    const row = firstRow(render(state), 'data-pact-list')
    expect(row.querySelector('.data-item-detail')?.textContent).toMatch(/^\+12% .* production$/)
  })

  it("counts an active pact's activations, time active and spend", () => {
    const modeDef = getModeDefinition('test')
    const accord = modeDef.pacts.find((p) => p.id === 'drum-accord')!
    const opened = 2
    const expiresAtSec = opened + accord.durationSec!
    const state = withUpgrades({ 'ir-unlock': 1, 'pact-drum-accord': 1 }, opened + 5, {
      activePacts: [{ pact: 'drum-accord', opensAtSec: opened, expiresAtSec }],
    })
    roundStats.recordPactWindows(state.player)
    const row = firstRow(render(state), 'data-pact-list')
    expect(row.querySelector('.data-item-status')?.textContent).toBe(
      `Active for ${(expiresAtSec - opened - 5).toFixed(1)}s`,
    )
    expect(row.querySelector('.data-item-detail')?.textContent).toMatch(
      /^1 activation · 5s active · spent 300 /,
    )
  })

  it('counts an activation the server has not confirmed yet', () => {
    // A predicted window in the reconciled state, with no snapshot recorded.
    const modeDef = getModeDefinition('test')
    const accord = modeDef.pacts.find((p) => p.id === 'drum-accord')!
    const state = withUpgrades({ 'ir-unlock': 1, 'pact-drum-accord': 1 }, 3, {
      activePacts: [{ pact: 'drum-accord', opensAtSec: 3, expiresAtSec: 3 + accord.durationSec! }],
    })
    const row = firstRow(render(state), 'data-pact-list')
    expect(row.querySelector('.data-item-detail')?.textContent).toMatch(/^1 activation · 0s active/)
  })

  it('counts down a preparing pact and counts its activation before it opens', () => {
    const modeDef = getModeDefinition('test')
    const accord = modeDef.pacts.find((p) => p.id === 'drum-accord')!
    // Signed at 3; opens after its preparation.
    const opensAtSec = 3 + accord.prepareTimeSec!
    const state = withUpgrades({ 'ir-unlock': 1, 'pact-drum-accord': 1 }, 4, {
      activePacts: [
        { pact: 'drum-accord', opensAtSec, expiresAtSec: opensAtSec + accord.durationSec! },
      ],
    })
    const row = firstRow(render(state), 'data-pact-list')
    expect(row.querySelector('.data-item-status')?.textContent).toBe(
      `Starts in ${(opensAtSec - 4).toFixed(1)}s`,
    )
    expect(row.querySelector('.data-item-detail')?.textContent).toMatch(/^1 activation · 0s active/)
  })

  it('keeps a lapsed enemy treaty listed as ended, the section still shown', () => {
    // The window closed: the snapshot no longer carries it, but it reached them.
    roundStats.recordSharedPacts(['drum-accord'])
    const el = render(withUpgrades({}, 30))
    expect(sectionOf(el, 'data-pacts').style.display).toBe('')
    expect(
      firstRow(el, 'data-pact-shared-list').querySelector('.data-item-status')?.textContent,
    ).toBe('Ended')
  })

  it('lists the enemy treaties reaching the player, with countdowns and auto-clicks', () => {
    const state = withUpgrades({}, 5)
    state.opponentPacts = ['drum-accord']
    state.opponentPactWindows = [{ pact: 'drum-accord', opensAtSec: 0, expiresAtSec: 12 }]
    state.incomingAutoClicksPerSec = 2.5
    const el = render(state)
    expect(el.querySelector('#data-pact-own')?.hasAttribute('hidden')).toBe(true)
    expect(
      firstRow(el, 'data-pact-shared-list').querySelector('.data-item-status')?.textContent,
    ).toBe('Active for 7.0s')
    expect(el.querySelector('#data-pact-autoclicks')?.textContent).toBe('+2.5/s')
  })
})

describe('data panel — generator breakdown', () => {
  const detail = (el: HTMLElement): string =>
    el.querySelector('#data-gen-detail-r1-g1')!.textContent

  it('leaves the increased part out while a generator has none', () => {
    expect(detail(render(withUpgrades({}, 0, { generators: { g1: 2 } })))).not.toContain('inc')
  })

  it('shows a generator’s summed increased bonus', () => {
    const modeDef = getModeDefinition('test')
    registerMode('test', {
      ...modeDef,
      effects: [
        ...(modeDef.effects ?? []),
        { type: 'baseModifier', stage: 'increased', field: 'g1', value: 0.3 },
      ],
    })
    try {
      const text = detail(render(withUpgrades({}, 0, { generators: { g1: 2 } })))
      expect(text).toContain('inc +30%')
    } finally {
      registerMode('test', modeDef)
    }
  })
})

describe('data panel — sales', () => {
  it('hides the section until something is sold', () => {
    const el = render(makeTestModeState())
    expect(sectionOf(el, 'data-sales').style.display).toBe('none')
  })

  it('shows copies sold and refunds per currency, with a row per generator', () => {
    // g0 and g2 are paid in r1, g3 in r0 (see shared/test-trees/test.json).
    const el = render(
      withUpgrades({}, 0, {
        generatorSales: {
          g0: { sold: 2, refunded: 11 },
          g2: { sold: 1, refunded: 25 },
          g3: { sold: 1, refunded: 300 },
        },
      }),
    )
    expect(sectionOf(el, 'data-sales').style.display).toBe('')
    expect(el.querySelector('#data-sales-sold')!.textContent).toBe('4')
    expect(el.querySelector('#data-sales-refunded-r0')!.textContent).toBe('300')
    expect(el.querySelector('#data-sales-refunded-r1')!.textContent).toBe('36')

    const rows = el.querySelectorAll<HTMLElement>('#data-sales-list .data-item')
    expect(rows).toHaveLength(3)
    expect(rows[0].querySelector('.data-item-status')!.textContent).toBe('×2 sold')
    expect(rows[0].querySelector('.data-item-detail')!.textContent).toContain('+11')
  })
})
