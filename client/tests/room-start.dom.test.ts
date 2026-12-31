// @vitest-environment happy-dom
//
// A full room no longer starts on its own: the creator gets a Start button and
// the joiner is told to wait. DOM tier because what each player sees — and that
// the button is what sends the start — is about the rendered lobby (the
// server-side gate lives in matchmaking.test.ts).

import { beforeAll, describe, expect, it, vi } from 'vitest'
import { getModeDefinition } from '@game/shared'
import type { GameState } from '../src/game.js'

/** The room's perk pick: off, so these lobby tests see no perk row. */
const OFF = { on: false, pick: 1, offered: 1 }

const startRoomMatch = vi.fn()

vi.mock('../src/game.js', () => ({
  cancelQueue: vi.fn(),
  quitMatch: vi.fn(),
  requestBot: vi.fn(),
  startRoomMatch,
  updateRoomSettings: vi.fn(),
}))
vi.mock('../src/network.js', () => ({ connect: vi.fn() }))

let renderRoomScreen: (typeof import('../src/ui/screens.js'))['renderRoomScreen']
let updateRoomScreen: (typeof import('../src/ui/screens.js'))['updateRoomScreen']

beforeAll(async () => {
  // `ui/helpers.ts` resolves `#app` at import time, so it must exist first.
  document.body.innerHTML = '<div id="app"></div>'
  ;({ renderRoomScreen, updateRoomScreen } = await import('../src/ui/screens.js'))
})

function roomState(
  roomPlayers: string[],
  isRoomCreator = true,
  roomOpponentAway = false,
): GameState {
  return {
    roomCode: 'ABC123',
    roomSettings: { mode: 'test', goal: getModeDefinition('test').goals[0], perkPick: OFF },
    roomPlayers,
    isRoomCreator,
    roomOpponentAway,
  } as unknown as GameState
}

const startBtn = () => document.getElementById('room-start-btn')
const botBtn = () => document.getElementById('room-bot-btn')
const waiting = () => document.getElementById('room-waiting')
const away = () => document.getElementById('room-opponent-away')
const tags = () => [...document.querySelectorAll('.player-tag')].map((t) => t.textContent)

describe('room start (DOM)', () => {
  it('offers the creator a bot while alone, never a start', () => {
    renderRoomScreen(roomState(['Me']))
    expect(botBtn()).not.toBeNull()
    expect(startBtn()).toBeNull()
    expect(waiting()).toBeNull()
  })

  it('swaps the bot button for Start when the second player arrives', () => {
    renderRoomScreen(roomState(['Me']))
    updateRoomScreen(roomState(['Me', 'Them']))
    expect(botBtn()).toBeNull()
    expect(startBtn()).not.toBeNull()
  })

  it('sends the start when the creator clicks the button', () => {
    startRoomMatch.mockClear()
    renderRoomScreen(roomState(['Me', 'Them']))
    startBtn()!.click()
    expect(startRoomMatch).toHaveBeenCalledOnce()
  })

  it('tells the joiner to wait for the host', () => {
    renderRoomScreen(roomState(['Them', 'Me'], false))
    expect(startBtn()).toBeNull()
    expect(botBtn()).toBeNull()
    expect(waiting()!.textContent).toMatch(/host/u)
  })

  it('hands the promoted joiner the start once the room refills', () => {
    renderRoomScreen(roomState(['Them', 'Me'], false))
    updateRoomScreen(roomState(['Me'], true))
    expect(botBtn()).not.toBeNull()
    updateRoomScreen(roomState(['Me', 'New'], true))
    expect(startBtn()).not.toBeNull()
  })

  it('holds the start while the guest reconnects, and gives it back when they do', () => {
    renderRoomScreen(roomState(['Me', 'Them']))
    updateRoomScreen(roomState(['Me', 'Them'], true, true))
    expect(startBtn()).toBeNull()
    expect(away()!.textContent).toMatch(/reconnect/u)
    expect(tags()).toEqual(['Lobby owner', '(you)', 'Reconnecting…'])
    updateRoomScreen(roomState(['Me', 'Them']))
    expect(away()).toBeNull()
    expect(startBtn()).not.toBeNull()
  })

  it('tags the host’s seat for a joiner whose host reconnects', () => {
    renderRoomScreen(roomState(['Them', 'Me'], false, true))
    expect(waiting()).not.toBeNull()
    expect(tags()).toEqual(['Lobby owner', 'Reconnecting…', '(you)'])
  })
})
