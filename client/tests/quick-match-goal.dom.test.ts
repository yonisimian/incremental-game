// @vitest-environment happy-dom
//
// Quick match pairs on a goal picked under its button (random by default), and
// a player waiting on one goal can switch to random from the waiting screen.
// DOM tier because the dropdown, its options and the waiting screen's button
// are about the rendered screens (the pairing itself is in the server's
// matchmaking.test.ts).

import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { RANDOM_GOAL, getQuickGoals } from '@game/shared'
import type { QuickGoal } from '@game/shared'

const game = vi.hoisted(() => ({
  state: { playerName: '', roomError: null, quickGoal: 'random' },
  setQuickGoal: vi.fn(),
  queueForAnyGoal: vi.fn(),
  quickMatch: vi.fn(),
}))

vi.mock('../src/game.js', () => ({
  getState: () => game.state,
  setPlayerName: vi.fn(),
  setQuickGoal: game.setQuickGoal,
  quickMatch: game.quickMatch,
  browseRooms: vi.fn(),
  cancelQueue: vi.fn(),
  requestBot: vi.fn(),
  queueForAnyGoal: game.queueForAnyGoal,
}))
vi.mock('../src/network.js', () => ({ connect: vi.fn() }))

let renderLobbyScreen: (typeof import('../src/ui/lobby.js'))['renderLobbyScreen']
let renderWaitingScreen: (typeof import('../src/ui/screens.js'))['renderWaitingScreen']

beforeAll(async () => {
  // `ui/helpers.ts` resolves `#app` at import time, so it must exist first.
  document.body.innerHTML = '<div id="app"></div>'
  ;({ renderLobbyScreen } = await import('../src/ui/lobby.js'))
  ;({ renderWaitingScreen } = await import('../src/ui/screens.js'))
})

beforeEach(() => {
  vi.clearAllMocks()
  game.state.quickGoal = 'random'
})

const select = () => document.getElementById('quick-goal-select') as HTMLSelectElement

describe('quick match goal dropdown (DOM)', () => {
  it('offers random first, then each goal, with random selected by default', () => {
    renderLobbyScreen()
    const options = [...select().options]
    expect(options.map((o) => o.value)).toEqual(['random', ...getQuickGoals().map((g) => g.type)])
    expect(options[0].textContent).toBe(RANDOM_GOAL.label)
    expect(select().value).toBe('random')
  })

  it('keeps the current pick selected across renders', () => {
    game.state.quickGoal = 'timed'
    renderLobbyScreen()
    expect(select().value).toBe('timed')
  })

  it('stores the picked goal', () => {
    renderLobbyScreen()
    select().value = 'target-score'
    select().dispatchEvent(new Event('change'))
    expect(game.setQuickGoal).toHaveBeenCalledWith('target-score')
  })
})

describe('quick match waiting screen (DOM)', () => {
  const anyGoalButton = () => document.getElementById('any-goal-btn')

  it('waiting on one goal: names it and offers to switch to random', () => {
    renderWaitingScreen({ queuedGoal: 'timed' })
    const timed = getQuickGoals().find((g) => g.type === 'timed')!
    expect(document.getElementById('waiting-goal')!.textContent).toContain(timed.label)
    anyGoalButton()!.click()
    expect(game.queueForAnyGoal).toHaveBeenCalledOnce()
  })

  it.each<QuickGoal | null>(['random', null])('waiting on %s: no switch button', (queuedGoal) => {
    renderWaitingScreen({ queuedGoal })
    expect(anyGoalButton()).toBeNull()
    expect(document.getElementById('waiting-goal')).toBeNull()
    expect(document.getElementById('bot-btn')).not.toBeNull()
  })
})
