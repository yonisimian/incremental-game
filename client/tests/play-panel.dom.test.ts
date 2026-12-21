// @vitest-environment happy-dom
//
// The Play panel's layout and its highlight row, on the real idler mode: the
// click cards always sit above the highlight row whichever unlocks first, and
// the row's round button shows what is highlighted (🔎 released, 🪔 once the
// lantern is unlocked), with the multiplier and then the lantern meter beside
// it. DOM tier because the order and the row are about the rendered panel.

import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Modifier } from '@game/shared'
import type { GameState } from '../src/game.js'
import type { Panel } from '../src/ui/panels.js'

const cycleHighlight = vi.fn()

vi.mock('../src/game.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/game.js')>()),
  cycleHighlight,
  doClick: vi.fn(),
}))

let playPanel: Panel

beforeAll(async () => {
  // `ui/helpers.ts` resolves `#app` at import time, so it must exist first.
  document.body.innerHTML = '<div id="app"></div>'
  ;({ playPanel } = await import('../src/ui/panels/play-panel.js'))
})

beforeEach(() => {
  vi.clearAllMocks()
})

/** Upgrade ids that open each gate in the idler tree. */
const CLICK = 'sc-unlock'
const HIGHLIGHT = 'sh-unlock'
const LANTERN = 'shb-unlock'

function makeState(
  owned: string[],
  highlight: string | null = 'r0',
  debuffs: Modifier[] = [],
): GameState {
  return {
    screen: 'playing',
    mode: 'idler',
    player: {
      score: 0,
      resources: {},
      upgrades: Object.fromEntries(owned.map((id) => [id, 1])),
      generators: {},
      pendingAttacks: [],
      meta: { highlight },
    },
    debuffs,
    paused: false,
  } as unknown as GameState
}

let container: HTMLElement

function render(state: GameState): void {
  container = document.createElement('div')
  document.body.replaceChildren(container)
  playPanel.render(container, state)
  playPanel.bind?.(state)
  playPanel.update?.(state)
}

const update = (state: GameState): void => playPanel.update?.(state)

/** The blocks in the panel, in DOM order. */
const blocks = (): string[] =>
  [...container.querySelectorAll('.click-cards, .highlight-row')].map((el) => el.className)

const button = (): HTMLButtonElement =>
  document.getElementById('highlight-btn') as HTMLButtonElement
const icon = (): string => document.getElementById('highlight-btn-icon')!.textContent
const mult = (): HTMLElement => document.getElementById('highlight-mult')!

describe('play panel order', () => {
  it('starts with both slots empty', () => {
    render(makeState([]))
    expect(blocks()).toEqual([])
    for (const slot of container.querySelectorAll('.play-slot')) expect(slot.innerHTML).toBe('')
  })

  it('keeps the click cards on top when the highlight unlocks after them', () => {
    render(makeState([CLICK]))
    expect(blocks()).toEqual(['click-cards'])
    update(makeState([CLICK, HIGHLIGHT]))
    expect(blocks()).toEqual(['click-cards', 'highlight-row'])
  })

  it('puts the click cards on top when they unlock after the highlight', () => {
    render(makeState([HIGHLIGHT]))
    expect(blocks()).toEqual(['highlight-row'])
    update(makeState([HIGHLIGHT, CLICK]))
    expect(blocks()).toEqual(['click-cards', 'highlight-row'])
  })

  it('titles each row, above it, and drops the title with its row', () => {
    const titles = (): string[] =>
      [...container.querySelectorAll('.play-slot-title')].map((el) => el.textContent)
    render(makeState([CLICK]))
    update(makeState([CLICK, HIGHLIGHT]))
    expect(titles()).toEqual(['Clicking', 'Highlight'])
    expect(
      container.querySelector('#play-click-slot > .play-slot-title + .click-cards'),
    ).not.toBeNull()
    expect(
      container.querySelector('#play-highlight-slot > .play-slot-title + #highlight-row'),
    ).not.toBeNull()
    update(makeState([CLICK]))
    expect(titles()).toEqual(['Clicking'])
  })

  it('removes only the block whose gate closes', () => {
    render(makeState([CLICK, HIGHLIGHT]))
    update(makeState([CLICK]))
    expect(blocks()).toEqual(['click-cards'])
  })
})

describe('highlight row', () => {
  it('shows the highlighted resource and its multiplier', () => {
    render(makeState([HIGHLIGHT], 'r0'))
    expect(icon()).toBe('🪵')
    expect(button().classList.contains('released')).toBe(false)
    expect(button().getAttribute('aria-label')).toBe('Highlighting Wood. Click for Ale')
    expect(mult().textContent).toBe('×2')
  })

  it('shows a dimmed 🔎 and ×1 while released', () => {
    render(makeState([HIGHLIGHT], null))
    expect(icon()).toBe('🔎')
    expect(button().classList.contains('released')).toBe(true)
    expect(button().getAttribute('aria-label')).toBe('Nothing highlighted. Click for Wood')
    expect(mult().textContent).toBe('×1')
    expect(mult().classList.contains('released')).toBe(true)
  })

  it('says the last step releases', () => {
    render(makeState([HIGHLIGHT], 'r1'))
    expect(button().getAttribute('aria-label')).toBe('Highlighting Ale. Click to release')
  })

  it('shows the lantern while released once the battery is unlocked', () => {
    render(makeState([HIGHLIGHT, LANTERN], null))
    expect(icon()).toBe('🪔')
  })

  it('follows a switch in place', () => {
    render(makeState([HIGHLIGHT], 'r0'))
    update(makeState([HIGHLIGHT], 'r1'))
    expect(icon()).toBe('🍺')
    update(makeState([HIGHLIGHT], null))
    expect(icon()).toBe('🔎')
    expect(button().classList.contains('released')).toBe(true)
  })

  it('cycles the highlight on a click', () => {
    render(makeState([HIGHLIGHT]))
    button().click()
    expect(cycleHighlight).toHaveBeenCalledOnce()
  })

  it('marks a multiplier an incoming debuff holds down', () => {
    const debuff: Modifier = { stage: 'multiplicative', field: 'highlightFactor', value: 0.5 }
    render(makeState([HIGHLIGHT], 'r0', [debuff]))
    expect(mult().classList.contains('debuffed')).toBe(true)
    expect(mult().textContent).not.toBe('×2')
  })

  it('adds the lantern meter after the multiplier when the battery unlocks, and drops it after', () => {
    render(makeState([HIGHLIGHT]))
    expect(document.getElementById('battery-bar')).toBeNull()
    update(makeState([HIGHLIGHT, LANTERN]))
    const row = document.getElementById('highlight-row')!
    expect([...row.children].map((el) => el.id)).toEqual([
      'highlight-btn',
      'highlight-mult',
      'battery-bar',
    ])
    update(makeState([HIGHLIGHT]))
    expect(document.getElementById('battery-bar')).toBeNull()
  })
})
