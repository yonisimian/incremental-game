import { describe, expect, it } from 'vitest'
import type { GameState } from '../src/game.js'
import { ALL_PANELS, SETTINGS_PANEL_INDEX, getModeUI } from '../src/ui/mode-ui.js'

/** Minimal GameState carrying only the player upgrades an unlock gate reads. */
function playerWith(upgrades: Record<string, number>): GameState {
  return { player: { upgrades } } as unknown as GameState
}

describe('getModeUI', () => {
  it('surfaces the base panels plus the unlockable panels, in order', () => {
    const ui = getModeUI('test')
    expect(ui.panels.map((p) => p.panel.id)).toEqual([
      'play',
      'upgrades',
      'generators',
      'attack',
      'international-relationship',
      'espionage',
      'milestones',
      'data',
      'settings',
    ])
  })

  it('leaves the milestones tab out of a mode without milestones', async () => {
    const shared = await import('@game/shared')
    const base = shared.getModeDefinition('test')
    shared.registerMode('test', {
      ...base,
      milestones: undefined,
      flavors: base.flavors.map((f) => ({ ...f, milestones: undefined })),
    })
    try {
      expect(getModeUI('test').panels.map((p) => p.panel.id)).not.toContain('milestones')
    } finally {
      shared.registerMode('test', base)
    }
  })

  it('pins the always-available settings panel to the bottom-right slot', () => {
    const settings = getModeUI('test').panels.find((p) => p.panel.id === 'settings')
    expect(settings?.index).toBe(SETTINGS_PANEL_INDEX)
    expect(settings?.isUnlocked).toBeUndefined()
  })

  it('keeps the settings panel out of the panelUnlock picker list', () => {
    expect(ALL_PANELS.map((p) => p.id)).not.toContain('settings')
  })

  it('gates the generators panel on its panelUnlock effect', () => {
    // Exercises the Panel.id ↔ panelUnlock effect coupling end-to-end: a mismatch
    // would leave the gate open and these assertions would fail.
    const generators = getModeUI('test').panels.find((p) => p.panel.id === 'generators')
    expect(generators?.isUnlocked?.(playerWith({}))).toBe(false)
    expect(generators?.isUnlocked?.(playerWith({ 'g1-g2': 1 }))).toBe(true)
  })

  it('locks the attack panel until its unlock upgrade is owned', () => {
    // The test tree gates the attack panel behind the `a-unlock` upgrade.
    const attack = getModeUI('test').panels.find((p) => p.panel.id === 'attack')
    expect(attack?.isUnlocked?.(playerWith({}))).toBe(false)
    expect(attack?.isUnlocked?.(playerWith({ 'a-unlock': 1 }))).toBe(true)
  })

  it('locks the international-relationship panel until its unlock upgrade is owned', () => {
    // The test tree gates the relations panel behind the `ir-unlock` upgrade.
    const relations = getModeUI('test').panels.find(
      (p) => p.panel.id === 'international-relationship',
    )
    expect(relations?.isUnlocked?.(playerWith({}))).toBe(false)
    expect(relations?.isUnlocked?.(playerWith({ 'ir-unlock': 1 }))).toBe(true)
  })
})
