// @vitest-environment happy-dom
//
// The Play panel's layout and its highlight row, on the test mode: the
// click cards always sit above the highlight row whichever unlocks first, and
// the row is a segmented switch (one segment per resource, then Off, which
// becomes 🪔 Charge once the lantern is unlocked) with the lantern meter under
// it. The click layout setting swaps the cards for one click button with a
// small button per resource on its left to choose it. DOM tier because the
// order and the rows are about the rendered panel.

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  getModeDefinition,
  getModeFlavor,
  getResourceIcon,
  getResourceName,
  registerMode,
} from '@game/shared'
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
let counters: typeof import('../src/ui/counters.js')
let clickLayout: typeof import('../src/ui/click-layout.js')

beforeAll(async () => {
  // `ui/helpers.ts` resolves `#app` at import time, so it must exist first.
  document.body.innerHTML = '<div id="app"></div>'
  ;({ playPanel } = await import('../src/ui/panels/play-panel.js'))
  counters = await import('../src/ui/counters.js')
  clickLayout = await import('../src/ui/click-layout.js')
})

beforeEach(() => {
  vi.clearAllMocks()
  clickTarget = 'r0'
  clickLayout.setClickLayout('cards')
})

/** Upgrade ids that open each gate in the test tree. */
const CLICK = 'sc-unlock'
const HIGHLIGHT = 'sh-unlock'
const LANTERN = 'shb-unlock'
const FLARE = 'sh-flare'

function makeState(
  owned: string[],
  highlight: string | null = 'r0',
  debuffs: Modifier[] = [],
): GameState {
  return {
    screen: 'playing',
    mode: 'test',
    player: {
      score: 0,
      resources: {},
      upgrades: Object.fromEntries(owned.map((id) => [id, 1])),
      generators: {},
      pendingAttacks: [],
      meta: { highlight },
    },
    debuffs,
    incomingAutoClicksPerSec: 0,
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
    expect([...row.children].map((el) => el.className)).toEqual([
      'highlight-switch',
      'battery-bar',
      'highlight-surge',
    ])
    update(makeState([HIGHLIGHT]))
    expect(document.getElementById('battery-bar')).toBeNull()
  })
})

describe('highlight on clicks (👆 Guiding Hand)', () => {
  const HAND = 'sh-clicks'
  const note = (): HTMLElement | null => container.querySelector('#highlight-on-clicks')

  it('replaces the switch with a note naming the click boost', () => {
    render(makeState([CLICK, HIGHLIGHT, HAND], null))
    expect(container.querySelector('#highlight-row')).toBeNull()
    expect(note()!.textContent).toBe('👆 Boosts every click ×2')
  })

  it('swaps the switch for the note when bought mid-round', () => {
    render(makeState([CLICK, HIGHLIGHT], 'r0'))
    expect(note()).toBeNull()
    update(makeState([CLICK, HIGHLIGHT, HAND], 'r0'))
    expect(container.querySelector('#highlight-row')).toBeNull()
    expect(note()).not.toBeNull()
  })

  it('brings the switch back when the server refuses the predicted purchase', () => {
    render(makeState([CLICK, HIGHLIGHT], 'r0'))
    update(makeState([CLICK, HIGHLIGHT, HAND], 'r0'))
    update(makeState([CLICK, HIGHLIGHT], 'r0'))
    expect(note()).toBeNull()
    expect(pressed()).toEqual(['r0'])
  })

  it('marks a multiplier an incoming highlight debuff holds down', () => {
    const debuff: Modifier = { stage: 'multiplicative', field: 'highlightFactor', value: 0.5 }
    render(makeState([CLICK, HIGHLIGHT, HAND], 'r0', [debuff]))
    const mult = note()!.querySelector('.highlight-mult')!
    expect(mult.textContent).toBe('×1.5')
    expect(mult.classList.contains('debuffed')).toBe(true)
  })
})

describe('highlight surge', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  /** The highlight unlocked and a Flare bought at game second 10, seen at `gameSec`. */
  function flareState(gameSec: number, highlight: string | null = 'r0'): GameState {
    const state = makeState([HIGHLIGHT, FLARE], highlight)
    state.player.meta = { highlight, gameSec, purchaseTimes: { [FLARE]: [10] } }
    return {
      ...state,
      matchId: 'play-panel-surge',
      opponent: { score: 0, resources: {}, rates: {} },
      timeLeft: 100,
    }
  }

  const line = (): HTMLElement => document.getElementById('highlight-surge')!

  it('stays hidden until a Flare is bought', () => {
    render(makeState([HIGHLIGHT]))
    expect(line().hidden).toBe(true)
  })

  it('shows the surge with its countdown and folds it into the multiplier', () => {
    render(flareState(25))
    expect(line().hidden).toBe(false)
    expect(line().classList.contains('idle')).toBe(false)
    expect(line().textContent).toBe('🎇 Flare ×10 · 45.0s')
    const countdown = line().querySelector<HTMLElement>('[data-until]')!
    expect(countdown.dataset.until).toBe('70')
    // The held ×2 surges to ×20.
    expect(mults()).toEqual(['×20'])
  })

  it('counts down between snapshots off the predicted game clock', () => {
    let now = 5_000
    vi.spyOn(performance, 'now').mockImplementation(() => now)
    const state = { ...flareState(25), paused: false }
    render(state)
    counters.syncCounters(state, getModeDefinition('test'), {})
    counters.paintCounters()
    expect(line().textContent).toBe('🎇 Flare ×10 · 45.0s')
    now += 400
    counters.paintCounters()
    expect(line().textContent).toBe('🎇 Flare ×10 · 44.6s')
  })

  it('keeps the countdown element across snapshots of the same window', () => {
    render(flareState(25))
    const countdown = line().querySelector('[data-until]')
    update(flareState(25.5))
    expect(line().querySelector('[data-until]')).toBe(countdown)
  })

  it('dims while released, as the timer keeps running', () => {
    render(flareState(25, null))
    expect(line().hidden).toBe(false)
    expect(line().classList.contains('idle')).toBe(true)
    expect(line().title).toMatch(/timer keeps running/u)
  })

  it('shows under the 👆 Guiding Hand note, never dimmed', () => {
    const state = flareState(25, null)
    state.player.upgrades['sh-clicks'] = 1
    render(state)
    expect(line().hidden).toBe(false)
    expect(line().classList.contains('idle')).toBe(false)
    expect(container.querySelector('#highlight-on-clicks .highlight-mult')!.textContent).toBe('×20')
  })

  it('goes back once the window closes', () => {
    render(flareState(25))
    update(flareState(70))
    expect(line().hidden).toBe(true)
    expect(mults()).toEqual(['×2'])
  })
})

describe('sell surge', () => {
  const mode = getModeDefinition('test')

  /** The click unlock also carries a +1 click per sale surge (10 s, 3 stacks), for the test. */
  beforeAll(() => {
    registerMode('test', {
      ...mode,
      upgrades: mode.upgrades.map((u) =>
        u.id === CLICK
          ? {
              ...u,
              effects: [
                ...(u.effects ?? []),
                {
                  type: 'sellSurge',
                  generator: 'allGenerators',
                  field: 'clickIncome',
                  stage: 'additive',
                  perSold: 1,
                  durationSec: 10,
                  maxStacks: 3,
                },
              ],
            }
          : u,
      ),
    })
  })

  afterAll(() => {
    registerMode('test', mode)
  })

  /** Sales of g1 at the given game seconds, seen at `gameSec`. */
  function soldState(gameSec: number, sales: number[]): GameState {
    const state = makeState([CLICK])
    state.player.meta = { highlight: 'r0', gameSec, sellTimes: { g1: sales } }
    return { ...state, matchId: 'play-panel-sell-surge', timeLeft: 100 }
  }

  const slot = (): HTMLElement => document.getElementById('play-sell-surge-slot')!

  it('is empty before any sale', () => {
    render(soldState(5, []))
    expect(slot().childElementCount).toBe(0)
  })

  it('shows the stacked bonus and the time to the next drop', () => {
    render(soldState(5, [2, 4]))
    expect(slot().textContent).toBe('💸 per click +2 · 7.0s')
    expect(slot().querySelector<HTMLElement>('[data-until]')!.dataset.until).toBe('12')
  })

  it('steps down as windows close, then empties', () => {
    render(soldState(5, [2, 4]))
    update(soldState(12.5, [2, 4]))
    expect(slot().textContent).toBe('💸 per click +1 · 1.5s')
    update(soldState(14, [2, 4]))
    expect(slot().childElementCount).toBe(0)
  })

  it('keeps the countdown element across snapshots of the same stacks', () => {
    render(soldState(5, [2, 4]))
    const countdown = slot().querySelector('[data-until]')
    update(soldState(5.5, [2, 4]))
    expect(slot().querySelector('[data-until]')).toBe(countdown)
  })
})

describe('click layout', () => {
  const flavor = () => getModeFlavor(getModeDefinition('test'))
  const resources = () => getModeDefinition('test').resources
  const clickButton = (): HTMLButtonElement =>
    document.getElementById('click-btn') as HTMLButtonElement
  const pick = (key: string): HTMLButtonElement =>
    document.getElementById(`click-pick-${key}`) as HTMLButtonElement

  it('shows one card per resource by default', () => {
    render(makeState([CLICK]))
    expect(blocks()).toEqual(['click-cards'])
    expect([...container.querySelectorAll('.click-card')].map((el) => el.id)).toEqual(
      resources().map((key) => `click-btn-${key}`),
    )
    expect(clickButton()).toBeNull()
  })

  it('a card clicks its own resource', () => {
    render(makeState([CLICK]))
    document.getElementById('click-btn-r1')!.click()
    expect(doClick).toHaveBeenCalledExactlyOnceWith('r1')
  })

  describe('one button', () => {
    beforeEach(() => {
      clickLayout.setClickLayout('button')
    })

    it('puts a small button per resource left of the click button, above the highlight row', () => {
      render(makeState([CLICK, HIGHLIGHT]))
      expect(
        [...container.querySelectorAll('.click-row, .highlight-row')].map((el) => el.className),
      ).toEqual(['click-row', 'highlight-row'])
      const row = document.getElementById('click-row')!
      expect([...row.children].map((el) => el.className)).toEqual(['click-picker', 'click-card'])
      expect([...row.querySelectorAll('.click-pick')].map((el) => el.textContent)).toEqual(
        resources().map((key) => getResourceIcon(flavor(), key)),
      )
    })

    it('shows the chosen resource on the click button and marks its small button', () => {
      render(makeState([CLICK]))
      expect(document.getElementById('click-btn-icon')!.textContent).toBe(
        getResourceIcon(flavor(), 'r0'),
      )
      expect(document.getElementById('click-btn-name')!.textContent).toBe(
        getResourceName(flavor(), 'r0'),
      )
      expect(pick('r0').getAttribute('aria-pressed')).toBe('true')
      expect(pick('r1').classList.contains('selected')).toBe(false)
    })

    it('follows a new target in place', () => {
      render(makeState([CLICK]))
      const before = clickButton()
      clickTarget = 'r1'
      update(makeState([CLICK]))
      expect(clickButton()).toBe(before)
      expect(document.getElementById('click-btn-name')!.textContent).toBe(
        getResourceName(flavor(), 'r1'),
      )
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

  it('swaps layouts mid-match on the next update, and the new controls work', () => {
    render(makeState([CLICK]))
    clickLayout.setClickLayout('button')
    update(makeState([CLICK]))
    expect(document.getElementById('click-row')).not.toBeNull()
    expect(container.querySelector('.click-cards')).toBeNull()
    clickButton().click()
    expect(doClick).toHaveBeenCalledExactlyOnceWith()

    clickLayout.setClickLayout('cards')
    update(makeState([CLICK]))
    expect(blocks()).toEqual(['click-cards'])
    expect(clickButton()).toBeNull()
  })
})

describe('click key badges', () => {
  let keyMap: typeof import('../src/ui/key-map.js')

  beforeAll(async () => {
    keyMap = await import('../src/ui/key-map.js')
  })

  afterEach(() => {
    keyMap.resetBindings()
  })

  const badges = () =>
    [...container.querySelectorAll<HTMLElement>('.click-card-hotkey')].filter((el) => !el.hidden)
  const cycleHint = () =>
    container.querySelector('.click-cards-hotkey, .click-picker-hotkey')?.textContent

  it('shows the default keys', () => {
    render(makeState([CLICK]))
    expect(badges().map((el) => el.textContent)).toEqual(['Space'])
    expect(cycleHint()).toBe('Z to switch')
  })

  it("shows the player's own keys", () => {
    keyMap.setBinding('click', { code: 'KeyX', ctrl: true })
    keyMap.setBinding('clickTarget', { code: 'KeyQ' })
    render(makeState([CLICK]))
    expect(badges().map((el) => el.textContent)).toEqual(['Ctrl+X'])
    expect(cycleHint()).toBe('Q to switch')

    clickLayout.setClickLayout('button')
    render(makeState([CLICK]))
    expect(badges().map((el) => el.textContent)).toEqual(['Ctrl+X'])
    expect(cycleHint()).toBe('Q')
  })

  it('drops the badge of an unbound key', () => {
    keyMap.setBinding('click', null)
    keyMap.setBinding('clickTarget', null)
    render(makeState([CLICK]))
    expect(badges()).toEqual([])
    expect(cycleHint()).toBeUndefined()

    clickLayout.setClickLayout('button')
    render(makeState([CLICK]))
    expect(badges()).toEqual([])
    expect(cycleHint()).toBeUndefined()
  })
})
