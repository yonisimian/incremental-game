// @vitest-environment happy-dom
//
// The Rooms screen: the lobby button that opens it, Create Room, join by code,
// the list of public rooms with what a player needs to choose one, Join, the
// empty and error states, and the host's Private / Public picker in the room.
// DOM tier because each failure is a rendered node or a click not reaching its
// handler; the polling and the join error flow are in game.test.ts, the listing
// rules in matchmaking.test.ts.

import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { MAX_ROOMS, getModeDefinition, getModeFlavor } from '@game/shared'
import type { PublicRoom, RoomErrorReason, RoomSettings } from '@game/shared'
import type { GameState } from '../src/game.js'
import { formatNumber } from '../src/ui/format-number.js'

const browseRooms = vi.fn()
const createRoom = vi.fn(() => true)
const joinRoom = vi.fn(() => true)
const leaveBrowse = vi.fn()
const updateRoomSettings = vi.fn()

// The tests load a second, test-only tree; the live client loads one mode, so a
// room row has no mode to name.
vi.mock('@game/shared', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@game/shared')>()),
  getAvailableModes: () => ['test'],
}))

vi.mock('../src/game.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/game.js')>()),
  quickMatch: vi.fn(),
  createRoom,
  joinRoom,
  browseRooms,
  leaveBrowse,
  updateRoomSettings,
  getState: () => ({ playerName: '', roomError: null }),
  setPlayerName: vi.fn(),
}))

let renderLobbyScreen: (typeof import('../src/ui/lobby.js'))['renderLobbyScreen']
let renderBrowseScreen: (typeof import('../src/ui/browse.js'))['renderBrowseScreen']
let updateBrowseScreen: (typeof import('../src/ui/browse.js'))['updateBrowseScreen']
let renderRoomScreen: (typeof import('../src/ui/screens.js'))['renderRoomScreen']
let updateRoomScreen: (typeof import('../src/ui/screens.js'))['updateRoomScreen']

beforeAll(async () => {
  // `ui/helpers.ts` resolves `#app` at import time, so it must exist first.
  document.body.innerHTML = '<div id="app"></div>'
  ;({ renderLobbyScreen } = await import('../src/ui/lobby.js'))
  ;({ renderBrowseScreen, updateBrowseScreen } = await import('../src/ui/browse.js'))
  ;({ renderRoomScreen, updateRoomScreen } = await import('../src/ui/screens.js'))
})

beforeEach(() => {
  vi.clearAllMocks()
})

const timed = () => getModeDefinition('test').goals.find((g) => g.type === 'timed')!

function settings(overrides: Partial<RoomSettings> = {}): RoomSettings {
  return {
    mode: 'test',
    goal: { ...timed(), durationSec: 90 },
    perkPick: { on: true, pick: 1, offered: 3 },
    visibility: 'public',
    ...overrides,
  }
}

function browseState(
  publicRooms: PublicRoom[] | null,
  roomError: RoomErrorReason | null = null,
  serverActiveRooms = 0,
): GameState {
  return { publicRooms, roomError, serverActiveRooms } as unknown as GameState
}

const rows = () => [...document.querySelectorAll<HTMLElement>('.browse-room')]
const joinBtn = (code: string) =>
  document.querySelector<HTMLButtonElement>(`#browse-list button[data-code="${code}"]`)!

describe('lobby (DOM)', () => {
  it('opens the Rooms screen from its button', () => {
    renderLobbyScreen()
    document.getElementById('rooms-btn')!.click()
    expect(browseRooms).toHaveBeenCalledOnce()
  })
})

describe('rooms screen (DOM)', () => {
  it('creates a room, and disables the button until the answer', () => {
    renderBrowseScreen(browseState(null))
    const create = document.getElementById('create-room-btn') as HTMLButtonElement
    create.click()
    expect(createRoom).toHaveBeenCalledExactlyOnceWith()
    expect(create.disabled).toBe(true)
    updateBrowseScreen(browseState(null, 'room_limit'))
    expect(create.disabled).toBe(false)
  })

  it('joins by a six-character code, by button and by Enter', () => {
    renderBrowseScreen(browseState(null))
    const input = document.getElementById('room-code-input') as HTMLInputElement
    const join = document.getElementById('join-room-btn') as HTMLButtonElement
    expect(join.disabled).toBe(true)
    input.value = 'abc'
    input.dispatchEvent(new Event('input'))
    expect(join.disabled).toBe(true)
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }))
    expect(joinRoom).not.toHaveBeenCalled()
    input.value = 'abc-de2'
    input.dispatchEvent(new Event('input'))
    expect(input.value).toBe('ABCDE2')
    expect(join.disabled).toBe(false)
    join.click()
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }))
    expect(joinRoom).toHaveBeenCalledTimes(2)
    expect(joinRoom).toHaveBeenCalledWith('ABCDE2')
  })

  it('keeps a typed code across a list refresh', () => {
    renderBrowseScreen(browseState(null))
    const input = document.getElementById('room-code-input') as HTMLInputElement
    input.value = 'ABC'
    updateBrowseScreen(browseState([{ code: 'AAAAAA', host: 'Alice', settings: settings() }]))
    expect((document.getElementById('room-code-input') as HTMLInputElement).value).toBe('ABC')
  })

  it('shows a spinner until the first list arrives', () => {
    renderBrowseScreen(browseState(null))
    expect(document.getElementById('browse-loading')).not.toBeNull()
    expect(rows()).toHaveLength(0)
  })

  it('lists each room with its host, goal and perks', () => {
    renderBrowseScreen(
      browseState([
        { code: 'AAAAAA', host: 'Alice', settings: settings() },
        {
          code: 'BBBBBB',
          host: '',
          settings: settings({ perkPick: { on: false, pick: 1, offered: 3 } }),
        },
      ]),
    )
    const [alice, unnamed] = rows()
    const modeName = getModeFlavor(getModeDefinition('test')).displayName
    expect(alice.querySelector('.browse-room-host')!.textContent).toBe('Alice')
    const details = alice.querySelector('.browse-room-settings')!.textContent
    // The only mode loaded, so naming it tells rooms apart from nothing.
    expect(details).not.toContain(modeName)
    expect(details).toContain(timed().label)
    expect(details).toContain('90s')
    expect(details).toContain('Perks: Pick 1 of 3')
    expect(unnamed.querySelector('.browse-room-host')!.textContent).toBe('Unnamed host')
    expect(unnamed.querySelector('.browse-room-settings')!.textContent).toContain('Perks: Off')
  })

  it('keeps a host name as text', () => {
    renderBrowseScreen(browseState([{ code: 'AAAAAA', host: '<img src=x>', settings: settings() }]))
    expect(document.querySelector('.browse-room-host')!.textContent).toBe('<img src=x>')
    expect(document.querySelector('.browse-room img')).toBeNull()
  })

  it('joins the clicked room, and disables its button until the answer', () => {
    renderBrowseScreen(
      browseState([
        { code: 'AAAAAA', host: 'Alice', settings: settings() },
        { code: 'BBBBBB', host: 'Bob', settings: settings() },
      ]),
    )
    joinBtn('BBBBBB').click()
    expect(joinRoom).toHaveBeenCalledExactlyOnceWith('BBBBBB')
    expect(joinBtn('BBBBBB').disabled).toBe(true)
    expect(joinBtn('AAAAAA').disabled).toBe(false)
  })

  it('leaves the button enabled when the join could not be sent', () => {
    joinRoom.mockReturnValueOnce(false)
    renderBrowseScreen(browseState([{ code: 'AAAAAA', host: 'Alice', settings: settings() }]))
    joinBtn('AAAAAA').click()
    expect(joinBtn('AAAAAA').disabled).toBe(false)
  })

  it('still joins after the list refreshes under it', () => {
    renderBrowseScreen(browseState([]))
    updateBrowseScreen(browseState([{ code: 'CCCCCC', host: 'Cat', settings: settings() }]))
    joinBtn('CCCCCC').click()
    expect(joinRoom).toHaveBeenCalledExactlyOnceWith('CCCCCC')
  })

  it('says so when there are no public rooms', () => {
    renderBrowseScreen(browseState([]))
    expect(document.getElementById('browse-empty')!.textContent).toMatch(/No public rooms/u)
  })

  it('counts every open room against the cap once a list arrived', () => {
    const count = () => document.getElementById('browse-count')!.textContent
    renderBrowseScreen(browseState(null, null, 3))
    expect(count()).toBe('')
    updateBrowseScreen(browseState([], null, 3))
    expect(count()).toBe(`3/${MAX_ROOMS}`)
    // Only the count moved (a private room opened): still redrawn.
    updateBrowseScreen(browseState([], null, 4))
    expect(count()).toBe(`4/${MAX_ROOMS}`)
  })

  it('disables Create Room while the server is full', () => {
    renderBrowseScreen(browseState([], null, MAX_ROOMS))
    const btn = document.getElementById('create-room-btn') as HTMLButtonElement
    expect(btn.disabled).toBe(true)
    expect(btn.querySelector('.btn-desc')!.textContent).toMatch(/full/u)
    updateBrowseScreen(browseState([], null, MAX_ROOMS - 1))
    expect(btn.disabled).toBe(false)
    expect(btn.querySelector('.btn-desc')!.textContent).not.toMatch(/full/u)
  })

  it('formats a large target score', () => {
    const goal = getModeDefinition('test').goals.find((g) => g.type === 'target-score')!
    renderBrowseScreen(
      browseState([
        {
          code: 'AAAAAA',
          host: 'A',
          settings: settings({ goal: { ...goal, target: 30_000_000 } }),
        },
      ]),
    )
    const text = document.querySelector('.browse-room-settings')!.textContent
    expect(text).toContain(`${formatNumber(30_000_000)} pts`)
    expect(text).not.toContain('30000000')
  })

  it('explains a join that failed', () => {
    renderBrowseScreen(browseState([], 'full'))
    expect(document.getElementById('browse-error')!.textContent).toMatch(/full/u)
    updateBrowseScreen(browseState([], 'not_found'))
    expect(document.getElementById('browse-error')!.textContent).toMatch(/not found/u)
    updateBrowseScreen(browseState([]))
    expect(document.getElementById('browse-error')).toBeNull()
  })

  it('leaves an unchanged list alone on a poll', () => {
    const state = browseState([{ code: 'AAAAAA', host: 'Alice', settings: settings() }])
    renderBrowseScreen(state)
    joinBtn('AAAAAA').click()
    updateBrowseScreen(browseState([{ code: 'AAAAAA', host: 'Alice', settings: settings() }]))
    // Same list: the row (and its pending, disabled button) is the same node.
    expect(joinBtn('AAAAAA').disabled).toBe(true)
  })

  it('enables a row again when its join failed and the list did not change', () => {
    const rooms = () => [{ code: 'AAAAAA', host: 'Alice', settings: settings() }]
    renderBrowseScreen(browseState(rooms()))
    joinBtn('AAAAAA').click()
    updateBrowseScreen(browseState(rooms(), 'already_in_room'))
    expect(joinBtn('AAAAAA').disabled).toBe(false)
  })

  it('wires Back', () => {
    renderBrowseScreen(browseState([]))
    document.getElementById('browse-back-btn')!.click()
    expect(leaveBrowse).toHaveBeenCalledOnce()
  })
})

describe('room visibility (DOM)', () => {
  function roomState(visibility: RoomSettings['visibility'], isRoomCreator = true): GameState {
    return {
      roomCode: 'ABC123',
      roomSettings: settings({ visibility }),
      roomPlayers: ['Me'],
      isRoomCreator,
    } as unknown as GameState
  }

  const chip = (v: string) =>
    document.querySelector<HTMLButtonElement>(`.visibility-chip[data-visibility="${v}"]`)!

  it('shows the host a new room as private, and switches it public on a click', () => {
    renderRoomScreen(roomState('private'))
    expect(chip('private').classList.contains('selected')).toBe(true)
    expect(chip('public').getAttribute('aria-pressed')).toBe('false')
    chip('public').click()
    expect(updateRoomSettings).toHaveBeenCalledExactlyOnceWith({ visibility: 'public' })
  })

  it('redraws the picker when the visibility changes', () => {
    renderRoomScreen(roomState('private'))
    updateRoomScreen(roomState('public'))
    expect(chip('public').classList.contains('selected')).toBe(true)
    expect(document.getElementById('visibility-hint')!.textContent).toMatch(/room browser/u)
  })

  it('shows the guest no visibility row', () => {
    renderRoomScreen(roomState('public', false))
    expect(document.getElementById('visibility-chips')).toBeNull()
    expect(document.getElementById('room-settings')!.textContent).not.toMatch(/Visibility/u)
  })
})
