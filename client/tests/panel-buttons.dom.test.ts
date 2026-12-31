// @vitest-environment happy-dom
//
// The attack and relations panels re-render whenever an affordability, phase
// or cooldown changes. If that replaced their buttons, a click whose press
// landed on the old button would never reach the panel's delegated listener,
// and the attack or pact would silently not fire. DOM tier because the failure
// is element identity in a live panel.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { createInitialState, getModeDefinition } from '@game/shared'
import type { GameState } from '../src/game.js'
import type { Panel } from '../src/ui/panels.js'

const { doActivateAttack, doActivatePact } = vi.hoisted(() => ({
  doActivateAttack: vi.fn(),
  doActivatePact: vi.fn(),
}))
vi.mock('../src/game.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/game.js')>()),
  doActivateAttack,
  doActivatePact,
}))

const { attackPanel } = await import('../src/ui/panels/attack-panel.js')
const { internationalRelationshipPanel } =
  await import('../src/ui/panels/international-relationship-panel.js')

const mode = getModeDefinition('test')

/** The upgrades whose effects include `{ type, [field]: id }`. */
const grantersOf = (type: string, field: string, id: string): string[] =>
  mode.upgrades
    .filter((u) => u.effects?.some((e) => e.type === type && e[field] === id))
    .map((u) => u.id)

/** An active attack and the upgrades that show it on the attack panel. */
const ATTACK = 'a0'
const ATTACK_UPGRADES = [
  ...grantersOf('panelUnlock', 'panel', 'attack'),
  ...grantersOf('unlockAttack', 'attack', ATTACK).slice(0, 1),
]
/** An active pact and the upgrade that signs it. */
const PACT = 'drum-accord'
const PACT_UPGRADES = grantersOf('unlockPact', 'pact', PACT).slice(0, 1)

function makeState(wood: number, owned: readonly string[]): GameState {
  const player = createInitialState(mode)
  player.resources.r0 = wood
  for (const id of owned) player.upgrades[id] = 1
  return {
    screen: 'playing',
    mode: 'test',
    goal: { type: 'timed', label: '⏱ Timed', durationSec: 60 },
    player,
    opponent: { resources: {}, rates: {} },
    opponentPurchaseFeed: [],
    incomingAttacks: [],
    debuffs: [],
    pactBonuses: [],
    opponentPacts: [],
    opponentPactWindows: [],
    incomingAutoClicksPerSec: 0,
    timeLeft: 60,
    paused: false,
    resigning: false,
    vsBot: false,
    matchId: null,
    seatToken: null,
    upgrades: mode.upgrades,
    countdown: 0,
    endData: null,
    playerName: 'p1',
    quickGoal: 'random',
    queuedGoal: null,
    opponentName: 'p2',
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

function mount(panel: Panel, state: GameState): void {
  const container = document.createElement('div')
  document.body.appendChild(container)
  panel.render(container, state)
  panel.bind?.(state)
}

afterEach(() => {
  vi.clearAllMocks()
  document.body.innerHTML = ''
})

describe.each([
  {
    name: 'attack panel',
    panel: attackPanel,
    owned: ATTACK_UPGRADES,
    button: () =>
      document.querySelector<HTMLButtonElement>(`[data-attack="${ATTACK}"] .attack-btn`)!,
    fired: doActivateAttack,
    id: ATTACK,
  },
  {
    name: 'relations panel',
    panel: internationalRelationshipPanel,
    owned: PACT_UPGRADES,
    button: () => document.querySelector<HTMLButtonElement>(`[data-pact="${PACT}"] .pact-btn`)!,
    fired: doActivatePact,
    id: PACT,
  },
])('$name update', ({ panel, owned, button, fired, id }) => {
  it('keeps the button when it becomes affordable', () => {
    mount(panel, makeState(0, owned))
    const before = button()
    expect(before.disabled).toBe(true)

    panel.update!(makeState(1e6, owned))

    expect(button()).toBe(before)
    expect(before.disabled).toBe(false)
  })

  it('fires from a button rendered before the update', () => {
    // The panel's click handler still reaches the button kept across the update.
    mount(panel, makeState(0, owned))
    const pressed = button()

    panel.update!(makeState(1e6, owned))
    pressed.click()

    expect(fired).toHaveBeenCalledWith(id)
  })
})
