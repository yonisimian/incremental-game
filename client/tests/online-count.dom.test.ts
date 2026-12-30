// @vitest-environment happy-dom
//
// The players-online count on the lobby and waiting screens. It updates in
// place on each server status, so the lobby's name input survives it.

import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const game = vi.hoisted(() => ({
  state: { playerName: '', roomError: null, quickGoal: 'random', onlinePlayers: 0 },
}))

vi.mock('../src/game.js', () => ({
  getState: () => game.state,
  setPlayerName: vi.fn(),
  setQuickGoal: vi.fn(),
  quickMatch: vi.fn(),
  browseRooms: vi.fn(),
  cancelQueue: vi.fn(),
  requestBot: vi.fn(),
  queueForAnyGoal: vi.fn(),
}))
vi.mock('../src/network.js', () => ({ connect: vi.fn() }))

let renderLobbyScreen: (typeof import('../src/ui/lobby.js'))['renderLobbyScreen']
let renderWaitingScreen: (typeof import('../src/ui/screens.js'))['renderWaitingScreen']
let updateOnlineCount: (typeof import('../src/ui/online-count.js'))['updateOnlineCount']

beforeAll(async () => {
  // `ui/helpers.ts` resolves `#app` at import time, so it must exist first.
  document.body.innerHTML = '<div id="app"></div>'
  ;({ renderLobbyScreen } = await import('../src/ui/lobby.js'))
  ;({ renderWaitingScreen } = await import('../src/ui/screens.js'))
  ;({ updateOnlineCount } = await import('../src/ui/online-count.js'))
})

beforeEach(() => {
  game.state.onlinePlayers = 0
})

const badge = () => document.getElementById('online-count')!

describe('online count (DOM)', () => {
  it('stays hidden until the server reports a count', () => {
    renderLobbyScreen()
    expect(badge().hidden).toBe(true)
  })

  it.each([
    [
      'lobby',
      () => {
        renderLobbyScreen()
      },
    ],
    [
      'waiting',
      () => {
        renderWaitingScreen({ queuedGoal: 'random', queuedGoals: [] })
      },
    ],
  ])('shows the count on the %s screen', (_, render) => {
    game.state.onlinePlayers = 1
    render()
    expect(badge().hidden).toBe(false)
    expect(badge().textContent).toBe('1 online')
    expect(badge().title).toBe('1 online')
  })

  it('updates in place, keeping the name input and its focus', () => {
    renderLobbyScreen()
    const input = document.getElementById('name-input') as HTMLInputElement
    input.focus()
    game.state.onlinePlayers = 5
    updateOnlineCount()
    expect(badge().hidden).toBe(false)
    expect(badge().textContent).toBe('5 online')
    expect(document.getElementById('name-input')).toBe(input)
    expect(document.activeElement).toBe(input)
  })
})
