// @vitest-environment happy-dom
// The milestones panel in a real DOM: one card per milestone with its
// condition and progress, a Claim button enabled only once the condition is
// met, a claimed card shown as such, a grant, a race's and a timed card's
// states, and the tab's hint while a card is claimable. Runs on the test
// mode's milestones.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { COUNTDOWN_SEC, ROUND_DURATION_SEC, getModeDefinition } from '@game/shared'
import type { PlayerState } from '@game/shared'
import type { GameState } from '../src/game.js'
import { getModeUI } from '../src/ui/mode-ui.js'
import { milestonesPanel } from '../src/ui/panels/milestones-panel.js'

vi.mock('../src/game.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/game.js')>()),
  doClaimMilestone: vi.fn(),
}))

const modeDef = getModeDefinition('test')

/** A test-mode player with `patch` on top. */
function playerState(patch: Partial<PlayerState> = {}): GameState {
  return {
    screen: 'playing',
    mode: 'test',
    goal: { type: 'timed', label: '⏱ Timed', durationSec: ROUND_DURATION_SEC },
    player: {
      score: 0,
      resources: { r0: 0, r1: 0 },
      upgrades: {},
      generators: {},
      pendingAttacks: [],
      meta: { gameSec: 1 },
      ...patch,
    },
    opponent: { score: 0, resources: {}, rates: {} },
    countdown: COUNTDOWN_SEC,
  } as unknown as GameState
}

function mount(state: GameState): HTMLElement {
  const container = document.createElement('div')
  document.body.appendChild(container)
  milestonesPanel.render(container, state)
  milestonesPanel.bind?.(state)
  return container
}

const card = (el: HTMLElement, id: string): HTMLElement =>
  el.querySelector<HTMLElement>(`.milestone-item[data-milestone="${id}"]`)!

afterEach(() => {
  document.body.innerHTML = ''
  vi.clearAllMocks()
})

describe('milestones panel', () => {
  it('renders one card per milestone, with its condition and progress', () => {
    const el = mount(playerState({ earned: { r0: 40 } }))
    expect(el.querySelectorAll('.milestone-item')).toHaveLength(modeDef.milestones!.length)
    const earn = card(el, 'earn-r0')
    expect(earn.querySelector('.milestone-condition')!.textContent).toMatch(/^Earn 100 /u)
    expect(earn.querySelector('.milestone-count')!.textContent).toBe('40 / 100')
    expect(card(el, 'own-generators').querySelector('.milestone-condition')!.textContent).toBe(
      'Own 3 generators',
    )
  })

  it('enables Claim only once the condition is met, and claims on click', async () => {
    const el = mount(playerState({ earned: { r0: 40 } }))
    const button = () => card(el, 'earn-r0').querySelector<HTMLButtonElement>('.milestone-claim')!
    expect(button().disabled).toBe(true)

    milestonesPanel.update?.(playerState({ earned: { r0: 100 } }))
    expect(button().disabled).toBe(false)
    expect(card(el, 'earn-r0').classList.contains('ready')).toBe(true)
    button().click()
    const { doClaimMilestone } = await import('../src/game.js')
    expect(vi.mocked(doClaimMilestone)).toHaveBeenCalledWith('earn-r0')
  })

  it('shows a claimed card as claimed, with no button', () => {
    const el = mount(playerState({ earned: { r0: 100 }, milestones: ['earn-r0'] }))
    const earn = card(el, 'earn-r0')
    expect(earn.classList.contains('claimed')).toBe(true)
    expect(earn.querySelector('.milestone-claim')).toBeNull()
    expect(earn.querySelector('.milestone-claimed')).not.toBeNull()
  })
})

describe('milestone kinds', () => {
  it('states counted conditions and a grant', () => {
    const el = mount(playerState({ counts: { clicks: 2 } }))
    const grant = card(el, 'click-grant')
    expect(grant.querySelector('.milestone-condition')!.textContent).toBe('Click 3 times')
    expect(grant.querySelector('.milestone-count')!.textContent).toBe('2 / 3')
    expect(grant.querySelector('.milestone-grant')!.textContent).toMatch(
      /^\+40 .* · \+1 .* · \+1 level of /u,
    )
    expect(card(el, 'attack-once').querySelector('.milestone-condition')!.textContent).toBe(
      'Launch 1 attacks',
    )
  })

  const race = (patch: Partial<PlayerState>): HTMLElement =>
    card(mount(playerState(patch)), 'race-clicks')
  const button = (c: HTMLElement) => c.querySelector<HTMLButtonElement>('.milestone-claim')

  it('shows an open race, then "checking" once met, until settled', () => {
    expect(race({}).querySelector('.milestone-tag')!.textContent).toBe('🏁 Race')
    const checking = race({ counts: { clicks: 5 } })
    expect(button(checking)!.disabled).toBe(true)
    expect(button(checking)!.textContent).toBe('Checking…')
  })

  it('lets a won race be claimed, and marks a lost one', () => {
    const won = race({ counts: { clicks: 5 }, races: { won: ['race-clicks'], lost: [] } })
    expect(button(won)!.disabled).toBe(false)
    expect(won.querySelector('.milestone-tag')!.textContent).toBe('Won — claim it')
    const lost = race({ races: { won: [], lost: ['race-clicks'] } })
    expect(button(lost)).toBeNull()
    expect(lost.classList.contains('lost')).toBe(true)
    expect(lost.querySelector('.milestone-tag')!.textContent).toBe('Taken by the opponent')
  })

  it('counts a timed card down, then marks it expired', () => {
    const open = card(mount(playerState({ meta: { gameSec: 10 } })), 'timed-r0')
    expect(open.querySelector('.milestone-tag [data-until="30"]')).not.toBeNull()
    document.body.innerHTML = ''
    const expired = card(
      mount(playerState({ earned: { r0: 50 }, meta: { gameSec: 30 } })),
      'timed-r0',
    )
    expect(expired.querySelector('.milestone-tag')!.textContent).toBe('Expired')
    expect(button(expired)).toBeNull()
    expect(expired.classList.contains('expired')).toBe(true)
  })
})

describe('milestones tab', () => {
  const slot = getModeUI('test').panels.find((s) => s.panel.id === 'milestones')!

  it('is placed in a mode with milestones', () => {
    expect(slot).toBeDefined()
    expect(slot.isUnlocked?.(playerState())).toBe(true)
  })

  it('hints while a card is claimable', () => {
    expect(slot.hint!.when(playerState({ earned: { r0: 40 } }))).toBe(false)
    expect(slot.hint!.when(playerState({ earned: { r0: 100 } }))).toBe(true)
    expect(
      slot.hint!.when(playerState({ earned: { r0: 100 }, milestones: ['earn-r0', 'timed-r0'] })),
    ).toBe(false)
  })
})
