// The tree editor's perk model: adding, renaming and removing perks, editing
// their start grants, and keeping those grants (and perk effects) in step when
// a resource, generator or upgrade they name is renamed or removed.

import { describe, expect, it } from 'vitest'
import { parseTreeFile, toModeDefinition, type TreeFile } from '@game/shared'
import testTreeFile from '@game/shared/test-trees/test.json'
import {
  addCategory,
  addGenerator,
  addPerk,
  addGrant,
  cloneTree,
  generatorReferences,
  listPerks,
  perkEffects,
  grantKeys,
  removeCategory,
  removeNode,
  removePerk,
  renameGenerator,
  renameNode,
  renamePerk,
  renameResource,
  resourceReferences,
  setPerkEffects,
  setPerkFlavor,
  setGrant,
  setGrantKey,
} from '../src/dev/editor/model.js'

function testTree(): TreeFile {
  return cloneTree(parseTreeFile(testTreeFile))
}

/** A test tree holding one perk, `p`, that grants r0 ×100 and the `sh-unlock` upgrade. */
function withPerk(): TreeFile {
  const tree = testTree()
  tree.perks = [{ id: 'p', start: { resources: { r0: 100 }, upgrades: { 'sh-unlock': 1 } } }]
  for (const f of tree.flavors) f.perks = [{ id: 'p', name: 'P', icon: '✨', description: '' }]
  return tree
}

describe('editor perks', () => {
  it('adds a perk with a flavor entry everywhere, loadable once it grants something', () => {
    const tree = testTree()
    const id = addPerk(tree)
    for (const f of tree.flavors) expect(f.perks.some((p) => p.id === id)).toBe(true)
    expect(() => toModeDefinition(tree)).toThrow(/grants nothing/)
    expect(addGrant(tree, 'perk', id, 'resources')).toBe(tree.resources[0])
    expect(() => toModeDefinition(tree)).not.toThrow()
  })

  it('lists perks with their flavor and grants', () => {
    const tree = withPerk()
    setPerkFlavor(tree, 'p', { name: 'Head start', icon: '🎒', description: 'More to start' })
    expect(listPerks(tree)).toEqual([
      {
        id: 'p',
        name: 'Head start',
        icon: '🎒',
        description: 'More to start',
        grants: {
          resources: [{ key: 'r0', count: 100 }],
          generators: [],
          upgrades: [{ key: 'sh-unlock', count: 1 }],
        },
      },
    ])
  })

  it('renames a perk and its flavor; refuses a blank or taken id', () => {
    const tree = withPerk()
    const other = addPerk(tree)
    expect(renamePerk(tree, 'p', 'rich')).toBe(true)
    expect(tree.perks[0].id).toBe('rich')
    expect(tree.flavors[0].perks[0].id).toBe('rich')
    expect(renamePerk(tree, 'rich', '')).toBe(false)
    expect(renamePerk(tree, 'rich', other)).toBe(false)
  })

  it('removes a perk and its flavor entries', () => {
    const tree = withPerk()
    expect(removePerk(tree, 'p')).toEqual({ ok: true })
    expect(tree.perks).toEqual([])
    for (const f of tree.flavors) expect(f.perks).toEqual([])
    expect(removePerk(tree, 'p')).toMatchObject({ ok: false })
  })

  it('drops a zeroed grant, and the emptied record and start with it', () => {
    const tree = withPerk()
    setGrant(tree, 'perk', 'p', 'resources', 'r0', 0)
    expect(tree.perks[0].start).toEqual({ upgrades: { 'sh-unlock': 1 } })
    setGrant(tree, 'perk', 'p', 'upgrades', 'sh-unlock', 0)
    expect(tree.perks[0].start).toBeUndefined()
  })

  it('adds the first key not yet granted, until every key is', () => {
    const tree = withPerk()
    const resources = grantKeys(tree, 'resources')
    for (const key of resources.filter((k) => k !== 'r0'))
      expect(addGrant(tree, 'perk', 'p', 'resources')).toBe(key)
    expect(addGrant(tree, 'perk', 'p', 'resources')).toBeNull()
  })

  it('re-points a grant, keeping its amount and place; refuses a key already granted', () => {
    const tree = withPerk()
    setGrant(tree, 'perk', 'p', 'resources', 'r1', 5)
    expect(setGrantKey(tree, 'perk', 'p', 'resources', 'r0', 'r1')).toBe(false)
    setGrant(tree, 'perk', 'p', 'resources', 'r1', 0)
    expect(setGrantKey(tree, 'perk', 'p', 'resources', 'r0', 'r1')).toBe(true)
    expect(tree.perks[0].start?.resources).toEqual({ r1: 100 })
  })

  it('replaces perk effects, clearing the field when empty', () => {
    const tree = withPerk()
    const effect = { type: 'baseModifier', stage: 'multiplicative', field: 'clickIncome', value: 2 }
    setPerkEffects(tree, 'p', [effect])
    expect(perkEffects(tree, 'p')).toEqual([effect])
    setPerkEffects(tree, 'p', [])
    expect(tree.perks[0].effects).toBeUndefined()
  })

  describe('cascades', () => {
    it('follows a resource rename into grants and perk effects', () => {
      const tree = withPerk()
      setPerkEffects(tree, 'p', [
        { type: 'baseModifier', stage: 'multiplicative', field: 'r0', value: 2 },
      ])
      expect(renameResource(tree, 'r0', 'wood')).toBe(true)
      expect(tree.perks[0].start?.resources).toEqual({ wood: 100 })
      expect(perkEffects(tree, 'p')[0].field).toBe('wood')
      expect(() => toModeDefinition(tree)).not.toThrow()
    })

    it('blocks removing a resource or generator a perk grants', () => {
      const tree = withPerk()
      expect(resourceReferences(tree, 'r0')).toContain("perk 'p' start")
      const gen = addGenerator(tree)
      setGrant(tree, 'perk', 'p', 'generators', gen, 2)
      expect(generatorReferences(tree, gen)).toContain("perk 'p' start")
    })

    it('follows a generator rename into grants', () => {
      const tree = withPerk()
      const gen = tree.generators[0].id
      setGrant(tree, 'perk', 'p', 'generators', gen, 2)
      expect(renameGenerator(tree, gen, 'mill')).toBe(true)
      expect(tree.perks[0].start?.generators).toEqual({ mill: 2 })
      expect(() => toModeDefinition(tree)).not.toThrow()
    })

    it('follows an upgrade rename, and drops the grant when the upgrade goes', () => {
      const tree = withPerk()
      expect(renameNode(tree, 'sh-unlock', 'spotlight')).toBe(true)
      expect(tree.perks[0].start?.upgrades).toEqual({ spotlight: 1 })
      expect(() => toModeDefinition(tree)).not.toThrow()
      removeNode(tree, 'spotlight')
      expect(tree.perks[0].start).toEqual({ resources: { r0: 100 } })
    })

    it('blocks removing a category a perk discounts', () => {
      const tree = withPerk()
      const id = addCategory(tree)
      setPerkEffects(tree, 'p', [{ type: 'upgradeCost', category: id, costFactor: 0.5 }])
      expect(removeCategory(tree, id)).toMatchObject({ ok: false })
      setPerkEffects(tree, 'p', [])
      expect(removeCategory(tree, id)).toEqual({ ok: true })
    })
  })
})
