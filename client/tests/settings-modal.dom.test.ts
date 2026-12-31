// @vitest-environment happy-dom
//
// The Upgrade Tree, Click Buttons and Diagnostics chips must reflect and change
// the stored setting.
// DOM tier because the failure is a click on a live modal not reaching the setting.

import { afterEach, describe, expect, it } from 'vitest'
import { openSettings } from '../src/ui/settings-modal.js'
import { getTreeVisibility, setTreeVisibility } from '../src/ui/tree-visibility.js'
import { getClickLayout, setClickLayout } from '../src/ui/click-layout.js'
import { initPerfOverlay, isDiagnosticsOn, setDiagnosticsOn } from '../src/ui/perf-overlay.js'
import { initHotkeys } from '../src/ui/hotkeys.js'
import { resetDom } from './dom-harness.js'

initPerfOverlay()
initHotkeys()

const chip = (mode: string) =>
  document.querySelector<HTMLButtonElement>(`[data-tree-visibility="${mode}"]`)!

afterEach(() => {
  setTreeVisibility('full')
  setClickLayout('cards')
  setDiagnosticsOn(false)
  resetDom()
})

describe('settings modal — upgrade tree visibility', () => {
  it('selects Full by default', () => {
    openSettings()
    expect(chip('full').classList.contains('selected')).toBe(true)
    expect(chip('hidden').classList.contains('selected')).toBe(false)
    expect(chip('peek').classList.contains('selected')).toBe(false)
  })

  it('selects and stores the mode the player clicks', () => {
    openSettings()
    chip('peek').click()

    expect(getTreeVisibility()).toBe('peek')
    expect(localStorage.getItem('tree-visibility')).toBe('peek')
    expect(chip('peek').classList.contains('selected')).toBe(true)
    expect(chip('full').classList.contains('selected')).toBe(false)
  })
})

describe('settings modal — click layout', () => {
  const layoutChip = (layout: string) =>
    document.querySelector<HTMLButtonElement>(`[data-click-layout="${layout}"]`)!

  it('selects Cards by default', () => {
    openSettings()
    expect(layoutChip('cards').classList.contains('selected')).toBe(true)
    expect(layoutChip('button').classList.contains('selected')).toBe(false)
  })

  it('selects and stores the layout the player clicks', () => {
    openSettings()
    layoutChip('button').click()

    expect(getClickLayout()).toBe('button')
    expect(localStorage.getItem('click-layout')).toBe('button')
    expect(layoutChip('button').classList.contains('selected')).toBe(true)
    expect(layoutChip('cards').classList.contains('selected')).toBe(false)
  })
})

describe('settings modal — diagnostics', () => {
  const diagChip = (value: string) =>
    document.querySelector<HTMLButtonElement>(`[data-diagnostics="${value}"]`)!
  const overlay = () => document.getElementById('perf-overlay')

  it('selects Off by default', () => {
    openSettings()
    expect(diagChip('off').classList.contains('selected')).toBe(true)
    expect(diagChip('on').classList.contains('selected')).toBe(false)
    expect(overlay()).toBeNull()
  })

  it('shows the overlay and stores the choice when the player clicks On', () => {
    openSettings()
    diagChip('on').click()

    expect(isDiagnosticsOn()).toBe(true)
    expect(localStorage.getItem('diagnostics-overlay')).toBe('on')
    expect(overlay()?.style.display).toBe('')
    expect(diagChip('on').classList.contains('selected')).toBe(true)

    diagChip('off').click()
    expect(isDiagnosticsOn()).toBe(false)
    expect(localStorage.getItem('diagnostics-overlay')).toBe('off')
    expect(overlay()?.style.display).toBe('none')
  })

  it('follows F6 while the settings are open', () => {
    openSettings()
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'F6', code: 'F6' }))

    expect(isDiagnosticsOn()).toBe(true)
    expect(diagChip('on').classList.contains('selected')).toBe(true)
    expect(diagChip('off').classList.contains('selected')).toBe(false)
  })
})
