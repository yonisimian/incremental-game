// The perk pick: its settings, held to what the mode can do, the quick-match
// roll, and the offer and pick rules the server applies.

import { describe, expect, it } from 'vitest'
import type { ModeDefinition } from '../src/modes/types.js'
import {
  DEFAULT_PERK_PICK,
  PERKS_OFF,
  clampPerkPick,
  drawPerkOffer,
  isValidPerkPick,
  perkOfferSize,
  randomPerkPick,
  rollPerkPick,
  updatePerkPick,
} from '../src/perk-pick.js'

const PERK_IDS = ['p0', 'p1', 'p2', 'p3']

function makeMode(perks = PERK_IDS): ModeDefinition {
  return {
    resources: ['r0'],
    scoreResource: 'r0',
    upgrades: [],
    goals: [{ type: 'timed', label: '⏱ Timed', durationSec: 30 }],
    clicksEnabled: false,
    highlightEnabled: false,
    initialResources: { r0: 0 },
    initialMeta: {},
    generators: [],
    attacks: [],
    pacts: [],
    perks: perks.map((id) => ({ id, start: { resources: { r0: 1 } } })),
    flavors: [
      {
        id: 'test',
        displayName: 'Test',
        themeClass: 'test',
        scoreLabel: 'Score',
        showClickStats: false,
        resources: [{ key: 'r0', displayName: 'Res', icon: '🔵' }],
        upgrades: [],
        generators: [],
        attacks: [],
        pacts: [],
        perks: perks.map((id) => ({ id, name: id, icon: '✨', description: '' })),
      },
    ],
  }
}

/** A deterministic rng cycling through `values`. */
function seq(...values: number[]): () => number {
  let i = 0
  return () => values[i++ % values.length]
}

describe('perk pick settings', () => {
  const mode = makeMode()
  const none = makeMode([])

  it('holds 1 ≤ pick ≤ offered ≤ the mode’s perks', () => {
    expect(clampPerkPick(mode, { on: true, pick: 1, offered: 3 })).toEqual({
      on: true,
      pick: 1,
      offered: 3,
    })
    expect(clampPerkPick(mode, { on: true, pick: 9, offered: 9 })).toEqual({
      on: true,
      pick: 4,
      offered: 4,
    })
    expect(clampPerkPick(mode, { on: true, pick: 3, offered: 2 }).pick).toBe(2)
    expect(clampPerkPick(mode, { on: true, pick: 0, offered: 0 })).toEqual({
      on: true,
      pick: 1,
      offered: 1,
    })
    expect(clampPerkPick(mode, { on: false, pick: 2.6, offered: 3.2 })).toEqual({
      on: false,
      pick: 3,
      offered: 3,
    })
  })

  it('allows keeping every offered perk', () => {
    expect(clampPerkPick(mode, { on: true, pick: 3, offered: 3 }).pick).toBe(3)
  })

  it('applies a partial update and ignores fields of the wrong type', () => {
    const current = { on: true, pick: 1, offered: 3 }
    expect(updatePerkPick(mode, current, { pick: 2 })).toEqual({ on: true, pick: 2, offered: 3 })
    expect(updatePerkPick(mode, current, { on: false })).toEqual({ ...current, on: false })
    expect(updatePerkPick(mode, current, { on: 'yes', pick: '2', offered: NaN })).toEqual(current)
    expect(updatePerkPick(mode, current, null)).toEqual(current)
    expect(updatePerkPick(mode, { on: true, pick: 3, offered: 3 }, { offered: 2 })).toEqual({
      on: true,
      pick: 2,
      offered: 2,
    })
  })

  it('offers nothing when off or when the mode has no perks', () => {
    expect(perkOfferSize(mode, DEFAULT_PERK_PICK)).toBe(3)
    expect(perkOfferSize(mode, { ...DEFAULT_PERK_PICK, on: false })).toBe(0)
    expect(perkOfferSize(none, DEFAULT_PERK_PICK)).toBe(0)
    expect(perkOfferSize(mode, PERKS_OFF)).toBe(0)
  })

  it('rolls a valid pick for a quick match', () => {
    expect(rollPerkPick(mode, () => 0)).toEqual({ on: true, pick: 1, offered: 1 })
    expect(rollPerkPick(mode, () => 0.999)).toEqual({ on: true, pick: 4, offered: 4 })
    expect(rollPerkPick(mode, seq(0.6, 0.4))).toEqual({ on: true, pick: 2, offered: 3 })
    expect(rollPerkPick(none)).toEqual(PERKS_OFF)
    for (let i = 0; i < 50; i++) {
      const s = rollPerkPick(mode)
      expect(clampPerkPick(mode, s)).toEqual(s)
    }
  })
})

describe('offer and pick', () => {
  const mode = makeMode()

  it('offers `offered` distinct perks of the mode', () => {
    const offer = drawPerkOffer(mode, 3, seq(0.99, 0, 0.5))
    expect(offer).toHaveLength(3)
    expect(new Set(offer).size).toBe(3)
    for (const id of offer) expect(PERK_IDS).toContain(id)
  })

  it('offers everything when `offered` is every perk', () => {
    expect(new Set(drawPerkOffer(mode, 4))).toEqual(new Set(PERK_IDS))
  })

  it('accepts exactly `pick` distinct perks from the offer', () => {
    const offer = ['p0', 'p1', 'p2']
    expect(isValidPerkPick(offer, 2, ['p2', 'p0'])).toBe(true)
    expect(isValidPerkPick(offer, 2, ['p0'])).toBe(false)
    expect(isValidPerkPick(offer, 2, ['p0', 'p0'])).toBe(false)
    expect(isValidPerkPick(offer, 1, ['p3'])).toBe(false)
    expect(isValidPerkPick(offer, 1, [7])).toBe(false)
  })

  it('picks at random from the offer when the player did not', () => {
    const picks = randomPerkPick(['p0', 'p1', 'p2'], 2, seq(0.5, 0.1))
    expect(isValidPerkPick(['p0', 'p1', 'p2'], 2, picks)).toBe(true)
  })
})
