// @vitest-environment happy-dom
//
// What the perk pick looks like: the offered cards, the Confirm button that
// waits for exactly the pick count, the opponent's readiness, and the room's
// perk pick inputs. DOM tier because these are about the rendered screens; the
// selection rules themselves are covered in perk-pick.test.ts.

import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ModeDefinition, PerkDefinition } from '@game/shared'
import { createInitialState, getDefaultGoal, getModeDefinition, registerMode } from '@game/shared'
import type { GameState, PerkPickState } from '../src/game.js'

const togglePerk = vi.fn()
const confirmPerks = vi.fn()
const updateRoomSettings = vi.fn()

vi.mock('../src/game.js', () => ({
  cancelQueue: vi.fn(),
  resignMatch: vi.fn(),
  requestBot: vi.fn(),
  startRoomMatch: vi.fn(),
  updateRoomSettings,
  togglePerk,
  confirmPerks,
}))
vi.mock('../src/network.js', () => ({ connect: vi.fn() }))

const PERKS: PerkDefinition[] = [
  { id: 'p-rich', start: { resources: { r0: 1000 } } },
  { id: 'p-ale', start: { resources: { r1: 500 } } },
  {
    id: 'p-click',
    effects: [{ type: 'baseModifier', stage: 'multiplicative', field: 'clickIncome', value: 2 }],
  },
]

let screens: typeof import('../src/ui/screens.js')
let perks: typeof import('../src/ui/perks.js')
let espionage: typeof import('../src/ui/panels/espionage-panel.js')

beforeAll(async () => {
  const base = getModeDefinition('idler')
  const patched: ModeDefinition = {
    ...base,
    perks: PERKS,
    flavors: base.flavors.map((f) => ({
      ...f,
      perks: PERKS.map((p) => ({
        id: p.id,
        name: `Name ${p.id}`,
        icon: '✨',
        description: `About ${p.id}`,
      })),
    })),
  }
  registerMode('idler', patched)
  // `ui/helpers.ts` resolves `#app` at import time, so it must exist first.
  document.body.innerHTML = '<div id="app"></div>'
  screens = await import('../src/ui/screens.js')
  perks = await import('../src/ui/perks.js')
  espionage = await import('../src/ui/panels/espionage-panel.js')
})

beforeEach(() => {
  vi.clearAllMocks()
})

function pickState(overrides: Partial<PerkPickState> = {}): GameState {
  return {
    screen: 'perks',
    mode: 'idler',
    opponentName: 'Rival',
    resigning: false,
    perkPick: {
      offer: ['p-rich', 'p-ale', 'p-click'],
      pick: 2,
      deadlineAt: Date.now() + 20_000,
      selected: [],
      confirmed: false,
      opponentReady: false,
      ...overrides,
    },
  } as unknown as GameState
}

const cards = (): HTMLButtonElement[] => [
  ...document.querySelectorAll<HTMLButtonElement>('#perk-cards .perk-card'),
]
const confirmBtn = (): HTMLButtonElement =>
  document.getElementById('perk-confirm-btn') as HTMLButtonElement
const status = (): string => document.getElementById('perk-status')!.textContent

describe('perk pick screen (DOM)', () => {
  it('shows one card per offered perk with its flavor, and the seconds left', () => {
    perks.renderPerksScreen(pickState())
    expect(cards().map((c) => c.dataset.perk)).toEqual(['p-rich', 'p-ale', 'p-click'])
    expect(cards()[0].textContent).toContain('Name p-rich')
    expect(cards()[0].textContent).toContain('About p-rich')
    expect(document.querySelector('h1')!.textContent).toBe('Choose 2 perks')
    expect(document.getElementById('perk-timer')!.textContent).toBe('20')
  })

  it('toggles a perk on a card click', () => {
    perks.renderPerksScreen(pickState())
    cards()[1].click()
    expect(togglePerk).toHaveBeenCalledWith('p-ale')
  })

  it('enables Confirm only with exactly the pick count selected', () => {
    perks.renderPerksScreen(pickState({ selected: ['p-rich'] }))
    expect(confirmBtn().disabled).toBe(true)
    expect(confirmBtn().textContent).toBe('Confirm (1/2)')

    perks.updatePerksScreen(pickState({ selected: ['p-rich', 'p-click'] }))
    expect(confirmBtn().disabled).toBe(false)
    const selected = cards().filter((c) => c.classList.contains('selected'))
    expect(selected.map((c) => c.dataset.perk)).toEqual(['p-rich', 'p-click'])
    confirmBtn().click()
    expect(confirmPerks).toHaveBeenCalledOnce()
  })

  it('locks the cards once confirmed and waits for the opponent', () => {
    perks.renderPerksScreen(pickState({ selected: ['p-rich', 'p-ale'], confirmed: true }))
    expect(cards().every((c) => c.disabled)).toBe(true)
    expect(confirmBtn().disabled).toBe(true)
    expect(status()).toBe('Waiting for your opponent…')

    perks.updatePerksScreen(
      pickState({ selected: ['p-rich', 'p-ale'], confirmed: true, opponentReady: true }),
    )
    expect(status()).toBe('Starting…')
  })

  it('says when the opponent is ready, never what they took', () => {
    perks.renderPerksScreen(pickState({ opponentReady: true }))
    expect(status()).toBe('Your opponent is ready')
  })

  it('keeps the Confirm text node when the opponent gets ready', () => {
    perks.renderPerksScreen(pickState({ selected: ['p-rich', 'p-ale'] }))
    const label = confirmBtn().firstChild
    perks.updatePerksScreen(pickState({ selected: ['p-rich', 'p-ale'], opponentReady: true }))
    expect(confirmBtn().firstChild).toBe(label)
  })
})

describe('room perk pick inputs (DOM)', () => {
  const TWO_OF_THREE = { on: true, pick: 2, offered: 3 }

  function roomState(isRoomCreator: boolean, perkPick = TWO_OF_THREE, mode = 'idler'): GameState {
    return {
      roomCode: 'ABC123',
      roomSettings: { mode, goal: getDefaultGoal('idler'), perkPick },
      roomPlayers: ['Me'],
      isRoomCreator,
    } as unknown as GameState
  }

  const toggle = () => document.getElementById('perk-toggle') as HTMLButtonElement | null
  const input = (id: string) => document.getElementById(id) as HTMLInputElement
  const commit = (el: HTMLInputElement, value: string): void => {
    el.value = value
    el.dispatchEvent(new Event('change'))
  }

  it('shows the toggle and the two counts, bounded by the offer and the mode', () => {
    screens.renderRoomScreen(roomState(true))
    expect(toggle()!.textContent).toBe('On')
    expect(toggle()!.getAttribute('aria-pressed')).toBe('true')
    expect(input('perk-pick-input').value).toBe('2')
    expect(input('perk-pick-input').max).toBe('3')
    expect(input('perk-offered-input').value).toBe('3')
    expect(input('perk-offered-input').max).toBe(String(PERKS.length))
  })

  it('turns perks off and greys the counts out', () => {
    screens.renderRoomScreen(roomState(true))
    toggle()!.click()
    expect(updateRoomSettings).toHaveBeenCalledWith({ perkPick: { on: false } })
    screens.updateRoomScreen(roomState(true, { ...TWO_OF_THREE, on: false }))
    expect(toggle()!.textContent).toBe('Off')
    expect(input('perk-pick-input').disabled).toBe(true)
    expect(input('perk-offered-input').disabled).toBe(true)
  })

  it('sends each count, clamped to its input’s range', () => {
    screens.renderRoomScreen(roomState(true))
    commit(input('perk-offered-input'), '2')
    expect(updateRoomSettings).toHaveBeenLastCalledWith({ perkPick: { offered: 2 } })
    commit(input('perk-pick-input'), '7')
    expect(updateRoomSettings).toHaveBeenLastCalledWith({ perkPick: { pick: 3 } })
    expect(input('perk-pick-input').value).toBe('3')
  })

  it('shows the joining player the pick as text', () => {
    screens.renderRoomScreen(roomState(false))
    expect(toggle()).toBeNull()
    expect(document.getElementById('perk-pick-value')!.textContent).toBe('Pick 2 of 3')
    screens.updateRoomScreen(roomState(false, { ...TWO_OF_THREE, on: false }))
    expect(document.getElementById('perk-pick-value')!.textContent).toBe('Off')
  })
})

describe('enemy perks in the espionage panel (DOM)', () => {
  function playing(owned: string[], opponentPerks?: string[]): GameState {
    const player = createInitialState(getModeDefinition('idler'))
    for (const id of owned) player.upgrades[id] = 1
    return {
      screen: 'playing',
      mode: 'idler',
      player,
      opponent: { resources: {}, rates: {}, ...(opponentPerks ? { perks: opponentPerks } : {}) },
      opponentPurchaseFeed: [],
      incomingAttacks: [],
      debuffs: [],
    } as unknown as GameState
  }

  function render(state: GameState): string {
    const container = document.createElement('div')
    document.body.replaceChildren(container)
    espionage.espionagePanel.render(container, state)
    return container.textContent
  }

  it('names the opponent’s perks once the Dossier is owned', () => {
    const text = render(playing(['e-se-mr', 'e-se-pk'], ['p-ale', 'p-click']))
    expect(text).toContain('Enemy Perks')
    expect(text).toContain('Name p-ale')
    expect(text).toContain('Name p-click')
    expect(text).not.toContain('Name p-rich')
  })

  it('says so when the opponent took none', () => {
    expect(render(playing(['e-se-mr', 'e-se-pk'], []))).toContain('No perks.')
  })

  it('has no perk section without the Dossier', () => {
    expect(render(playing(['e-se-mr']))).not.toContain('Enemy Perks')
  })
})
