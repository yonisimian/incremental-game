// @vitest-environment happy-dom
//
// The Upgrade Tree and Click Buttons chips must reflect and change the stored
// setting.
// DOM tier because the failure is a click on a live modal not reaching the setting.

import { afterEach, describe, expect, it } from 'vitest'
import { openSettings } from '../src/ui/settings-modal.js'
import { getTreeVisibility, setTreeVisibility } from '../src/ui/tree-visibility.js'
import { getClickLayout, setClickLayout } from '../src/ui/click-layout.js'
import { resetDom } from './dom-harness.js'

const chip = (mode: string) =>
  document.querySelector<HTMLButtonElement>(`[data-tree-visibility="${mode}"]`)!

afterEach(() => {
  setTreeVisibility('full')
  setClickLayout('cards')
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
