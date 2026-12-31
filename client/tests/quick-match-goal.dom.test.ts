// @vitest-environment happy-dom
//
// Quick match pairs on a goal picked under its button (random by default), and
// a player left waiting on one goal, while someone waits on another, is
// offered random from the waiting screen.
// DOM tier because the dropdown, its options and the waiting screen's button
// are about the rendered screens (the pairing itself is in the server's
// matchmaking.test.ts).

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { RANDOM_GOAL, getQuickGoals } from '@game/shared'
import type { QuickGoal } from '@game/shared'

const game = vi.hoisted(() => ({
  state: {
    playerName: '',
    roomError: null,
    quickGoal: 'random',
    queuedGoal: null as QuickGoal | null,
    queuedGoals: [] as QuickGoal[],
  },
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
let screens: typeof import('../src/ui/screens.js')

beforeAll(async () => {
  // `ui/helpers.ts` resolves `#app` at import time, so it must exist first.
  document.body.innerHTML = '<div id="app"></div>'
  ;({ renderLobbyScreen } = await import('../src/ui/lobby.js'))
  screens = await import('../src/ui/screens.js')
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
  const offer = () => document.getElementById('any-goal-offer')
  const revealed = () => offer()!.classList.contains('revealed')
  const delay = () => screens.ANY_GOAL_OFFER_DELAY_MS

  /** Server status: the goals players wait on. */
  function status(queuedGoals: QuickGoal[]): void {
    game.state.queuedGoals = queuedGoals
    screens.syncAnyGoalOffer(game.state)
  }

  function wait(queuedGoal: QuickGoal | null, queuedGoals: QuickGoal[]): void {
    game.state.queuedGoal = queuedGoal
    game.state.queuedGoals = queuedGoals
    screens.renderWaitingScreen(game.state)
  }

  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('waiting on one goal: names it, then offers random once the delay is up', () => {
    wait('timed', ['timed', 'target-score'])
    const timed = getQuickGoals().find((g) => g.type === 'timed')!
    expect(document.getElementById('waiting-goal')!.textContent).toContain(timed.label)
    expect(revealed()).toBe(false)

    vi.advanceTimersByTime(delay())
    expect(revealed()).toBe(true)
    expect(offer()!.getAttribute('aria-live')).toBe('polite')
    document.getElementById('any-goal-btn')!.click()
    expect(game.queueForAnyGoal).toHaveBeenCalledOnce()
  })

  it('with nobody on another goal, waits for a status that has one, and hides when they leave', () => {
    wait('timed', ['timed'])
    vi.advanceTimersByTime(delay())
    expect(revealed()).toBe(false)

    status(['timed', 'buy-upgrade'])
    expect(revealed()).toBe(true)
    status(['timed'])
    expect(revealed()).toBe(false)
  })

  it('a status before the delay is up does not reveal it early', () => {
    wait('timed', ['timed'])
    status(['timed', 'target-score'])
    expect(revealed()).toBe(false)
    vi.advanceTimersByTime(delay())
    expect(revealed()).toBe(true)
  })

  it('an in-place update keeps the delay running; a fresh wait restarts it', () => {
    wait('timed', ['timed', 'target-score'])
    vi.advanceTimersByTime(delay() / 2)
    screens.updateWaitingScreen(game.state)
    expect(revealed()).toBe(false)
    vi.advanceTimersByTime(delay() / 2)
    expect(revealed()).toBe(true)

    screens.updateWaitingScreen(game.state)
    expect(revealed()).toBe(true)

    wait('timed', ['timed', 'target-score'])
    expect(revealed()).toBe(false)
  })

  it.each<QuickGoal | null>(['random', null])('waiting on %s: no offer', (queuedGoal) => {
    wait(queuedGoal, ['timed', 'target-score'])
    vi.advanceTimersByTime(delay())
    expect(offer()).toBeNull()
    expect(document.getElementById('waiting-goal')).toBeNull()
    expect(document.getElementById('bot-btn')).not.toBeNull()
  })
})
