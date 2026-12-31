// @vitest-environment happy-dom
//
// The upgrade detail popup states why a node can't be bought. Without a reason
// a blocked node looks affordable and does nothing on click, which reads as a
// bug. DOM tier because the popup is mounted into a live host and its Buy
// button's `disabled` state is what the player actually meets.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  COUNTDOWN_SEC,
  ROUND_DURATION_SEC,
  createInitialState,
  getModeDefinition,
  registerMode,
  type UpgradeDefinition,
} from '@game/shared'
import type { GameState } from '../src/game.js'

/** The state the popup reads; swapped per test. */
let current: GameState

vi.mock('../src/game.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/game.js')>()),
  getState: () => current,
  doBuy: vi.fn(),
}))

const { openUpgradeDetail, closeUpgradeDetail, updateUpgradeDetail } =
  await import('../src/ui/upgrade-detail.js')

const base = getModeDefinition('test')
/** A finite multi-level upgrade, and a test node that adds two levels to it. */
const LEVELLED = base.upgrades.find(
  (u) => u.purchaseLimit > 1 && u.purchaseLimit !== Infinity && !u.comingSoon,
)!
const RAISER: UpgradeDefinition = {
  id: 'test-raiser',
  cost: [{}],
  purchaseLimit: 1,
  effects: [{ type: 'upgradeLimit', upgrade: LEVELLED.id, value: 2 }],
}
registerMode('test', {
  ...base,
  upgrades: [...base.upgrades, RAISER],
  effects: [
    ...(base.effects ?? []).filter((e) => e.type !== 'attackSlots'),
    { type: 'attackSlots', attackKind: 'active', value: 1 },
  ],
})
const mode = getModeDefinition('test')

function unlockOf(attack: string): string {
  return mode.upgrades.find((u) =>
    u.effects?.some((e) => e.type === 'unlockAttack' && e.attack === attack),
  )!.id
}
const panelUpgrade = mode.upgrades.find((u) =>
  u.effects?.some((e) => e.type === 'panelUnlock' && e.panel === 'attack'),
)!.id
const A0 = unlockOf('a0')
const A1 = unlockOf('a1')

function makeState(owned: Record<string, number>): GameState {
  const player = createInitialState(mode)
  player.resources.r0 = 1e6
  player.resources.r1 = 1e6
  player.upgrades[panelUpgrade] = 1
  // Late enough in the round that the attack unlocks' time gates are open.
  player.meta.gameSec = 3600
  Object.assign(player.upgrades, owned)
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
    upgrades: mode.upgrades,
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
    serverActiveRooms: 0,
    onlinePlayers: 0,
    queuedGoals: [],
    roomError: null,
    publicRooms: null,
  }
}

function lockText(): string | null | undefined {
  return document.getElementById('upgrade-detail-lock')?.textContent
}

function buyDisabled(): boolean {
  return (document.getElementById('upgrade-detail-buy') as HTMLButtonElement).disabled
}

beforeEach(() => {
  const host = document.createElement('div')
  host.id = 'tree-viewport'
  document.body.appendChild(host)
})

afterEach(() => {
  closeUpgradeDetail()
  document.body.innerHTML = ''
})

describe('upgrade detail — attack slots', () => {
  it('states the slot budget as the lock reason and disables Buy', () => {
    current = makeState({ [A0]: 1 })
    openUpgradeDetail(A1)
    expect(lockText()).toBe('No attack slots left')
    expect(buyDisabled()).toBe(true)
  })

  it('shows no lock reason and an enabled Buy while a slot is free', () => {
    current = makeState({})
    openUpgradeDetail(A1)
    expect(document.getElementById('upgrade-detail-lock')).toBeNull()
    expect(buyDisabled()).toBe(false)
  })
})

describe('upgrade detail — mutual pact the enemy signed', () => {
  // The test tree's p3 is mutual and passive; `pact-node-4` signs it.
  it('says the pact is already in force and disables Buy', () => {
    current = makeState({ 'ir-unlock': 1 })
    current.player.partnerSignedPacts = ['p3']
    openUpgradeDetail('pact-node-4')
    expect(lockText()).toBe('Signed by your opponent — already in force for you')
    expect(buyDisabled()).toBe(true)
  })
})

describe('upgrade detail — choice group', () => {
  const pick = (id: string): UpgradeDefinition => ({
    id,
    cost: [{}],
    purchaseLimit: 1,
    choiceGroup: 'fork',
  })

  it('blocks the sibling of an owned choice', () => {
    current = {
      ...makeState({ 'fork-a': 1 }),
      upgrades: [...mode.upgrades, pick('fork-a'), pick('fork-b')],
    }
    openUpgradeDetail('fork-b')
    expect(lockText()).toBe('Another choice in this group has already been selected')
    expect(buyDisabled()).toBe(true)
  })
})

describe('upgrade detail — coming soon', () => {
  const soon: UpgradeDefinition = { id: 'soon', cost: [{}], purchaseLimit: 1, comingSoon: true }

  it('says the upgrade is not available yet and disables Buy, even when free', () => {
    current = { ...makeState({}), upgrades: [...mode.upgrades, soon] }
    openUpgradeDetail(soon.id)
    expect(document.getElementById('upgrade-detail-cost')?.textContent).toContain('Coming soon')
    expect(lockText()).toBe('Not available yet — planned for a later update')
    expect(buyDisabled()).toBe(true)
  })
})

describe('upgrade detail — time prerequisite', () => {
  const timed = (
    id: string,
    prerequisites: UpgradeDefinition['prerequisites'],
  ): UpgradeDefinition => ({
    id,
    cost: [{}],
    purchaseLimit: 1,
    prerequisites,
  })
  const FIVE_MIN = { type: 'meta', key: 'gameSec', min: 300 } as const
  const atSec = (gameSec: number, owned: Record<string, number> = {}): GameState => {
    const state = makeState(owned)
    state.player.meta.gameSec = gameSec
    return state
  }
  const lockEl = (): HTMLElement => document.getElementById('upgrade-detail-lock')!

  it('counts down the time left while only the clock holds it', () => {
    current = { ...atSec(48), upgrades: [...mode.upgrades, timed('t', FIVE_MIN)] }
    openUpgradeDetail('t')
    expect(lockText()).toBe('Requires 5m of game time — unlocks in 4m 12s')
    expect(lockEl().dataset.until).toBe('300')
    expect(lockEl().dataset.countdown).toBe('Requires 5m of game time — unlocks in {duration}')
    expect(buyDisabled()).toBe(true)
  })

  it('states the requirement without a countdown while an upgrade is missing too', () => {
    const gate = { type: 'all', items: [{ type: 'upgrade', id: RAISER.id }, FIVE_MIN] } as const
    current = { ...atSec(48), upgrades: [...mode.upgrades, timed('t', gate)] }
    openUpgradeDetail('t')
    expect(lockText()).toMatch(/^Requires .+ and 5m of game time$/)
    expect(lockEl().dataset.countdown).toBeUndefined()

    // Owning the upgrade leaves only the clock, so the countdown starts.
    current = { ...atSec(48, { [RAISER.id]: 1 }), upgrades: current.upgrades }
    updateUpgradeDetail(current)
    expect(lockEl().dataset.until).toBe('300')
  })

  it('drops the lock once the clock reaches the gate', () => {
    current = { ...atSec(300), upgrades: [...mode.upgrades, timed('t', FIVE_MIN)] }
    openUpgradeDetail('t')
    expect(document.getElementById('upgrade-detail-lock')).toBeNull()
    expect(buyDisabled()).toBe(false)
  })
})

describe('upgrade detail — purchase preview', () => {
  /** A repeatable +1 to the wood base producer. */
  const BASE_BOOST = 'be-af-mr'

  function previewEl(): HTMLElement {
    return document.getElementById('upgrade-detail-preview')!
  }

  it('shows what the next level changes to base and total production', () => {
    current = makeState({})
    openUpgradeDetail(BASE_BOOST)
    expect(previewEl().hidden).toBe(false)
    const text = previewEl().textContent.replace(/\s+/g, ' ')
    expect(text).toMatch(/Base \d[\d.]* → \d[\d.]* \/s/)
    expect(text).toMatch(/Total \d[\d.]* → \d[\d.]* \/s \+\d/)
  })

  it('shows a generator boost on that generator, then the total', () => {
    // ×1.1 on the first generator, with copies owned to boost.
    current = makeState({ 'g1-g2': 1 })
    current.player.generators[mode.generators[0].id] = 4
    openUpgradeDetail('g1-mf')
    const text = previewEl().textContent.replace(/\s+/g, ' ')
    expect(text).toMatch(
      /Woodcutter \d[\d.]* → \d[\d.]* \/s \+\d[\d.]* .*Total \d[\d.]* → \d[\d.]* \/s \+\d[\d.]*%/,
    )
    // The only producing generator: an all-generators row would repeat it.
    expect(text).not.toMatch(/Generators|Base/)
  })

  it('prices a generator cost cut over the next copies', () => {
    current = makeState({ 'g1-g2': 1, 'g1-af': 1 })
    openUpgradeDetail('g1-dp')
    expect(previewEl().hidden).toBe(false)
    expect(previewEl().textContent.replace(/\s+/g, ' ')).toMatch(
      /Woodcutter Next 10 \d+ → \d+ \S+ -\d[\d.]*%/,
    )
  })

  it('tracks income while open', () => {
    current = makeState({})
    openUpgradeDetail(BASE_BOOST)
    const before = previewEl().textContent
    current.player.upgrades[BASE_BOOST] = 3
    updateUpgradeDetail(current)
    expect(previewEl().textContent).not.toBe(before)
  })

  it('hides for an upgrade that moves no production', () => {
    current = makeState({})
    openUpgradeDetail(A0)
    expect(previewEl().hidden).toBe(true)
    expect(previewEl().textContent).toBe('')
  })

  it('hides in the read-only tree reader', () => {
    current = makeState({})
    openUpgradeDetail(BASE_BOOST, { readOnly: true })
    expect(previewEl().hidden).toBe(true)
  })
})

describe('upgrade detail — raised level limit', () => {
  const costText = () => document.getElementById('upgrade-detail-cost')?.textContent
  const levelText = () => document.querySelector('.upgrade-detail-level')?.textContent
  const max = LEVELLED.purchaseLimit

  it('reads Maxed at the authored limit', () => {
    current = makeState({ [LEVELLED.id]: max })
    openUpgradeDetail(LEVELLED.id)
    expect(costText()).toBe('Maxed')
    expect(levelText()).toBe(`${max}/${max}`)
  })

  it('shows the raised limit and a price once a raise is owned', () => {
    current = makeState({ [LEVELLED.id]: max, [RAISER.id]: 1 })
    openUpgradeDetail(LEVELLED.id)
    expect(costText()).not.toBe('Maxed')
    expect(levelText()).toBe(`${max}/${max + 2}`)
  })
})

describe('upgrade detail — cost options', () => {
  // The test tree's `pay-any-way`: 400 r0, or 100 r0 + 100 r1, or 300 r1.
  const ID = 'pay-any-way'

  function holding(resources: Record<string, number>): GameState {
    const state = makeState({})
    state.player.resources = { ...state.player.resources, r0: 0, r1: 0, ...resources }
    return state
  }

  function buyButtons(): HTMLButtonElement[] {
    return Array.from(document.querySelectorAll<HTMLButtonElement>('.upgrade-detail-buy'))
  }

  it('keeps a single plain Buy for an upgrade payable one way', () => {
    current = holding({ r0: 1e6, r1: 1e6 })
    openUpgradeDetail(LEVELLED.id)
    expect(buyButtons().map((b) => b.textContent)).toEqual(['Buy'])
  })

  const optionCosts = () =>
    Array.from(document.querySelectorAll('.upgrade-detail-option-cost')).map((el) => el.textContent)

  it('keeps a single price on the top line for an upgrade payable one way', () => {
    current = holding({ r0: 1e6, r1: 1e6 })
    openUpgradeDetail(LEVELLED.id)
    expect(optionCosts()).toEqual([])
    expect(document.getElementById('upgrade-detail-cost')!.textContent).toMatch(/\d/u)
  })

  it('offers a Buy per cost option with its price above it, not on the top line', () => {
    current = holding({ r0: 1e6, r1: 1e6 })
    openUpgradeDetail(ID)
    expect(buyButtons().map((b) => b.textContent)).toEqual(['Buy', 'Buy', 'Buy'])
    const costs = optionCosts()
    expect(costs).toHaveLength(3)
    expect(costs[0]).toContain('400')
    expect(costs[2]).toContain('300')
    // Each price sits in the same column as its Buy and names it for a screen reader.
    for (const [option, button] of buyButtons().entries()) {
      const cost = button.parentElement!.querySelector('.upgrade-detail-option-cost')!
      expect(cost.textContent).toBe(costs[option])
      expect(button.getAttribute('aria-describedby')).toBe(cost.id)
    }
    expect(document.getElementById('upgrade-detail-cost')!.textContent).toBe('')
    expect(document.getElementById('upgrade-detail-meta')!.hidden).toBe(true)
  })

  it('lists every price on the top line in the read-only reader, which has no Buy', () => {
    current = holding({})
    openUpgradeDetail(ID, { readOnly: true })
    expect(buyButtons()).toEqual([])
    expect(document.getElementById('upgrade-detail-cost')!.textContent.split(' or ')).toHaveLength(
      3,
    )
  })

  it('keeps one disabled Buy and reads Maxed once maxed', () => {
    current = makeState({ [ID]: 5 })
    openUpgradeDetail(ID)
    expect(buyButtons().map((b) => [b.textContent, b.disabled])).toEqual([['Buy', true]])
    expect(document.getElementById('upgrade-detail-cost')!.textContent).toBe('Maxed')
  })

  it('disables every Buy when maxed while open', () => {
    current = holding({ r0: 1e6, r1: 1e6 })
    openUpgradeDetail(ID)
    current = makeState({ [ID]: 5 })
    updateUpgradeDetail(current)
    expect(buyButtons().map((b) => b.disabled)).toEqual([true, true, true])
  })

  it('enables each Buy by its own price', () => {
    current = holding({ r0: 150, r1: 150 })
    openUpgradeDetail(ID)
    expect(buyButtons().map((b) => b.disabled)).toEqual([true, false, true])
  })

  it('pays the option whose Buy was clicked', async () => {
    const { doBuy } = await import('../src/game.js')
    vi.mocked(doBuy).mockClear()
    current = holding({ r0: 1e6, r1: 1e6 })
    openUpgradeDetail(ID)
    buyButtons()[2].click()
    expect(doBuy).toHaveBeenCalledWith(ID, 2)
  })

  it('tracks each price’s affordability while open', () => {
    current = holding({ r0: 150, r1: 150 })
    openUpgradeDetail(ID)
    current = holding({ r1: 1000 })
    updateUpgradeDetail(current)
    expect(buyButtons().map((b) => b.disabled)).toEqual([true, true, false])
  })
})
