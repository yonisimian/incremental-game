import { describe, expect, it } from 'vitest'
import {
  ATTACK_STATS,
  isEffectAllowedOn,
  listEffectTypes,
  parseTreeFile,
  resolveEffect,
} from '@game/shared'
import testTreeFile from '@game/shared/test-trees/test.json'
import { cloneTree, walkPositioned } from '../src/dev/editor/model.js'
import {
  describeParamIssue,
  effectFieldHint,
  effectFieldOptions,
} from '../src/dev/editor/effects-editor.js'
import { defaultParamsForEffect, describeEffectSchema } from '../src/dev/editor/effect-schema.js'

const testTree = (): ReturnType<typeof parseTreeFile> => cloneTree(parseTreeFile(testTreeFile))

describe('effectFieldOptions', () => {
  it('offers the tree’s resources for a stealResource resource', () => {
    const tree = testTree()
    expect(effectFieldOptions(tree, 'stealResource', 'resource')).toEqual(tree.resources)
  })

  it('tracks resources added to the tree', () => {
    const tree = testTree()
    tree.resources.push('r7')
    expect(effectFieldOptions(tree, 'stealResource', 'resource')).toContain('r7')
  })

  it('offers only the upgrades with a level limit for an upgradeLimit upgrade', () => {
    const tree = testTree()
    const nodes = walkPositioned(tree).map((p) => p.node)
    const limited = nodes.filter((n) => n.purchaseLimit !== null).map((n) => n.id)
    const unlimited = nodes.filter((n) => n.purchaseLimit === null).map((n) => n.id)
    // The test tree has both kinds, so the filter is actually exercised.
    expect(limited.length).toBeGreaterThan(0)
    expect(unlimited.length).toBeGreaterThan(0)
    const options = effectFieldOptions(tree, 'upgradeLimit', 'upgrade')
    expect(options).toEqual(limited)
    // Giving a node a limit puts it in the list.
    nodes.find((n) => n.id === unlimited[0])!.purchaseLimit = 3
    expect(effectFieldOptions(tree, 'upgradeLimit', 'upgrade')).toContain(unlimited[0])
  })

  it('notes under an upgradeLimit upgrade that only limited upgrades are listed', () => {
    expect(effectFieldHint('upgradeLimit', 'upgrade')).toMatch(/Only upgrades with a level limit/u)
    expect(effectFieldHint('upgradeLimit', 'value')).toBeUndefined()
  })

  it('offers the tree’s attacks for an attackStat attack', () => {
    const tree = testTree()
    expect(effectFieldOptions(tree, 'attackStat', 'attack')).toEqual(tree.attacks.map((a) => a.id))
  })

  // A passive attack is never activated, so `prepareCost`/`prepareTime` mean
  // nothing on it — and `validateModeDefinition` refuses to boot on the pairing.
  // Narrowing the picker is what keeps the author from authoring it at all.
  it('narrows the attackStat stat picker to what the named attack can use', () => {
    const tree = testTree()
    const active = tree.attacks.find((a) => a.kind === 'active')!
    const passive = tree.attacks.find((a) => a.kind === 'passive')!

    expect(effectFieldOptions(tree, 'attackStat', 'stat', { attack: active.id })).toEqual([
      ...ATTACK_STATS,
    ])
    expect(effectFieldOptions(tree, 'attackStat', 'stat', { attack: passive.id })).toEqual([
      'power',
    ])
  })

  it('offers every stat until the attackStat names an attack', () => {
    const tree = testTree()
    expect(effectFieldOptions(tree, 'attackStat', 'stat')).toEqual([...ATTACK_STATS])
    expect(effectFieldOptions(tree, 'attackStat', 'stat', {})).toEqual([...ATTACK_STATS])
  })

  // The pact effects borrow their vocabularies: a mirrored discount
  // names what the enemy bought from the purchase-target catalog, a mirrored
  // bonus reads an enemy stat and lands on a debuff target.
  it('offers the purchase-target catalog for a mirrorCostModifier target', () => {
    const options = effectFieldOptions(testTree(), 'mirrorCostModifier', 'target')!
    const values = options.map((o) => (typeof o === 'string' ? o : o.value))
    expect(values).toContain('upgrades')
    expect(values).toContain('generator:g0')
    expect(values).toContain('upgrade:be-af-mr')
  })

  it('offers owned copies and upgrade levels for a relativeModifier source', () => {
    const tree = testTree()
    const sources = effectFieldOptions(tree, 'relativeModifier', 'source')!.map((o) =>
      typeof o === 'string' ? o : o.value,
    )
    expect(sources).toEqual(
      expect.arrayContaining(['generators', 'generator:g0', 'upgrade:be-af-mr', 'sales:sold']),
    )
    expect(sources).not.toContain('upgrades')
  })

  it('offers the enemy-stat catalog for a mirrorStatModifier source and the debuff targets for its field', () => {
    const tree = testTree()
    const sources = effectFieldOptions(tree, 'mirrorStatModifier', 'source')!.map((o) =>
      typeof o === 'string' ? o : o.value,
    )
    expect(sources).toEqual(
      expect.arrayContaining(['r0', 'r0:rate', 'peakCps', 'score', 'generator:g0', 'upgrades']),
    )
    const fields = effectFieldOptions(tree, 'mirrorStatModifier', 'field')!.map((o) =>
      typeof o === 'string' ? o : o.value,
    )
    expect(fields).toEqual(['clickIncome', 'highlightFactor', ...tree.resources])
  })

  it('offers one purchase-target list for both enemyCostModifier and enemyPurchaseLock', () => {
    const tree = testTree()
    const pairs = (type: string) =>
      (effectFieldOptions(tree, type, 'target') ?? []).map((o) =>
        typeof o === 'string' ? { value: o, label: o } : o,
      )
    const lock = pairs('enemyPurchaseLock')
    expect(lock.slice(0, 3)).toEqual([
      { value: 'upgrades', label: 'All upgrades' },
      { value: 'generators', label: 'All generators' },
      { value: 'purchases', label: 'All upgrades and generators' },
    ])
    // One authored key means the same thing on both attack effects.
    expect(pairs('enemyCostModifier')).toEqual(lock)
    expect(lock.some((o) => o.value === `generator:${tree.generators[0].id}`)).toBe(true)
    // A pact's mirrored discount picks from the same list.
    expect(pairs('mirrorCostModifier')).toEqual(lock)
  })

  it('offers only the limited generators for a generatorLimit generator', () => {
    const tree = testTree()
    expect(effectFieldOptions(tree, 'generatorLimit', 'generator')).toEqual([])
    tree.generators[1].limit = 4
    expect(effectFieldOptions(tree, 'generatorLimit', 'generator')).toEqual([tree.generators[1].id])
  })

  it('notes under a generatorLimit generator that unlimited generators are not listed', () => {
    expect(effectFieldHint('generatorLimit', 'generator')).toMatch(
      /without a limit are not listed/u,
    )
    expect(effectFieldHint('generatorCost', 'generator')).toBeUndefined()
  })

  it('leaves an unmapped effect/field pair as free text', () => {
    expect(effectFieldOptions(testTree(), 'stealResource', 'fraction')).toBeUndefined()
    expect(effectFieldOptions(testTree(), 'highlightMultiplier', 'multiplier')).toBeUndefined()
  })

  // Every string param of a registered effect names something the boot-time
  // validator checks (a resource, generator, panel, attack, …), so all of them
  // must render as pickers — a free-text box invites a typo the editor happily
  // saves and the game then refuses to boot on. Enum fields carry their own
  // members via the schema, so they need no mapping here.
  it('gives every string param of every registered effect a picker', () => {
    const tree = testTree()
    const freeText: string[] = []
    for (const type of listEffectTypes()) {
      const def = resolveEffect(type)
      if (!def) continue
      let variants
      try {
        variants = describeEffectSchema(def.schema).variants
      } catch {
        continue // schema shape the form can't render at all — nothing to check
      }
      for (const variant of variants) {
        for (const field of variant.fields) {
          if (field.kind !== 'string' || field.options) continue
          if (effectFieldOptions(tree, type, field.key) === undefined)
            freeText.push(`${type}.${field.key}`)
        }
      }
    }
    expect(freeText).toEqual([])
  })
})

// The "+ effect" button writes the seeded defaults into the tree unchecked, so
// params the effect's own schema rejects become a node that refuses to boot —
// with nothing said until some field is touched. The candidate ladder in
// `defaultParamsForEffect` is what keeps a guarded number from landing there.
describe('default params for a newly added effect', () => {
  it('seeds every registered effect with params its own schema accepts', () => {
    const rejected: string[] = []
    for (const type of listEffectTypes()) {
      const def = resolveEffect(type)
      if (!def) continue
      let spec
      try {
        spec = describeEffectSchema(def.schema)
      } catch {
        continue // schema shape the form can't render at all — nothing to seed
      }
      const params = defaultParamsForEffect(spec, (p) => def.schema.safeParse(p).success)
      if (!def.schema.safeParse(params).success) rejected.push(type)
    }
    expect(rejected).toEqual([])
  })

  it('never seeds a drawback — a new effect starts as a bonus', () => {
    const flagged: string[] = []
    for (const type of listEffectTypes()) {
      const def = resolveEffect(type)
      if (!def) continue
      let spec
      try {
        spec = describeEffectSchema(def.schema)
      } catch {
        continue
      }
      const params = defaultParamsForEffect(spec, (p) => def.schema.safeParse(p).success)
      if (params.drawback === true) flagged.push(type)
    }
    expect(flagged).toEqual([])
  })

  it('leaves 0 in place where the schema is happy with it', () => {
    // The ladder tries `0` first, so an unguarded number still opens on the
    // value the form has always shown.
    const def = resolveEffect('baseModifier')!
    const spec = describeEffectSchema(def.schema)
    const params = defaultParamsForEffect(spec, (p) => def.schema.safeParse(p).success)
    // `baseModifier` guards its value as a bonus, so this one does move — but
    // only to the first candidate that parses.
    expect(params.value).toBe(2)
    expect(def.schema.safeParse({ ...params, value: 0 }).success).toBe(false)
  })
})

describe('effect hosts', () => {
  const typesFor = (host: Parameters<typeof isEffectAllowedOn>[1]): string[] =>
    listEffectTypes().filter((type) => isEffectAllowedOn(type, host))

  // What the editor's "+ effect" picker offers per section (see EffectsHost).
  it('offers only offensive effects on attacks, one-shot strikes on active ones only', () => {
    // The refund cut is passive-only: it has no debuff window to ride.
    expect(typesFor('passiveAttack')).toEqual([
      'enemyCostModifier',
      'enemyProductionModifier',
      'enemyRefundModifier',
    ])
    // The debuff pair rides both kinds: always-on on a passive attack, a timed
    // window (`durationSec`) on an active one. The purchase lock
    // is active-only — a permanent embargo is a loss condition, not a
    // debuff — so it appears here and nowhere else.
    expect(typesFor('activeAttack')).toEqual([
      'enemyCostModifier',
      'enemyProductionModifier',
      'enemyPurchaseLock',
      'revertResources',
      'shiftEnemyHighlight',
      'stealGenerator',
      'stealResource',
    ])
  })

  // The pact effects are passive-only until active pacts have a lifecycle.
  it('offers only the pact effects on pacts, passive and active alike', () => {
    const pactEffects = ['mirrorCostModifier', 'mirrorStatModifier', 'pactProductionModifier']
    expect(typesFor('passivePact')).toEqual(pactEffects)
    // A gift to the partner only makes sense for a while.
    expect(typesFor('activePact')).toEqual([...pactEffects, 'partnerAutoClick'])
    expect(typesFor('upgrade')).not.toContain('mirrorCostModifier')
    expect(typesFor('upgrade')).not.toContain('mirrorStatModifier')
    expect(typesFor('passiveAttack')).not.toContain('mirrorCostModifier')
  })

  it('offers every production effect on upgrades and the mode, and no offensive one', () => {
    const upgrade = typesFor('upgrade')
    // The upgrade-only effects: raising a limit on the mode would just be a
    // different authored `purchaseLimit` or `limit`, and raising the refund a
    // different `sellRefund.rate`. A surge's clock is the upgrade carrying it,
    // which a mode-level ref doesn't have. A sell surge is a reward for an
    // upgrade or perk choice, not a rule every player starts with.
    const upgradeOnly = [
      'upgradeLimit',
      'generatorLimit',
      'generatorRefund',
      'highlightSurge',
      'sellSurge',
    ]
    expect(upgrade.filter((t) => !upgradeOnly.includes(t))).toEqual(typesFor('mode'))
    for (const t of upgradeOnly) expect(upgrade).toContain(t)
    expect(upgrade).toContain('baseModifier')
    expect(upgrade).toContain('panelUnlock')
    // An attack *stat* is granted by an upgrade, not carried by the attack.
    expect(upgrade).toContain('attackStat')
    expect(typesFor('activeAttack')).not.toContain('attackStat')
    expect(upgrade).not.toContain('stealResource')
    expect(upgrade).not.toContain('enemyProductionModifier')
  })

  // Every registered effect must be authorable somewhere, or the picker hides it
  // in every section and it can only be authored by hand.
  it('leaves no effect unreachable from every host', () => {
    const reachable = new Set([
      ...typesFor('mode'),
      ...typesFor('upgrade'),
      ...typesFor('passiveAttack'),
      ...typesFor('activeAttack'),
      ...typesFor('passivePact'),
      ...typesFor('activePact'),
    ])
    expect([...listEffectTypes()].filter((t) => !reachable.has(t))).toEqual([])
  })
})

describe('describeParamIssue', () => {
  const issueFor = (schema: unknown, params: Record<string, unknown>) => {
    const result = (
      schema as {
        safeParse(v: unknown): { error?: { issues: Parameters<typeof describeParamIssue>[0][] } }
      }
    ).safeParse(params)
    return result.error!.issues[0]
  }

  it('names the param and its value for a range violation', () => {
    const schema = resolveEffect('attackSlots')!.schema
    const at = (value?: number) => issueFor(schema, { attackKind: 'active', value })
    expect(describeParamIssue(at(-2), 'value', -2)).toBe('value must be > 0; got -2')
    expect(describeParamIssue(at(1.5), 'value', 1.5)).toBe('value must be a whole number; got 1.5')
    expect(describeParamIssue(at(), 'value', undefined)).toBe('value is required')
  })

  it('uses the form’s display name for a renamed param', () => {
    const issue = { code: 'invalid_value', message: 'x', path: ['op'], values: ['add', 'mult'] }
    expect(describeParamIssue(issue, 'op', 'pow')).toBe(
      "operator must be one of 'add', 'mult'; got 'pow'",
    )
  })

  it('keeps an effect guard’s own message, which already names the param', () => {
    const issue = { code: 'custom', message: 'bespoke', path: ['value'] }
    expect(describeParamIssue(issue, 'value', 3)).toBe('bespoke')
  })
})
