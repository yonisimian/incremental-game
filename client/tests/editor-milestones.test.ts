// The tree editor's milestone model: adding, renaming and removing milestones,
// editing their type, condition and reward (effects and grants), and keeping
// each condition and grant in step when the resource, generator or upgrade it
// names is renamed or removed.

import { describe, expect, it } from 'vitest'
import { parseTreeFile, toModeDefinition, type TreeFile } from '@game/shared'
import testTreeFile from '@game/shared/test-trees/test.json'
import {
  addMilestone,
  cloneTree,
  defaultMilestoneCondition,
  generatorReferences,
  listMilestones,
  milestoneEffects,
  removeMilestone,
  removeNode,
  renameGenerator,
  renameMilestone,
  renameNode,
  renameResource,
  resourceReferences,
  setGrant,
  setMilestoneCondition,
  setMilestoneDeadline,
  setMilestoneEffects,
  setMilestoneFlavor,
  setMilestoneType,
} from '../src/dev/editor/model.js'

function testTree(): TreeFile {
  return cloneTree(parseTreeFile(testTreeFile))
}

const CLICKS_X2 = { type: 'baseModifier', stage: 'multiplicative', field: 'clickIncome', value: 2 }

/** The condition of milestone `id`. */
const conditionOf = (tree: TreeFile, id: string) =>
  tree.milestones.find((m) => m.id === id)!.condition

describe('editor milestones', () => {
  it('adds a milestone with a flavor entry everywhere, loadable once it rewards something', () => {
    const tree = testTree()
    const id = addMilestone(tree)
    for (const f of tree.flavors) expect(f.milestones.some((m) => m.id === id)).toBe(true)
    expect(() => toModeDefinition(tree)).toThrow(/rewards nothing/)
    setMilestoneEffects(tree, id, [CLICKS_X2])
    expect(milestoneEffects(tree, id)).toEqual([CLICKS_X2])
    expect(() => toModeDefinition(tree)).not.toThrow()
  })

  it('lists milestones with their flavor and condition', () => {
    const tree = testTree()
    setMilestoneFlavor(tree, 'earn-r0', { name: 'Rich', icon: '💰', description: 'Clicks ×2' })
    expect(listMilestones(tree)[0]).toEqual({
      id: 'earn-r0',
      name: 'Rich',
      icon: '💰',
      description: 'Clicks ×2',
      type: 'regular',
      condition: { type: 'earned', resource: 'r0', amount: 100 },
      grants: { resources: [], generators: [], upgrades: [] },
    })
  })

  it('renames a milestone and its flavor entries, refusing a taken id', () => {
    const tree = testTree()
    expect(renameMilestone(tree, 'earn-r0', 'own-g0')).toBe(false)
    expect(renameMilestone(tree, 'earn-r0', 'rich')).toBe(true)
    expect(tree.milestones[0].id).toBe('rich')
    for (const f of tree.flavors) expect(f.milestones[0].id).toBe('rich')
  })

  it('removes a milestone and its flavor entries', () => {
    const tree = testTree()
    expect(removeMilestone(tree, 'earn-r0')).toEqual({ ok: true })
    expect(tree.milestones.some((m) => m.id === 'earn-r0')).toBe(false)
    for (const f of tree.flavors) expect(f.milestones.some((m) => m.id === 'earn-r0')).toBe(false)
    expect(removeMilestone(tree, 'earn-r0').ok).toBe(false)
  })

  it('switches a condition to a fresh one of another kind', () => {
    const tree = testTree()
    setMilestoneCondition(tree, 'earn-r0', defaultMilestoneCondition(tree, 'generators'))
    expect(conditionOf(tree, 'earn-r0')).toEqual({ type: 'generators', count: 1 })
    expect(() => toModeDefinition(tree)).not.toThrow()
  })

  it('follows a resource or generator rename into conditions, and counts them as references', () => {
    const tree = testTree()
    expect(resourceReferences(tree, 'r0')).toContain("milestone 'earn-r0' condition")
    expect(generatorReferences(tree, 'g0')).toContain("milestone 'own-g0' condition")
    expect(renameResource(tree, 'r0', 'wood')).toBe(true)
    expect(renameGenerator(tree, 'g0', 'cutter')).toBe(true)
    expect(conditionOf(tree, 'earn-r0')).toMatchObject({ resource: 'wood' })
    expect(conditionOf(tree, 'own-g0')).toMatchObject({ generator: 'cutter' })
    expect(() => toModeDefinition(tree)).not.toThrow()
  })

  it('follows an upgrade rename, and falls back to every upgrade when it is removed', () => {
    const tree = testTree()
    setMilestoneCondition(tree, 'own-upgrades', {
      type: 'upgrades',
      upgrade: 'sh-unlock',
      count: 1,
    })
    expect(renameNode(tree, 'sh-unlock', 'spot')).toBe(true)
    expect(conditionOf(tree, 'own-upgrades')).toMatchObject({ upgrade: 'spot' })
    removeNode(tree, 'spot')
    expect(conditionOf(tree, 'own-upgrades')).toEqual({ type: 'upgrades', count: 1 })
  })

  it('sets the type, keeping a deadline only on a timed milestone', () => {
    const tree = testTree()
    const milestone = () => tree.milestones.find((m) => m.id === 'earn-r0')!
    setMilestoneType(tree, 'earn-r0', 'timed')
    expect(milestone()).toMatchObject({ type: 'timed', untilSec: 60 })
    setMilestoneDeadline(tree, 'earn-r0', 45)
    expect(milestone().untilSec).toBe(45)
    expect(() => toModeDefinition(tree)).not.toThrow()
    setMilestoneType(tree, 'earn-r0', 'race')
    expect(milestone()).not.toHaveProperty('untilSec')
    setMilestoneDeadline(tree, 'earn-r0', 45)
    expect(milestone()).not.toHaveProperty('untilSec')
    setMilestoneType(tree, 'earn-r0', 'regular')
    expect(milestone()).not.toHaveProperty('type')
    expect(() => toModeDefinition(tree)).not.toThrow()
  })

  it('edits a grant, which is enough of a reward on its own', () => {
    const tree = testTree()
    setMilestoneEffects(tree, 'earn-r0', [])
    expect(() => toModeDefinition(tree)).toThrow(/rewards nothing/)
    setGrant(tree, 'milestone', 'earn-r0', 'generators', 'g0', 2)
    expect(listMilestones(tree)[0].grants.generators).toEqual([{ key: 'g0', count: 2 }])
    expect(() => toModeDefinition(tree)).not.toThrow()
    setGrant(tree, 'milestone', 'earn-r0', 'generators', 'g0', 0)
    expect(tree.milestones[0].reward).not.toHaveProperty('grant')
  })

  it('follows renames into grants and bought counts, and counts them as references', () => {
    const tree = testTree()
    setGrant(tree, 'milestone', 'earn-r0', 'resources', 'r1', 5)
    expect(resourceReferences(tree, 'r1')).toContain("milestone 'earn-r0' grant")
    expect(generatorReferences(tree, 'g0')).toContain("milestone 'buy-g0' condition")
    expect(renameResource(tree, 'r1', 'water')).toBe(true)
    expect(renameGenerator(tree, 'g0', 'cutter')).toBe(true)
    expect(tree.milestones[0].reward.grant).toEqual({ resources: { water: 5 } })
    expect(conditionOf(tree, 'buy-g0')).toMatchObject({ generator: 'cutter' })
    expect(() => toModeDefinition(tree)).not.toThrow()
  })

  it('drops a grant of a removed upgrade', () => {
    const tree = testTree()
    setGrant(tree, 'milestone', 'earn-r0', 'upgrades', 'sh-unlock', 1)
    removeNode(tree, 'sh-unlock')
    expect(tree.milestones[0].reward).not.toHaveProperty('grant')
  })
})
