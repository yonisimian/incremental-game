// Perk drafts: the per-mode pick presets, checked against the tree, and the
// offer and pick rules the server applies.

import { describe, expect, it } from 'vitest'
import type { ModeDefinition } from '../src/modes/types.js'
import { registerMode } from '../src/modes/index.js'
import {
  NO_PERKS_DRAFT,
  drawPerkOffer,
  getDefaultPerkDraft,
  getPerkDrafts,
  isValidPerkPick,
  loadPerkDrafts,
  randomPerkPick,
  resolvePerkDraft,
  validatePerkDrafts,
} from '../src/perk-drafts.js'
import type { PerkDraft } from '../src/perk-drafts.js'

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

const draft = (id: string, offered: number, pick: number, isDefault = false): PerkDraft => ({
  id,
  label: id,
  offered,
  pick,
  ...(isDefault ? { default: true } : {}),
})

const file = (mode: string, drafts: PerkDraft[]) => ({ version: 1, mode, drafts })

/** A deterministic rng cycling through `values`. */
function seq(...values: number[]): () => number {
  let i = 0
  return () => values[i++ % values.length]
}

describe('validatePerkDrafts', () => {
  const mode = makeMode()
  const check = (drafts: PerkDraft[]) => () => {
    validatePerkDrafts('t', mode, drafts)
  }

  it('accepts sane presets, including "no perks"', () => {
    const sane = [draft('none', 0, 0), draft('classic', 3, 1, true), draft('all', 4, 4)]
    expect(check(sane)).not.toThrow()
  })

  it('rejects offering more perks than the tree has', () => {
    expect(check([draft('big', 5, 1, true)])).toThrow(/tree has only 4/)
  })

  it('rejects picking more than is offered', () => {
    expect(check([draft('greedy', 2, 3, true)])).toThrow(/picks 3 of only 2/)
  })

  it('rejects an offer nobody may pick from', () => {
    expect(check([draft('tease', 2, 0, true)])).toThrow(/pick none/)
  })

  it('needs exactly one default', () => {
    expect(check([draft('a', 1, 1), draft('b', 1, 1)])).toThrow(/found 0/)
    expect(check([draft('a', 1, 1, true), draft('b', 1, 1, true)])).toThrow(/found 2/)
  })

  it('rejects a duplicate id', () => {
    expect(check([draft('a', 1, 1, true), draft('a', 2, 1)])).toThrow(/duplicate/)
  })
})

describe('loadPerkDrafts / registry', () => {
  registerMode('drafts-test', makeMode())

  it('falls back to "No perks" for a mode without a file', () => {
    expect(getPerkDrafts('no-file-mode')).toEqual([NO_PERKS_DRAFT])
    expect(getDefaultPerkDraft('no-file-mode')).toBe(NO_PERKS_DRAFT)
  })

  it('registers a valid file and resolves presets by id, or the default', () => {
    loadPerkDrafts(
      'drafts-test',
      file('drafts-test', [draft('none', 0, 0), draft('one', 3, 1, true)]),
    )
    expect(getPerkDrafts('drafts-test').map((d) => d.id)).toEqual(['none', 'one'])
    expect(getDefaultPerkDraft('drafts-test').id).toBe('one')
    expect(resolvePerkDraft('drafts-test', 'none').id).toBe('none')
    expect(resolvePerkDraft('drafts-test', 'missing').id).toBe('one')
    expect(resolvePerkDraft('drafts-test', undefined).id).toBe('one')
  })

  it('rejects a file for another mode, a wrong version, and an unknown field', () => {
    expect(() => {
      loadPerkDrafts('drafts-test', file('other', [draft('a', 1, 1, true)]))
    }).toThrow(/says it is for 'other'/)
    expect(() => {
      loadPerkDrafts('drafts-test', {
        ...file('drafts-test', [draft('a', 1, 1, true)]),
        version: 2,
      })
    }).toThrow()
    expect(() => {
      loadPerkDrafts('drafts-test', {
        ...file('drafts-test', [draft('a', 1, 1, true)]),
        extra: true,
      })
    }).toThrow()
  })
})

describe('offer and pick', () => {
  const mode = makeMode()

  it('offers `offered` distinct perks of the mode', () => {
    const offer = drawPerkOffer(mode, draft('d', 3, 1), seq(0.99, 0, 0.5))
    expect(offer).toHaveLength(3)
    expect(new Set(offer).size).toBe(3)
    for (const id of offer) expect(PERK_IDS).toContain(id)
  })

  it('offers nothing for "no perks"', () => {
    expect(drawPerkOffer(mode, NO_PERKS_DRAFT)).toEqual([])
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
