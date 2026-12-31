/**
 * The editor's resolved preview line. Node tier: `describeEffectRef` is pure
 * string-building over the shared resolvers.
 *
 * These assertions are the guard on the thing that prompted the preview — that
 * `add`/`mult` shape a *multiplier* while `offset` moves the stat's own unit, so
 * the form has to state which one an author just wrote.
 */

import { describe, expect, it } from 'vitest'
import { parseTreeFile } from '@game/shared'
import testTreeFile from '@game/shared/test-trees/test.json'
import { cloneTree } from '../src/dev/editor/model.js'
import { describeEffectRef } from '../src/dev/editor/effect-preview.js'

type Tree = ReturnType<typeof parseTreeFile>

const testTree = (): Tree => cloneTree(parseTreeFile(testTreeFile))

/** The first active attack that authors both a delay and a cost. */
function activeAttack(tree: Tree) {
  const def = tree.attacks.find(
    (a) => a.kind === 'active' && a.prepareTimeSec !== undefined && a.prepareCost !== undefined,
  )
  expect(def).toBeDefined()
  return def!
}

describe('describeEffectRef — attackStat', () => {
  it('resolves an offset to the seconds it actually removes', () => {
    const tree = testTree()
    const def = activeAttack(tree)
    const authored = def.prepareTimeSec!
    const line = describeEffectRef(tree, {
      type: 'attackStat',
      attack: def.id,
      stat: 'prepareTime',
      op: 'offset',
      value: -1,
    })
    expect(line).toBe(
      `${def.id} prepare time: ${authored}s → ${authored - 1}s (L1) · ${authored - 2}s (L2)`,
    )
  })

  it('resolves a duration stat against the attack’s window, factor and offset alike', () => {
    const tree = testTree()
    const def = activeAttack(tree)
    def.durationSec = 10
    expect(
      describeEffectRef(tree, {
        type: 'attackStat',
        attack: def.id,
        stat: 'duration',
        op: 'mult',
        value: 1.5,
      }),
    ).toBe(`${def.id} debuff duration: 10s → 15s (L1) · 22.5s (L2)`)
    expect(
      describeEffectRef(tree, {
        type: 'attackStat',
        attack: def.id,
        stat: 'duration',
        op: 'offset',
        value: 2,
      }),
    ).toBe(`${def.id} debuff duration: 10s → 12s (L1) · 14s (L2)`)
  })

  it('resolves a stealth stat against the attack’s stealth, factor and offset alike', () => {
    const tree = testTree()
    const def = activeAttack(tree)
    def.stealthPoints = 3
    const ref = { type: 'attackStat', attack: def.id, stat: 'stealth' } as const
    expect(describeEffectRef(tree, { ...ref, op: 'mult', value: 2 })).toBe(
      `${def.id} stealth: 3 stealth → 6 stealth (L1) · 12 stealth (L2)`,
    )
    expect(describeEffectRef(tree, { ...ref, op: 'offset', value: 1 })).toBe(
      `${def.id} stealth: 3 stealth → 4 stealth (L1) · 5 stealth (L2)`,
    )
  })

  it('resolves a cooldown stat against the attack’s rest, factor and offset alike', () => {
    const tree = testTree()
    const def = activeAttack(tree)
    def.cooldownSec = 20
    const ref = { type: 'attackStat', attack: def.id, stat: 'cooldown' } as const
    expect(describeEffectRef(tree, { ...ref, op: 'mult', value: 0.5 })).toBe(
      `${def.id} cooldown: 20s → 10s (L1) · 5s (L2)`,
    )
    expect(describeEffectRef(tree, { ...ref, op: 'offset', value: -3 })).toBe(
      `${def.id} cooldown: 20s → 17s (L1) · 14s (L2)`,
    )
  })

  it('reports a cooldown stat’s shape when the attack authors no cooldown', () => {
    const tree = testTree()
    const def = activeAttack(tree)
    delete def.cooldownSec
    expect(
      describeEffectRef(tree, {
        type: 'attackStat',
        attack: def.id,
        stat: 'cooldown',
        op: 'offset',
        value: -3,
      }),
    ).toBe(`${def.id} cooldown: -3s (L1) · -6s (L2)`)
  })

  it('shows an add for the multiplier it is, not the seconds it looks like', () => {
    const tree = testTree()
    const def = activeAttack(tree)
    const authored = def.prepareTimeSec!
    const line = describeEffectRef(tree, {
      type: 'attackStat',
      attack: def.id,
      stat: 'prepareTime',
      op: 'add',
      value: -0.25,
    })
    // `add: -0.25` is ×0.75, a quarter off the wait — not a quarter of a second,
    // which is how the number reads until this line resolves it.
    expect(line).toBe(
      `${def.id} prepare time: ${authored}s → ${authored * 0.75}s (L1) · ${authored * 0.5}s (L2)`,
    )
  })

  it('floors a delay an oversized offset would push below zero', () => {
    const tree = testTree()
    const def = activeAttack(tree)
    const line = describeEffectRef(tree, {
      type: 'attackStat',
      attack: def.id,
      stat: 'prepareTime',
      op: 'offset',
      value: -1000,
    })
    expect(line).toContain('0s (L1)')
  })

  it('quotes a prepare cost in its own currencies', () => {
    const tree = testTree()
    const def = activeAttack(tree)
    const [currency, entry] = Object.entries(def.prepareCost!)[0]
    const line = describeEffectRef(tree, {
      type: 'attackStat',
      attack: def.id,
      stat: 'prepareCost',
      op: 'mult',
      value: 0.5,
    })
    expect(line).toBe(
      `${def.id} prepare cost: ${entry.baseCost} ${currency} → ${entry.baseCost / 2} ${currency} (L1) · ${entry.baseCost / 4} ${currency} (L2)`,
    )
  })

  it('reports magnitude as a factor — it has no unit of its own', () => {
    const tree = testTree()
    const def = activeAttack(tree)
    expect(
      describeEffectRef(tree, {
        type: 'attackStat',
        attack: def.id,
        stat: 'power',
        op: 'mult',
        value: 2,
      }),
    ).toBe(`${def.id} magnitude: ×2 (L1) · ×4 (L2)`)
  })

  it('says nothing for another effect, a missing or unknown attack, or invalid params', () => {
    const tree = testTree()
    const attack = activeAttack(tree).id
    expect(describeEffectRef(tree, { type: 'baseModifier', field: 'r0', value: 1 })).toBeNull()
    expect(
      describeEffectRef(tree, { type: 'attackStat', stat: 'power', op: 'mult', value: 2 }),
    ).toBeNull()
    expect(
      describeEffectRef(tree, {
        type: 'attackStat',
        attack: 'a-missing',
        stat: 'power',
        op: 'mult',
        value: 2,
      }),
    ).toBeNull()
    // An offset on a stat with no unit: rejected by the schema, so the form's
    // error line owns it and the preview stays quiet.
    expect(
      describeEffectRef(tree, {
        type: 'attackStat',
        attack,
        stat: 'power',
        op: 'offset',
        value: 1,
      }),
    ).toBeNull()
    expect(
      describeEffectRef(tree, { type: 'attackStat', attack, stat: 'nope', op: 'mult', value: 2 }),
    ).toBeNull()
  })
})
