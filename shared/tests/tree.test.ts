import { describe, expect, it } from 'vitest'

import {
  CURRENT_TREE_VERSION,
  DEFAULT_MODE,
  getCategoryColor,
  getCategoryName,
  getModeDefinition,
  getModeFlavor,
  parseTree,
  parseTreeFile,
  serializeTree,
  toModeDefinition,
} from '../src/index.js'
import type { TreeFile, TreeUpgradeNode } from '../src/index.js'
import idlerTreeFile from '../trees/idler.json' with { type: 'json' }
import testTreeFile from '../test-trees/test.json' with { type: 'json' }

// ─── Fixtures ────────────────────────────────────────────────────────

/**
 * Each registered tree's file: the shipped idler and the test-only tree. Typed
 * `unknown` so the codec validates them like real input.
 */
const TREE_FILES: (readonly [string, unknown])[] = [
  [DEFAULT_MODE, idlerTreeFile],
  ['test', testTreeFile],
]

/** A minimal, valid single-resource tree file used as a base for failure cases. */
function minimalTree(): TreeFile {
  return {
    version: CURRENT_TREE_VERSION,
    resources: ['r0'],
    scoreResource: 'r0',
    clicksEnabled: false,
    highlightEnabled: false,
    initialResources: { r0: 0 },
    initialMeta: {},
    startingEffects: [],
    generators: [],
    attacks: [],
    pacts: [],
    perks: [],
    goals: [{ type: 'timed', label: 'Timed', durationSec: 60 }],
    flavors: [
      {
        id: 'test',
        displayName: 'Test',
        themeClass: 'theme-test',
        scoreLabel: 'Score',
        resources: [{ key: 'r0', displayName: 'R0', icon: 'x' }],
        showClickStats: false,
        upgrades: [],
        generators: [],
        attacks: [],
        pacts: [],
        categories: [{ id: 'c0', name: 'C0', icon: '📁', color: '#808080' }],
        perks: [],
      },
    ],
    categories: [{ id: 'c0', upgrades: [] }],
  }
}

/** `tree` with `roots` as its only category's upgrades — for invalid-node cases. */
function withRoots(tree: TreeFile, roots: unknown[]): unknown {
  return { ...tree, categories: [{ id: 'c0', upgrades: roots }] }
}

const flavorFor = (id: string) => ({ id, name: id, icon: 'x', description: 'd' })

// ─── Parity + round-trip ─────────────────────────────────────────────

describe.each(TREE_FILES)('tree codec — %s parity', (mode, file) => {
  it('parses the tree file into a definition matching the registered mode', () => {
    expect(parseTree(file)).toEqual(getModeDefinition(mode))
  })

  it('round-trips the tree through serialize → parse without loss', () => {
    const tree = parseTreeFile(file)
    const json = serializeTree(tree)
    expect(parseTreeFile(JSON.parse(json) as unknown)).toEqual(tree)
  })

  it('serializes deterministically (re-serializing a parsed file is byte-identical)', () => {
    const json = serializeTree(parseTreeFile(file))
    expect(serializeTree(parseTreeFile(JSON.parse(json) as unknown))).toBe(json)
  })
})

// ─── Unlimited sentinel (null ↔ Infinity) ────────────────────────────

describe('tree codec — purchaseLimit sentinel', () => {
  it('maps null to Infinity when assembling the runtime definition', () => {
    const tree = minimalTree()
    tree.categories[0].upgrades = [
      { id: 'a', cost: [{ r0: { baseCost: 5 } }], purchaseLimit: null, offset: { x: 0, y: 0 } },
    ]
    tree.flavors[0].upgrades = [flavorFor('a')]
    expect(toModeDefinition(tree).upgrades[0].purchaseLimit).toBe(Infinity)
  })

  it('preserves the null sentinel across a round-trip (Infinity is not JSON-encodable)', () => {
    const tree = minimalTree()
    tree.categories[0].upgrades = [
      { id: 'a', cost: [{ r0: { baseCost: 5 } }], purchaseLimit: null, offset: { x: 0, y: 0 } },
    ]
    tree.flavors[0].upgrades = [flavorFor('a')]
    const back = parseTreeFile(JSON.parse(serializeTree(tree)) as unknown)
    expect(back.categories[0].upgrades[0].purchaseLimit).toBeNull()
  })
})

// ─── Versioning ──────────────────────────────────────────────────────

describe('tree codec — versioning', () => {
  it('rejects a missing version', () => {
    const { version: _version, ...noVersion } = minimalTree()
    expect(() => parseTreeFile(noVersion)).toThrow(/version/iu)
  })

  it('rejects an unsupported version', () => {
    expect(() => parseTreeFile({ ...minimalTree(), version: 999 })).toThrow(/version/iu)
  })

  it('rejects the previous version (no migration: tree files are converted in the repo)', () => {
    expect(() => parseTreeFile({ ...minimalTree(), version: CURRENT_TREE_VERSION - 1 })).toThrow(
      /version/iu,
    )
  })
})

// ─── Categories ──────────────────────────────────────────────────────

describe('tree codec — categories', () => {
  const leaf = (id: string, extra: Partial<TreeUpgradeNode> = {}): TreeUpgradeNode => ({
    id,
    cost: [{ r0: { baseCost: 1 } }],
    purchaseLimit: 1,
    offset: { x: 0, y: 0 },
    ...extra,
  })

  /** Two categories, `a` in c0 and `b` in c1, with flavor for both. */
  function twoCategories(b: TreeUpgradeNode = leaf('b')): TreeFile {
    const tree = minimalTree()
    tree.categories = [
      { id: 'c0', upgrades: [leaf('a')] },
      { id: 'c1', upgrades: [b] },
    ]
    tree.flavors[0].upgrades = [flavorFor('a'), flavorFor('b')]
    tree.flavors[0].categories = [
      { id: 'c0', name: 'First', icon: '📁', color: '#808080' },
      { id: 'c1', name: 'Second', icon: '📁', color: '#808080' },
    ]
    return tree
  }

  it('lists the categories in file order and names them through the flavor', () => {
    const def = toModeDefinition(twoCategories())
    expect(def.categories).toEqual([{ id: 'c0' }, { id: 'c1' }])
    expect(def.upgrades.map((u) => [u.id, u.category])).toEqual([
      ['a', 'c0'],
      ['b', 'c1'],
    ])
    expect(getCategoryName(getModeFlavor(def), 'c1')).toBe('Second')
    expect(getCategoryColor(getModeFlavor(def), 'c1')).toBe('#808080')
  })

  it('rejects a category color that is not #rrggbb', () => {
    const tree = twoCategories()
    tree.flavors[0].categories[0].color = 'red'
    expect(() => parseTreeFile(tree)).toThrow(/#rrggbb/u)
  })

  it('accepts an empty category', () => {
    const tree = twoCategories()
    tree.categories.push({ id: 'c2', upgrades: [] })
    tree.flavors[0].categories.push({ id: 'c2', name: 'Empty', icon: '📁', color: '#808080' })
    expect(() => toModeDefinition(tree)).not.toThrow()
  })

  it('rejects a file with no categories', () => {
    expect(() => parseTreeFile({ ...minimalTree(), categories: [] })).toThrow()
  })

  it('rejects a duplicate category id', () => {
    const tree = twoCategories()
    tree.categories[1].id = 'c0'
    tree.flavors[0].categories = [{ id: 'c0', name: 'First', icon: '📁', color: '#808080' }]
    expect(() => toModeDefinition(tree)).toThrow(/duplicate category id 'c0'/u)
  })

  it('rejects a prerequisite that crosses categories', () => {
    const tree = twoCategories(leaf('b', { prerequisites: { type: 'upgrade', id: 'a' } }))
    expect(() => toModeDefinition(tree)).toThrow(/can't cross categories/u)
  })

  it('accepts a prerequisite inside one category', () => {
    const tree = twoCategories()
    tree.categories[0].upgrades = [
      leaf('a', { children: [leaf('a2', { prerequisites: { type: 'upgrade', id: 'a' } })] }),
    ]
    tree.flavors[0].upgrades.push(flavorFor('a2'))
    expect(() => toModeDefinition(tree)).not.toThrow()
  })

  it('rejects a flavor missing a category name', () => {
    const tree = twoCategories()
    tree.flavors[0].categories = [{ id: 'c0', name: 'First', icon: '📁', color: '#808080' }]
    expect(() => toModeDefinition(tree)).toThrow(/missing flavor for category 'c1'/u)
  })

  it('rejects a flavor naming an unknown category', () => {
    const tree = twoCategories()
    tree.flavors[0].categories.push({ id: 'c9', name: 'Ghost', icon: '📁', color: '#808080' })
    expect(() => toModeDefinition(tree)).toThrow(/unknown category 'c9'/u)
  })

  it('gives the idler its 9 categories', () => {
    const def = getModeDefinition(DEFAULT_MODE)
    const flavor = getModeFlavor(def)
    expect(def.categories?.map((c) => getCategoryName(flavor, c.id))).toEqual([
      'Goal',
      'Base Production',
      'Global Production',
      'Generators',
      'Click',
      'Highlight',
      'Attack',
      'Diplomacy',
      'Espionage',
    ])
  })
})

// ─── Structural + semantic validation failures ───────────────────────

describe('tree codec — validation failures', () => {
  it('rejects a structurally invalid file (wrong field type)', () => {
    expect(() => parseTreeFile({ ...minimalTree(), resources: 'r0' })).toThrow()
  })

  it('rejects an unknown top-level key (strict schema catches typos)', () => {
    expect(() => parseTreeFile({ ...minimalTree(), purchaseLimt: 1 })).toThrow()
  })

  it('rejects an unknown key on an upgrade node (strict schema catches typos)', () => {
    const tree = minimalTree()
    tree.categories[0].upgrades = [
      { id: 'a', cost: [{ r0: { baseCost: 5 } }], purchaseLimit: 1, offset: { x: 0, y: 0 } },
    ]
    tree.flavors[0].upgrades = [flavorFor('a')]
    expect(() =>
      parseTreeFile(withRoots(tree, [{ ...tree.categories[0].upgrades[0], modifers: [] }])),
    ).toThrow()
  })

  it('accepts a meta prerequisite with a whitelisted key and rejects an unknown one', () => {
    const tree = minimalTree()
    tree.categories[0].upgrades = [
      {
        id: 'a',
        cost: [{ r0: { baseCost: 5 } }],
        purchaseLimit: 1,
        prerequisites: { type: 'meta', key: 'attacksSuffered', min: 1 },
        offset: { x: 0, y: 0 },
      },
    ]
    tree.flavors[0].upgrades = [flavorFor('a')]
    expect(() => parseTreeFile(tree)).not.toThrow()
    expect(() =>
      parseTreeFile(
        withRoots(tree, [
          {
            ...tree.categories[0].upgrades[0],
            prerequisites: { type: 'meta', key: 'peakCps', min: 1 },
          },
        ]),
      ),
    ).toThrow()
    expect(() =>
      parseTreeFile(
        withRoots(tree, [
          {
            ...tree.categories[0].upgrades[0],
            prerequisites: { type: 'meta', key: 'attacksSuffered', min: 0 },
          },
        ]),
      ),
    ).toThrow()
  })

  it('accepts a time prerequisite on the game clock', () => {
    const tree = minimalTree()
    tree.categories[0].upgrades = [
      {
        id: 'a',
        cost: [{ r0: { baseCost: 5 } }],
        purchaseLimit: 1,
        prerequisites: { type: 'meta', key: 'gameSec', min: 300 },
        offset: { x: 0, y: 0 },
      },
    ]
    tree.flavors[0].upgrades = [flavorFor('a')]
    expect(() => parseTreeFile(tree)).not.toThrow()
  })

  it('rejects a cost entry with scaleType but no scaleFactor (must co-occur)', () => {
    const tree = minimalTree()
    tree.categories[0].upgrades = [
      {
        id: 'a',
        cost: [{ r0: { baseCost: 5, scaleType: 'exponential' } }],
        purchaseLimit: null,
        offset: { x: 0, y: 0 },
      },
    ]
    tree.flavors[0].upgrades = [flavorFor('a')]
    expect(() => parseTreeFile(tree)).toThrow()
  })

  it('rejects a non-positive baseCost', () => {
    const tree = minimalTree()
    tree.categories[0].upgrades = [
      {
        id: 'a',
        cost: [{ r0: { baseCost: 0 } }],
        purchaseLimit: null,
        offset: { x: 0, y: 0 },
      },
    ]
    tree.flavors[0].upgrades = [flavorFor('a')]
    expect(() => parseTreeFile(tree)).toThrow(/baseCost/u)
  })

  it('rejects a non-positive scaleFactor', () => {
    const tree = minimalTree()
    tree.categories[0].upgrades = [
      {
        id: 'a',
        cost: [{ r0: { baseCost: 5, scaleType: 'exponential', scaleFactor: 0 } }],
        purchaseLimit: null,
        offset: { x: 0, y: 0 },
      },
    ]
    tree.flavors[0].upgrades = [flavorFor('a')]
    expect(() => parseTreeFile(tree)).toThrow(/scaleFactor/u)
  })

  // The file schema keeps effect params verbatim (see `EffectRefSchema`), so a
  // starting effect's value guard is enforced by the registry when the tree is
  // assembled — `toModeDefinition`, not `parseTreeFile`.
  it('rejects a multiplicative starting baseModifier that is a no-op or self-penalty', () => {
    for (const value of [1, 0.5]) {
      const tree = minimalTree()
      tree.startingEffects = [{ type: 'baseModifier', stage: 'multiplicative', field: 'r0', value }]
      expect(() => toModeDefinition(tree)).toThrow(/value/u)
    }
  })

  it('rejects a non-positive additive starting baseModifier but accepts a positive one', () => {
    const bad = minimalTree()
    bad.startingEffects = [{ type: 'baseModifier', stage: 'additive', field: 'r0', value: -1 }]
    expect(() => toModeDefinition(bad)).toThrow(/value/u)

    const good = minimalTree()
    good.startingEffects = [{ type: 'baseModifier', stage: 'additive', field: 'r0', value: 0.5 }]
    expect(() => toModeDefinition(good)).not.toThrow()
  })

  it('rejects a cost entry with scaleFactor but no scaleType (must co-occur)', () => {
    const tree = minimalTree()
    tree.categories[0].upgrades = [
      {
        id: 'a',
        cost: [{ r0: { baseCost: 5, scaleFactor: 1.15 } }],
        purchaseLimit: null,
        offset: { x: 0, y: 0 },
      },
    ]
    tree.flavors[0].upgrades = [flavorFor('a')]
    expect(() => parseTreeFile(tree)).toThrow()
  })

  it('rejects a one-shot upgrade (purchaseLimit 1) that scales its cost', () => {
    const tree = minimalTree()
    tree.categories[0].upgrades = [
      {
        id: 'a',
        cost: [{ r0: { baseCost: 5, scaleType: 'exponential', scaleFactor: 1.15 } }],
        purchaseLimit: 1,
        offset: { x: 0, y: 0 },
      },
    ]
    tree.flavors[0].upgrades = [flavorFor('a')]
    expect(() => parseTreeFile(tree)).toThrow(/one-shot/iu)
  })

  it('rejects a duplicate upgrade id (via the flattener)', () => {
    const tree = minimalTree()
    tree.categories[0].upgrades = [
      {
        id: 'a',
        cost: [{ r0: { baseCost: 5 } }],
        purchaseLimit: 1,
        offset: { x: 0, y: 0 },
        children: [
          { id: 'a', cost: [{ r0: { baseCost: 5 } }], purchaseLimit: 1, offset: { x: 0, y: 150 } },
        ],
      },
    ]
    tree.flavors[0].upgrades = [flavorFor('a')]
    expect(() => toModeDefinition(tree)).toThrow(/duplicate/iu)
  })

  it('rejects an unknown effect type', () => {
    const tree = minimalTree()
    tree.categories[0].upgrades = [
      {
        id: 'a',
        cost: [{ r0: { baseCost: 5 } }],
        purchaseLimit: 1,
        offset: { x: 0, y: 0 },
        effects: [{ type: 'doesNotExist' }],
      },
    ]
    tree.flavors[0].upgrades = [flavorFor('a')]
    expect(() => toModeDefinition(tree)).toThrow(/unknown effect type/iu)
  })

  it('rejects malformed effect params (unknown highlight key)', () => {
    const tree = minimalTree()
    tree.categories[0].upgrades = [
      {
        id: 'a',
        cost: [{ r0: { baseCost: 5 } }],
        purchaseLimit: 1,
        offset: { x: 0, y: 0 },
        effects: [{ type: 'highlightMultiplier', multiplier: 2, boostUpgradeId: 'b' }],
      },
    ]
    tree.flavors[0].upgrades = [flavorFor('a')]
    expect(() => toModeDefinition(tree)).toThrow()
  })
})

// ─── stealResource: share vs flat quantity ───────────────────────────

/** A tree whose lone active attack carries a `stealResource` with `params`. */
function treeWithSteal(params: Record<string, unknown>): TreeFile {
  const tree = minimalTree()
  tree.attacks = [
    {
      id: 'a0',
      kind: 'active',
      prepareCost: { r0: { baseCost: 10 } },
      prepareTimeSec: 1,
      stealthPoints: 1,
      effects: [{ type: 'stealResource', resource: 'r0', ...params }],
    },
  ]
  tree.flavors[0].attacks = [{ id: 'a0', name: 'Steal', icon: 'x', description: '' }]
  return tree
}

describe('tree codec — stealResource take', () => {
  it('accepts a share of the victim stockpile', () => {
    expect(() => toModeDefinition(treeWithSteal({ fraction: 0.1 }))).not.toThrow()
  })

  it('accepts a flat quantity', () => {
    const def = toModeDefinition(treeWithSteal({ amount: 500 }))
    expect(def.attacks[0].effects?.[0]).toMatchObject({ amount: 500 })
  })

  // Both keys parse as neither shape (each is strict), so the union reports only
  // "Invalid input" — the validator names the mistake first.
  it('rejects authoring both a fraction and an amount', () => {
    expect(() => toModeDefinition(treeWithSteal({ fraction: 0.1, amount: 500 }))).toThrow(
      /sets both 'fraction' and 'amount'/u,
    )
  })

  it('rejects authoring neither', () => {
    expect(() => toModeDefinition(treeWithSteal({}))).toThrow(
      /sets neither 'fraction' nor 'amount'/u,
    )
  })

  it('rejects a share outside (0, 1]', () => {
    expect(() => toModeDefinition(treeWithSteal({ fraction: 1.5 }))).toThrow()
    expect(() => toModeDefinition(treeWithSteal({ fraction: 0 }))).toThrow()
  })

  it('rejects a non-positive flat quantity', () => {
    expect(() => toModeDefinition(treeWithSteal({ amount: 0 }))).toThrow()
    expect(() => toModeDefinition(treeWithSteal({ amount: -5 }))).toThrow()
  })
})

// ─── Attack cooldown ─────────────────────────────────────────────────

describe('tree codec — attack cooldownSec', () => {
  /** The steal tree with `cooldownSec` set on its attack. */
  function treeWithCooldown(cooldownSec: unknown): TreeFile {
    const tree = treeWithSteal({ fraction: 0.1 })
    return { ...tree, attacks: [{ ...tree.attacks[0], cooldownSec }] } as TreeFile
  }

  it('accepts a positive cooldown and carries it into the mode', () => {
    expect(toModeDefinition(treeWithCooldown(12)).attacks[0].cooldownSec).toBe(12)
  })

  it('accepts a positive whole slotCost on an attack and a pact, and rejects the rest', () => {
    const withSlot = (slotCost: unknown): TreeFile => {
      const tree = treeWithSteal({ fraction: 0.1 })
      return { ...tree, attacks: [{ ...tree.attacks[0], slotCost }] } as TreeFile
    }
    expect(toModeDefinition(withSlot(2)).attacks[0].slotCost).toBe(2)
    for (const bad of [0, 1.5, -1]) expect(() => parseTreeFile(withSlot(bad))).toThrow()
    const tree = minimalTree()
    const pactTree = {
      ...tree,
      pacts: [{ id: 'p0', kind: 'passive', slotCost: 3 }],
      flavors: [
        { ...tree.flavors[0], pacts: [{ id: 'p0', name: 'P', icon: '🤝', description: '' }] },
      ],
    }
    expect(parseTreeFile(pactTree).pacts[0].slotCost).toBe(3)
  })

  it('rejects a zero or negative cooldown', () => {
    expect(() => parseTreeFile(treeWithCooldown(0))).toThrow()
    expect(() => parseTreeFile(treeWithCooldown(-3))).toThrow()
  })
})

// ─── stealGenerator: share vs flat copy count ────────────────────────

/** A tree with one generator whose lone active attack steals it with `params`. */
function treeWithGenSteal(params: Record<string, unknown>, generator = 'g0'): TreeFile {
  const tree = minimalTree()
  tree.generators = [
    { id: 'g0', cost: { r0: { baseCost: 10 } }, production: { resource: 'r0', rate: 1 } },
  ]
  tree.flavors[0].generators = [{ id: 'g0', name: 'Gen', icon: 'x' }]
  tree.attacks = [
    {
      id: 'a0',
      kind: 'active',
      prepareCost: { r0: { baseCost: 10 } },
      prepareTimeSec: 1,
      stealthPoints: 1,
      effects: [{ type: 'stealGenerator', generator, ...params }],
    },
  ]
  tree.flavors[0].attacks = [{ id: 'a0', name: 'Raid', icon: 'x', description: '' }]
  return tree
}

describe('tree codec — stealGenerator take', () => {
  it('accepts a share of the victim copies', () => {
    expect(() => toModeDefinition(treeWithGenSteal({ fraction: 0.5 }))).not.toThrow()
  })

  it('accepts a flat copy count', () => {
    const def = toModeDefinition(treeWithGenSteal({ count: 2 }))
    expect(def.attacks[0].effects?.[0]).toMatchObject({ count: 2 })
  })

  it('rejects authoring both a fraction and a count', () => {
    expect(() => toModeDefinition(treeWithGenSteal({ fraction: 0.5, count: 2 }))).toThrow(
      /sets both 'fraction' and 'count'/u,
    )
  })

  it('rejects authoring neither', () => {
    expect(() => toModeDefinition(treeWithGenSteal({}))).toThrow(
      /sets neither 'fraction' nor 'count'/u,
    )
  })

  it('rejects an unknown generator id', () => {
    expect(() => toModeDefinition(treeWithGenSteal({ count: 1 }, 'nope'))).toThrow(
      /references unknown generator 'nope'/u,
    )
  })

  it('rejects a share outside (0, 1]', () => {
    expect(() => toModeDefinition(treeWithGenSteal({ fraction: 1.5 }))).toThrow()
    expect(() => toModeDefinition(treeWithGenSteal({ fraction: 0 }))).toThrow()
  })

  // Copies are whole things — a fractional or non-positive count is a mistake.
  it('rejects a fractional or non-positive copy count', () => {
    expect(() => toModeDefinition(treeWithGenSteal({ count: 1.5 }))).toThrow()
    expect(() => toModeDefinition(treeWithGenSteal({ count: 0 }))).toThrow()
    expect(() => toModeDefinition(treeWithGenSteal({ count: -2 }))).toThrow()
  })
})

// ─── Pacts ───────────────────────────────────────────────────────────

describe('tree codec — pacts', () => {
  /** The minimal tree plus one pact (and its flavor entry), as authored. */
  function treeWithPact(pact: Record<string, unknown>): unknown {
    const tree = minimalTree()
    const flavor = { id: 'p0', name: 'Pact', icon: '🤝', description: '' }
    return {
      ...tree,
      pacts: [{ id: 'p0', kind: 'passive', ...pact }],
      flavors: [{ ...tree.flavors[0], pacts: [flavor] }],
    }
  }

  it('accepts a bare pact, and one carrying mutual + effects', () => {
    expect(parseTreeFile(treeWithPact({})).pacts[0]).toEqual({ id: 'p0', kind: 'passive' })
    const parsed = parseTreeFile(
      treeWithPact({
        mutual: true,
        effects: [{ type: 'mirrorCostModifier', target: 'upgrades', costFactor: 0.75 }],
      }),
    )
    expect(parsed.pacts[0]).toEqual({
      id: 'p0',
      kind: 'passive',
      mutual: true,
      effects: [{ type: 'mirrorCostModifier', target: 'upgrades', costFactor: 0.75 }],
    })
  })

  it('parses the active fields, rejecting non-positive windows and negative preparation', () => {
    const active = {
      kind: 'active',
      activationCost: { r0: { baseCost: 300 } },
      prepareTimeSec: 5,
      durationSec: 15,
      cooldownSec: 45,
    }
    expect(parseTreeFile(treeWithPact(active)).pacts[0]).toEqual({ id: 'p0', ...active })
    expect(parseTreeFile(treeWithPact({ ...active, prepareTimeSec: 0 })).pacts[0]).toMatchObject({
      prepareTimeSec: 0,
    })
    for (const bad of [
      { prepareTimeSec: -1 },
      { durationSec: 0 },
      { durationSec: -1 },
      { cooldownSec: 0 },
    ]) {
      expect(() => parseTreeFile(treeWithPact({ ...active, ...bad }))).toThrow()
    }
  })

  it('rejects a non-boolean mutual', () => {
    expect(() => parseTreeFile(treeWithPact({ mutual: 'yes' }))).toThrow()
  })
})

// ─── Perks ───────────────────────────────────────────────────────────

describe('tree codec — perks', () => {
  function treeWithPerk(perk: Record<string, unknown>): unknown {
    const tree = minimalTree()
    return {
      ...tree,
      perks: [perk],
      flavors: [{ ...tree.flavors[0], perks: [flavorFor('p0')] }],
    }
  }

  it('defaults to no perks', () => {
    expect(toModeDefinition(minimalTree())).not.toHaveProperty('perks')
  })

  it('carries perks into the mode and round-trips them', () => {
    const input = treeWithPerk({ id: 'p0', start: { resources: { r0: 10 } } })
    const tree = parseTreeFile(input)
    expect(toModeDefinition(tree).perks).toEqual([{ id: 'p0', start: { resources: { r0: 10 } } }])
    expect(parseTreeFile(JSON.parse(serializeTree(tree)) as unknown)).toEqual(tree)
  })

  it('rejects an unknown field and a non-positive grant', () => {
    expect(() => parseTreeFile(treeWithPerk({ id: 'p0', bogus: 1 }))).toThrow()
    expect(() =>
      parseTreeFile(treeWithPerk({ id: 'p0', start: { generators: { g0: 0 } } })),
    ).toThrow()
  })
})
