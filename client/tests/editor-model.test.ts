import { describe, expect, it } from 'vitest'
import {
  getAttackPrepareCost,
  NEUTRAL_ATTACK_PARAMS,
  parseTreeFile,
  serializeTree,
  toModeDefinition,
  type TreeFile,
  type TreeUpgradeNode,
} from '@game/shared'
import testTreeFile from '@game/shared/test-trees/test.json'
import {
  cloneTree,
  walkPositioned,
  findNode,
  collectIds,
  prerequisiteRefs,
  createNode,
  uniqueId,
  addNode,
  removeNode,
  nodePosition,
  setNodePosition,
  shiftCategory,
  parentOf,
  subtreeIdsOf,
  reparentNode,
  categoryOf,
  listCategories,
  addCategory,
  renameCategory,
  removeCategory,
  moveToCategory,
  nodeFlavor,
  setNodeFlavor,
  renameNode,
  listResources,
  addResource,
  renameResource,
  removeResource,
  resourceReferences,
  setInitialResource,
  setScoreResource,
  listGenerators,
  addGenerator,
  renameGenerator,
  removeGenerator,
  generatorReferences,
  setGeneratorField,
  costScalingOf,
  formatCostTable,
  parseCostTable,
  withCostScaling,
  listAttacks,
  addAttack,
  renameAttack,
  removeAttack,
  attackReferences,
  setAttackKind,
  setAttackEffects,
  setAttackPrepareTime,
  setAttackCooldown,
  setAttackDuration,
  setAttackPrepareCost,
  setAttackStealth,
  setAttackPrepareCurrency,
  addAttackPrepareCurrency,
  removeAttackPrepareCurrency,
  type AttackCostRow,
  listPacts,
  addPactActivationCurrency,
  removePactActivationCurrency,
  setPactActivationCost,
  setPactActivationCurrency,
  setPactCooldown,
  setPactDuration,
  setPactSlotCost,
  setAttackSlotCost,
  addPact,
  renamePact,
  removePact,
  pactReferences,
  setPactKind,
  setPactPrepareTime,
  setPactMutual,
  pactEffects,
  setPactEffects,
  setPactFlavor,
} from '../src/dev/editor/model.js'
import { renderCanvas, NODE_SIZE } from '../src/dev/editor/canvas.js'

// ─── Fixtures ────────────────────────────────────────────────────────

function node(
  id: string,
  offset: { x: number; y: number },
  extra?: Partial<TreeUpgradeNode>,
): TreeUpgradeNode {
  return { id, cost: [{}], purchaseLimit: 1, offset, ...extra }
}

/** Put `roots` in the first category and empty the rest. */
function setRoots(tree: TreeFile, roots: TreeUpgradeNode[]): void {
  tree.categories = tree.categories.map((c, i) => ({ id: c.id, upgrades: i === 0 ? roots : [] }))
}

/** Every category's top-level node ids. */
const rootIds = (tree: TreeFile) => tree.categories.flatMap((c) => c.upgrades).map((n) => n.id)

/** A tree with known offsets: A→B→C plus a sibling D, all under the test tree's shell. */
function makeTree(): TreeFile {
  const tree = cloneTree(parseTreeFile(testTreeFile))
  setRoots(tree, [
    node(
      'a',
      { x: 0, y: 0 },
      {
        children: [node('b', { x: 100, y: 50 }, { children: [node('c', { x: 10, y: 10 })] })],
      },
    ),
    node('d', { x: -40, y: 20 }, { prerequisites: { type: 'upgrade', id: 'a' } }),
  ])
  return tree
}

// ─── walkPositioned ──────────────────────────────────────────────────

describe('walkPositioned', () => {
  it('accumulates offsets into absolute positions', () => {
    const positioned = walkPositioned(makeTree())
    const byId = new Map(positioned.map((p) => [p.node.id, p]))
    expect(byId.get('a')).toMatchObject({ x: 0, y: 0 })
    expect(byId.get('b')).toMatchObject({ x: 100, y: 50 })
    expect(byId.get('c')).toMatchObject({ x: 110, y: 60 })
    expect(byId.get('d')).toMatchObject({ x: -40, y: 20 })
  })

  it('records the layout parent of each node', () => {
    const byId = new Map(walkPositioned(makeTree()).map((p) => [p.node.id, p]))
    expect(byId.get('a')!.parent).toBeNull()
    expect(byId.get('c')!.parent?.id).toBe('b')
  })
})

// ─── findNode / collectIds ───────────────────────────────────────────

describe('findNode', () => {
  it('finds a deeply nested node', () => {
    expect(findNode(makeTree(), 'c')?.id).toBe('c')
  })

  it('returns null for an unknown id', () => {
    expect(findNode(makeTree(), 'nope')).toBeNull()
  })
})

describe('collectIds', () => {
  it('lists every node id', () => {
    expect(collectIds(makeTree()).sort()).toEqual(['a', 'b', 'c', 'd'])
  })
})

// ─── uniqueId ────────────────────────────────────────────────────────

describe('uniqueId', () => {
  it('returns the base when it is unused', () => {
    expect(uniqueId(makeTree(), 'fresh')).toBe('fresh')
  })

  it('suffixes a counter when the base collides', () => {
    const tree = makeTree()
    tree.categories[0].upgrades.push(node('node', { x: 0, y: 0 }))
    expect(uniqueId(tree, 'node')).toBe('node-2')
  })
})

// ─── addNode ─────────────────────────────────────────────────────────

describe('addNode', () => {
  it('appends a new root when parentId is null', () => {
    const tree = makeTree()
    addNode(tree, null, createNode('root2', { x: 0, y: 0 }))
    expect(rootIds(tree)).toContain('root2')
  })

  it('appends a child to the named parent', () => {
    const tree = makeTree()
    addNode(tree, 'b', createNode('b-child', { x: 0, y: 50 }))
    const parent = walkPositioned(tree).find((p) => p.node.id === 'b-child')?.parent
    expect(parent?.id).toBe('b')
  })

  it('falls back to a root when the parent is missing', () => {
    const tree = makeTree()
    addNode(tree, 'ghost', createNode('orphan', { x: 0, y: 0 }))
    expect(rootIds(tree)).toContain('orphan')
  })

  it('seeds a default flavor entry for the new node in every flavor', () => {
    const tree = makeTree()
    tree.flavors[0].upgrades = []
    addNode(tree, null, createNode('fresh', { x: 0, y: 0 }))
    expect(tree.flavors[0].upgrades).toContainEqual({
      id: 'fresh',
      name: 'fresh',
      icon: '❓',
      description: '',
    })
  })

  it('does not duplicate an existing flavor entry', () => {
    const tree = makeTree()
    tree.flavors[0].upgrades = [{ id: 'keep', name: 'Keep', icon: '★', description: 'kept' }]
    addNode(tree, null, createNode('keep', { x: 0, y: 0 }))
    expect(tree.flavors[0].upgrades.filter((e) => e.id === 'keep')).toEqual([
      { id: 'keep', name: 'Keep', icon: '★', description: 'kept' },
    ])
  })
})

// ─── removeNode ──────────────────────────────────────────────────────

describe('removeNode', () => {
  it('removes a leaf and returns its id', () => {
    const tree = makeTree()
    expect(removeNode(tree, 'd')).toEqual(['d'])
    expect(collectIds(tree)).not.toContain('d')
  })

  it('removes a whole subtree and returns every removed id', () => {
    const tree = makeTree()
    expect(removeNode(tree, 'b').sort()).toEqual(['b', 'c'])
    // 'd' is a sibling root, so it survives removing the b→c branch.
    expect(collectIds(tree).sort()).toEqual(['a', 'd'])
  })

  it('prunes prerequisite references to removed nodes', () => {
    const tree = makeTree()
    // 'd' requires 'a'; removing 'a' should drop that dangling prerequisite.
    removeNode(tree, 'a')
    expect(findNode(tree, 'd')?.prerequisites).toBeUndefined()
  })

  it('removes flavor entries for deleted nodes', () => {
    const tree = makeTree()
    tree.flavors[0].upgrades = [
      { id: 'a', name: 'A', icon: 'A', description: 'Alpha' },
      { id: 'd', name: 'D', icon: 'D', description: 'Delta' },
    ]

    removeNode(tree, 'd')

    expect(tree.flavors[0].upgrades).toEqual([
      { id: 'a', name: 'A', icon: 'A', description: 'Alpha' },
    ])
  })

  it('keeps surviving references when pruning an all/any group', () => {
    const tree = makeTree()
    findNode(tree, 'd')!.prerequisites = {
      type: 'all',
      items: [
        { type: 'upgrade', id: 'c' },
        { type: 'upgrade', id: 'a' },
      ],
    }
    // Removing the leaf 'c' leaves the reference to 'a' (a sibling root) intact.
    removeNode(tree, 'c')
    expect(findNode(tree, 'd')?.prerequisites).toEqual({
      type: 'all',
      items: [{ type: 'upgrade', id: 'a' }],
    })
  })

  it('returns [] when the id is not found', () => {
    const tree = makeTree()
    expect(removeNode(tree, 'nope')).toEqual([])
    expect(collectIds(tree).sort()).toEqual(['a', 'b', 'c', 'd'])
  })
})

// ─── nodeFlavor / setNodeFlavor ──────────────────────────────────────

describe('nodeFlavor', () => {
  it('returns the table entry for a node when one exists', () => {
    const tree = makeTree()
    tree.flavors[0].upgrades = [{ id: 'a', name: 'Axe', icon: '🪓', description: 'Cuts trees' }]
    expect(nodeFlavor(tree, 'a')).toEqual({
      id: 'a',
      name: 'Axe',
      icon: '🪓',
      description: 'Cuts trees',
    })
  })

  it('falls back to an id-derived default when no entry exists', () => {
    const tree = makeTree()
    tree.flavors[0].upgrades = []
    expect(nodeFlavor(tree, 'a')).toEqual({ id: 'a', name: 'a', icon: '❓', description: '' })
  })
})

describe('setNodeFlavor', () => {
  it('updates an existing entry in place', () => {
    const tree = makeTree()
    tree.flavors[0].upgrades = [{ id: 'a', name: 'Old', icon: 'x', description: 'desc' }]
    setNodeFlavor(tree, 'a', { name: 'Axe', icon: '🪓', description: 'Cuts trees' })
    expect(tree.flavors[0].upgrades).toEqual([
      { id: 'a', name: 'Axe', icon: '🪓', description: 'Cuts trees' },
    ])
  })

  it('appends a new entry when the node has none', () => {
    const tree = makeTree()
    tree.flavors[0].upgrades = []
    setNodeFlavor(tree, 'a', { name: 'Axe', icon: '🪓', description: 'Cuts trees' })
    expect(tree.flavors[0].upgrades).toEqual([
      { id: 'a', name: 'Axe', icon: '🪓', description: 'Cuts trees' },
    ])
  })
})

// ─── renameNode ──────────────────────────────────────────────────────

describe('renameNode', () => {
  it('renames the node and its flavor entry across every flavor', () => {
    const tree = makeTree()
    tree.flavors = [
      {
        ...tree.flavors[0],
        upgrades: [{ id: 'b', name: 'Bee', icon: '🐝', description: 'buzz' }],
      },
      {
        ...tree.flavors[0],
        id: 'alt',
        upgrades: [{ id: 'b', name: 'Bravo', icon: 'B', description: 'alt' }],
      },
    ]
    expect(renameNode(tree, 'b', 'bravo')).toBe(true)
    expect(findNode(tree, 'bravo')).toBeTruthy()
    expect(findNode(tree, 'b')).toBeNull()
    expect(tree.flavors[0].upgrades).toEqual([
      { id: 'bravo', name: 'Bee', icon: '🐝', description: 'buzz' },
    ])
    expect(tree.flavors[1].upgrades).toEqual([
      { id: 'bravo', name: 'Bravo', icon: 'B', description: 'alt' },
    ])
  })

  it('rewrites prerequisite references to the renamed node across the tree', () => {
    const tree = makeTree()
    // `d` requires `a`; also nest `a` inside an AND group on `c` to exercise depth.
    findNode(tree, 'c')!.prerequisites = {
      type: 'all',
      items: [
        { type: 'upgrade', id: 'a', minLevel: 2 },
        { type: 'upgrade', id: 'b' },
      ],
    }
    expect(renameNode(tree, 'a', 'alpha')).toBe(true)
    expect(findNode(tree, 'd')!.prerequisites).toEqual({ type: 'upgrade', id: 'alpha' })
    expect(findNode(tree, 'c')!.prerequisites).toEqual({
      type: 'all',
      items: [
        { type: 'upgrade', id: 'alpha', minLevel: 2 },
        { type: 'upgrade', id: 'b' },
      ],
    })
  })

  it('refuses to rename onto an existing id and leaves the tree untouched', () => {
    const tree = makeTree()
    const before = cloneTree(tree)
    expect(renameNode(tree, 'b', 'd')).toBe(false)
    expect(renameNode(tree, 'b', '')).toBe(false)
    expect(tree).toEqual(before)
  })

  it('is a no-op when the id is unchanged or the node is absent', () => {
    const tree = makeTree()
    const before = cloneTree(tree)
    expect(renameNode(tree, 'b', 'b')).toBe(true)
    expect(renameNode(tree, 'nope', 'whatever')).toBe(false)
    expect(tree).toEqual(before)
  })
})

// ─── nodePosition / setNodePosition ──────────────────────────────────

describe('nodePosition', () => {
  it('returns the absolute position of a nested node', () => {
    expect(nodePosition(makeTree(), 'c')).toEqual({ x: 110, y: 60 })
  })

  it('returns null for an unknown id', () => {
    expect(nodePosition(makeTree(), 'nope')).toBeNull()
  })
})

describe('shiftCategory', () => {
  it('moves every node of the category, and only its roots change offset', () => {
    const tree = makeTree()
    const category = categoryOf(tree, 'a')!
    shiftCategory(tree, category, 24, -48)
    expect(nodePosition(tree, 'a')).toEqual({ x: 24, y: -48 })
    expect(nodePosition(tree, 'c')).toEqual({ x: 134, y: 12 })
    expect(findNode(tree, 'b')!.offset).toEqual({ x: 100, y: 50 })
  })

  it('does nothing for an unknown category', () => {
    const tree = makeTree()
    shiftCategory(tree, 'nope', 24, 24)
    expect(nodePosition(tree, 'a')).toEqual({ x: 0, y: 0 })
  })
})

describe('setNodePosition', () => {
  it('adjusts a root offset to the target absolute position', () => {
    const tree = makeTree()
    setNodePosition(tree, 'a', 48, 24)
    expect(nodePosition(tree, 'a')).toEqual({ x: 48, y: 24 })
    expect(findNode(tree, 'a')!.offset).toEqual({ x: 48, y: 24 })
  })

  it('keeps children in place by only changing the moved node offset', () => {
    const tree = makeTree()
    // 'b' is at (100,50); move it to (200,100). 'c' (offset 10,10) follows.
    setNodePosition(tree, 'b', 200, 100)
    expect(nodePosition(tree, 'b')).toEqual({ x: 200, y: 100 })
    expect(nodePosition(tree, 'c')).toEqual({ x: 210, y: 110 })
    expect(findNode(tree, 'c')!.offset).toEqual({ x: 10, y: 10 })
  })

  it('positions a child relative to its parent', () => {
    const tree = makeTree()
    // 'c's parent 'b' sits at (100,50); placing 'c' at (130,80) means offset (30,30).
    setNodePosition(tree, 'c', 130, 80)
    expect(findNode(tree, 'c')!.offset).toEqual({ x: 30, y: 30 })
  })

  it('is a no-op for an unknown id', () => {
    const tree = makeTree()
    setNodePosition(tree, 'nope', 0, 0)
    expect(nodePosition(tree, 'a')).toEqual({ x: 0, y: 0 })
  })
})

// ─── parentOf / subtreeIdsOf ─────────────────────────────────────────

describe('parentOf', () => {
  it('returns the layout parent id', () => {
    expect(parentOf(makeTree(), 'c')).toBe('b')
  })

  it('returns null for a root', () => {
    expect(parentOf(makeTree(), 'a')).toBeNull()
  })

  it('returns null for an unknown id', () => {
    expect(parentOf(makeTree(), 'nope')).toBeNull()
  })
})

describe('subtreeIdsOf', () => {
  it('lists the node and all its descendants', () => {
    expect(subtreeIdsOf(makeTree(), 'a').sort()).toEqual(['a', 'b', 'c'])
  })

  it('lists just the node for a leaf', () => {
    expect(subtreeIdsOf(makeTree(), 'c')).toEqual(['c'])
  })

  it('returns [] for an unknown id', () => {
    expect(subtreeIdsOf(makeTree(), 'nope')).toEqual([])
  })
})

// ─── reparentNode ────────────────────────────────────────────────────

describe('reparentNode', () => {
  it('moves a root under a parent, preserving its absolute position', () => {
    const tree = makeTree()
    // 'd' is a root at (-40,20); parent it under 'b' (at (100,50)).
    expect(reparentNode(tree, 'd', 'b')).toBe(true)
    expect(parentOf(tree, 'd')).toBe('b')
    expect(nodePosition(tree, 'd')).toEqual({ x: -40, y: 20 })
    // Offset is now relative to 'b': (-40-100, 20-50) = (-140, -30).
    expect(findNode(tree, 'd')!.offset).toEqual({ x: -140, y: -30 })
  })

  it('drags descendants along after reparenting (they keep their offsets)', () => {
    const tree = makeTree()
    reparentNode(tree, 'b', 'd') // 'b' (with child 'c') moves under 'd'
    expect(nodePosition(tree, 'b')).toEqual({ x: 100, y: 50 })
    expect(nodePosition(tree, 'c')).toEqual({ x: 110, y: 60 })
    // Now moving 'd' shifts 'b' and 'c' with it.
    setNodePosition(tree, 'd', 0, 0)
    expect(nodePosition(tree, 'b')).toEqual({ x: 140, y: 30 })
    expect(nodePosition(tree, 'c')).toEqual({ x: 150, y: 40 })
  })

  it('makes a node a root when the new parent is null', () => {
    const tree = makeTree()
    expect(reparentNode(tree, 'c', null)).toBe(true)
    expect(parentOf(tree, 'c')).toBeNull()
    // 'c' was at (110,60); as a root its offset equals its absolute position.
    expect(nodePosition(tree, 'c')).toEqual({ x: 110, y: 60 })
    expect(findNode(tree, 'c')!.offset).toEqual({ x: 110, y: 60 })
  })

  it('refuses to create a cycle (parenting a node under its own descendant)', () => {
    const tree = makeTree()
    expect(reparentNode(tree, 'a', 'c')).toBe(false)
    expect(parentOf(tree, 'a')).toBeNull()
    expect(parentOf(tree, 'c')).toBe('b')
  })

  it('refuses to parent a node under itself', () => {
    const tree = makeTree()
    expect(reparentNode(tree, 'b', 'b')).toBe(false)
    expect(parentOf(tree, 'b')).toBe('a')
  })

  it('is a no-op when the parent is unchanged', () => {
    const tree = makeTree()
    expect(reparentNode(tree, 'c', 'b')).toBe(false)
  })

  it('returns false for an unknown id', () => {
    const tree = makeTree()
    expect(reparentNode(tree, 'nope', 'a')).toBe(false)
  })
})

// ─── prerequisiteRefs ────────────────────────────────────────────────

describe('prerequisiteRefs', () => {
  it('returns [] when there are no prerequisites', () => {
    expect(prerequisiteRefs(node('x', { x: 0, y: 0 }))).toEqual([])
  })

  it('extracts a single upgrade reference', () => {
    const n = node('x', { x: 0, y: 0 }, { prerequisites: { type: 'upgrade', id: 'a' } })
    expect(prerequisiteRefs(n)).toEqual(['a'])
  })

  it('extracts refs from nested all/any groups', () => {
    const n = node(
      'x',
      { x: 0, y: 0 },
      {
        prerequisites: {
          type: 'all',
          items: [
            { type: 'upgrade', id: 'a' },
            {
              type: 'any',
              items: [
                { type: 'upgrade', id: 'b' },
                { type: 'upgrade', id: 'c' },
              ],
            },
          ],
        },
      },
    )
    expect(prerequisiteRefs(n).sort()).toEqual(['a', 'b', 'c'])
  })
})

// ─── renderCanvas ────────────────────────────────────────────────────

describe('renderCanvas', () => {
  it('renders a card per node and marks the selected one', () => {
    const { nodes } = renderCanvas(makeTree(), 'b')
    // `[ "]` excludes the inner `ed-node-icon` span (followed by `-`).
    expect((nodes.match(/class="ed-node[ "]/g) ?? []).length).toBe(4)
    expect(nodes).toContain('ed-node selected')
    expect(nodes).toContain('data-node-id="b"')
  })

  it('draws an edge for each prerequisite reference', () => {
    const { edgesSvg } = renderCanvas(makeTree(), null)
    // Only 'd' has a prerequisite (→ a), so exactly one edge.
    expect((edgesSvg.match(/class="ed-edge"/g) ?? []).length).toBe(1)
  })

  it('computes bounds covering all node footprints', () => {
    const { bounds } = renderCanvas(makeTree(), null)
    // Positions are node centers, so footprints extend ±NODE_SIZE/2.
    const half = NODE_SIZE / 2
    expect(bounds.minX).toBe(-40 - half)
    expect(bounds.minY).toBe(0 - half)
    expect(bounds.maxX).toBe(110 + half)
    expect(bounds.maxY).toBe(60 + half)
  })

  it('escapes html in node ids', () => {
    const tree = cloneTree(parseTreeFile(testTreeFile))
    setRoots(tree, [node('<script>', { x: 0, y: 0 })])
    expect(renderCanvas(tree, null).nodes).not.toContain('<script>')
  })
})

// ─── Resources ───────────────────────────────────────────────────────

/** A pristine, loadable test tree (full resources/generators/effects intact). */
function testTree(): TreeFile {
  return cloneTree(parseTreeFile(testTreeFile))
}

describe('resources', () => {
  it('lists resources joined with their primary flavor, flagging the score one', () => {
    const rows = listResources(testTree())
    expect(rows.length).toBeGreaterThan(0)
    expect(rows.filter((r) => r.isScore)).toHaveLength(1)
    for (const r of rows) expect(r.icon).toBeTruthy()
  })

  it('addResource appends a unique key in every flavor and stays loadable', () => {
    const tree = testTree()
    const before = tree.resources.length
    const key = addResource(tree)
    expect(tree.resources).toContain(key)
    expect(tree.resources).toHaveLength(before + 1)
    for (const f of tree.flavors) expect(f.resources.some((r) => r.key === key)).toBe(true)
    expect(() => toModeDefinition(tree)).not.toThrow()
  })

  it('renameResource cascades the score resource and stays loadable', () => {
    const tree = testTree()
    const score = tree.scoreResource
    expect(renameResource(tree, score, 'gold')).toBe(true)
    expect(tree.scoreResource).toBe('gold')
    expect(tree.resources).toContain('gold')
    expect(tree.resources).not.toContain(score)
    expect(() => toModeDefinition(tree)).not.toThrow()
  })

  it('renameResource rejects blank or duplicate keys', () => {
    const tree = testTree()
    const [a, b] = tree.resources
    expect(renameResource(tree, a, '')).toBe(false)
    expect(renameResource(tree, a, b)).toBe(false)
    expect(tree.resources).toContain(a)
  })

  it('removeResource is blocked while the key is referenced', () => {
    const tree = testTree()
    const score = tree.scoreResource
    expect(resourceReferences(tree, score)).toContain('the score resource')
    expect(removeResource(tree, score).ok).toBe(false)
    expect(tree.resources).toContain(score)
  })

  // `startingEffects` is the mode-level effect list, so the same cascades that
  // cover per-upgrade and per-attack effects must reach it — otherwise editing a
  // resource leaves a starting effect pointing at a key the runtime rejects.
  it('renameResource rewrites a startingEffects baseModifier field', () => {
    const tree = testTree()
    tree.startingEffects = [
      ...tree.startingEffects,
      { type: 'baseModifier', stage: 'additive', field: 'r0', value: 1 },
    ]
    expect(renameResource(tree, 'r0', 'gold')).toBe(true)
    expect(tree.startingEffects).toContainEqual({
      type: 'baseModifier',
      stage: 'additive',
      field: 'gold',
      value: 1,
    })
    expect(() => toModeDefinition(tree)).not.toThrow()
  })

  it('resource removal is blocked by a startingEffects baseModifier field', () => {
    const tree = testTree()
    const key = addResource(tree)
    tree.startingEffects = [
      ...tree.startingEffects,
      { type: 'baseModifier', stage: 'additive', field: key, value: 1 },
    ]
    expect(resourceReferences(tree, key)).toContain('a baseModifier field')
    expect(removeResource(tree, key).ok).toBe(false)
  })

  it('removeResource drops an unreferenced resource and stays loadable', () => {
    const tree = testTree()
    const key = addResource(tree)
    expect(removeResource(tree, key).ok).toBe(true)
    expect(tree.resources).not.toContain(key)
    for (const f of tree.flavors) expect(f.resources.some((r) => r.key === key)).toBe(false)
    expect(() => toModeDefinition(tree)).not.toThrow()
  })

  it('renameResource rewrites a sales refund source, which blocks removal', () => {
    const tree = testTree()
    const ref = {
      type: 'relativeModifier',
      source: 'sales:refunded:r1',
      field: 'r0',
      stage: 'multiplicative',
      factor: 0.0001,
    }
    tree.startingEffects = [...tree.startingEffects, ref]
    expect(resourceReferences(tree, 'r1')).toContain('a relativeModifier source')
    expect(renameResource(tree, 'r1', 'ale')).toBe(true)
    expect(tree.startingEffects).toContainEqual({ ...ref, source: 'sales:refunded:ale' })
    expect(() => toModeDefinition(tree)).not.toThrow()
  })

  it('renameResource rewrites every cost option, and any option blocks removal', () => {
    const tree = testTree()
    // pay-any-way: 400 r0 | 100 r0 + 100 r1 | 300 r1
    expect(resourceReferences(tree, 'r1')).toContain("upgrade 'pay-any-way' cost")
    expect(renameResource(tree, 'r1', 'ale')).toBe(true)
    expect(findNode(tree, 'pay-any-way')!.cost.map((option) => Object.keys(option))).toEqual([
      ['r0'],
      ['r0', 'ale'],
      ['ale'],
    ])
    expect(() => toModeDefinition(tree)).not.toThrow()
  })

  it('setInitialResource and setScoreResource update the tree', () => {
    const tree = testTree()
    const key = addResource(tree)
    setInitialResource(tree, key, 25)
    expect(tree.initialResources[key]).toBe(25)
    setScoreResource(tree, key)
    expect(tree.scoreResource).toBe(key)
  })
})

// ─── Generators ──────────────────────────────────────────────────────

describe('generators', () => {
  it('lists generators joined with their primary flavor', () => {
    const rows = listGenerators(testTree())
    for (const g of rows) {
      expect(g.icon).toBeTruthy()
      expect(g.costCurrency).toBeTruthy()
      expect(g.productionResource).toBeTruthy()
    }
  })

  it('addGenerator appends defaults in every flavor and stays loadable', () => {
    const tree = testTree()
    const before = tree.generators.length
    const id = addGenerator(tree)
    expect(tree.generators.some((g) => g.id === id)).toBe(true)
    expect(tree.generators).toHaveLength(before + 1)
    for (const f of tree.flavors) expect(f.generators.some((g) => g.id === id)).toBe(true)
    expect(() => toModeDefinition(tree)).not.toThrow()
  })

  it('renameGenerator cascades effect references and stays loadable', () => {
    const tree = testTree()
    const id = tree.generators[0].id
    expect(renameGenerator(tree, id, 'gmega')).toBe(true)
    expect(tree.generators.some((g) => g.id === 'gmega')).toBe(true)
    expect(tree.generators.some((g) => g.id === id)).toBe(false)
    expect(() => toModeDefinition(tree)).not.toThrow()
  })

  it('renameGenerator rejects blank or duplicate ids', () => {
    const tree = testTree()
    const id = tree.generators[0].id
    const other = tree.generators[1]?.id
    expect(renameGenerator(tree, id, '')).toBe(false)
    if (other) expect(renameGenerator(tree, id, other)).toBe(false)
  })

  it('renameGenerator rejects an id equal to a resource key', () => {
    const tree = testTree()
    expect(renameGenerator(tree, tree.generators[0].id, tree.resources[0])).toBe(false)
  })

  it('renameGenerator rejects an aggregate-target sentinel', () => {
    const tree = testTree()
    expect(renameGenerator(tree, tree.generators[0].id, 'allGenerators')).toBe(false)
    expect(renameGenerator(tree, tree.generators[0].id, 'allResources')).toBe(false)
  })

  it('renameGenerator rewrites sales sources, which block removal', () => {
    const tree = testTree()
    const id = tree.generators[0].id
    const sold = {
      type: 'relativeModifier',
      source: `sales:sold:${id}`,
      field: id,
      stage: 'multiplicative',
      factor: 0.01,
    }
    const refunded = { ...sold, source: `sales:refunded:${id}`, field: 'r0' }
    tree.startingEffects = [...tree.startingEffects, sold, refunded]
    expect(generatorReferences(tree, id)).toContain('a relativeModifier source')
    expect(removeGenerator(tree, id).ok).toBe(false)
    expect(renameGenerator(tree, id, 'gX')).toBe(true)
    expect(tree.startingEffects).toContainEqual({ ...sold, source: 'sales:sold:gX', field: 'gX' })
    expect(tree.startingEffects).toContainEqual({ ...refunded, source: 'sales:refunded:gX' })
    expect(() => toModeDefinition(tree)).not.toThrow()
  })

  it('renameGenerator rewrites an owned-copies source, which blocks removal', () => {
    const tree = testTree()
    const id = tree.generators[0].id
    const owned = {
      type: 'relativeModifier',
      source: `generator:${id}`,
      field: 'r0',
      stage: 'increased',
      factor: 0.01,
    }
    const total = { ...owned, source: 'generators' }
    tree.startingEffects = [...tree.startingEffects, owned, total]
    expect(generatorReferences(tree, id)).toContain('a relativeModifier source')
    expect(removeGenerator(tree, id).ok).toBe(false)
    expect(renameGenerator(tree, id, 'gX')).toBe(true)
    expect(tree.startingEffects).toContainEqual({ ...owned, source: 'generator:gX' })
    expect(tree.startingEffects).toContainEqual(total)
    expect(() => toModeDefinition(tree)).not.toThrow()
  })

  it('setGeneratorField patches mechanics in place', () => {
    const tree = testTree()
    const id = tree.generators[0].id
    const currency = Object.keys(tree.generators[0].cost)[0]
    setGeneratorField(tree, id, { cost: { baseCost: 999, scaleType: 'power', scaleFactor: 2 } })
    const gen = tree.generators.find((g) => g.id === id)!
    expect(gen.cost).toEqual({ [currency]: { baseCost: 999, scaleType: 'power', scaleFactor: 2 } })
    expect(listGenerators(tree)[0].cost).toEqual(gen.cost[currency])
  })

  it('setGeneratorField moves the cost to another currency, keeping the entry', () => {
    const tree = testTree()
    const id = tree.generators[0].id
    const entry = Object.values(tree.generators[0].cost)[0]
    setGeneratorField(tree, id, { costCurrency: 'r0' })
    expect(tree.generators[0].cost).toEqual({ r0: entry })
  })

  it('setGeneratorField sets a limit, and null clears it', () => {
    const tree = testTree()
    const id = tree.generators[0].id
    setGeneratorField(tree, id, { limit: 10 })
    expect(tree.generators[0].limit).toBe(10)
    expect(listGenerators(tree)[0].limit).toBe(10)
    setGeneratorField(tree, id, { limit: null })
    expect(tree.generators[0]).not.toHaveProperty('limit')
    expect(listGenerators(tree)[0]).not.toHaveProperty('limit')
  })

  it('renameGenerator rewrites a generatorLimit reference, which blocks removal', () => {
    const tree = testTree()
    const id = tree.generators[0].id
    tree.generators[0].limit = 5
    // Upgrade-only: the first node is an upgrade, so the tree stays loadable.
    tree.categories[0].upgrades[0].effects = [
      ...(tree.categories[0].upgrades[0].effects ?? []),
      { type: 'generatorLimit', generator: id, value: 1 },
    ]
    expect(removeGenerator(tree, id).ok).toBe(false)
    expect(renameGenerator(tree, id, 'gX')).toBe(true)
    expect(tree.categories[0].upgrades[0].effects).toContainEqual({
      type: 'generatorLimit',
      generator: 'gX',
      value: 1,
    })
    expect(() => toModeDefinition(tree)).not.toThrow()
  })

  // A `stealGenerator` on an attack points at a generator just like
  // `generatorCost`/`generatorUnlock` do, so it must cascade on rename and block
  // deletion — otherwise the edit leaves a dangling id the loader rejects.
  it('renameGenerator rewrites a stealGenerator reference', () => {
    const tree = testTree()
    const id = tree.generators[0].id
    tree.attacks[0].effects = [
      ...(tree.attacks[0].effects ?? []),
      { type: 'stealGenerator', generator: id, fraction: 0.5 },
    ]
    expect(renameGenerator(tree, id, 'gmega')).toBe(true)
    const steal = tree.attacks[0].effects.find((e) => e.type === 'stealGenerator')!
    expect(steal.generator).toBe('gmega')
    expect(() => toModeDefinition(tree)).not.toThrow()
  })

  it('removeGenerator refuses a generator a stealGenerator still names', () => {
    const tree = testTree()
    const id = tree.generators[0].id
    tree.attacks[0].effects = [
      ...(tree.attacks[0].effects ?? []),
      { type: 'stealGenerator', generator: id, count: 2 },
    ]
    const result = removeGenerator(tree, id)
    expect(result.ok).toBe(false)
    expect(tree.generators.some((g) => g.id === id)).toBe(true)
  })

  it('removeGenerator drops an unreferenced generator and stays loadable', () => {
    const tree = testTree()
    const id = addGenerator(tree)
    expect(removeGenerator(tree, id).ok).toBe(true)
    expect(tree.generators.some((g) => g.id === id)).toBe(false)
    for (const f of tree.flavors) expect(f.generators.some((g) => g.id === id)).toBe(false)
    expect(() => toModeDefinition(tree)).not.toThrow()
  })
})

describe('attacks', () => {
  // The id of the passive attack carrying the seed `enemyProductionModifier`.
  const OFFENSIVE_ATTACK = 'a2'

  it('lists attacks joined with their primary flavor', () => {
    const rows = listAttacks(testTree())
    expect(rows.length).toBeGreaterThan(0)
    for (const a of rows) {
      expect(a.icon).toBeTruthy()
      expect(a.name).toBeTruthy()
      expect(['active', 'passive']).toContain(a.kind)
    }
  })

  it('addAttack appends a passive attack with flavor in every flavor and stays loadable', () => {
    const tree = testTree()
    const before = tree.attacks.length
    const id = addAttack(tree)
    const added = tree.attacks.find((a) => a.id === id)
    expect(added?.kind).toBe('passive')
    expect(tree.attacks).toHaveLength(before + 1)
    for (const f of tree.flavors) expect(f.attacks.some((a) => a.id === id)).toBe(true)
    expect(() => toModeDefinition(tree)).not.toThrow()
  })

  it('renameAttack cascades unlockAttack references and stays loadable', () => {
    const tree = testTree()
    expect(renameAttack(tree, OFFENSIVE_ATTACK, 'aRenamed')).toBe(true)
    expect(tree.attacks.some((a) => a.id === 'aRenamed')).toBe(true)
    expect(tree.attacks.some((a) => a.id === OFFENSIVE_ATTACK)).toBe(false)
    expect(() => toModeDefinition(tree)).not.toThrow()
  })

  it('renameAttack rejects blank or duplicate ids', () => {
    const tree = testTree()
    const other = tree.attacks[1]?.id
    expect(renameAttack(tree, OFFENSIVE_ATTACK, '')).toBe(false)
    if (other) expect(renameAttack(tree, OFFENSIVE_ATTACK, other)).toBe(false)
  })

  it('removeAttack is blocked while an unlockAttack effect references it', () => {
    const tree = testTree()
    expect(attackReferences(tree, OFFENSIVE_ATTACK).length).toBeGreaterThan(0)
    expect(removeAttack(tree, OFFENSIVE_ATTACK).ok).toBe(false)
    expect(tree.attacks.some((a) => a.id === OFFENSIVE_ATTACK)).toBe(true)
  })

  it('setAttackKind switches an attack between passive and active', () => {
    const tree = testTree()
    setAttackKind(tree, 'a2', 'active')
    expect(tree.attacks.find((a) => a.id === 'a2')?.kind).toBe('active')
  })

  it('renameResource rewrites an attack enemyProductionModifier field', () => {
    const tree = testTree()
    // a2 carries `enemyProductionModifier { field: 'r0' }`; renaming r0 must follow.
    expect(renameResource(tree, 'r0', 'gold')).toBe(true)
    const attack = tree.attacks.find((a) => a.id === OFFENSIVE_ATTACK)!
    const ref = (attack.effects ?? []).find((e) => e.type === 'enemyProductionModifier')!
    expect(ref.field).toBe('gold')
    expect(() => toModeDefinition(tree)).not.toThrow()
  })

  it('resource removal is blocked by an attack enemyProductionModifier field', () => {
    const tree = testTree()
    // Point a2's offensive effect at the spare resource r1, then it must block r1's removal.
    setAttackEffects(tree, OFFENSIVE_ATTACK, [
      { type: 'enemyProductionModifier', stage: 'multiplicative', field: 'r1', value: 0.9 },
    ])
    expect(resourceReferences(tree, 'r1')).toContain('an enemyProductionModifier field')
    expect(removeResource(tree, 'r1').ok).toBe(false)
  })

  // The id of the seed active attack (prepare cost/time + `stealResource`).
  const ACTIVE_ATTACK = 'a0'

  /** The seed active attack's prepare-cost rows, in authoring order. */
  const prepareCostOf = (tree: TreeFile, id = ACTIVE_ATTACK): AttackCostRow[] => [
    ...listAttacks(tree).find((a) => a.id === id)!.prepareCost,
  ]

  /** The seed attack's authored r0 cost — read, not hard-coded, so tuning the tree can't break these. */
  const seedCost = prepareCostOf(testTree())[0].baseCost

  it('surfaces an active attack prepare cost and time', () => {
    const active = listAttacks(testTree()).find((a) => a.id === ACTIVE_ATTACK)!
    expect(active.kind).toBe('active')
    expect(active.prepareTimeSec).toBeGreaterThan(0)
    expect(active.prepareCost).toHaveLength(1)
    expect(active.prepareCost[0].currency).toBeTruthy()
    expect(active.prepareCost[0].baseCost).toBeGreaterThan(0)
  })

  it('setAttackPrepareCost/Time update one currency and the lead time', () => {
    const tree = testTree()
    setAttackPrepareCost(tree, ACTIVE_ATTACK, 'r0', 500)
    setAttackPrepareTime(tree, ACTIVE_ATTACK, 5)
    const active = listAttacks(tree).find((a) => a.id === ACTIVE_ATTACK)!
    expect(active.prepareCost).toEqual([{ currency: 'r0', baseCost: 500 }])
    expect(active.prepareTimeSec).toBe(5)
    expect(() => toModeDefinition(tree)).not.toThrow()
  })

  // ── Debuff windows ────────────────────────────────────────────────

  const WINDOW_DEBUFF = {
    type: 'enemyProductionModifier',
    stage: 'multiplicative',
    field: 'r0',
    value: 0.5,
  }

  it('surfaces a duration only on the attacks that author a window', () => {
    const rows = listAttacks(testTree())
    // The seed steal opens no window; the tree's duration attacks report theirs.
    expect(rows.find((a) => a.id === ACTIVE_ATTACK)!.durationSec).toBeNull()
    expect(rows.find((a) => a.id === 'numb-hands')!.durationSec).toBe(15)
    expect(rows.find((a) => a.id === 'fog-of-war')!.durationSec).toBe(8)
    expect(rows.find((a) => a.id === 'termite-swarm')!.durationSec).toBe(67)
    expect(rows.find((a) => a.id === 'embargo')!.durationSec).toBe(10)
  })

  it('setAttackDuration turns a steal into a raid the runtime accepts', () => {
    const tree = testTree()
    const steal = tree.attacks.find((a) => a.id === ACTIVE_ATTACK)!.effects ?? []
    setAttackEffects(tree, ACTIVE_ATTACK, [...steal, WINDOW_DEBUFF])
    // A debuff with no window is the validator's first complaint...
    expect(() => toModeDefinition(tree)).toThrow(/no durationSec/)
    // ...and the duration answers it.
    setAttackDuration(tree, ACTIVE_ATTACK, 8)
    expect(listAttacks(tree).find((a) => a.id === ACTIVE_ATTACK)!.durationSec).toBe(8)
    const def = toModeDefinition(tree).attacks.find((a) => a.id === ACTIVE_ATTACK)!
    expect(def.durationSec).toBe(8)
  })

  it('setAttackDuration clears on null or zero, keeping the tree loadable', () => {
    const tree = testTree()
    setAttackDuration(tree, ACTIVE_ATTACK, 8)
    setAttackDuration(tree, ACTIVE_ATTACK, null)
    expect(tree.attacks.find((a) => a.id === ACTIVE_ATTACK)!.durationSec).toBeUndefined()
    setAttackDuration(tree, ACTIVE_ATTACK, 0)
    expect(tree.attacks.find((a) => a.id === ACTIVE_ATTACK)!.durationSec).toBeUndefined()
    // The seed steal is all-steal, so with the window cleared it loads as before.
    expect(() => toModeDefinition(tree)).not.toThrow()
  })

  it('setAttackDuration keeps a negative value so export reports it', () => {
    const tree = testTree()
    setAttackDuration(tree, ACTIVE_ATTACK, -3)
    expect(tree.attacks.find((a) => a.id === ACTIVE_ATTACK)!.durationSec).toBe(-3)
    expect(() => toModeDefinition(tree)).toThrow()
  })

  it('switching to passive strips the duration along with the prepare data', () => {
    const tree = testTree()
    setAttackDuration(tree, ACTIVE_ATTACK, 8)
    setAttackKind(tree, ACTIVE_ATTACK, 'passive')
    const attack = tree.attacks.find((a) => a.id === ACTIVE_ATTACK)!
    expect(attack.durationSec).toBeUndefined()
    expect(attack.prepareTimeSec).toBeUndefined()
  })

  it('surfaces the authored cooldown (null without one) and carries an edit into a loadable mode', () => {
    const tree = testTree()
    const authored = tree.attacks.find((a) => a.id === ACTIVE_ATTACK)!.cooldownSec ?? null
    expect(listAttacks(tree).find((a) => a.id === ACTIVE_ATTACK)!.cooldownSec).toBe(authored)
    const bare = tree.attacks.find((a) => a.kind === 'active' && a.cooldownSec === undefined)!
    expect(listAttacks(tree).find((a) => a.id === bare.id)!.cooldownSec).toBeNull()
    setAttackCooldown(tree, ACTIVE_ATTACK, 12)
    expect(listAttacks(tree).find((a) => a.id === ACTIVE_ATTACK)!.cooldownSec).toBe(12)
    const def = toModeDefinition(tree).attacks.find((a) => a.id === ACTIVE_ATTACK)!
    expect(def.cooldownSec).toBe(12)
  })

  it('setAttackCooldown clears on null or zero, keeping the tree loadable', () => {
    const tree = testTree()
    for (const cleared of [null, 0]) {
      setAttackCooldown(tree, ACTIVE_ATTACK, 12)
      setAttackCooldown(tree, ACTIVE_ATTACK, cleared)
      expect(tree.attacks.find((a) => a.id === ACTIVE_ATTACK)!.cooldownSec).toBeUndefined()
    }
    expect(() => toModeDefinition(tree)).not.toThrow()
  })

  it('setAttackCooldown keeps a negative value so export reports it', () => {
    const tree = testTree()
    setAttackCooldown(tree, ACTIVE_ATTACK, -3)
    expect(tree.attacks.find((a) => a.id === ACTIVE_ATTACK)!.cooldownSec).toBe(-3)
    expect(() => toModeDefinition(tree)).toThrow()
  })

  it('switching to passive strips the cooldown', () => {
    const tree = testTree()
    setAttackCooldown(tree, ACTIVE_ATTACK, 12)
    setAttackKind(tree, ACTIVE_ATTACK, 'passive')
    expect(tree.attacks.find((a) => a.id === ACTIVE_ATTACK)!.cooldownSec).toBeUndefined()
  })

  // ── Stealth ───────────────────────────────────────────────────────

  it('surfaces and sets an active attack stealth, keeping the tree loadable', () => {
    const tree = testTree()
    const authored = tree.attacks.find((a) => a.id === ACTIVE_ATTACK)!.stealthPoints
    expect(authored).toBeGreaterThanOrEqual(1)
    expect(listAttacks(tree).find((a) => a.id === ACTIVE_ATTACK)!.stealthPoints).toBe(authored)
    setAttackStealth(tree, ACTIVE_ATTACK, 7)
    expect(listAttacks(tree).find((a) => a.id === ACTIVE_ATTACK)!.stealthPoints).toBe(7)
    expect(toModeDefinition(tree).attacks.find((a) => a.id === ACTIVE_ATTACK)!.stealthPoints).toBe(
      7,
    )
  })

  it('setAttackStealth keeps a value below the minimum so export reports it', () => {
    const tree = testTree()
    setAttackStealth(tree, ACTIVE_ATTACK, 0.5)
    expect(tree.attacks.find((a) => a.id === ACTIVE_ATTACK)!.stealthPoints).toBe(0.5)
    expect(() => toModeDefinition(tree)).toThrow()
  })

  it('switching to passive strips the stealth', () => {
    const tree = testTree()
    setAttackKind(tree, ACTIVE_ATTACK, 'passive')
    expect(tree.attacks.find((a) => a.id === ACTIVE_ATTACK)!.stealthPoints).toBeUndefined()
  })

  it('a first prepare cost defaults the stealth to the minimum, so the attack loads', () => {
    const tree = testTree()
    const id = addAttack(tree)
    setAttackKind(tree, id, 'active')
    setAttackPrepareCost(tree, id, 'r0', 10)
    expect(tree.attacks.find((a) => a.id === id)!.stealthPoints).toBe(1)
    // A stealth already set is kept.
    setAttackStealth(tree, id, 4)
    setAttackPrepareCost(tree, id, 'r0', 20)
    expect(tree.attacks.find((a) => a.id === id)!.stealthPoints).toBe(4)
    expect(() => toModeDefinition(tree)).not.toThrow()
  })

  it('charges several currencies at once and keeps the tree loadable', () => {
    const tree = testTree()
    expect(addAttackPrepareCurrency(tree, ACTIVE_ATTACK)).toBe('r1')
    setAttackPrepareCost(tree, ACTIVE_ATTACK, 'r1', 250)
    expect(prepareCostOf(tree)).toEqual([
      { currency: 'r0', baseCost: seedCost },
      { currency: 'r1', baseCost: 250 },
    ])
    // Both currencies survive the codec round-trip into a runnable mode.
    const attack = toModeDefinition(tree).attacks.find((a) => a.id === ACTIVE_ATTACK)!
    expect(getAttackPrepareCost(attack, NEUTRAL_ATTACK_PARAMS)).toEqual({ r0: seedCost, r1: 250 })
  })

  it('editing one currency leaves the attack’s other currencies untouched', () => {
    const tree = testTree()
    addAttackPrepareCurrency(tree, ACTIVE_ATTACK)
    setAttackPrepareCost(tree, ACTIVE_ATTACK, 'r1', 250)
    setAttackPrepareCost(tree, ACTIVE_ATTACK, 'r0', 42)
    expect(prepareCostOf(tree)).toEqual([
      { currency: 'r0', baseCost: 42 },
      { currency: 'r1', baseCost: 250 },
    ])
  })

  it('addAttackPrepareCurrency returns null once every resource is charged', () => {
    const tree = testTree()
    while (addAttackPrepareCurrency(tree, ACTIVE_ATTACK) !== null) {
      // charge every remaining resource
    }
    expect(prepareCostOf(tree)).toHaveLength(tree.resources.length)
    expect(addAttackPrepareCurrency(tree, ACTIVE_ATTACK)).toBeNull()
  })

  it('setAttackPrepareCurrency moves an entry in place and refuses to merge two', () => {
    const tree = testTree()
    const spare = addResource(tree)
    addAttackPrepareCurrency(tree, ACTIVE_ATTACK)
    setAttackPrepareCost(tree, ACTIVE_ATTACK, 'r1', 250)
    // r0 → an already-charged currency would silently drop one of the amounts.
    expect(setAttackPrepareCurrency(tree, ACTIVE_ATTACK, 'r0', 'r1')).toBe(false)
    expect(prepareCostOf(tree)).toEqual([
      { currency: 'r0', baseCost: seedCost },
      { currency: 'r1', baseCost: 250 },
    ])
    // Moving the first entry keeps it first, so the editor's rows don't jump.
    expect(setAttackPrepareCurrency(tree, ACTIVE_ATTACK, 'r0', spare)).toBe(true)
    expect(prepareCostOf(tree)).toEqual([
      { currency: spare, baseCost: seedCost },
      { currency: 'r1', baseCost: 250 },
    ])
  })

  it('removeAttackPrepareCurrency drops one currency but never the last of an armed attack', () => {
    const tree = testTree()
    addAttackPrepareCurrency(tree, ACTIVE_ATTACK)
    expect(removeAttackPrepareCurrency(tree, ACTIVE_ATTACK, 'r1').ok).toBe(true)
    expect(prepareCostOf(tree)).toEqual([{ currency: 'r0', baseCost: seedCost }])

    // The seed attack carries a `stealResource`, so it must keep a cost to load.
    const blocked = removeAttackPrepareCurrency(tree, ACTIVE_ATTACK, 'r0')
    expect(blocked.ok).toBe(false)
    expect(() => toModeDefinition(tree)).not.toThrow()

    // Without effects there's nothing to pay for, so the cost may go entirely.
    setAttackEffects(tree, ACTIVE_ATTACK, [])
    expect(removeAttackPrepareCurrency(tree, ACTIVE_ATTACK, 'r0').ok).toBe(true)
    expect(tree.attacks.find((a) => a.id === ACTIVE_ATTACK)!.prepareCost).toBeUndefined()
    expect(() => toModeDefinition(tree)).not.toThrow()
  })

  it('setAttackKind to passive strips prepare data so the tree stays loadable', () => {
    const tree = testTree()
    // The seed `stealResource` is only valid on an active attack, so clear the
    // effects before demoting; the prepare cost/time must fall away on its own.
    setAttackEffects(tree, ACTIVE_ATTACK, [])
    setAttackKind(tree, ACTIVE_ATTACK, 'passive')
    const attack = tree.attacks.find((a) => a.id === ACTIVE_ATTACK)!
    expect(attack.prepareCost).toBeUndefined()
    expect(attack.prepareTimeSec).toBeUndefined()
    expect(() => toModeDefinition(tree)).not.toThrow()
  })

  it('renameResource rewrites an attack prepare-cost currency and stealResource resource', () => {
    const tree = testTree()
    expect(renameResource(tree, 'r0', 'gold')).toBe(true)
    const attack = tree.attacks.find((a) => a.id === ACTIVE_ATTACK)!
    expect(attack.prepareCost && 'gold' in attack.prepareCost).toBe(true)
    expect(attack.prepareCost && 'r0' in attack.prepareCost).toBe(false)
    const steal = (attack.effects ?? []).find((e) => e.type === 'stealResource')!
    expect(steal.resource).toBe('gold')
    expect(() => toModeDefinition(tree)).not.toThrow()
  })

  it('resourceReferences reports attack prepare cost and stealResource', () => {
    const refs = resourceReferences(testTree(), 'r0')
    expect(refs).toContain(`attack '${ACTIVE_ATTACK}' prepare cost`)
    expect(refs).toContain('a stealResource effect')
  })
})

// ─── Pact effects ride every cascade ─────────────────────────────────

describe('pact effect references', () => {
  /** The test tree's trade route: `mirrorStatModifier` reading `generator:g0`, feeding `r0`. */
  const route = (tree: TreeFile) => tree.pacts.find((p) => p.id === 'p3')!.effects![0]

  it('renameGenerator rewrites a pact mirror’s namespaced source', () => {
    const tree = testTree()
    expect(route(tree).source).toBe('generator:g0')
    expect(renameGenerator(tree, 'g0', 'gmega')).toBe(true)
    expect(route(tree).source).toBe('generator:gmega')
    expect(() => toModeDefinition(tree)).not.toThrow()
  })

  it('renameResource rewrites a pact mirror’s field, and a :rate source', () => {
    const tree = testTree()
    tree.pacts
      .find((p) => p.id === 'p3')!
      .effects!.push({
        type: 'mirrorStatModifier',
        source: 'r0:rate',
        field: 'r1',
        stage: 'additive',
        perUnit: 0.1,
      })
    expect(renameResource(tree, 'r0', 'wood')).toBe(true)
    const [first, second] = tree.pacts.find((p) => p.id === 'p3')!.effects!
    expect(first.field).toBe('wood')
    expect(second.source).toBe('wood:rate')
    expect(() => toModeDefinition(tree)).not.toThrow()
  })

  it('blocks deleting a generator or resource a pact mirror still names', () => {
    const tree = testTree()
    expect(removeGenerator(tree, 'g0')).toMatchObject({ ok: false })
    expect(resourceReferences(tree, 'r0')).toContain('a mirrorStatModifier field')
  })

  it('renameNode rewrites an upgrade:<id> key on a cost effect or a pact source, and removeNode drops it', () => {
    const tree = testTree()
    const [target] = collectIds(tree).filter((id) => id !== 'ir-unlock' && id !== 'pact-node-3')
    tree.pacts
      .find((p) => p.id === 'p2')!
      .effects!.push(
        { type: 'mirrorCostModifier', target: `upgrade:${target}`, costFactor: 0.5 },
        {
          type: 'mirrorStatModifier',
          source: `upgrade:${target}`,
          field: 'r0',
          stage: 'additive',
          perUnit: 1,
        },
      )
    expect(renameNode(tree, target, 'renamed')).toBe(true)
    const effects = () => tree.pacts.find((p) => p.id === 'p2')!.effects!
    expect(effects()[1].target).toBe('upgrade:renamed')
    expect(effects()[2].source).toBe('upgrade:renamed')
    expect(() => toModeDefinition(tree)).not.toThrow()

    // Removing the node takes the two refs that named it with it; the
    // whole-scope research discount stays.
    removeNode(tree, 'renamed')
    expect(effects()).toHaveLength(1)
    expect(effects()[0].target).toBe('upgrades')
    expect(() => toModeDefinition(tree)).not.toThrow()
  })

  it('renameNode rewrites a relativeModifier upgrade-level source, and removeNode drops it', () => {
    const tree = testTree()
    const [target] = collectIds(tree).filter((id) => id !== 'ir-unlock' && id !== 'pact-node-3')
    const level = {
      type: 'relativeModifier',
      source: `upgrade:${target}`,
      field: 'clickIncome',
      stage: 'additive',
    }
    tree.startingEffects = [...tree.startingEffects, level]
    expect(renameNode(tree, target, 'renamed')).toBe(true)
    expect(tree.startingEffects).toContainEqual({ ...level, source: 'upgrade:renamed' })
    expect(() => toModeDefinition(tree)).not.toThrow()

    removeNode(tree, 'renamed')
    expect(tree.startingEffects.some((ref) => ref.type === 'relativeModifier')).toBe(false)
    expect(() => toModeDefinition(tree)).not.toThrow()
  })
})

// ─── Pacts ───────────────────────────────────────────────────────────

describe('pacts', () => {
  it('lists pacts joined with their primary flavor, mutual defaulting to false', () => {
    const rows = listPacts(testTree())
    expect(rows.map((r) => r.id)).toEqual([
      'highlighted-clicks',
      'p1',
      'p2',
      'p3',
      'drum-accord',
      'harvest-festival',
    ])
    const route = rows.find((r) => r.id === 'p3')!
    expect(route.mutual).toBe(true)
    expect(route.kind).toBe('passive')
    expect(route.name).toBe('Trade route')
    expect(rows.find((r) => r.id === 'p2')!.mutual).toBe(false)
  })

  it('addPact appends a passive pact with a flavor entry in every flavor, and stays loadable', () => {
    const tree = testTree()
    const id = addPact(tree)
    expect(tree.pacts.at(-1)).toEqual({ id, kind: 'passive' })
    for (const f of tree.flavors) expect(f.pacts.some((p) => p.id === id)).toBe(true)
    expect(() => toModeDefinition(tree)).not.toThrow()
  })

  it('renamePact cascades unlockPact references and the flavor entry', () => {
    const tree = testTree()
    expect(pactReferences(tree, 'p3')).toEqual(['an unlockPact effect'])
    expect(renamePact(tree, 'p3', 'trade')).toBe(true)
    expect(tree.pacts.some((p) => p.id === 'trade')).toBe(true)
    expect(findNode(tree, 'pact-node-4')!.effects![0].pact).toBe('trade')
    expect(tree.flavors[0].pacts.some((p) => p.id === 'trade')).toBe(true)
    expect(() => toModeDefinition(tree)).not.toThrow()
    expect(renamePact(tree, 'trade', '')).toBe(false)
    expect(renamePact(tree, 'trade', 'p1')).toBe(false)
  })

  it('removePact is blocked while an unlockPact names it, and cascades otherwise', () => {
    const tree = testTree()
    expect(removePact(tree, 'p3')).toMatchObject({ ok: false })
    const id = addPact(tree)
    expect(removePact(tree, id)).toEqual({ ok: true })
    expect(tree.pacts.some((p) => p.id === id)).toBe(false)
    for (const f of tree.flavors) expect(f.pacts.some((p) => p.id === id)).toBe(false)
  })

  it('round-trips kind, mutual and effects through the codec', () => {
    const tree = testTree()
    const id = addPact(tree)
    setPactKind(tree, id, 'active')
    setPactMutual(tree, id, true)
    setPactEffects(tree, id, [
      { type: 'mirrorCostModifier', target: 'generators', scalingFactor: 0.5 },
    ])
    setPactFlavor(tree, id, { name: 'Ceasefire', icon: '🕊️', description: 'd' })
    const reparsed = parseTreeFile(JSON.parse(serializeTree(tree)))
    expect(reparsed.pacts.at(-1)).toEqual({
      id,
      kind: 'active',
      mutual: true,
      effects: [{ type: 'mirrorCostModifier', target: 'generators', scalingFactor: 0.5 }],
    })
    expect(listPacts(reparsed).at(-1)).toMatchObject({
      name: 'Ceasefire',
      icon: '🕊️',
      mutual: true,
    })

    // `mutual: false` and an empty effects list are written as absent.
    setPactMutual(tree, id, false)
    setPactEffects(tree, id, [])
    expect(tree.pacts.at(-1)).toEqual({ id, kind: 'active' })
    expect(pactEffects(tree, id)).toEqual([])
    expect(() => toModeDefinition(tree)).not.toThrow()
  })

  it('authors an active pact’s activation cost, preparation, duration and cooldown into a loadable mode', () => {
    const tree = testTree()
    const id = addPact(tree)
    setPactKind(tree, id, 'active')
    setPactEffects(tree, id, [{ type: 'mirrorCostModifier', target: 'upgrades', costFactor: 0.75 }])
    // Effects with no cost or duration is the validator's complaint…
    expect(() => toModeDefinition(tree)).toThrow(/no activationCost/)
    expect(addPactActivationCurrency(tree, id)).toBe('r0')
    setPactActivationCost(tree, id, 'r0', 300)
    setPactDuration(tree, id, 15)
    setPactCooldown(tree, id, 45)
    // A preparation is optional: none reads as 0.
    expect(listPacts(tree).at(-1)).toMatchObject({ prepareTimeSec: 0 })
    setPactPrepareTime(tree, id, 5)
    // …and these answer it.
    const def = toModeDefinition(tree).pacts.find((p) => p.id === id)!
    expect(def).toMatchObject({
      activationCost: { r0: { baseCost: 300 } },
      prepareTimeSec: 5,
      durationSec: 15,
      cooldownSec: 45,
    })
    expect(listPacts(tree).at(-1)).toMatchObject({
      activationCost: [{ currency: 'r0', baseCost: 300 }],
      prepareTimeSec: 5,
      durationSec: 15,
      cooldownSec: 45,
    })
  })

  it('moves and removes activation currencies, keeping the last one on an active pact with effects', () => {
    const tree = testTree()
    const id = addPact(tree)
    setPactKind(tree, id, 'active')
    setPactActivationCost(tree, id, 'r0', 300)
    expect(setPactActivationCurrency(tree, id, 'r0', 'r1')).toBe(true)
    expect(tree.pacts.at(-1)!.activationCost).toEqual({ r1: { baseCost: 300 } })
    setPactEffects(tree, id, [{ type: 'mirrorCostModifier', target: 'upgrades', costFactor: 0.75 }])
    expect(removePactActivationCurrency(tree, id, 'r1')).toMatchObject({ ok: false })
    setPactEffects(tree, id, [])
    expect(removePactActivationCurrency(tree, id, 'r1')).toEqual({ ok: true })
    expect(tree.pacts.at(-1)).not.toHaveProperty('activationCost')
  })

  it('clears a non-positive preparation, duration or cooldown, and strips them all on a switch to passive', () => {
    const tree = testTree()
    const id = addPact(tree)
    setPactKind(tree, id, 'active')
    setPactDuration(tree, id, 15)
    setPactDuration(tree, id, 0)
    setPactCooldown(tree, id, -1)
    setPactPrepareTime(tree, id, 5)
    setPactPrepareTime(tree, id, 0)
    expect(tree.pacts.at(-1)).toEqual({ id, kind: 'active' })

    setPactActivationCost(tree, id, 'r0', 300)
    setPactPrepareTime(tree, id, 5)
    setPactDuration(tree, id, 15)
    setPactCooldown(tree, id, 45)
    expect(setPactKind(tree, id, 'passive')).toEqual({ ok: true })
    expect(tree.pacts.at(-1)).toEqual({ id, kind: 'passive' })
    expect(() => toModeDefinition(tree)).not.toThrow()
  })

  it('refuses a switch to passive while the pact carries an active-only effect', () => {
    const tree = testTree()
    const id = addPact(tree)
    setPactKind(tree, id, 'active')
    setPactActivationCost(tree, id, 'r0', 300)
    setPactDuration(tree, id, 15)
    setPactEffects(tree, id, [{ type: 'partnerAutoClick', clicksPerSec: 3 }])
    const before = structuredClone(tree.pacts.at(-1))
    expect(() => toModeDefinition(tree)).not.toThrow()

    // The validator would refuse the saved tree, so the editor refuses the switch.
    expect(setPactKind(tree, id, 'passive')).toEqual({
      ok: false,
      reason: 'partnerAutoClick only applies on an active pact — remove it first',
    })
    expect(tree.pacts.at(-1)).toEqual(before)
    expect(() => toModeDefinition(tree)).not.toThrow()

    // Without the stranded effect the switch goes through.
    setPactEffects(tree, id, [])
    expect(setPactKind(tree, id, 'passive')).toEqual({ ok: true })
    expect(tree.pacts.at(-1)).toEqual({ id, kind: 'passive' })
    expect(() => toModeDefinition(tree)).not.toThrow()
    expect(setPactKind(tree, 'nope', 'active')).toMatchObject({ ok: false })
  })

  it('a resource rename rewrites activation costs and pact bonus fields', () => {
    const tree = testTree()
    const id = addPact(tree)
    setPactKind(tree, id, 'active')
    setPactActivationCost(tree, id, 'r1', 20)
    setPactDuration(tree, id, 10)
    setPactEffects(tree, id, [
      { type: 'pactProductionModifier', stage: 'multiplicative', field: 'r1', value: 1.5 },
    ])
    expect(renameResource(tree, 'r1', 'ale')).toBe(true)
    expect(tree.pacts.at(-1)!.activationCost).toEqual({ ale: { baseCost: 20 } })
    expect(pactEffects(tree, id)[0].field).toBe('ale')
    expect(() => toModeDefinition(tree)).not.toThrow()
  })

  it('writes a whole slot cost above 1 on attacks and pacts, and clears the default', () => {
    const tree = testTree()
    expect(setAttackSlotCost(tree, 'a0', 2)).toEqual({ ok: true })
    expect(tree.attacks.find((a) => a.id === 'a0')!.slotCost).toBe(2)
    expect(listAttacks(tree).find((a) => a.id === 'a0')!.slotCost).toBe(2)
    expect(setAttackSlotCost(tree, 'a0', 1)).toEqual({ ok: true })
    expect(tree.attacks.find((a) => a.id === 'a0')).not.toHaveProperty('slotCost')
    expect(listAttacks(tree).find((a) => a.id === 'a0')!.slotCost).toBe(1)

    expect(setPactSlotCost(tree, 'p3', 2)).toEqual({ ok: true })
    expect(listPacts(tree).find((p) => p.id === 'p3')!.slotCost).toBe(2)
    expect(setPactSlotCost(tree, 'p3', 1)).toEqual({ ok: true })
    expect(tree.pacts.find((p) => p.id === 'p3')).not.toHaveProperty('slotCost')
    expect(() => toModeDefinition(tree)).not.toThrow()
  })

  it('refuses a slot cost below 1 or fractional, leaving the attack or pact as it was', () => {
    const tree = testTree()
    setAttackSlotCost(tree, 'a0', 2)
    setPactSlotCost(tree, 'p3', 2)
    const before = structuredClone({ attacks: tree.attacks, pacts: tree.pacts })

    // The schema requires a positive whole count, so writing a nearby value
    // in its place would hide the slip: the editor refuses instead.
    expect(setAttackSlotCost(tree, 'a0', -1)).toEqual({
      ok: false,
      reason: 'slot cost must be a positive whole number (got -1)',
    })
    expect(setAttackSlotCost(tree, 'a0', 0)).toEqual({
      ok: false,
      reason: 'slot cost must be a positive whole number (got 0)',
    })
    expect(setPactSlotCost(tree, 'p3', -2)).toEqual({
      ok: false,
      reason: 'slot cost must be a positive whole number (got -2)',
    })
    expect(setPactSlotCost(tree, 'p3', 0.4)).toEqual({
      ok: false,
      reason: 'slot cost must be a positive whole number (got 0.4)',
    })
    expect(setAttackSlotCost(tree, 'a0', 2.4)).toEqual({
      ok: false,
      reason: 'slot cost must be a positive whole number (got 2.4)',
    })
    expect({ attacks: tree.attacks, pacts: tree.pacts }).toEqual(before)
    expect(() => toModeDefinition(tree)).not.toThrow()
  })
})

// ─── Categories ──────────────────────────────────────────────────────

describe('categories', () => {
  /** makeTree's a→b→c and d in the first category, plus e (at 300, 0) in the second. */
  function twoCategories(): TreeFile {
    const tree = makeTree()
    tree.categories[1].upgrades = [node('e', { x: 300, y: 0 })]
    return tree
  }
  const [first, second] = twoCategories().categories.map((c) => c.id)
  const flavorNames = (tree: TreeFile) => tree.flavors.map((f) => f.categories.map((c) => c.id))

  it('records each node’s category while walking', () => {
    const byId = new Map(walkPositioned(twoCategories()).map((p) => [p.node.id, p.category]))
    expect(byId.get('c')).toBe(first)
    expect(byId.get('e')).toBe(second)
    expect(categoryOf(twoCategories(), 'e')).toBe(second)
  })

  it('lists categories in order, named from the flavor, with their sizes', () => {
    const rows = listCategories(twoCategories())
    expect(rows[0]).toMatchObject({ id: first, size: 4 })
    expect(rows[1]).toMatchObject({ id: second, size: 1 })
    expect(rows[1].name).toBe(twoCategories().flavors[0].categories[1].name)
  })

  it('adds an empty category with a free id and a flavor name in every flavor', () => {
    const tree = twoCategories()
    const id = addCategory(tree)
    expect(tree.categories.at(-1)).toEqual({ id, upgrades: [] })
    expect(flavorNames(tree).every((ids) => ids.includes(id))).toBe(true)
    expect(addCategory(tree)).not.toBe(id)
  })

  it('renames a category in every flavor', () => {
    const tree = twoCategories()
    renameCategory(tree, second, 'Defence')
    expect(
      tree.flavors.every((f) => f.categories.find((c) => c.id === second)?.name === 'Defence'),
    ).toBe(true)
  })

  it('deletes only an empty category', () => {
    const tree = twoCategories()
    expect(removeCategory(tree, second)).toMatchObject({ ok: false })
    const empty = addCategory(tree)
    expect(removeCategory(tree, empty)).toEqual({ ok: true })
    expect(tree.categories.some((c) => c.id === empty)).toBe(false)
    expect(flavorNames(tree).some((ids) => ids.includes(empty))).toBe(false)
  })

  it('moves a node with its subtree to another category, keeping its place', () => {
    const tree = twoCategories()
    expect(moveToCategory(tree, 'b', second)).toEqual({ ok: true })
    expect(categoryOf(tree, 'b')).toBe(second)
    expect(categoryOf(tree, 'c')).toBe(second)
    expect(parentOf(tree, 'b')).toBeNull()
    expect(nodePosition(tree, 'b')).toEqual({ x: 100, y: 50 })
    expect(nodePosition(tree, 'c')).toEqual({ x: 110, y: 60 })
    expect(moveToCategory(tree, 'b', second)).toMatchObject({ ok: false })
  })

  it('refuses a move that would leave a prerequisite crossing categories', () => {
    const tree = twoCategories()
    // d requires a: moving either one alone splits the pair.
    expect(moveToCategory(tree, 'd', second)).toEqual({
      ok: false,
      reason: 'Prerequisites would cross categories: d requires a',
    })
    expect(moveToCategory(tree, 'a', second)).toMatchObject({ ok: false })
    expect(categoryOf(tree, 'a')).toBe(first)
    expect(categoryOf(tree, 'd')).toBe(first)
  })

  it('refuses a parent in another category', () => {
    const tree = twoCategories()
    expect(reparentNode(tree, 'e', 'a')).toBe(false)
    expect(categoryOf(tree, 'e')).toBe(second)
  })

  it('keeps a node made a root in its own category', () => {
    const tree = twoCategories()
    tree.categories[1].upgrades = [
      node('e', { x: 300, y: 0 }, { children: [node('f', { x: 0, y: 100 })] }),
    ]
    expect(reparentNode(tree, 'f', null)).toBe(true)
    expect(categoryOf(tree, 'f')).toBe(second)
  })

  it('adds a root to the given category', () => {
    const tree = twoCategories()
    addNode(tree, null, createNode('g', { x: 0, y: 0 }), second)
    expect(categoryOf(tree, 'g')).toBe(second)
  })

  it('draws one category on the canvas, or all of them', () => {
    const tree = twoCategories()
    expect(renderCanvas(tree, null, second).nodes).toContain('data-node-id="e"')
    expect(renderCanvas(tree, null, second).nodes).not.toContain('data-node-id="a"')
    expect(renderCanvas(tree, null).nodes).toContain('data-node-id="a"')
  })
})

describe('cost scaling helpers', () => {
  it("reads an entry's scaling, flat when it has none", () => {
    expect(costScalingOf({ baseCost: 5 })).toBe('flat')
    expect(costScalingOf({ baseCost: 5, scaleType: 'table', table: [6] })).toBe('table')
  })

  it('moves an entry to another scaling, keeping its base', () => {
    const exp = { baseCost: 100, scaleType: 'exponential' as const, scaleFactor: 2 }
    expect(withCostScaling(exp, 'flat')).toEqual({ baseCost: 100 })
    expect(withCostScaling(exp, 'power')).toEqual({
      baseCost: 100,
      scaleType: 'power',
      scaleFactor: 2,
    })
    expect(withCostScaling(exp, 'logarithmic')).toEqual({
      baseCost: 100,
      scaleType: 'logarithmic',
      scaleFactor: 1,
    })
    expect(withCostScaling(exp, 'exponential')).toBe(exp)
  })

  it('seeds a table from the current curve, never falling below the price before', () => {
    const exp = { baseCost: 100, scaleType: 'exponential' as const, scaleFactor: 2 }
    expect(withCostScaling(exp, 'table')).toEqual({
      baseCost: 100,
      scaleType: 'table',
      table: [200, 400, 800, 1600],
    })
    // A fractional flat base rounds down to 10 but may not fall below 10.4.
    expect(withCostScaling({ baseCost: 10.4 }, 'table').table).toEqual([10.4, 10.4, 10.4, 10.4])
  })

  it('parses a typed price list, commas and spaces alike', () => {
    expect(parseCostTable('25, 60 150,')).toEqual({ ok: true, table: [25, 60, 150] })
    expect(parseCostTable('  ')).toEqual({
      ok: false,
      reason: 'List at least one price (levels 1, 2, …)',
    })
    expect(parseCostTable('25, x')).toEqual({ ok: false, reason: "'x' is not a number" })
    expect(formatCostTable([25, 60, 150])).toBe('25, 60, 150')
  })
})
