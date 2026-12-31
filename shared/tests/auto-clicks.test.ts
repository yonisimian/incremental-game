// `autoClick`: the clicks a player's own upgrades, perks and mode effects make,
// and the boot checks on the effect.

import { describe, expect, it } from 'vitest'
import { collectAutoClicks } from '../src/auto-clicks.js'
import { createInitialState, validateModeDefinition } from '../src/modes/index.js'
import type { ModeDefinition } from '../src/modes/types.js'
import type { EffectRef } from '../src/types.js'

const FLAT: EffectRef = { type: 'autoClick', clicksPerSec: 2 }
const PER_GEN: EffectRef = { type: 'autoClick', clicksPerSec: 0.25, generator: 'g0' }

/** A mode whose clicking is gated behind `click`, with auto-clickers on every host. */
function makeMode(refs: { mode?: EffectRef[]; upgrade?: EffectRef[]; perk?: EffectRef[] }) {
  const upgrades = [
    { id: 'click', effects: [{ type: 'systemUnlock', system: 'click' }] },
    { id: 'auto', effects: refs.upgrade ?? [] },
  ].map((u) => ({ ...u, category: 'c0', cost: [{ r0: { baseCost: 10 } }], purchaseLimit: 5 }))
  const mode: ModeDefinition = {
    resources: ['r0'],
    scoreResource: 'r0',
    upgrades,
    categories: [{ id: 'c0' }],
    perks: [{ id: 'helper', effects: refs.perk ?? [FLAT] }],
    goals: [{ type: 'timed', label: '⏱ Timed', durationSec: 30 }],
    effects: refs.mode ?? [],
    clicksEnabled: true,
    highlightEnabled: false,
    initialResources: {},
    initialMeta: {},
    generators: [
      { id: 'g0', cost: { r0: { baseCost: 10 } }, production: { resource: 'r0', rate: 1 } },
    ],
    attacks: [],
    pacts: [],
    flavors: [
      {
        id: 'test',
        displayName: 'Test',
        themeClass: 'test',
        scoreLabel: 'Score',
        showClickStats: false,
        resources: [{ key: 'r0', displayName: 'r0', icon: '🔵' }],
        upgrades: upgrades.map((u) => ({ id: u.id, name: u.id, icon: '⬆️', description: '' })),
        generators: [{ id: 'g0', name: 'g0', icon: '⚙️' }],
        attacks: [],
        pacts: [],
        perks: [{ id: 'helper', name: 'helper', icon: '🤖', description: '' }],
        categories: [{ id: 'c0', name: 'c0', icon: '🔵', color: '#fff' }],
      },
    ],
  }
  return mode
}

describe('collectAutoClicks', () => {
  it('scales an upgrade by its level, and by the copies of the generator it names', () => {
    const mode = makeMode({ upgrade: [FLAT, PER_GEN] })
    const state = createInitialState(mode)
    state.upgrades = { click: 1, auto: 3 }
    expect(collectAutoClicks(state, mode)).toBe(6)
    state.generators.g0 = 4
    expect(collectAutoClicks(state, mode)).toBe(6 + 0.25 * 3 * 4)
  })

  it('adds up the mode, upgrade and perk sources', () => {
    const mode = makeMode({ mode: [FLAT], upgrade: [FLAT], perk: [FLAT] })
    const state = createInitialState(mode, ['helper'])
    state.upgrades = { click: 1, auto: 1 }
    expect(collectAutoClicks(state, mode)).toBe(6)
  })

  it('clicks nothing until clicking is unlocked', () => {
    const mode = makeMode({ upgrade: [FLAT] })
    const state = createInitialState(mode)
    state.upgrades = { auto: 1 }
    expect(collectAutoClicks(state, mode)).toBe(0)
  })
})

describe('autoClick boot checks', () => {
  const boot = (mode: ModeDefinition) => () => {
    validateModeDefinition('auto', mode)
  }

  it('accepts it on the mode, an upgrade and a perk', () => {
    expect(boot(makeMode({ mode: [FLAT], upgrade: [PER_GEN], perk: [FLAT] }))).not.toThrow()
  })

  it('rejects an unknown generator, and a mode without clicks', () => {
    expect(boot(makeMode({ upgrade: [{ ...PER_GEN, generator: 'g9' }] }))).toThrow(
      /autoClick effect references unknown generator 'g9'/u,
    )
    expect(boot({ ...makeMode({ mode: [FLAT] }), clicksEnabled: false })).toThrow(
      /carries autoClick, but the mode has clicks disabled/u,
    )
  })

  it('rejects a rate no one could click at', () => {
    expect(boot(makeMode({ upgrade: [{ type: 'autoClick', clicksPerSec: 1000 }] }))).toThrow()
  })
})
