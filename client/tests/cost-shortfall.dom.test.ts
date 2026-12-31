// @vitest-environment happy-dom
// An unaffordable attack or active pact quotes its cost as `held/needed`. The
// held amount climbs with the resource counters between server snapshots, and a
// covered currency lights up on the frame it is reached — not half a second
// later when the next snapshot lands.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { createInitialState, getModeDefinition } from '@game/shared'
import type { GameState } from '../src/game.js'
import { paintCounters, syncCounters } from '../src/ui/counters.js'
import { attackPanel } from '../src/ui/panels/attack-panel.js'
import { internationalRelationshipPanel } from '../src/ui/panels/international-relationship-panel.js'

const modeDef = getModeDefinition('test')

/** The upgrade carrying an effect of `type` whose `key` param is `value`. */
function upgradeWith(type: string, key: string, value: string): string {
  return modeDef.upgrades.find((u) =>
    u.effects?.some((e) => e.type === type && (e as Record<string, unknown>)[key] === value),
  )!.id
}

/** A player with a0 (1000 🪵) and Drum Accord (300 🪵) unlocked, holding `wood`. */
function makeState(wood: number): GameState {
  const player = createInitialState(modeDef)
  player.upgrades[upgradeWith('panelUnlock', 'panel', 'attack')] = 1
  player.upgrades[upgradeWith('unlockAttack', 'attack', 'a0')] = 1
  player.upgrades[upgradeWith('unlockPact', 'pact', 'drum-accord')] = 1
  player.resources.r0 = wood
  player.meta.gameSec = 10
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
    matchId: 'cost-shortfall',
    seatToken: null,
    upgrades: modeDef.upgrades,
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

afterEach(() => {
  document.body.innerHTML = ''
  vi.restoreAllMocks()
})

describe('cost shortfall between snapshots', () => {
  it('climbs the held amount and marks a covered cost without a new snapshot', () => {
    let now = 1_000
    vi.spyOn(performance, 'now').mockImplementation(() => now)
    const state = makeState(200)
    document.body.innerHTML = '<div id="attack"></div><div id="pacts"></div>'
    attackPanel.render(document.getElementById('attack')!, state)
    internationalRelationshipPanel.render(document.getElementById('pacts')!, state)

    const attackPart = document.querySelector<HTMLElement>('[data-attack="a0"] .attack-cost-part')!
    const pactPart = document.querySelector<HTMLElement>(
      '[data-pact="drum-accord"] .pact-cost-part',
    )!
    expect(attackPart.textContent).toBe('200/1e3 🪵')
    expect(pactPart.textContent).toBe('200/300 🪵')
    expect(pactPart.hasAttribute('data-met')).toBe(false)

    syncCounters(state, modeDef, { r0: 500 })
    now += 200
    paintCounters()

    // 200 + 500/s × 0.2s: past the pact's price, still short of the attack's.
    expect(attackPart.textContent).toBe('300/1e3 🪵')
    expect(attackPart.hasAttribute('data-met')).toBe(false)
    expect(pactPart.textContent).toBe('300/300 🪵')
    expect(pactPart.hasAttribute('data-met')).toBe(true)
    // Buying still waits for state to afford it: the snapshot gates the button.
    expect(
      document.querySelector('[data-pact="drum-accord"] .pact-btn')!.hasAttribute('disabled'),
    ).toBe(true)
  })
})
