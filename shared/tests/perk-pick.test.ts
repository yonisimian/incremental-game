// The perk pick: its settings, held to what the mode can do, the quick-match
// pick, and the offer and pick rules the server applies.

import { describe, expect, it } from 'vitest'
import type { ModeDefinition } from '../src/modes/types.js'
import {
  DEFAULT_PERK_PICK,
  PERKS_OFF,
  clampPerkPick,
  completePerkPick,
  drawPerkOffer,
  isPerkSelection,
  isValidPerkPick,
  perkOfferSize,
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

  it('defaults to a choice of one, held to the mode', () => {
    expect(clampPerkPick(mode, DEFAULT_PERK_PICK)).toEqual({ on: true, pick: 1, offered: 3 })
    expect(clampPerkPick(makeMode(['p0', 'p1']), DEFAULT_PERK_PICK).offered).toBe(2)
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

  it('accepts a selection in progress of up to `pick` distinct perks from the offer', () => {
    const offer = ['p0', 'p1', 'p2']
    expect(isPerkSelection(offer, 2, [])).toBe(true)
    expect(isPerkSelection(offer, 2, ['p1'])).toBe(true)
    expect(isPerkSelection(offer, 2, ['p0', 'p1', 'p2'])).toBe(false)
    expect(isPerkSelection(offer, 2, ['p1', 'p1'])).toBe(false)
    expect(isPerkSelection(offer, 2, ['p3'])).toBe(false)
  })

  it('picks at random from the offer when the player did not', () => {
    const picks = completePerkPick(['p0', 'p1', 'p2'], 2, [], seq(0.5, 0.1))
    expect(isValidPerkPick(['p0', 'p1', 'p2'], 2, picks)).toBe(true)
  })

  it('tops a partial selection up from the rest of the offer', () => {
    const offer = ['p0', 'p1', 'p2']
    for (const r of [0, 0.5, 0.99]) {
      const picks = completePerkPick(offer, 2, ['p1'], seq(r))
      expect(picks[0]).toBe('p1')
      expect(isValidPerkPick(offer, 2, picks)).toBe(true)
    }
    expect(completePerkPick(offer, 2, ['p2', 'p0'])).toEqual(['p2', 'p0'])
  })
})
