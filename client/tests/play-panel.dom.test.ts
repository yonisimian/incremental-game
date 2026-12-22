// @vitest-environment happy-dom
//
// The Play panel's layout and its highlight row, on the real idler mode: the
// click cards always sit above the highlight row whichever unlocks first, and
// the row is a segmented switch (one segment per resource, then Off, which
// becomes 🪔 Charge once the lantern is unlocked) with the lantern meter under
// it. DOM tier because the order and the row are about the rendered panel.

import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Modifier } from '@game/shared'
import type { GameState } from '../src/game.js'
import type { Panel } from '../src/ui/panels.js'

const setHighlight = vi.fn()

vi.mock('../src/game.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/game.js')>()),
  setHighlight,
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

const segment = (key: string): HTMLButtonElement =>
  document.getElementById(`highlight-seg-${key}`) as HTMLButtonElement
/** Which segments are pressed, by id suffix. */
const pressed = (): string[] =>
  [...container.querySelectorAll('.highlight-seg[aria-pressed="true"]')].map((el) =>
    el.id.replace('highlight-seg-', ''),
  )
/** The visible multipliers' text. */
const mults = (): string[] =>
  [...container.querySelectorAll<HTMLElement>('.highlight-mult')]
    .filter((el) => !el.hidden)
    .map((el) => el.textContent)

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
  it('presses the held resource and shows its multiplier only there', () => {
    render(makeState([HIGHLIGHT], 'r0'))
    expect(pressed()).toEqual(['r0'])
    expect(mults()).toEqual(['×2'])
    expect(segment('r0').querySelector<HTMLElement>('.highlight-mult')!.hidden).toBe(false)
  })

  it('presses Off with no multiplier while released', () => {
    render(makeState([HIGHLIGHT], null))
    expect(pressed()).toEqual(['off'])
    expect(mults()).toEqual([])
    expect(segment('off').querySelector('#highlight-off-name')!.textContent).toBe('Off')
    expect(segment('off').querySelector<HTMLElement>('.highlight-seg-icon')!.hidden).toBe(true)
  })

  it('turns Off into 🪔 Charge once the lantern is unlocked', () => {
    render(makeState([HIGHLIGHT], null))
    update(makeState([HIGHLIGHT, LANTERN], null))
    const icon = segment('off').querySelector<HTMLElement>('.highlight-seg-icon')!
    expect(icon.hidden).toBe(false)
    expect(icon.textContent).toBe('🪔')
    expect(segment('off').querySelector('#highlight-off-name')!.textContent).toBe('Charge')
  })

  it('follows a switch in place', () => {
    render(makeState([HIGHLIGHT], 'r0'))
    const before = segment('r1')
    update(makeState([HIGHLIGHT], 'r1'))
    expect(segment('r1')).toBe(before)
    expect(pressed()).toEqual(['r1'])
    expect(mults()).toEqual(['×2'])
    update(makeState([HIGHLIGHT], null))
    expect(pressed()).toEqual(['off'])
  })

  it('sets the highlight straight to the clicked segment', () => {
    render(makeState([HIGHLIGHT], 'r0'))
    segment('r1').click()
    expect(setHighlight).toHaveBeenLastCalledWith('r1')
    segment('off').click()
    expect(setHighlight).toHaveBeenLastCalledWith(null)
  })

  it('drops focus after a pointer click, but keeps it for a keyboard press', () => {
    render(makeState([HIGHLIGHT], 'r0'))
    segment('r1').focus()
    segment('r1').dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }))
    expect(document.activeElement).not.toBe(segment('r1'))
    segment('r1').focus()
    segment('r1').dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 0 }))
    expect(document.activeElement).toBe(segment('r1'))
  })

  it('marks a multiplier an incoming debuff holds down', () => {
    const debuff: Modifier = { stage: 'multiplicative', field: 'highlightFactor', value: 0.5 }
    render(makeState([HIGHLIGHT], 'r0', [debuff]))
    const mult = segment('r0').querySelector('.highlight-mult')!
    expect(mult.classList.contains('debuffed')).toBe(true)
    expect(mult.textContent).not.toBe('×2')
  })

  it('adds the lantern meter under the switch when the battery unlocks, and drops it after', () => {
    render(makeState([HIGHLIGHT]))
    expect(document.getElementById('battery-bar')).toBeNull()
    update(makeState([HIGHLIGHT, LANTERN]))
    const row = document.getElementById('highlight-row')!
    expect([...row.children].map((el) => el.className)).toEqual(['highlight-switch', 'battery-bar'])
    update(makeState([HIGHLIGHT]))
    expect(document.getElementById('battery-bar')).toBeNull()
  })
})

describe('highlight on clicks (👆 Guiding Hand)', () => {
  const HAND = 'sh-clicks'

  /** The visible click-card badges, by resource. */
  const cardBadges = (): Record<string, string> =>
    Object.fromEntries(
      [...container.querySelectorAll<HTMLElement>('.click-card-mult')]
        .filter((el) => !el.hidden)
        .map((el) => [el.closest('.click-card')!.id.replace('click-btn-', ''), el.textContent]),
    )

  it('shows no card badge while the highlight boosts production', () => {
    render(makeState([CLICK, HIGHLIGHT], 'r0'))
    expect(cardBadges()).toEqual({})
    expect(mults()).toEqual(['×2'])
  })

  it('marks the held segment 👆 and badges the highlighted click card', () => {
    render(makeState([CLICK, HIGHLIGHT, HAND], 'r0'))
    expect(mults()).toEqual(['×2 👆'])
    expect(cardBadges()).toEqual({ r0: '×2' })
  })

  it('moves the badge with the highlight, and drops it while released', () => {
    render(makeState([CLICK, HIGHLIGHT, HAND], 'r0'))
    update(makeState([CLICK, HIGHLIGHT, HAND], 'r1'))
    expect(cardBadges()).toEqual({ r1: '×2' })
    update(makeState([CLICK, HIGHLIGHT, HAND], null))
    expect(cardBadges()).toEqual({})
  })

  it('marks a badge an incoming highlight debuff holds down', () => {
    const debuff: Modifier = { stage: 'multiplicative', field: 'highlightFactor', value: 0.5 }
    render(makeState([CLICK, HIGHLIGHT, HAND], 'r0', [debuff]))
    const badge = container.querySelector<HTMLElement>('#click-btn-r0 .click-card-mult')!
    expect(badge.textContent).toBe('×1.5')
    expect(badge.classList.contains('debuffed')).toBe(true)
  })
})
