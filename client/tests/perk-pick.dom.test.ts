// @vitest-environment happy-dom
//
// What the perk pick looks like: the offered cards, the Confirm button that
// waits for exactly the pick count, the opponent's readiness, and the room's
// preset chips. DOM tier because these are about the rendered screens; the
// selection rules themselves are covered in perk-pick.test.ts.

import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ModeDefinition, PerkDefinition } from '@game/shared'
import {
  createInitialState,
  getDefaultGoal,
  getModeDefinition,
  loadPerkDrafts,
  registerMode,
} from '@game/shared'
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
  loadPerkDrafts('idler', {
    version: 1,
    mode: 'idler',
    drafts: [
      { id: 'none', label: 'No perks', offered: 0, pick: 0 },
      { id: 'two-of-three', label: 'Pick 2 of 3', offered: 3, pick: 2, default: true },
    ],
  })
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
})

describe('room perk preset picker (DOM)', () => {
  function roomState(isRoomCreator: boolean, perkDraft = 'two-of-three'): GameState {
    return {
      roomCode: 'ABC123',
      roomSettings: { mode: 'idler', goal: getDefaultGoal('idler'), perkDraft },
      roomPlayers: ['Me'],
      isRoomCreator,
    } as unknown as GameState
  }

  const chips = (): HTMLButtonElement[] => [
    ...document.querySelectorAll<HTMLButtonElement>('#perk-draft-chips .perk-draft-chip'),
  ]

  it('shows a chip per preset, the current one selected, and sends a pick', () => {
    screens.renderRoomScreen(roomState(true))
    expect(chips().map((c) => c.textContent)).toEqual(['No perks', 'Pick 2 of 3'])
    const selected = chips().filter((c) => c.classList.contains('selected'))
    expect(selected.map((c) => c.dataset.perkDraft)).toEqual(['two-of-three'])
    chips()[0].click()
    expect(updateRoomSettings).toHaveBeenCalledWith({ perkDraft: 'none' })
  })

  it('re-renders the chips when the preset changes', () => {
    screens.renderRoomScreen(roomState(true))
    screens.updateRoomScreen(roomState(true, 'none'))
    const selected = chips().filter((c) => c.classList.contains('selected'))
    expect(selected.map((c) => c.dataset.perkDraft)).toEqual(['none'])
  })

  it('shows the joining player the preset as text', () => {
    screens.renderRoomScreen(roomState(false))
    expect(chips()).toHaveLength(0)
    expect(document.getElementById('perk-draft-value')!.textContent).toBe('Pick 2 of 3')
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
