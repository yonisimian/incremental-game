// @vitest-environment happy-dom
//
// The generator cards show live figures: what a generator's copies deliver now
// (every bonus included, not the authored rate) and what one more copy would
// add. DOM tier because the figures are painted in place, and keeping the
// buttons the same nodes across a rate change is what stops a moving rate from
// swallowing a tap. A price, count or Buy max change rebuilds the cards, and
// that rebuild must keep the buttons too, or a Buy pressed during it is lost.

import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  COUNTDOWN_SEC,
  ROUND_DURATION_SEC,
  computeRateBreakdown,
  getGeneratorCost,
  getModeDefinition,
  registerMode,
  type PlayerState,
  producedResource,
} from '@game/shared'
import type { GameState } from '../src/game.js'
import { DISCOUNTED_COST_MARKER, INFLATED_COST_MARKER } from '../src/ui/helpers.js'
import { formatNumber } from '../src/ui/format-number.js'

const { doBuyGenerator } = vi.hoisted(() => ({ doBuyGenerator: vi.fn() }))
vi.mock('../src/game.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/game.js')>()),
  doBuyGenerator,
}))

const { generatorsPanel } = await import('../src/ui/panels/generators-panel.js')

const mode = getModeDefinition('test')
const G0 = mode.generators[0]
/** A repeatable ×1.1 on the first generator's output. */
const G0_BOOST = 'g1-mf'
/** Unlocks the generators panel and the first generator. */
const G0_UNLOCK = 'g1-g2'

function makeState(player: Partial<PlayerState>): GameState {
  return {
    screen: 'playing',
    mode: 'test',
    goal: { type: 'timed', label: '⏱ Timed', durationSec: ROUND_DURATION_SEC },
    player: {
      score: 0,
      resources: { r0: 0, r1: 0 },
      upgrades: { [G0_UNLOCK]: 1 },
      generators: {},
      pendingAttacks: [],
      meta: { highlight: producedResource(G0)! },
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
  doBuyGenerator.mockClear()
  document.body.innerHTML = ''
})

describe('generators panel — meta generators', () => {
  const META = mode.generators.find((g) => producedResource(g) === null)!
  const card = (el: HTMLElement, id: string) => el.querySelector(`[data-generator="${id}"]`)!

  it('shows a meta generator’s output as copies of its target', () => {
    const el = render(makeState({ generators: { [META.id]: 2 } }))
    const icon = mode.flavors[0].generators.find((g) => g.id === G0.id)!.icon
    expect(el.querySelector(`[data-rate-for="${META.id}"]`)!.textContent).toBe(
      `+${META.production.rate * 2} ${icon}/s`,
    )
  })

  it('marks produced copies, prices the next one off the bought ones, and sells only those', () => {
    const held = { generators: { [G0.id]: 5 } }
    const mixed = render(makeState({ ...held, producedGenerators: { [G0.id]: 3 } }))
    expect(card(mixed, G0.id).querySelector('.generator-count')!.textContent).toBe('×5 (3 free)')
    expect(card(mixed, G0.id).querySelector('[data-action="buy"]')!.textContent).toContain(
      formatNumber(getGeneratorCost(G0, 2)),
    )

    const free = render(makeState({ ...held, producedGenerators: { [G0.id]: 5 } }))
    expect(
      card(free, G0.id).querySelector<HTMLButtonElement>('[data-action="sell"]')!.disabled,
    ).toBe(true)
  })
})

describe('generators panel — live rates', () => {
  it('shows the delivered rate, bonuses included, not the authored one', () => {
    const state = makeState({ generators: { [G0.id]: 3 } })
    state.player.upgrades[G0_BOOST] = 5
    const el = render(state)
    const live = computeRateBreakdown(state.player, mode)[producedResource(G0)!].byGenerator[G0.id]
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
    registerMode('test', {
      ...mode,
      generators: mode.generators.map((g) => (g.id === G0.id ? { ...g, limit } : g)),
    })
    try {
      fn()
    } finally {
      registerMode('test', mode)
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

  it('turns the same Buy button into Maxed when an update reaches the limit', () => {
    withLimit(10, () => {
      const rich = { r0: 0, r1: 1e9 }
      const el = render(makeState({ generators: { [G0.id]: 9 }, resources: rich }))
      const buy = button(el, 'buy')
      expect(buy.disabled).toBe(false)

      generatorsPanel.update!(makeState({ generators: { [G0.id]: 10 }, resources: rich }))

      expect(button(el, 'buy')).toBe(buy)
      expect(buy.textContent).toContain('Maxed')
      expect(buy.disabled).toBe(true)
      expect(card(el).querySelector('.generator-count')!.textContent).toBe('×10/10')
    })
  })
})

describe('generators panel — rebuilding the cards', () => {
  const RICH = { r0: 1e6, r1: 1e6 }
  const buttonOf = (el: HTMLElement, generator: string, action: string) =>
    el.querySelector<HTMLButtonElement>(
      `[data-generator="${generator}"] [data-action="${action}"]`,
    )!
  /** The upgrade whose `generatorUnlock` effect unlocks `generator`, if any. */
  const unlockOf = (generator: string) =>
    mode.upgrades.find((u) =>
      u.effects?.some((e) => e.type === 'generatorUnlock' && e.generator === generator),
    )?.id

  it('keeps the buttons when the price and Buy max total move', () => {
    const el = render(makeState({}))
    const buy = buttonOf(el, G0.id, 'buy')
    const buyMax = buttonOf(el, G0.id, 'buy-max')
    expect(buy.disabled).toBe(true)

    generatorsPanel.update!(makeState({ resources: RICH }))

    expect(buttonOf(el, G0.id, 'buy')).toBe(buy)
    expect(buttonOf(el, G0.id, 'buy-max')).toBe(buyMax)
    expect(buy.disabled).toBe(false)
    expect(buyMax.disabled).toBe(false)
  })

  it('buys from a button rendered before the rebuild', () => {
    const el = render(makeState({ resources: { r0: 0, r1: 35 } }))
    generatorsPanel.bind?.(makeState({}))
    const pressed = buttonOf(el, G0.id, 'buy')

    generatorsPanel.update!(makeState({ resources: RICH }))
    pressed.click()

    expect(doBuyGenerator).toHaveBeenCalledWith(G0.id)
  })

  it('adds a newly unlocked card without replacing the others', () => {
    const el = render(makeState({ resources: RICH }))
    const buy = buttonOf(el, G0.id, 'buy')
    // A generator the starting state doesn't show yet, and the upgrade that unlocks it.
    const later = mode.generators.find(
      (g) => !el.querySelector(`[data-generator="${g.id}"]`) && unlockOf(g.id),
    )!
    const card = () => el.querySelector(`[data-generator="${later.id}"]`)

    generatorsPanel.update!(
      makeState({ resources: RICH, upgrades: { [G0_UNLOCK]: 1, [unlockOf(later.id)!]: 1 } }),
    )

    expect(buttonOf(el, G0.id, 'buy')).toBe(buy)
    expect(card()).not.toBeNull()
  })
})

describe('generators panel — refund rate', () => {
  /** Run `fn` with the panel-unlock upgrade also raising every refund by +20%. */
  function withRefundRaise(fn: () => void): void {
    registerMode('test', {
      ...mode,
      sellRefund: { rate: 0.5, max: 0.8 },
      upgrades: mode.upgrades.map((u) =>
        u.id === G0_UNLOCK
          ? {
              ...u,
              effects: [
                ...(u.effects ?? []),
                { type: 'generatorRefund', generator: 'allGenerators', add: 0.2 },
              ],
            }
          : u,
      ),
    })
    try {
      fn()
    } finally {
      registerMode('test', mode)
    }
  }

  const sellText = (el: HTMLElement) =>
    el.querySelector(`[data-generator="${G0.id}"] [data-action="sell"]`)!.textContent
  /** The refund for the third copy at `rate`, cut by `cut`, as the sell credits it. */
  const refundAt = (rate: number, cut = 1) =>
    formatNumber(Math.floor(getGeneratorCost(G0, 2) * rate * cut))

  it('quotes the raised refund, marked up', () => {
    withRefundRaise(() => {
      const el = render(makeState({ generators: { [G0.id]: 3 } }))
      expect(sellText(el)).toContain(refundAt(0.7))
      expect(sellText(el)).toContain(INFLATED_COST_MARKER)
    })
  })

  it('marks an enemy cut down, and nets a cut against a raise', () => {
    const cutOnly = render(makeState({ generators: { [G0.id]: 3 }, incomingRefundFactor: 0.5 }))
    expect(sellText(cutOnly)).toContain(DISCOUNTED_COST_MARKER)
    withRefundRaise(() => {
      const both = render(makeState({ generators: { [G0.id]: 3 }, incomingRefundFactor: 0.5 }))
      expect(sellText(both)).toContain(refundAt(0.7, 0.5))
      expect(sellText(both)).toContain(DISCOUNTED_COST_MARKER) // 0.35 < 0.5
    })
  })
})
