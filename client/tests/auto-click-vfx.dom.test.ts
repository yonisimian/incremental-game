// @vitest-environment happy-dom
//
// A partner's auto-click pact (Drum Accord) plays its clicks on the Play
// panel's click cards: one auto-styled click effect per click, paced from the
// rate the server reports, and none without a gift, while paused, or off the
// Play panel; and a cursor on the card the clicks land on while they come.
// Driven through the real Play panel on the test mode, so the wiring from
// `update` is covered too. DOM tier because the effects are nodes in
// the VFX layer.

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { getModeDefinition, registerMode } from '@game/shared'
import type { GameState } from '../src/game.js'
import type { Panel } from '../src/ui/panels.js'
import { installAnimateShim, resetDom } from './dom-harness.js'

let current: GameState
/** Where the automatic clicks land: the player's last clicked resource. */
let autoTarget = 'r0'

vi.mock('../src/game.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/game.js')>()),
  getState: () => current,
  predictClickIncome: () => 2,
  getAutoClickTarget: () => autoTarget,
  setHighlight: vi.fn(),
  doClick: vi.fn(),
}))

let playPanel: Panel
let getLayer: () => HTMLElement
let stopAutoClickVfx: () => void

beforeAll(async () => {
  // `ui/helpers.ts` resolves `#app` at import time, so it must exist first.
  document.body.innerHTML = '<div id="app"></div>'
  ;({ playPanel } = await import('../src/ui/panels/play-panel.js'))
  ;({ getLayer } = await import('../src/ui/vfx/shared.js'))
  ;({ stopAutoClickVfx } = await import('../src/ui/panels/auto-click-vfx.js'))
})

function makeState(incomingAutoClicksPerSec: number, paused = false): GameState {
  return {
    screen: 'playing',
    mode: 'test',
    player: {
      score: 0,
      resources: {},
      upgrades: { 'sc-unlock': 1 },
      generators: {},
      pendingAttacks: [],
      meta: { highlight: null },
    },
    debuffs: [],
    incomingAutoClicksPerSec,
    paused,
  } as unknown as GameState
}

/** Mount the Play panel showing `state`, as the panel router does. */
function show(state: GameState): void {
  current = state
  const container = document.createElement('div')
  document.body.appendChild(container)
  playPanel.render(container, state)
  playPanel.bind?.(state)
  playPanel.update?.(state)
}

/** A new snapshot (or local action) reaching the open Play panel. */
function update(state: GameState): void {
  current = state
  playPanel.update?.(state)
}

const autoPopups = (): string[] =>
  [...getLayer().querySelectorAll('.vfx-popup--auto')].map((el) => el.textContent)

/** Auto-click popups spawned while advancing the clock by `ms`. */
function spawnedDuring(ms: number): number {
  let count = 0
  // Popups outlive the sampling step, so count the new ones by removing them.
  for (let t = 0; t < ms; t += 100) {
    vi.advanceTimersByTime(100)
    count += autoPopups().length
    for (const el of getLayer().querySelectorAll('.vfx-popup--auto')) el.remove()
  }
  return count
}

beforeEach(() => {
  autoTarget = 'r0'
  vi.useFakeTimers()
  installAnimateShim()
  resetDom()
  getLayer().replaceChildren()
  document.body.appendChild(getLayer())
})

afterEach(() => {
  stopAutoClickVfx()
  vi.useRealTimers()
})

describe('auto-click effects', () => {
  it('plays one click effect per auto-click, showing one click of income', () => {
    show(makeState(3))
    vi.advanceTimersByTime(340)
    expect(autoPopups()).toEqual(['+2'])
    expect(getLayer().querySelector('.vfx-ripple--auto')).not.toBeNull()
    getLayer().replaceChildren()
    // 340 ms in, the next ones land at 667, 1000, … 2333: six in the next 2 s.
    expect(spawnedDuring(2000)).toBe(6)
  })

  it('plays nothing without an incoming gift', () => {
    show(makeState(0))
    vi.advanceTimersByTime(2000)
    expect(getLayer().children).toHaveLength(0)
  })

  it("plays the player's own auto-clicker's clicks, added to a gift", () => {
    const base = getModeDefinition('test')
    registerMode('test', {
      ...base,
      effects: [...(base.effects ?? []), { type: 'autoClick', clicksPerSec: 2 }],
    })
    try {
      show(makeState(0))
      expect(spawnedDuring(2000)).toBe(4)
      update(makeState(2))
      expect(spawnedDuring(2000)).toBe(8)
    } finally {
      registerMode('test', base)
    }
  })

  it('keeps an even cadence across snapshots at the same rate', () => {
    show(makeState(2))
    // A snapshot every 250 ms would restart a naive timer before it ever fires.
    let count = 0
    for (let i = 0; i < 8; i++) {
      vi.advanceTimersByTime(250)
      update(makeState(2))
      count += autoPopups().length
      for (const el of getLayer().querySelectorAll('.vfx-popup--auto')) el.remove()
    }
    expect(count).toBe(4)
  })

  it('stops when the gift ends and while the round is paused', () => {
    show(makeState(3))
    update(makeState(0))
    expect(spawnedDuring(2000)).toBe(0)

    update(makeState(3, true))
    expect(spawnedDuring(2000)).toBe(0)

    update(makeState(3))
    expect(spawnedDuring(1000)).toBe(3)
  })

  it('bundles clicks past the effect cap, keeping the income shown', () => {
    show(makeState(16))
    vi.advanceTimersByTime(130)
    // 16 clicks/s at 8 effects/s: each effect is two clicks of income.
    expect(autoPopups()).toEqual(['+4'])
  })

  it('stops once the click cards leave the DOM (another panel opened)', () => {
    show(makeState(3))
    resetDom()
    document.body.appendChild(getLayer())
    vi.advanceTimersByTime(400)
    expect(getLayer().children).toHaveLength(0)

    // Re-mounting a card without the panel's update does not restart it.
    const card = document.createElement('button')
    card.className = 'click-card'
    document.body.appendChild(card)
    expect(spawnedDuring(1000)).toBe(0)
  })
})

/** The cursors in place (not fading out), by the card each sits on. */
const cursorCards = (): string[] =>
  [...document.querySelectorAll('.auto-click-cursor:not([data-leaving])')].map(
    (el) => el.parentElement!.id,
  )

describe('auto-click cursor', () => {
  it('sits on the card the clicks land on while they come, one at a time', () => {
    show(makeState(3))
    expect(cursorCards()).toEqual(['click-btn-r0'])
    update(makeState(3))
    vi.advanceTimersByTime(1000)
    expect(cursorCards()).toEqual(['click-btn-r0'])
  })

  it('does not show without an incoming gift', () => {
    show(makeState(0))
    expect(cursorCards()).toEqual([])
  })

  it('moves to the card the player clicks next', () => {
    show(makeState(3))
    autoTarget = 'r1'
    update(makeState(3))
    expect(cursorCards()).toEqual(['click-btn-r1'])
  })

  it('stays put, the same element, when the rate changes', () => {
    show(makeState(3))
    const cursor = document.querySelector('.auto-click-cursor')
    update(makeState(5))
    expect(document.querySelectorAll('.auto-click-cursor')).toHaveLength(1)
    expect(document.querySelector('.auto-click-cursor')).toBe(cursor)
  })

  it('fades out when the gift ends and while the round is paused', () => {
    show(makeState(3))
    update(makeState(0))
    expect(cursorCards()).toEqual([])
    vi.advanceTimersByTime(250)
    expect(document.querySelector('.auto-click-cursor')).toBeNull()

    update(makeState(3))
    expect(cursorCards()).toEqual(['click-btn-r0'])
    update(makeState(3, true))
    expect(cursorCards()).toEqual([])
  })
})
