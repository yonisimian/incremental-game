// @vitest-environment happy-dom
//
// The force slider on a scalable attack: moving it re-quotes the card and the
// button throws at that scale; the slider element survives the re-render, so a
// drag isn't cut short. DOM tier because the slider and its events are the behavior.

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createInitialState, getModeDefinition, registerMode } from '@game/shared'
import type { ModeDefinition } from '@game/shared'
import type { GameState } from '../src/game.js'
import type { Panel } from '../src/ui/panels.js'

let current: GameState
const doActivateAttack = vi.fn()

vi.mock('../src/game.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/game.js')>()),
  getState: () => current,
  doActivateAttack: (...args: unknown[]) => {
    doActivateAttack(...args)
  },
}))

const base = getModeDefinition('test')
const mode: ModeDefinition = {
  ...base,
  effects: [
    ...(base.effects ?? []),
    { type: 'unlockAttack', attack: 'a0' },
    { type: 'unlockAttack', attack: 'a1' },
  ],
  attacks: base.attacks.map((a) =>
    a.id === 'a0' ? { ...a, scaling: { max: 3, prepareCost: 1, power: 1 } } : a,
  ),
}

let attackPanel: Panel

beforeAll(async () => {
  document.body.innerHTML = '<div id="app"></div>'
  registerMode('test', mode)
  ;({ attackPanel } = await import('../src/ui/panels/attack-panel.js'))
})
afterAll(() => {
  registerMode('test', base)
})

beforeEach(() => {
  doActivateAttack.mockClear()
  document.body.innerHTML = '<div id="host"></div>'
  const player = createInitialState(mode)
  player.resources = { r0: 1500, r1: 500 }
  current = { mode: 'test', player } as unknown as GameState
  attackPanel.render(document.getElementById('host')!, current)
  attackPanel.bind?.(current)
})

const card = (id: string): HTMLElement =>
  document.querySelector<HTMLElement>(`.attack-item[data-attack="${id}"]`)!
const slider = (): HTMLInputElement => card('a0').querySelector('input')!
const slide = (value: string): void => {
  slider().value = value
  slider().dispatchEvent(new Event('input', { bubbles: true }))
}

describe('attack force slider', () => {
  it('appears only on an attack that scales', () => {
    expect(slider().max).toBe('3')
    expect(slider().getAttribute('aria-label')).toContain('force')
    expect(card('a1').querySelector('input')).toBeNull()
  })

  it('re-quotes the card at the picked force, keeping the slider element', () => {
    const before = slider()
    slide('1.4')
    expect(slider()).toBe(before)
    expect(card('a0').textContent).toContain('Force ×1.4')
    expect(card('a0').textContent).toContain('Power ×1.4')
    const button = card('a0').querySelector<HTMLButtonElement>('.attack-btn')!
    expect(button.disabled).toBe(false)
    // Double the 1000 cost is out of reach.
    slide('2')
    expect(button.disabled).toBe(true)
  })

  it('throws at the picked force', () => {
    slide('1.4')
    card('a0').querySelector<HTMLButtonElement>('.attack-btn')!.click()
    expect(doActivateAttack).toHaveBeenCalledWith('a0', 1.4)
  })

  it('locks on the thrown force while the strike is in flight', () => {
    slide('1.4')
    current.player.pendingAttacks = [{ attack: 'a0', readyAtSec: 9, stealthPoints: 1, scale: 2 }]
    attackPanel.update?.(current)
    expect(slider().disabled).toBe(true)
    expect(card('a0').textContent).toContain('Force ×2')
  })
})
