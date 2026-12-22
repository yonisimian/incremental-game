// @vitest-environment happy-dom
//
// The Play panel's layout and its two rows, on the real idler mode: the click
// row always sits above the highlight row whichever unlocks first. The click
// row is one click button for the chosen resource, with a small button per
// resource on its left to choose it. The highlight row is a segmented switch
// (one segment per resource, then Off, which becomes 🪔 Charge once the lantern
// is unlocked) with the lantern meter under it. DOM tier because the order and
// the rows are about the rendered panel.

import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Modifier } from '@game/shared'
import type { GameState } from '../src/game.js'
import type { Panel } from '../src/ui/panels.js'

const setHighlight = vi.fn()
const doClick = vi.fn()
const setClickTarget = vi.fn()
let clickTarget = 'r0'

vi.mock('../src/game.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/game.js')>()),
  setHighlight,
  doClick,
  setClickTarget,
  getClickTarget: () => clickTarget,
}))

let playPanel: Panel

beforeAll(async () => {
  // `ui/helpers.ts` resolves `#app` at import time, so it must exist first.
  document.body.innerHTML = '<div id="app"></div>'
  ;({ playPanel } = await import('../src/ui/panels/play-panel.js'))
})

beforeEach(() => {
  vi.clearAllMocks()
  clickTarget = 'r0'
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
  [...container.querySelectorAll('.click-row, .highlight-row')].map((el) => el.className)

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

  it('keeps the click row on top when the highlight unlocks after them', () => {
    render(makeState([CLICK]))
    expect(blocks()).toEqual(['click-row'])
    update(makeState([CLICK, HIGHLIGHT]))
    expect(blocks()).toEqual(['click-row', 'highlight-row'])
  })

  it('puts the click row on top when they unlock after the highlight', () => {
    render(makeState([HIGHLIGHT]))
    expect(blocks()).toEqual(['highlight-row'])
    update(makeState([HIGHLIGHT, CLICK]))
    expect(blocks()).toEqual(['click-row', 'highlight-row'])
  })

  it('removes only the block whose gate closes', () => {
    render(makeState([CLICK, HIGHLIGHT]))
    update(makeState([CLICK]))
    expect(blocks()).toEqual(['click-row'])
  })

  it('titles each row, above it, and drops the title with its row', () => {
    const titled = (): string[][] =>
      [...container.querySelectorAll('.play-slot')]
        .filter((slot) => slot.firstElementChild)
        .map((slot) => [...slot.children].map((el) => el.textContent || el.id))
    render(makeState([CLICK]))
    update(makeState([CLICK, HIGHLIGHT]))
    expect(titled().map((slot) => slot[0])).toEqual(['Clicking', 'Highlight'])
    expect(titled().map((slot) => slot.length)).toEqual([2, 2])
    expect(
      container.querySelector('#play-click-slot > .play-slot-title + #click-row'),
    ).not.toBeNull()
    expect(
      container.querySelector('#play-highlight-slot > .play-slot-title + #highlight-row'),
    ).not.toBeNull()
    update(makeState([CLICK]))
    expect([...container.querySelectorAll('.play-slot-title')].map((el) => el.textContent)).toEqual(
      ['Clicking'],
    )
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

describe('click row', () => {
  const clickButton = (): HTMLButtonElement =>
    document.getElementById('click-btn') as HTMLButtonElement
  const pick = (key: string): HTMLButtonElement =>
    document.getElementById(`click-pick-${key}`) as HTMLButtonElement

  it('puts a small button per resource left of the click button', () => {
    render(makeState([CLICK]))
    const row = document.getElementById('click-row')!
    expect([...row.children].map((el) => el.className)).toEqual(['click-picker', 'click-card'])
    const picks = [...row.querySelectorAll('.click-pick')].map((el) => el.textContent)
    expect(picks).toEqual(['🪵', '🍺'])
  })

  it('shows the chosen resource on the click button and marks its small button', () => {
    render(makeState([CLICK]))
    expect(document.getElementById('click-btn-icon')!.textContent).toBe('🪵')
    expect(document.getElementById('click-btn-name')!.textContent).toBe('Wood')
    expect(pick('r0').getAttribute('aria-pressed')).toBe('true')
    expect(pick('r1').classList.contains('selected')).toBe(false)
  })

  it('follows a new target in place', () => {
    render(makeState([CLICK]))
    const before = clickButton()
    clickTarget = 'r1'
    update(makeState([CLICK]))
    expect(clickButton()).toBe(before)
    expect(document.getElementById('click-btn-icon')!.textContent).toBe('🍺')
    expect(document.getElementById('click-btn-name')!.textContent).toBe('Ale')
    expect(pick('r1').classList.contains('selected')).toBe(true)
    expect(pick('r0').getAttribute('aria-pressed')).toBe('false')
  })

  it('clicks the chosen resource and chooses with the small buttons', () => {
    render(makeState([CLICK]))
    clickButton().click()
    expect(doClick).toHaveBeenCalledExactlyOnceWith()
    pick('r1').click()
    expect(setClickTarget).toHaveBeenCalledExactlyOnceWith('r1')
  })
})
