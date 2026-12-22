// @vitest-environment happy-dom
//
// The room creator picks which tree (mode) the match is played on. The picker
// only renders when more than one mode is available, and a chip click is what
// sends the `ROOM_UPDATE` — DOM tier because both are about the rendered
// lobby, not the settings logic (covered server-side in matchmaking.test.ts).
// Only one tree ships, so a second mode is registered here as a copy of it.

import { beforeAll, describe, expect, it, vi } from 'vitest'
import { getAvailableModes, getModeDefinition, getModeFlavor, registerMode } from '@game/shared'
import type { GameMode } from '@game/shared'
import type { GameState } from '../src/game.js'

/** The room's perk pick: off, so these lobby tests see no perk row. */
const OFF = { on: false, pick: 1, offered: 1 }

const updateRoomSettings = vi.fn()

vi.mock('../src/game.js', () => ({
  cancelQueue: vi.fn(),
  resignMatch: vi.fn(),
  requestBot: vi.fn(),
  updateRoomSettings,
}))
vi.mock('../src/network.js', () => ({ connect: vi.fn() }))

let renderRoomScreen: (typeof import('../src/ui/screens.js'))['renderRoomScreen']

/** A second mode to pick: the idler tree under another id and display name. */
const COPY = 'idler-copy'

beforeAll(async () => {
  const idler = getModeDefinition('idler')
  registerMode(COPY, {
    ...idler,
    flavors: [{ ...idler.flavors[0], displayName: 'Idler (copy)' }, ...idler.flavors.slice(1)],
  })
  // `ui/helpers.ts` resolves `#app` at import time, so it must exist first.
  document.body.innerHTML = '<div id="app"></div>'
  ;({ renderRoomScreen } = await import('../src/ui/screens.js'))
})

function roomState(mode: GameMode, isRoomCreator = true): GameState {
  return {
    roomCode: 'ABC123',
    roomSettings: { mode, goal: getModeDefinition(mode).goals[0], perkPick: OFF },
    roomPlayers: ['Me'],
    isRoomCreator,
  } as unknown as GameState
}

const chips = (): HTMLButtonElement[] => [
  ...document.querySelectorAll<HTMLButtonElement>('#mode-chips .mode-chip'),
]

describe('room mode picker (DOM)', () => {
  it('shows one chip per tree, labelled with its display name, current one selected', () => {
    renderRoomScreen(roomState(COPY))
    expect(chips().map((c) => c.dataset.mode)).toEqual(getAvailableModes())
    expect(chips().map((c) => c.textContent)).toEqual(
      getAvailableModes().map((m) => getModeFlavor(getModeDefinition(m)).displayName),
    )
    const selected = chips().filter((c) => c.classList.contains('selected'))
    expect(selected.map((c) => c.dataset.mode)).toEqual([COPY])
  })

  it('sends the chosen tree as a room settings update', () => {
    updateRoomSettings.mockClear()
    renderRoomScreen(roomState('idler'))
    chips()
      .find((c) => c.dataset.mode === COPY)!
      .click()
    expect(updateRoomSettings).toHaveBeenCalledWith({ mode: COPY })
  })

  it('hides the picker from the joining player', () => {
    renderRoomScreen(roomState('idler', false))
    expect(chips()).toHaveLength(0)
  })
})
