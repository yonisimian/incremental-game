import { describe, expect, it } from 'vitest'
import {
  formatPrerequisiteExpression,
  getPrerequisiteUpgradeIds,
  isPrerequisiteSatisfied,
  prerequisiteUnlockSec,
  validateUpgradePrerequisites,
} from '../src/prerequisites.js'
import type { PrerequisiteMetaKey } from '../src/prerequisites.js'
import type { PlayerState, PrerequisiteExpression, UpgradeDefinition } from '../src/types.js'

const baseState: PlayerState = {
  score: 0,
  resources: { r0: 0 },
  upgrades: { u0: 0, u1: 0, u2: 0 },
  generators: {},
  pendingAttacks: [],
  meta: {},
}

const ownedState: PlayerState = {
  ...baseState,
  upgrades: { u0: 1, u1: 0, u2: 1 },
}

const levelTwoState: PlayerState = {
  ...baseState,
  upgrades: { u0: 2, u1: 0, u2: 1 },
}

describe('isPrerequisiteSatisfied', () => {
  it('accepts no prerequisites', () => {
    expect(isPrerequisiteSatisfied(undefined, baseState)).toBe(true)
  })

  it('supports AND expressions', () => {
    expect(
      isPrerequisiteSatisfied(
        {
          type: 'all',
          items: [
            { type: 'upgrade', id: 'u0' },
            { type: 'upgrade', id: 'u2' },
          ],
        },
        ownedState,
      ),
    ).toBe(true)
    expect(
      isPrerequisiteSatisfied(
        {
          type: 'all',
          items: [
            { type: 'upgrade', id: 'u0' },
            { type: 'upgrade', id: 'u1' },
          ],
        },
        ownedState,
      ),
    ).toBe(false)
  })

  it('supports OR expressions', () => {
    expect(
      isPrerequisiteSatisfied(
        {
          type: 'any',
          items: [
            { type: 'upgrade', id: 'u0' },
            { type: 'upgrade', id: 'u1' },
          ],
        },
        ownedState,
      ),
    ).toBe(true)
    expect(
      isPrerequisiteSatisfied(
        {
          type: 'any',
          items: [
            { type: 'upgrade', id: 'u1' },
            { type: 'upgrade', id: 'u2' },
          ],
        },
        baseState,
      ),
    ).toBe(false)
  })

  it('supports upgrade minLevel requirements', () => {
    expect(isPrerequisiteSatisfied({ type: 'upgrade', id: 'u0', minLevel: 2 }, levelTwoState)).toBe(
      true,
    )
    expect(isPrerequisiteSatisfied({ type: 'upgrade', id: 'u0', minLevel: 2 }, ownedState)).toBe(
      false,
    )
  })

  it('supports nested AND/OR expressions', () => {
    const expr = {
      type: 'any' as const,
      items: [
        { type: 'upgrade' as const, id: 'u1' },
        {
          type: 'all' as const,
          items: [
            { type: 'upgrade' as const, id: 'u0' },
            { type: 'upgrade' as const, id: 'u2' },
          ],
        },
      ],
    }
    expect(isPrerequisiteSatisfied(expr, ownedState)).toBe(true)
  })

  describe('meta prerequisites', () => {
    const hitOnce: PrerequisiteExpression = { type: 'meta', key: 'attacksSuffered', min: 1 }

    it('reads an unstamped counter as zero', () => {
      expect(isPrerequisiteSatisfied(hitOnce, baseState)).toBe(false)
    })

    it('is satisfied once the counter reaches min (inclusive)', () => {
      const hit = { ...baseState, meta: { attacksSuffered: 1 } }
      expect(isPrerequisiteSatisfied(hitOnce, hit)).toBe(true)
      expect(isPrerequisiteSatisfied({ type: 'meta', key: 'attacksSuffered', min: 2 }, hit)).toBe(
        false,
      )
      expect(
        isPrerequisiteSatisfied(
          { type: 'meta', key: 'attacksSuffered', min: 2 },
          { ...baseState, meta: { attacksSuffered: 2 } },
        ),
      ).toBe(true)
    })

    it('ignores a non-numeric value under the key', () => {
      const odd = { ...baseState, meta: { attacksSuffered: 'lots' } }
      expect(isPrerequisiteSatisfied(hitOnce, odd)).toBe(false)
    })

    it('composes with upgrade prerequisites', () => {
      const expr: PrerequisiteExpression = {
        type: 'all',
        items: [{ type: 'upgrade', id: 'u0' }, hitOnce],
      }
      expect(isPrerequisiteSatisfied(expr, ownedState)).toBe(false)
      expect(isPrerequisiteSatisfied(expr, { ...ownedState, meta: { attacksSuffered: 1 } })).toBe(
        true,
      )
    })
  })

  describe('time prerequisites', () => {
    const fiveMin: PrerequisiteExpression = { type: 'meta', key: 'gameSec', min: 300 }
    const at = (gameSec: number, state = baseState): PlayerState => ({
      ...state,
      meta: { gameSec },
    })

    it('is locked before the game clock reaches min, and open from it on', () => {
      expect(isPrerequisiteSatisfied(fiveMin, baseState)).toBe(false)
      expect(isPrerequisiteSatisfied(fiveMin, at(299.9))).toBe(false)
      expect(isPrerequisiteSatisfied(fiveMin, at(300))).toBe(true)
    })

    it('composes with upgrade prerequisites in all and any groups', () => {
      const both: PrerequisiteExpression = {
        type: 'all',
        items: [{ type: 'upgrade', id: 'u0' }, fiveMin],
      }
      const either: PrerequisiteExpression = {
        type: 'any',
        items: [{ type: 'upgrade', id: 'u0' }, fiveMin],
      }
      expect(isPrerequisiteSatisfied(both, at(300))).toBe(false)
      expect(isPrerequisiteSatisfied(both, at(300, ownedState))).toBe(true)
      expect(isPrerequisiteSatisfied(either, at(300))).toBe(true)
      expect(isPrerequisiteSatisfied(either, at(10))).toBe(false)
    })
  })
})

describe('prerequisiteUnlockSec', () => {
  const time = (min: number): PrerequisiteExpression => ({ type: 'meta', key: 'gameSec', min })
  const u0: PrerequisiteExpression = { type: 'upgrade', id: 'u0' }
  const u1: PrerequisiteExpression = { type: 'upgrade', id: 'u1' }

  it('needs no wait for no prerequisites or met non-time ones', () => {
    expect(prerequisiteUnlockSec(undefined, baseState)).toBe(-Infinity)
    expect(prerequisiteUnlockSec(u0, ownedState)).toBe(-Infinity)
  })

  it('cannot be waited out when an upgrade or counter is missing', () => {
    expect(prerequisiteUnlockSec(u1, ownedState)).toBeNull()
    expect(
      prerequisiteUnlockSec({ type: 'meta', key: 'attacksSuffered', min: 1 }, baseState),
    ).toBeNull()
  })

  it("is a time gate's min", () => {
    expect(prerequisiteUnlockSec(time(300), baseState)).toBe(300)
  })

  it('waits for the latest member of an all group, or never if one is unmet', () => {
    expect(prerequisiteUnlockSec({ type: 'all', items: [u0, time(300)] }, ownedState)).toBe(300)
    expect(prerequisiteUnlockSec({ type: 'all', items: [time(30), time(300)] }, baseState)).toBe(
      300,
    )
    expect(prerequisiteUnlockSec({ type: 'all', items: [u1, time(300)] }, ownedState)).toBeNull()
  })

  it('waits for the earliest reachable member of an any group', () => {
    expect(prerequisiteUnlockSec({ type: 'any', items: [u1, time(300)] }, ownedState)).toBe(300)
    expect(prerequisiteUnlockSec({ type: 'any', items: [time(30), time(300)] }, baseState)).toBe(30)
    expect(prerequisiteUnlockSec({ type: 'any', items: [u1] }, ownedState)).toBeNull()
    expect(prerequisiteUnlockSec({ type: 'any', items: [u0, time(300)] }, ownedState)).toBe(
      -Infinity,
    )
  })

  it('handles nesting', () => {
    const expr: PrerequisiteExpression = {
      type: 'all',
      items: [u0, { type: 'any', items: [u1, time(60)] }, time(30)],
    }
    expect(prerequisiteUnlockSec(expr, ownedState)).toBe(60)
    expect(prerequisiteUnlockSec(expr, baseState)).toBeNull()
  })
})

describe('getPrerequisiteUpgradeIds', () => {
  it('omits meta prerequisites, which name no upgrade', () => {
    expect(
      getPrerequisiteUpgradeIds({
        type: 'all',
        items: [
          { type: 'upgrade', id: 'u0' },
          { type: 'meta', key: 'attacksSuffered', min: 1 },
        ],
      }),
    ).toEqual(['u0'])
    expect(getPrerequisiteUpgradeIds({ type: 'meta', key: 'attacksSuffered', min: 1 })).toEqual([])
  })
})

describe('formatPrerequisiteExpression', () => {
  it('renders nested expressions with parentheses', () => {
    const expr = {
      type: 'any' as const,
      items: [
        { type: 'upgrade' as const, id: 'u1' },
        {
          type: 'all' as const,
          items: [
            { type: 'upgrade' as const, id: 'u0' },
            { type: 'upgrade' as const, id: 'u2' },
          ],
        },
      ],
    }
    expect(formatPrerequisiteExpression(expr)).toBe('u1 or (u0 and u2)')
  })

  it('renders minLevel requirements', () => {
    expect(formatPrerequisiteExpression({ type: 'upgrade', id: 'u0', minLevel: 3 })).toBe(
      'u0 (level 3+)',
    )
  })

  it('resolves upgrade ids to display names when a resolver is given', () => {
    const expr = {
      type: 'any' as const,
      items: [
        { type: 'upgrade' as const, id: 'u6' },
        { type: 'upgrade' as const, id: 'u7', minLevel: 2 },
      ],
    }
    const names: Record<string, string> = { u6: 'Sawmill', u7: 'Tavern' }
    expect(formatPrerequisiteExpression(expr, (id) => names[id] ?? id)).toBe(
      'Sawmill or Tavern (level 2+)',
    )
  })

  it('renders a meta prerequisite by its label, with ×N above one', () => {
    expect(formatPrerequisiteExpression({ type: 'meta', key: 'attacksSuffered', min: 1 })).toBe(
      'being hit by an enemy attack',
    )
    expect(formatPrerequisiteExpression({ type: 'meta', key: 'attacksSuffered', min: 3 })).toBe(
      'being hit by an enemy attack ×3',
    )
    expect(
      formatPrerequisiteExpression({
        type: 'all',
        items: [
          { type: 'upgrade', id: 'u0' },
          { type: 'meta', key: 'attacksSuffered', min: 1 },
        ],
      }),
    ).toBe('u0 and being hit by an enemy attack')
  })

  it('renders a time prerequisite as a short duration of game time', () => {
    const label = (min: number): string =>
      formatPrerequisiteExpression({ type: 'meta', key: 'gameSec', min })
    expect(label(30)).toBe('30s of game time')
    expect(label(300)).toBe('5m of game time')
    expect(label(5400)).toBe('1h 30m of game time')
    expect(label(345_600)).toBe('4d of game time')
    expect(
      formatPrerequisiteExpression(
        {
          type: 'all',
          items: [
            { type: 'upgrade', id: 'u0' },
            { type: 'meta', key: 'gameSec', min: 300 },
          ],
        },
        () => 'Sawmill',
      ),
    ).toBe('Sawmill and 5m of game time')
  })
})

describe('validateUpgradePrerequisites', () => {
  function makeUpgrade(
    id: string,
    prerequisites?: UpgradeDefinition['prerequisites'],
  ): UpgradeDefinition {
    return {
      id,
      cost: [{ r0: { baseCost: 0 } }],
      purchaseLimit: 1,
      prerequisites,
    }
  }

  it('accepts valid nested prerequisite graphs', () => {
    expect(() => {
      validateUpgradePrerequisites([
        makeUpgrade('u0'),
        makeUpgrade('u1', { type: 'any', items: [{ type: 'upgrade', id: 'u0' }] }),
        makeUpgrade('u2', { type: 'all', items: [{ type: 'upgrade', id: 'u1' }] }),
      ])
    }).not.toThrow()
  })

  it('rejects unknown upgrade references', () => {
    expect(() => {
      validateUpgradePrerequisites([
        makeUpgrade('u0', {
          type: 'all',
          items: [{ type: 'upgrade', id: 'u1' }],
        }),
      ])
    }).toThrow(/unknown prerequisite/)
  })

  it('rejects invalid minLevel values', () => {
    expect(() => {
      validateUpgradePrerequisites([
        makeUpgrade('u0', {
          type: 'all',
          items: [{ type: 'upgrade', id: 'u1', minLevel: 0 }],
        }),
        makeUpgrade('u1'),
      ])
    }).toThrow(/invalid minLevel/)
  })

  it('rejects minLevel values higher than the referenced upgrade max level', () => {
    expect(() => {
      validateUpgradePrerequisites([
        makeUpgrade('u0', {
          type: 'all',
          items: [{ type: 'upgrade', id: 'u1', minLevel: 2 }],
        }),
        makeUpgrade('u1'),
      ])
    }).toThrow(/greater than max level/)
  })

  it('rejects direct cycles', () => {
    expect(() => {
      validateUpgradePrerequisites([
        makeUpgrade('u0', {
          type: 'all',
          items: [{ type: 'upgrade', id: 'u1' }],
        }),
        makeUpgrade('u1', {
          type: 'all',
          items: [{ type: 'upgrade', id: 'u0' }],
        }),
      ])
    }).toThrow(/circular dependency detected/)
  })

  it('rejects empty all/any expressions', () => {
    expect(() => {
      validateUpgradePrerequisites([makeUpgrade('u0', { type: 'any', items: [] })])
    }).toThrow(/empty 'any' prerequisite group/)
  })

  it('accepts a whitelisted meta prerequisite and keeps it out of the cycle graph', () => {
    expect(() => {
      validateUpgradePrerequisites([
        makeUpgrade('u0', { type: 'meta', key: 'attacksSuffered', min: 1 }),
        makeUpgrade('u1', {
          type: 'all',
          items: [
            { type: 'upgrade', id: 'u0' },
            { type: 'meta', key: 'attacksSuffered', min: 2 },
          ],
        }),
      ])
    }).not.toThrow()
  })

  it('rejects an unknown meta key', () => {
    expect(() => {
      validateUpgradePrerequisites([
        makeUpgrade('u0', {
          type: 'meta',
          key: 'notAKey' as PrerequisiteMetaKey,
          min: 1,
        }),
      ])
    }).toThrow(/unknown meta prerequisite 'notAKey'/)
  })

  it('rejects a meta min that is not a positive integer', () => {
    for (const key of ['attacksSuffered', 'gameSec'] as const) {
      for (const min of [0, -1, 1.5]) {
        expect(() => {
          validateUpgradePrerequisites([makeUpgrade('u0', { type: 'meta', key, min })])
        }).toThrow(/invalid min/)
      }
    }
  })

  it('accepts a time gate of any length, round duration notwithstanding', () => {
    expect(() => {
      validateUpgradePrerequisites([
        makeUpgrade('u0', { type: 'meta', key: 'gameSec', min: 345_600 }),
      ])
    }).not.toThrow()
  })

  describe('coming-soon reachability', () => {
    const soon = (id: string, prerequisites?: UpgradeDefinition['prerequisites']) => ({
      ...makeUpgrade(id, prerequisites),
      comingSoon: true,
    })

    it('rejects an upgrade whose only path runs through a coming-soon one', () => {
      expect(() => {
        validateUpgradePrerequisites([
          soon('bank'),
          makeUpgrade('vault', { type: 'upgrade', id: 'bank' }),
          makeUpgrade('heist', { type: 'upgrade', id: 'vault' }),
        ])
      }).toThrow(/'vault' can never unlock/)
    })

    it('accepts one with another way in, and coming-soon chains', () => {
      expect(() => {
        validateUpgradePrerequisites([
          makeUpgrade('u0'),
          soon('bank'),
          soon('bank-2', { type: 'upgrade', id: 'bank' }),
          makeUpgrade('vault', {
            type: 'any',
            items: [
              { type: 'upgrade', id: 'bank' },
              { type: 'upgrade', id: 'u0' },
            ],
          }),
        ])
      }).not.toThrow()
    })
  })
})
