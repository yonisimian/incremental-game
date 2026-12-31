// @vitest-environment happy-dom
//
// In a match, Escape opens the Settings panel (where Resign now lives) instead
// of resigning, and a focused volume slider must not swallow it. Plain 1…0 and
// ← → switch tabs, by physical key and without modifiers. DOM tier because the
// failure is a real keydown on a real focused element.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

let current: { screen: string; mode: string | null }
const resignMatch = vi.fn<() => void>()
const switchToPanel = vi.fn<(index: number) => void>()
const switchToPanelRelative = vi.fn<(delta: number) => void>()

vi.mock('../src/game.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/game.js')>()),
  getState: () => current,
  resignMatch: () => {
    resignMatch()
  },
}))

vi.mock('../src/ui/panels.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/ui/panels.js')>()),
  switchToPanel: (i: number) => {
    switchToPanel(i)
  },
  switchToPanelRelative: (delta: number) => {
    switchToPanelRelative(delta)
  },
}))

const { initHotkeys, hotkeyHelp } = await import('../src/ui/hotkeys.js')
const { resetBindings, setBinding } = await import('../src/ui/key-map.js')
const { SETTINGS_PANEL_INDEX } = await import('../src/ui/mode-ui.js')
const { resetDom } = await import('./dom-harness.js')
const { openModal } = await import('../src/ui/modal.js')

initHotkeys()

function press(
  key: string,
  target: EventTarget = document.body,
  init: KeyboardEventInit = {},
): KeyboardEvent {
  // A named key's code is its name (Backspace, Escape); give a character's.
  const code = key.length > 1 ? key : ''
  const e = new KeyboardEvent('keydown', { key, code, bubbles: true, cancelable: true, ...init })
  target.dispatchEvent(e)
  return e
}

beforeEach(() => {
  current = { screen: 'playing', mode: 'test' }
  resignMatch.mockClear()
  switchToPanel.mockClear()
  switchToPanelRelative.mockClear()
})

afterEach(() => {
  resetBindings()
  resetDom()
})

describe('Escape hotkey', () => {
  it('opens the Settings panel mid-match without resigning', () => {
    press('Escape')
    expect(switchToPanel).toHaveBeenCalledWith(SETTINGS_PANEL_INDEX)
    expect(resignMatch).not.toHaveBeenCalled()
  })

  it('focuses Resign on a second press, once Settings is open', () => {
    const resignBtn = document.createElement('button')
    resignBtn.id = 'resign-btn'
    document.body.appendChild(resignBtn)
    press('Escape')
    expect(document.activeElement).toBe(resignBtn)
    expect(switchToPanel).not.toHaveBeenCalled()
    expect(resignMatch).not.toHaveBeenCalled()
  })

  it('still resigns during the countdown, which has no panels', () => {
    current = { screen: 'countdown', mode: 'test' }
    press('Escape')
    expect(resignMatch).toHaveBeenCalledTimes(1)
  })

  it('reaches the hotkeys from a focused volume slider', () => {
    const slider = document.createElement('input')
    slider.type = 'range'
    document.body.appendChild(slider)
    press('Escape', slider)
    expect(switchToPanel).toHaveBeenCalledWith(SETTINGS_PANEL_INDEX)
  })

  it('leaves keystrokes in a text input alone', () => {
    const input = document.createElement('input')
    input.type = 'text'
    document.body.appendChild(input)
    press('Escape', input)
    expect(switchToPanel).not.toHaveBeenCalled()
  })
})

describe('Tab hotkeys', () => {
  it('opens tabs 1…9 with the digit keys, and Settings with 0', () => {
    press('4', document.body, { code: 'Digit4' })
    expect(switchToPanel).toHaveBeenLastCalledWith(3)
    press('0', document.body, { code: 'Digit0' })
    expect(switchToPanel).toHaveBeenLastCalledWith(SETTINGS_PANEL_INDEX)
  })

  it('goes by the physical key, so AZERTY works without Shift', () => {
    press("'", document.body, { code: 'Digit4' })
    expect(switchToPanel).toHaveBeenCalledWith(3)
  })

  it('leaves Ctrl, Cmd and Alt with a digit to the browser', () => {
    for (const mod of ['ctrlKey', 'metaKey', 'altKey'] as const) {
      const e = press('4', document.body, { code: 'Digit4', [mod]: true })
      expect(e.defaultPrevented).toBe(false)
    }
    expect(switchToPanel).not.toHaveBeenCalled()
  })

  it('ignores a held digit', () => {
    press('4', document.body, { code: 'Digit4', repeat: true })
    expect(switchToPanel).not.toHaveBeenCalled()
  })

  it('leaves digits in a text input alone', () => {
    const input = document.createElement('input')
    input.type = 'text'
    document.body.appendChild(input)
    press('4', input, { code: 'Digit4' })
    expect(switchToPanel).not.toHaveBeenCalled()
  })

  it('does nothing outside a match', () => {
    current = { screen: 'lobby', mode: null }
    press('4', document.body, { code: 'Digit4' })
    expect(switchToPanel).not.toHaveBeenCalled()
  })

  it('steps to the previous and next tab with the arrows', () => {
    press('ArrowRight', document.body, { code: 'ArrowRight' })
    expect(switchToPanelRelative).toHaveBeenLastCalledWith(1)
    press('ArrowLeft', document.body, { code: 'ArrowLeft' })
    expect(switchToPanelRelative).toHaveBeenLastCalledWith(-1)
  })

  it('leaves Ctrl with an arrow to the OS', () => {
    press('ArrowRight', document.body, { code: 'ArrowRight', ctrlKey: true })
    expect(switchToPanelRelative).not.toHaveBeenCalled()
  })

  it('leaves the arrows to a focused volume slider', () => {
    const slider = document.createElement('input')
    slider.type = 'range'
    document.body.appendChild(slider)
    const e = press('ArrowRight', slider, { code: 'ArrowRight' })
    expect(switchToPanelRelative).not.toHaveBeenCalled()
    expect(e.defaultPrevented).toBe(false)
  })

  it('leaves the arrows to the tab grid', () => {
    const grid = document.createElement('div')
    grid.id = 'tab-grid'
    const tab = document.createElement('button')
    grid.appendChild(tab)
    document.body.appendChild(grid)
    press('ArrowRight', tab, { code: 'ArrowRight' })
    expect(switchToPanelRelative).not.toHaveBeenCalled()
  })
})

describe('rebound keys', () => {
  it('opens a tab with its new key, and not the old one', () => {
    setBinding('tab3', { code: 'KeyQ' })
    press('q', document.body, { code: 'KeyQ' })
    expect(switchToPanel).toHaveBeenCalledWith(3)
    switchToPanel.mockClear()
    press('4', document.body, { code: 'Digit4' })
    expect(switchToPanel).not.toHaveBeenCalled()
  })

  it('takes a key with the modifiers it was bound with', () => {
    setBinding('nextTab', { code: 'KeyE', ctrl: true })
    press('e', document.body, { code: 'KeyE' })
    expect(switchToPanelRelative).not.toHaveBeenCalled()
    press('e', document.body, { code: 'KeyE', ctrlKey: true })
    expect(switchToPanelRelative).toHaveBeenCalledWith(1)
  })

  it('does nothing for an unbound action', () => {
    setBinding('prevTab', null)
    const e = press('ArrowLeft')
    expect(switchToPanelRelative).not.toHaveBeenCalled()
    expect(e.defaultPrevented).toBe(false)
  })
})

describe('Keys rail rows', () => {
  const row = (does: string, vsBot = false) => hotkeyHelp(vsBot).find((r) => r.does === does)?.keys

  it('lists the default keys, tabs as one row', () => {
    expect(row('Click')).toEqual(['Space'])
    expect(row('Open a tab')).toEqual(['1…0'])
    expect(row('Previous / next tab')).toEqual(['←', '→'])
    expect(row('Pause')).toBeUndefined()
    expect(row('Pause', true)).toEqual(['P'])
    expect(row('Settings, then Resign')).toEqual(['Esc'])
  })

  it("shows the player's own keys, and leaves unbound ones out", () => {
    setBinding('click', { code: 'KeyX', ctrl: true })
    setBinding('tab3', { code: 'KeyQ' })
    setBinding('prevTab', null)
    expect(row('Click')).toEqual(['Ctrl', 'X'])
    expect(row('Open a tab')).toBeUndefined()
    expect(row('Open tab 4')).toEqual(['Q'])
    expect(row('Open tab 1')).toEqual(['1'])
    expect(row('Previous tab')).toBeUndefined()
    expect(row('Next tab')).toEqual(['→'])
  })
})

describe('Backspace hotkey', () => {
  /** A map's ⤢ button inside `parent`, counting its clicks. */
  function mountMap(parent: HTMLElement, zoomedIn = true): { clicks: () => number } {
    parent.insertAdjacentHTML(
      'beforeend',
      `<div class="tree-viewport${zoomedIn ? ' zoomed-in' : ''}">
        <button class="tree-overview-btn"></button>
      </div>`,
    )
    const btn = parent.querySelector<HTMLElement>('.tree-overview-btn')!
    let count = 0
    btn.addEventListener('click', () => count++)
    return { clicks: () => count }
  }

  function panelContainer(): HTMLElement {
    const el = document.createElement('div')
    el.id = 'panel-container'
    document.body.appendChild(el)
    return el
  }

  it('backs the in-game map out to the whole of it', () => {
    const map = mountMap(panelContainer())
    press('Backspace')
    expect(map.clicks()).toBe(1)
  })

  it('does nothing on the whole map already', () => {
    const map = mountMap(panelContainer(), false)
    press('Backspace')
    expect(map.clicks()).toBe(0)
  })

  it('backs out the tree reader over the game, not the map behind it', () => {
    const behind = mountMap(panelContainer())
    const overlay = openModal('backspace-reader', 'Upgrade tree', '<div class="stage"></div>')!
    const reader = mountMap(overlay.querySelector<HTMLElement>('.stage')!)
    press('Backspace')
    expect(reader.clicks()).toBe(1)
    expect(behind.clicks()).toBe(0)
    overlay.querySelector<HTMLElement>('.modal-close')!.click()
  })

  it('leaves the map behind another dialog alone', () => {
    const behind = mountMap(panelContainer())
    const overlay = openModal('backspace-other', 'Settings', '<p>no map</p>')!
    press('Backspace')
    expect(behind.clicks()).toBe(0)
    overlay.querySelector<HTMLElement>('.modal-close')!.click()
  })

  it('leaves Backspace in a text input alone', () => {
    const map = mountMap(panelContainer())
    const input = document.createElement('input')
    input.type = 'text'
    document.body.appendChild(input)
    press('Backspace', input)
    expect(map.clicks()).toBe(0)
  })
})
