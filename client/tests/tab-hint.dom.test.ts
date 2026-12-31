// @vitest-environment happy-dom
//
// A tab's hint marks it until the player first opens it in a match, and so does
// a tab unlocking mid-match. A repeating hint marks it whenever its condition
// holds and the tab isn't open. News marks a tab until it is next opened, even one
// already opened. DOM tier because what fails is the class on a live
// tab button and a real click.

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { GameState } from '../src/game.js'
import type { Panel } from '../src/ui/panels.js'
import {
  bindTabEvents,
  configurePanels,
  refreshTabHints,
  refreshTabLocks,
  renderTabGrid,
} from '../src/ui/panels.js'
import { resetDom } from './dom-harness.js'

const state = {} as GameState
let hinting = true
let unlocked = true
let attackUnlocked = false
let highlight = false

const stub = (id: string): Panel => ({ id, label: id, icon: 'x', render() {} })
const hint = { when: () => hinting, title: 'something to buy' }
const news = { when: () => highlight, title: 'highlight unlocked' }

function mount(): void {
  configurePanels([
    { index: 0, panel: stub('play'), news },
    { index: 1, panel: stub('upgrades'), hint },
    { index: 2, panel: stub('gated'), isUnlocked: () => unlocked, hint },
    { index: 3, panel: stub('attack'), isUnlocked: () => attackUnlocked },
  ])
  document.body.innerHTML = renderTabGrid(state)
  bindTabEvents()
}

const tab = (i: number) => document.getElementById(`tab-${i}`)!
const frame = () => {
  refreshTabLocks(state)
  refreshTabHints(state)
}

beforeEach(() => {
  hinting = true
  unlocked = true
  attackUnlocked = false
  highlight = false
})

afterEach(() => {
  resetDom()
})

describe('tab hint', () => {
  it('follows its condition until the tab is opened', () => {
    mount()
    expect(tab(1).classList.contains('hint')).toBe(true)
    expect(tab(1).title).toBe('upgrades — something to buy')
    hinting = false
    frame()
    expect(tab(1).classList.contains('hint')).toBe(false)
    expect(tab(1).title).toBe('upgrades')
  })

  it('stops for the rest of the match once the tab is opened', () => {
    mount()
    tab(1).click()
    expect(tab(1).classList.contains('hint')).toBe(false)
    tab(0).click()
    frame()
    expect(tab(1).classList.contains('hint')).toBe(false)
  })

  it('comes back in a new match', () => {
    mount()
    tab(1).click()
    mount()
    expect(tab(1).classList.contains('hint')).toBe(true)
  })

  it('waits for a locked tab to unlock', () => {
    unlocked = false
    mount()
    expect(tab(2).classList.contains('hint')).toBe(false)
    unlocked = true
    frame()
    expect(tab(2).classList.contains('hint')).toBe(true)
  })
})

describe('repeating hint', () => {
  const repeating = { when: () => hinting, title: 'something to claim', repeat: true }

  function mountRepeating(): void {
    configurePanels([
      { index: 0, panel: stub('play') },
      { index: 1, panel: stub('milestones'), hint: repeating },
    ])
    document.body.innerHTML = renderTabGrid(state)
    bindTabEvents()
  }

  it('comes back after the tab is opened and left, while its condition holds', () => {
    mountRepeating()
    expect(tab(1).classList.contains('hint')).toBe(true)
    tab(1).click()
    frame()
    expect(tab(1).classList.contains('hint')).toBe(false)
    tab(0).click()
    frame()
    expect(tab(1).classList.contains('hint')).toBe(true)
    expect(tab(1).title).toBe('milestones — something to claim')
  })

  it('shows when its condition turns true after the tab was opened', () => {
    hinting = false
    mountRepeating()
    tab(1).click()
    tab(0).click()
    frame()
    expect(tab(1).classList.contains('hint')).toBe(false)
    hinting = true
    frame()
    expect(tab(1).classList.contains('hint')).toBe(true)
  })

  it('never marks the open tab', () => {
    mountRepeating()
    tab(1).click()
    hinting = false
    frame()
    hinting = true
    frame()
    expect(tab(1).classList.contains('hint')).toBe(false)
  })
})

describe('unlock hint', () => {
  it('marks a tab that unlocks mid-match until it is opened', () => {
    mount()
    expect(tab(3).classList.contains('hint')).toBe(false)
    attackUnlocked = true
    frame()
    expect(tab(3).classList.contains('hint')).toBe(true)
    expect(tab(3).title).toBe('attack — new')
    tab(3).click()
    tab(0).click()
    frame()
    expect(tab(3).classList.contains('hint')).toBe(false)
    expect(tab(3).title).toBe('attack')
  })

  it('skips a tab that is already unlocked when the match starts', () => {
    attackUnlocked = true
    mount()
    frame()
    expect(tab(3).classList.contains('hint')).toBe(false)
  })

  it('stays after the hint condition lapses', () => {
    unlocked = false
    mount()
    unlocked = true
    hinting = false
    frame()
    expect(tab(2).classList.contains('hint')).toBe(true)
    expect(tab(2).title).toBe('gated — new')
  })
})

describe('news', () => {
  it('marks an opened tab when it fires from another tab, until the tab is opened again', () => {
    mount()
    tab(1).click()
    highlight = true
    frame()
    expect(tab(0).classList.contains('hint')).toBe(true)
    expect(tab(0).title).toBe('play — highlight unlocked')
    tab(0).click()
    expect(tab(0).classList.contains('hint')).toBe(false)
    expect(tab(0).title).toBe('play')
    tab(1).click()
    frame()
    expect(tab(0).classList.contains('hint')).toBe(false)
  })

  it('skips the tab the player is on', () => {
    mount()
    highlight = true
    frame()
    tab(1).click()
    frame()
    expect(tab(0).classList.contains('hint')).toBe(false)
  })

  it('skips news that is already true when the match starts', () => {
    highlight = true
    mount()
    tab(1).click()
    frame()
    expect(tab(0).classList.contains('hint')).toBe(false)
  })
})
