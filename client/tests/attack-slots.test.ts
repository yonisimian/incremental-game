/**
 * Attack slots on the client: the `held / limit` line in the attack
 * panel's section headings, and the slot-blocked node state in the tree.
 *
 * Node tier, not DOM: both render by assigning one HTML string, so a stub
 * container is enough to fail truthfully (see testing.instructions.md).
 *
 * The test mode is re-registered with its active budget squeezed to one slot so the
 * cap is reachable with a single free unlock. Vitest isolates test files, so the
 * augmented registration cannot leak into any other suite.
 */

import { describe, expect, it } from 'vitest'
import {
  COUNTDOWN_SEC,
  ROUND_DURATION_SEC,
  createInitialState,
  getModeDefinition,
  registerMode,
} from '@game/shared'
import type { ModeDefinition } from '@game/shared'
import type { GameState } from '../src/game.js'
import { upgradeBlockReason } from '../src/game.js'
import { renderUpgradeTree } from '../src/ui/components.js'
import { canBuy } from '../src/ui/helpers.js'
import { attackPanel } from '../src/ui/panels/attack-panel.js'

// ─── Mode with a one-slot active budget ──────────────────────────────

const base = getModeDefinition('test')

/** The test tree's base grants minus every `attackSlots`, so a test can set its own. */
const uncappedEffects = (base.effects ?? []).filter((e) => e.type !== 'attackSlots')

function register(mode: ModeDefinition): ModeDefinition {
  registerMode('test', mode)
  return getModeDefinition('test')
}

const ONE_ACTIVE: ModeDefinition = {
  ...base,
  effects: [
    ...uncappedEffects,
    { type: 'attackSlots', attackKind: 'active', value: 1 },
    { type: 'attackSlots', attackKind: 'passive', value: 4 },
  ],
}
/**
 * No `attackSlots` anywhere — a kind is capped once *any* grant names it, so the
 * tree's slot upgrades have to go too, not just the mode-level base.
 */
const UNCAPPED: ModeDefinition = {
  ...base,
  effects: uncappedEffects,
  upgrades: base.upgrades.map((u) => ({
    ...u,
    effects: u.effects?.filter((e) => e.type !== 'attackSlots'),
  })),
}

/** The test tree's free unlock node for `attack`. */
function unlockOf(mode: ModeDefinition, attack: string): string {
  return mode.upgrades.find((u) =>
    u.effects?.some((e) => e.type === 'unlockAttack' && e.attack === attack),
  )!.id
}

const panelUpgrade = base.upgrades.find((u) =>
  u.effects?.some((e) => e.type === 'panelUnlock' && e.panel === 'attack'),
)!.id
const A0 = unlockOf(base, 'a0')
const A1 = unlockOf(base, 'a1')
/** a2 is the tree's first passive. */
const P0 = unlockOf(base, 'a2')
/** A node with no unlock at all — never slot-blocked. */
const PLAIN = 'sc-unlock'

/** A playing state on `mode` with the attack panel open and `owned` nodes held. */
function makeState(mode: ModeDefinition, owned: Record<string, number>): GameState {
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
    roomSeatToken: null,
    roomOpponentAway: false,
    serverActiveRooms: 0,
    onlinePlayers: 0,
    queuedGoals: [],
    roomError: null,
    publicRooms: null,
  }
}

function panelHtml(state: GameState): string {
  const container = { innerHTML: '' } as HTMLElement
  attackPanel.render(container, state)
  return container.innerHTML
}

/** The class list of one rendered tree node. */
function nodeClass(state: GameState, id: string): string {
  const { nodes } = renderUpgradeTree(state)
  const match = new RegExp(`class="([^"]*)"[^>]*data-upgrade="${id}"`, 'u').exec(nodes)
  expect(match, `node '${id}' not rendered`).not.toBeNull()
  return match![1]
}

// ─── Attack panel headings ───────────────────────────────────────────

describe('attackPanel — slots line', () => {
  it('shows held / limit beside each capped kind’s heading', () => {
    const mode = register(ONE_ACTIVE)
    const html = panelHtml(makeState(mode, { [A0]: 1, [P0]: 1 }))
    expect(html).toContain('Active <span class="attack-slots">1 / 1</span>')
    expect(html).toContain('Passive <span class="attack-slots">1 / 4</span>')
  })

  it('prints no slots line in a mode that never caps the kind', () => {
    const mode = register(UNCAPPED)
    const html = panelHtml(makeState(mode, { [A0]: 1 }))
    expect(html).toContain('<h3 class="attack-heading">Active</h3>')
    expect(html).not.toContain('attack-slots')
  })
})

// ─── Tree node state + helpers ───────────────────────────────────────

describe('slot-blocked upgrades', () => {
  it('renders an unlock the budget refuses as locked, and canBuy agrees', () => {
    const mode = register(ONE_ACTIVE)
    const state = makeState(mode, { [A0]: 1 })
    const a1 = mode.upgrades.find((u) => u.id === A1)!
    expect(upgradeBlockReason(state, A1)).toBe('attack-slots')
    expect(canBuy(state, a1)).toBe(false)
    expect(nodeClass(state, A1)).toContain('locked')
  })

  it('leaves the same node buyable while a slot is free', () => {
    const mode = register(ONE_ACTIVE)
    const state = makeState(mode, {})
    const a1 = mode.upgrades.find((u) => u.id === A1)!
    expect(upgradeBlockReason(state, A1)).toBeNull()
    expect(canBuy(state, a1)).toBe(true)
    expect(nodeClass(state, A1)).not.toContain('locked')
  })

  it('never slot-blocks a node that unlocks nothing', () => {
    const mode = register(ONE_ACTIVE)
    const state = makeState(mode, { [A0]: 1 })
    expect(upgradeBlockReason(state, PLAIN)).not.toBe('attack-slots')
  })

  it('keeps the passive budget independent of a full active one', () => {
    const mode = register(ONE_ACTIVE)
    const state = makeState(mode, { [A0]: 1 })
    expect(upgradeBlockReason(state, P0)).not.toBe('attack-slots')
  })
})
