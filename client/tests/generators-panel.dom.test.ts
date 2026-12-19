// @vitest-environment happy-dom
//
// The generator cards show live figures: what a generator's copies deliver now
// (every bonus included, not the authored rate) and what one more copy would
// add. DOM tier because the figures are painted in place, and keeping the
// buttons the same nodes across a rate change is what stops a moving rate from
// swallowing a tap.

import { afterEach, describe, expect, it } from 'vitest'
import {
  COUNTDOWN_SEC,
  ROUND_DURATION_SEC,
  computeRateBreakdown,
  getModeDefinition,
  registerMode,
  type PlayerState,
} from '@game/shared'
import type { GameState } from '../src/game.js'
import { generatorsPanel } from '../src/ui/panels/generators-panel.js'

const mode = getModeDefinition('idler')
const G0 = mode.generators[0]
/** A repeatable ×1.1 on the first generator's output. */
const G0_BOOST = 'g1-mf'
/** Unlocks the generators panel and the first generator. */
const G0_UNLOCK = 'g1-g2'

function makeState(player: Partial<PlayerState>): GameState {
  return {
    screen: 'playing',
    mode: 'idler',
    goal: { type: 'timed', label: '⏱ Timed', durationSec: ROUND_DURATION_SEC },
    player: {
      score: 0,
      resources: { r0: 0, r1: 0 },
      upgrades: { [G0_UNLOCK]: 1 },
      generators: {},
      pendingAttacks: [],
      meta: { highlight: G0.production.resource },
      ...player,
    },
    opponent: { score: 0, resources: {}, rates: {} },
    opponentPurchaseFeed: [],
    debuffs: [],
    incomingAttacks: [],
    pactBonuses: [],
    opponentPacts: [],
    opponentPactWindows: [],
    incomingAutoClicksPerSec: 0,
    timeLeft: ROUND_DURATION_SEC,
    paused: false,
    vsBot: false,
    matchId: 'test-match',
    upgrades: mode.upgrades,
    countdown: COUNTDOWN_SEC,
    endData: null,
    playerName: '',
    opponentName: '',
    roomCode: null,
    roomSettings: null,
    roomPlayers: [],
    isRoomCreator: false,
    serverActiveRooms: 0,
    roomError: null,
  } as unknown as GameState
}

function render(state: GameState): HTMLElement {
  const container = document.createElement('div')
  document.body.appendChild(container)
  generatorsPanel.render(container, state)
  return container
}

const rateText = (el: HTMLElement) => el.querySelector(`[data-rate-for="${G0.id}"]`)!.textContent
const gainOf = (el: HTMLElement, attr: string) =>
  el.querySelector(`[data-generator="${G0.id}"] [${attr}]`)?.textContent ?? null
/** The number in a `+0.5 🪵/s` figure. */
const amount = (text: string | null) => Number(/^\+([\d.]+) /.exec(text ?? '')![1])

afterEach(() => {
  document.body.innerHTML = ''
})

describe('generators panel — live rates', () => {
  it('shows the delivered rate, bonuses included, not the authored one', () => {
    const state = makeState({ generators: { [G0.id]: 3 } })
    state.player.upgrades[G0_BOOST] = 5
    const el = render(state)
    const live = computeRateBreakdown(state.player, mode)[G0.production.resource].byGenerator[G0.id]
    expect(live).toBeGreaterThan(G0.production.rate * 3)
    expect(rateText(el)).toContain(`+${Number(live.toFixed(1))} `)
  })

  it('shows what Buy 1 adds inside the button', () => {
    const el = render(makeState({ generators: { [G0.id]: 3 } }))
    expect(gainOf(el, 'data-gain-for')).toMatch(/^\+\d[\d.]* \S+\/s$/)
  })

  it('shows what Buy max adds for every copy it buys', () => {
    // 10 + 11.5 + 13.2 → exactly three copies of the 1.15× curve.
    const el = render(makeState({ generators: { [G0.id]: 0 }, resources: { r0: 0, r1: 35 } }))
    expect(
      el.querySelector(`[data-generator="${G0.id}"] [data-action="buy-max"]`)!.textContent,
    ).toContain('×3')
    expect(amount(gainOf(el, 'data-gain-max-for'))).toBeCloseTo(
      3 * amount(gainOf(el, 'data-gain-for')),
    )
  })

  it('shows no gain on a button that cannot buy', () => {
    // Copies held without the unlock (stolen): the buttons say Locked instead.
    const state = makeState({ generators: { [G0.id]: 3 }, resources: { r0: 0, r1: 1e6 } })
    state.player.upgrades = {}
    const el = render(state)
    expect(gainOf(el, 'data-gain-for')).toBeNull()
    expect(gainOf(el, 'data-gain-max-for')).toBeNull()
    // The blank line stays, so the lock doesn't shift the cards below.
    const lines = el.querySelectorAll(`[data-generator="${G0.id}"] .generator-gain`)
    expect([...lines].map((s) => s.textContent)).toEqual(['', ''])
  })

  it('repaints a moved rate without rebuilding the buttons', () => {
    const state = makeState({ generators: { [G0.id]: 3 } })
    const el = render(state)
    const button = el.querySelector(`[data-generator="${G0.id}"] button`)
    const before = rateText(el)

    // Another boost level moves the rate, and nothing else on the card.
    state.player.upgrades[G0_BOOST] = 1
    generatorsPanel.update!(state)

    expect(rateText(el)).not.toBe(before)
    expect(el.querySelector(`[data-generator="${G0.id}"] button`)).toBe(button)
  })
})

describe('generators panel — limits', () => {
  /** Run `fn` with the first generator capped at `limit` copies. */
  function withLimit(limit: number, fn: () => void): void {
    registerMode('idler', {
      ...mode,
      generators: mode.generators.map((g) => (g.id === G0.id ? { ...g, limit } : g)),
    })
    try {
      fn()
    } finally {
      registerMode('idler', mode)
    }
  }

  const card = (el: HTMLElement) => el.querySelector(`[data-generator="${G0.id}"]`)!
  const button = (el: HTMLElement, action: string) =>
    card(el).querySelector<HTMLButtonElement>(`[data-action="${action}"]`)!

  it('shows the count against the limit', () => {
    withLimit(10, () => {
      const el = render(makeState({ generators: { [G0.id]: 8 } }))
      expect(card(el).querySelector('.generator-count')!.textContent).toBe('×8/10')
    })
  })

  it('caps Buy max at the room left', () => {
    withLimit(10, () => {
      const el = render(makeState({ generators: { [G0.id]: 8 }, resources: { r0: 0, r1: 1e9 } }))
      expect(button(el, 'buy-max').textContent).toContain('×2')
    })
  })

  it('reads Maxed and disables both buys at the limit, leaving Sell open', () => {
    withLimit(10, () => {
      const el = render(makeState({ generators: { [G0.id]: 10 }, resources: { r0: 0, r1: 1e9 } }))
      for (const action of ['buy', 'buy-max']) {
        expect(button(el, action).textContent).toContain('Maxed')
        expect(button(el, action).disabled).toBe(true)
      }
      expect(button(el, 'sell').disabled).toBe(false)
    })
  })

  it('shows no limit on an unlimited generator', () => {
    const el = render(makeState({ generators: { [G0.id]: 8 } }))
    expect(card(el).querySelector('.generator-count')!.textContent).toBe('×8')
  })
})
