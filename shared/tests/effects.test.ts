import { describe, expect, it } from 'vitest'
import {
  addressableSources,
  addressableSourcesFor,
  addressableTargets,
  addressableTargetsFor,
  applyEffect,
  applyGeneratorSell,
  ATTACK_STAT_DIRECTION,
  ATTACK_STATS,
  BATTERY_STAT_DIRECTION,
  BATTERY_STATS,
  collectModifiers,
  createInitialState,
  DEFAULT_MODE,
  enemyDebuffTargets,
  enemyDebuffTargetsFor,
  getGeneratorRefundRate,
  getModeDefinition,
  hasEnemyDataAccess,
  HIGHLIGHT_FACTOR_TARGET,
  isAttackUnlocked,
  isClickUnlocked,
  isDynamicEffect,
  isEffectAllowedOn,
  isGeneratorUnlocked,
  isHighlightBatteryActive,
  isPactUnlocked,
  isPanelUnlocked,
  isPartnerDirectedEffect,
  listEffectTypes,
  MAX_CPS,
  registerEffect,
  resolveEffect,
  unlockedAttacks,
  unlockedPacts,
  validateModeDefinition,
  producedResource,
  resourceGenerators,
} from '../src/index.js'
import type {
  EffectRef,
  Modifier,
  ModeDefinition,
  PlayerState,
  UpgradeDefinition,
} from '../src/index.js'

// ─── Registry ────────────────────────────────────────────────────────

describe('effect registry', () => {
  it('resolves a registered seed effect', () => {
    expect(resolveEffect('highlightMultiplier')).toBeDefined()
  })

  it('returns undefined for an unknown type', () => {
    expect(resolveEffect('doesNotExist')).toBeUndefined()
  })

  it('throws when applying an unknown effect type', () => {
    const mode = getModeDefinition('test')
    const state = createInitialState(mode)
    expect(() => applyEffect({ type: 'doesNotExist' }, state, mode)).toThrow(
      /unknown effect type/iu,
    )
  })

  it('throws when registering a duplicate type', () => {
    const existing = resolveEffect('highlightMultiplier')!
    expect(() => {
      registerEffect('highlightMultiplier', existing)
    }).toThrow(/already registered/iu)
  })

  it('lists registered effect types sorted', () => {
    expect(listEffectTypes()).toEqual([
      'accessEnemyData',
      'attackAlert',
      'attackSlots',
      'attackStat',
      'balancedGenerators',
      'baseModifier',
      'batteryBand',
      'batteryStat',
      'dominantGenerator',
      'enemyCostModifier',
      'enemyProductionModifier',
      'enemyPurchaseLock',
      'enemyRefundModifier',
      'generatorCost',
      'generatorLimit',
      'generatorRefund',
      'generatorUnlock',
      'highlightMultiplier',
      'highlightSurge',
      'lowerTierBoost',
      'mirrorCostModifier',
      'mirrorStatModifier',
      'pactProductionModifier',
      'pactSlots',
      'panelUnlock',
      'partnerAutoClick',
      'relativeModifier',
      'revertResources',
      'sellSurge',
      'shiftEnemyHighlight',
      'stealGenerator',
      'stealResource',
      'systemUnlock',
      'timeFactorBoost',
      'timeRetroactive',
      'timeScaledModifier',
      'unlockAttack',
      'unlockPact',
      'upgradeCost',
      'upgradeLimit',
    ])
  })

  // Pins the dynamic set so adding/removing the flag is a deliberate, reviewed
  // change: a new state-scaling effect that forgets `dynamic: true` never shows
  // in the data panel's live-bonuses section, with no other signal. Note the
  // criterion is the *value* moving, not merely reading state — e.g.
  // `highlightMultiplier` reads state to pick a field but its ×N is fixed, so
  // it is intentionally absent here.
  it('pins which effects are dynamic', () => {
    expect(listEffectTypes().filter(isDynamicEffect)).toEqual([
      'balancedGenerators',
      'dominantGenerator',
      'highlightSurge',
      'lowerTierBoost',
      'relativeModifier',
      'sellSurge',
      'timeScaledModifier',
    ])
  })

  // Pins the partner-directed set the same way: a new gift effect that forgets
  // the flag boots on a mutual pact and stays hidden from the partner it
  // reaches, with no other signal.
  it('pins which effects are partner-directed', () => {
    expect(listEffectTypes().filter(isPartnerDirectedEffect)).toEqual(['partnerAutoClick'])
    expect(isPartnerDirectedEffect('nope')).toBe(false)
  })
})

// ─── highlightMultiplier param validation ────────────────────────────

describe('highlightMultiplier params', () => {
  function applyHighlight(ref: EffectRef): unknown {
    const mode = getModeDefinition('test')
    const state = createInitialState(mode)
    return applyEffect(ref, state, mode)
  }

  it('rejects a multiplier less than or equal to 1', () => {
    expect(() => applyHighlight({ type: 'highlightMultiplier', multiplier: 1 })).toThrow(
      /multiplier/u,
    )
  })

  it('rejects a non-finite multiplier', () => {
    expect(() => applyHighlight({ type: 'highlightMultiplier', multiplier: Infinity })).toThrow(
      /multiplier/u,
    )
  })

  it('rejects a non-number multiplier', () => {
    expect(() => applyHighlight({ type: 'highlightMultiplier', multiplier: 'x' })).toThrow(
      /multiplier/u,
    )
  })

  it('rejects unknown params (strict schema)', () => {
    expect(() =>
      applyHighlight({ type: 'highlightMultiplier', multiplier: 2, boostUpgradeId: 'uh2' }),
    ).toThrow()
  })
})

// ─── Golden parity: highlight behavior must match the pre-effect closure ──

describe('highlightMultiplier behavior (golden)', () => {
  function testModeState(): PlayerState {
    return createInitialState(getModeDefinition('test'))
  }

  it('emits no highlight multiplier before the unlock upgrade is owned', () => {
    const def = getModeDefinition('test')
    const state = testModeState()
    const mods = collectModifiers(state, def)
    expect(mods.some((m) => m.stage === 'multiplicative')).toBe(false)
  })

  it('doubles the highlighted resource (r0) once the unlock is owned', () => {
    const def = getModeDefinition('test')
    const state = testModeState()
    state.upgrades['sh-unlock'] = 1
    state.meta.highlight = 'r0'
    const mods = collectModifiers(state, def)
    expect(mods).toContainEqual({ stage: 'multiplicative', field: 'r0', value: 2 })
  })

  it('follows the highlighted resource when it changes (r1)', () => {
    const def = getModeDefinition('test')
    const state = testModeState()
    state.upgrades['sh-unlock'] = 1
    state.meta.highlight = 'r1'
    const mods = collectModifiers(state, def)
    expect(mods).toContainEqual({ stage: 'multiplicative', field: 'r1', value: 2 })
    expect(mods.some((m) => m.stage === 'multiplicative' && m.field === 'r0')).toBe(false)
  })

  it('contributes nothing when no resource is highlighted', () => {
    const def = getModeDefinition('test')
    const state = testModeState()
    state.upgrades['sh-unlock'] = 1
    for (const highlight of [null, undefined]) {
      state.meta.highlight = highlight
      const mods = collectModifiers(state, def)
      expect(mods.some((m) => m.stage === 'multiplicative')).toBe(false)
    }
  })

  it('raises the highlight to ×2.2 once the boost upgrade (sh-mf-hp) is owned', () => {
    const def = getModeDefinition('test')
    const state = testModeState()
    state.upgrades['sh-unlock'] = 1
    state.upgrades['sh-mf-hp'] = 1
    state.meta.highlight = 'r0'
    const mods = collectModifiers(state, def)
    // The boost is distributed: sh-unlock emits ×2 and sh-mf-hp emits ×1.1, stacking to ×2.2.
    expect(mods).toContainEqual({ stage: 'multiplicative', field: 'r0', value: 2 })
    expect(mods).toContainEqual({ stage: 'multiplicative', field: 'r0', value: 1.1 })
    const r0Factor = mods
      .filter((m) => m.stage === 'multiplicative' && m.field === 'r0')
      .reduce((acc, m) => acc * m.value, 1)
    expect(r0Factor).toBeCloseTo(2.2)
  })

  it('compounds the highlight boost across repeated purchases of sh-mf-hp', () => {
    const def = getModeDefinition('test')
    const state = testModeState()
    state.upgrades['sh-unlock'] = 1
    state.upgrades['sh-mf-hp'] = 2
    state.meta.highlight = 'r0'
    const mods = collectModifiers(state, def)
    const r0Factor = mods
      .filter((m) => m.stage === 'multiplicative' && m.field === 'r0')
      .reduce((acc, m) => acc * m.value, 1)
    expect(r0Factor).toBeCloseTo(2.42)
  })

  it('applies the ×2.2 boost to the highlighted resource when it changes (r1)', () => {
    const def = getModeDefinition('test')
    const state = testModeState()
    state.upgrades['sh-unlock'] = 1
    state.upgrades['sh-mf-hp'] = 1
    state.meta.highlight = 'r1'
    const mods = collectModifiers(state, def)
    const r1Factor = mods
      .filter((m) => m.stage === 'multiplicative' && m.field === 'r1')
      .reduce((acc, m) => acc * m.value, 1)
    expect(r1Factor).toBeCloseTo(2.2)
    expect(mods.some((m) => m.stage === 'multiplicative' && m.field === 'r0')).toBe(false)
  })

  it('does not boost when sh-mf-hp is owned but the unlock (sh-unlock) is not', () => {
    const def = getModeDefinition('test')
    const state = testModeState()
    state.upgrades['sh-mf-hp'] = 1
    state.meta.highlight = 'r0'
    const mods = collectModifiers(state, def)
    // sh-mf-hp's ×1.1 still applies (it gates on its own ownership), but the ×2 base
    // is absent without sh-unlock — and sh-mf-hp's prerequisite makes this unreachable in play.
    expect(mods.some((m) => m.stage === 'multiplicative' && m.value === 2)).toBe(false)
  })
})

// ─── collectModifiers effect wiring ──────────────────────────────────

describe('collectModifiers effect wiring', () => {
  it('rejects a baseModifier with a non-positive value', () => {
    const base = getModeDefinition('test')
    expect(() =>
      applyEffect(
        { type: 'baseModifier', stage: 'multiplicative', field: 'r0', value: 0 },
        createInitialState(base),
        base,
      ),
    ).toThrow(/value/u)
  })

  it('rejects a multiplicative baseModifier that is a no-op or self-penalty', () => {
    const base = getModeDefinition('test')
    for (const value of [1, 0.5]) {
      expect(() =>
        applyEffect(
          { type: 'baseModifier', stage: 'multiplicative', field: 'r0', value },
          createInitialState(base),
          base,
        ),
      ).toThrow(/value/u)
    }
  })

  it('rejects a non-positive additive baseModifier but accepts a positive one', () => {
    const base = getModeDefinition('test')
    expect(() =>
      applyEffect(
        { type: 'baseModifier', stage: 'additive', field: 'r0', value: -1 },
        createInitialState(base),
        base,
      ),
    ).toThrow(/value/u)
    expect(
      applyEffect(
        { type: 'baseModifier', stage: 'additive', field: 'r0', value: 0.5 },
        createInitialState(base),
        base,
      ),
    ).toEqual({ kind: 'baseModifier', stage: 'additive', field: 'r0', value: 0.5 })
  })

  it('rejects a non-positive increased baseModifier but accepts a positive fraction', () => {
    const base = getModeDefinition('test')
    for (const value of [0, -0.1]) {
      expect(() =>
        applyEffect(
          { type: 'baseModifier', stage: 'increased', field: 'g1', value },
          createInitialState(base),
          base,
        ),
      ).toThrow(/greater than 0/u)
    }
    expect(
      applyEffect(
        { type: 'baseModifier', stage: 'increased', field: 'g1', value: 0.1 },
        createInitialState(base),
        base,
      ),
    ).toEqual({ kind: 'baseModifier', stage: 'increased', field: 'g1', value: 0.1 })
  })

  it('rejects a relativeModifier with a non-positive factor', () => {
    const base = getModeDefinition('test')
    expect(() =>
      applyEffect(
        {
          type: 'relativeModifier',
          source: 'resource:r0',
          field: 'r0',
          stage: 'multiplicative',
          factor: 0,
        },
        createInitialState(base),
        base,
      ),
    ).toThrow(/factor/u)
  })

  it('applies per-upgrade effects only when the upgrade is owned', () => {
    const base = getModeDefinition('test')
    const customUpgrade: UpgradeDefinition = {
      id: 'uEffect',
      cost: [{ r0: { baseCost: 10 } }],
      purchaseLimit: 1, // Gated by placement: per-upgrade effects run only once `uEffect` is owned.
      effects: [{ type: 'highlightMultiplier', multiplier: 3 }],
    }
    const def: ModeDefinition = { ...base, upgrades: [...base.upgrades, customUpgrade] }

    const owned = createInitialState(def)
    owned.upgrades.uEffect = 1
    owned.meta.highlight = 'r1'
    expect(collectModifiers(owned, def)).toContainEqual({
      stage: 'multiplicative',
      field: 'r1',
      value: 3,
    })

    const unowned = createInitialState(def)
    unowned.meta.highlight = 'r1'
    expect(collectModifiers(unowned, def).some((m) => m.value === 3)).toBe(false)
  })

  it('routes generator-targeted effect modifiers into generator output', () => {
    const def = getModeDefinition('test')
    const sumAdditive = (
      mods: readonly { field: string; stage: string; value: number }[],
      f: string,
    ) =>
      mods.filter((m) => m.field === f && m.stage === 'additive').reduce((s, m) => s + m.value, 0)

    // Highlight a generator id (g1: produces r1 at rate 1) → sh-unlock's per-upgrade
    // highlight effect emits a g1-targeted ×2, which must fold into g1's output.
    const hi = createInitialState(def)
    hi.upgrades['sh-unlock'] = 1
    hi.generators.g1 = 1
    hi.meta.highlight = 'g1'
    const hiMods = collectModifiers(hi, def)

    const lo = createInitialState(def)
    lo.upgrades['sh-unlock'] = 1
    lo.generators.g1 = 1
    lo.meta.highlight = 'r0'
    const loMods = collectModifiers(lo, def)

    // The generator-targeted multiplier is consumed, never leaked as a standalone
    // modifier on the generator id.
    expect(hiMods.some((m) => m.field === 'g1')).toBe(false)
    // g1 (rate 1, owned 1) doubles: its r1 output gains exactly one extra unit.
    expect(sumAdditive(hiMods, 'r1')).toBe(sumAdditive(loMods, 'r1') + 1)
  })

  it('compounds a multiplicative baseModifier as value ** owned', () => {
    const base = getModeDefinition('test')
    const up: UpgradeDefinition = {
      id: 'uMul',
      cost: [{ r0: { baseCost: 10 } }],
      purchaseLimit: Infinity,
      effects: [{ type: 'baseModifier', stage: 'multiplicative', field: 'r0', value: 2 }],
    }
    const def: ModeDefinition = { ...base, upgrades: [...base.upgrades, up] }
    const state = createInitialState(def)
    state.upgrades.uMul = 3
    // 2 ** 3 = 8 — multiplicative bonuses compound with the upgrade's owned count.
    expect(collectModifiers(state, def)).toContainEqual({
      stage: 'multiplicative',
      field: 'r0',
      value: 8,
    })
  })

  it('compounds a drawback baseModifier with the owned count, like a bonus', () => {
    const base = getModeDefinition('test')
    const up: UpgradeDefinition = {
      id: 'uCut',
      cost: [{ r0: { baseCost: 10 } }],
      purchaseLimit: Infinity,
      effects: [
        { type: 'baseModifier', stage: 'multiplicative', field: 'r0', value: 0.5, drawback: true },
        { type: 'baseModifier', stage: 'additive', field: 'r1', value: -1, drawback: true },
      ],
    }
    const def: ModeDefinition = { ...base, upgrades: [...base.upgrades, up] }
    const state = createInitialState(def)
    state.upgrades.uCut = 2
    // 0.5 ** 2 and -1 × 2: the penalty grows with each copy. The pipeline floors
    // the resulting bucket at 0, so a deep cut zeroes a line but never inverts it.
    const mods = collectModifiers(state, def)
    expect(mods).toContainEqual({ stage: 'multiplicative', field: 'r0', value: 0.25 })
    expect(mods).toContainEqual({ stage: 'additive', field: 'r1', value: -2 })
  })

  it('folds a generator-targeted baseModifier into generator output (not leaked)', () => {
    const base = getModeDefinition('test')
    const gen = base.generators[0]
    const up: UpgradeDefinition = {
      id: 'uGen',
      cost: [{ r0: { baseCost: 10 } }],
      purchaseLimit: Infinity,
      effects: [{ type: 'baseModifier', stage: 'additive', field: gen.id, value: 3 }],
    }
    const def: ModeDefinition = { ...base, upgrades: [...base.upgrades, up] }
    const sumAdditive = (mods: readonly { field: string; stage: string; value: number }[]) =>
      mods
        .filter((m) => m.field === producedResource(gen) && m.stage === 'additive')
        .reduce((s, m) => s + m.value, 0)

    const withUp = createInitialState(def)
    withUp.upgrades.uGen = 2
    withUp.generators[gen.id] = 4
    const withMods = collectModifiers(withUp, def)

    const without = createInitialState(def)
    without.generators[gen.id] = 4
    const withoutMods = collectModifiers(without, def)

    // The generator-targeted bonus is consumed, never leaked as a modifier on the
    // generator id itself.
    expect(withMods.some((m) => m.field === gen.id)).toBe(false)
    // per-unit (3) × upgrade owned (2) × generator owned (4) = 24 extra production.
    expect(sumAdditive(withMods) - sumAdditive(withoutMods)).toBe(24)
  })

  it('fans out an allResources baseModifier to every resource, with compounding', () => {
    const base = getModeDefinition('test')
    const up: UpgradeDefinition = {
      id: 'uAllRes',
      cost: [{ r0: { baseCost: 10 } }],
      purchaseLimit: Infinity,
      effects: [{ type: 'baseModifier', stage: 'multiplicative', field: 'allResources', value: 3 }],
    }
    const def: ModeDefinition = { ...base, upgrades: [...base.upgrades, up] }
    const state = createInitialState(def)
    state.upgrades.uAllRes = 2
    const mods = collectModifiers(state, def)

    // The sentinel is expanded away: 3 ** 2 = 9 lands on every declared
    // resource's global layer, and never as the sentinel field itself.
    expect(mods.some((m) => m.field === 'allResources')).toBe(false)
    for (const resource of def.resources) {
      expect(mods).toContainEqual({ stage: 'multiplicative', field: resource, value: 9 })
    }
  })

  it('fans out an allGenerators baseModifier into every owned generator output', () => {
    const base = getModeDefinition('test')
    const gen = base.generators[0]
    const up: UpgradeDefinition = {
      id: 'uAllGen',
      cost: [{ r0: { baseCost: 10 } }],
      purchaseLimit: Infinity,
      effects: [{ type: 'baseModifier', stage: 'additive', field: 'allGenerators', value: 3 }],
    }
    const def: ModeDefinition = { ...base, upgrades: [...base.upgrades, up] }
    const sumAdditive = (mods: readonly { field: string; stage: string; value: number }[]) =>
      mods
        .filter((m) => m.field === producedResource(gen) && m.stage === 'additive')
        .reduce((s, m) => s + m.value, 0)

    const withUp = createInitialState(def)
    withUp.upgrades.uAllGen = 2
    withUp.generators[gen.id] = 4
    const withMods = collectModifiers(withUp, def)

    const without = createInitialState(def)
    without.generators[gen.id] = 4
    const withoutMods = collectModifiers(without, def)

    // The sentinel never leaks; the bonus folds into each owned generator's output.
    expect(withMods.some((m) => m.field === 'allGenerators')).toBe(false)
    // Only gen is owned: per-unit (3) × upgrade owned (2) × generator owned (4) = 24.
    expect(sumAdditive(withMods) - sumAdditive(withoutMods)).toBe(24)
  })

  it('applies mode-level effects regardless of upgrade ownership', () => {
    const base = getModeDefinition('test')
    // A mode-level effect is ungated by upgrade ownership — it always runs.
    const def: ModeDefinition = {
      ...base,
      effects: [...(base.effects ?? []), { type: 'highlightMultiplier', multiplier: 5 }],
    }
    const state = createInitialState(def)
    state.meta.highlight = 'r0'
    expect(collectModifiers(state, def)).toContainEqual({
      stage: 'multiplicative',
      field: 'r0',
      value: 5,
    })
  })

  it('applies a mode-level baseModifier exactly once (owned defaults to 1)', () => {
    const base = getModeDefinition('test')
    // Mode-level effects carry no owning-upgrade count, so a baseModifier there
    // applies with an implicit count of 1 (`owned ?? 1`) rather than being dropped.
    const def: ModeDefinition = {
      ...base,
      effects: [
        ...(base.effects ?? []),
        { type: 'baseModifier', stage: 'multiplicative', field: 'r0', value: 7 },
      ],
    }
    const state = createInitialState(def)
    expect(collectModifiers(state, def)).toContainEqual({
      stage: 'multiplicative',
      field: 'r0',
      value: 7,
    })
  })
})

// ─── enemyProductionModifier stage-aware guard ───────────────────────

describe('enemyProductionModifier params', () => {
  function apply(ref: EffectRef): unknown {
    const mode = getModeDefinition('test')
    return applyEffect(ref, createInitialState(mode), mode)
  }

  it('accepts a multiplicative debuff in (0, 1) but rejects a no-op or enemy buff', () => {
    expect(
      apply({ type: 'enemyProductionModifier', stage: 'multiplicative', field: 'r0', value: 0.9 }),
    ).toEqual({
      kind: 'enemyModifier',
      modifier: { stage: 'multiplicative', field: 'r0', value: 0.9 },
    })
    for (const value of [1, 1.5, 0]) {
      expect(() =>
        apply({ type: 'enemyProductionModifier', stage: 'multiplicative', field: 'r0', value }),
      ).toThrow(/value/u)
    }
  })

  it('accepts a negative additive debuff but rejects a non-negative one', () => {
    expect(
      apply({ type: 'enemyProductionModifier', stage: 'additive', field: 'r0', value: -2 }),
    ).toEqual({
      kind: 'enemyModifier',
      modifier: { stage: 'additive', field: 'r0', value: -2 },
    })
    for (const value of [0, 1]) {
      expect(() =>
        apply({ type: 'enemyProductionModifier', stage: 'additive', field: 'r0', value }),
      ).toThrow(/value/u)
    }
  })
})

// ─── enemyProductionModifier: no increased debuffs ───────────────────

describe('enemyProductionModifier stages', () => {
  it('rejects an increased debuff — debuffs are a flat drain or a factor', () => {
    const mode = getModeDefinition('test')
    expect(() =>
      applyEffect(
        { type: 'enemyProductionModifier', stage: 'increased', field: 'r0', value: -0.1 },
        createInitialState(mode),
        mode,
      ),
    ).toThrow(/stage/u)
  })
})

// ─── enemyCostModifier ───────────────────────────────────────────────

describe('enemyCostModifier params', () => {
  function apply(ref: EffectRef): unknown {
    const mode = getModeDefinition('test')
    return applyEffect(ref, createInitialState(mode), mode)
  }

  it('splits a whole-scope target into scope + no id', () => {
    expect(apply({ type: 'enemyCostModifier', target: 'upgrades', costFactor: 1.25 })).toEqual([
      {
        kind: 'enemyCost',
        scope: 'upgrade',
        id: undefined,
        costFactor: 1.25,
        scalingFactor: undefined,
      },
    ])
    expect(apply({ type: 'enemyCostModifier', target: 'generators', scalingFactor: 1.1 })).toEqual([
      {
        kind: 'enemyCost',
        scope: 'generator',
        id: undefined,
        costFactor: undefined,
        scalingFactor: 1.1,
      },
    ])
  })

  it('emits one output per scope for `purchases`', () => {
    expect(apply({ type: 'enemyCostModifier', target: 'purchases', costFactor: 1.25 })).toEqual([
      {
        kind: 'enemyCost',
        scope: 'upgrade',
        id: undefined,
        costFactor: 1.25,
        scalingFactor: undefined,
      },
      {
        kind: 'enemyCost',
        scope: 'generator',
        id: undefined,
        costFactor: 1.25,
        scalingFactor: undefined,
      },
    ])
  })

  it('splits a namespaced target into scope + id', () => {
    expect(apply({ type: 'enemyCostModifier', target: 'generator:g0', costFactor: 2 })).toEqual([
      {
        kind: 'enemyCost',
        scope: 'generator',
        id: 'g0',
        costFactor: 2,
        scalingFactor: undefined,
      },
    ])
  })

  // An attack that discounts the victim is never intended authoring — the same
  // reasoning as `guardModifierValue`'s debuff intent, in the other direction.
  it('rejects a factor below 1 (a gift, not an attack)', () => {
    for (const params of [{ costFactor: 0.9 }, { scalingFactor: 0.5 }]) {
      expect(() => apply({ type: 'enemyCostModifier', target: 'upgrades', ...params })).toThrow()
    }
  })

  it('rejects a factor of exactly 1 (a no-op)', () => {
    for (const params of [
      { costFactor: 1 },
      { scalingFactor: 1 },
      { costFactor: 1.5, scalingFactor: 1 },
    ]) {
      expect(() => apply({ type: 'enemyCostModifier', target: 'upgrades', ...params })).toThrow()
    }
  })

  it('rejects a ref that sets neither factor (inert)', () => {
    expect(() => apply({ type: 'enemyCostModifier', target: 'upgrades' })).toThrow(/costFactor/u)
  })

  // `validateModeDefinition` rejects this at boot; `apply` still has to stay
  // inert rather than emit an output naming nothing.
  it('is inert on an unparseable target', () => {
    expect(apply({ type: 'enemyCostModifier', target: 'nope', costFactor: 1.5 })).toBeNull()
  })
})

// ─── mirrorCostModifier ──────────────────────────────────────────────

describe('mirrorCostModifier params', () => {
  function apply(ref: EffectRef): unknown {
    const mode = getModeDefinition('test')
    return applyEffect(ref, createInitialState(mode), mode)
  }

  it('splits the target like enemyCostModifier does, under its own kind', () => {
    expect(apply({ type: 'mirrorCostModifier', target: 'upgrades', costFactor: 0.75 })).toEqual([
      {
        kind: 'mirrorCost',
        scope: 'upgrade',
        id: undefined,
        costFactor: 0.75,
        scalingFactor: undefined,
      },
    ])
    expect(
      apply({ type: 'mirrorCostModifier', target: 'generator:g0', scalingFactor: 0.5 }),
    ).toEqual([
      {
        kind: 'mirrorCost',
        scope: 'generator',
        id: 'g0',
        costFactor: undefined,
        scalingFactor: 0.5,
      },
    ])
    // `purchases` discounts both scopes, one output each.
    const both = apply({ type: 'mirrorCostModifier', target: 'purchases', costFactor: 0.9 }) as {
      scope: string
    }[]
    expect(both.map((o) => o.scope)).toEqual(['upgrade', 'generator'])
  })

  // A pact is a buff by definition: a factor at or above 1 would penalize its
  // own signatory — the mirror image of `enemyCostModifier`'s `>= 1`.
  it('rejects a factor at or above 1, or at or below 0', () => {
    for (const params of [
      { costFactor: 1 },
      { costFactor: 1.25 },
      { scalingFactor: 1 },
      { costFactor: 0 },
      { scalingFactor: -0.5 },
    ]) {
      expect(() => apply({ type: 'mirrorCostModifier', target: 'upgrades', ...params })).toThrow()
    }
  })

  it('rejects a ref that sets neither factor (inert)', () => {
    expect(() => apply({ type: 'mirrorCostModifier', target: 'upgrades' })).toThrow(/costFactor/u)
  })

  it('is inert on an unparseable target', () => {
    expect(apply({ type: 'mirrorCostModifier', target: 'nope', costFactor: 0.5 })).toBeNull()
  })

  it('lives on pacts only, passive and active', () => {
    expect(isEffectAllowedOn('mirrorCostModifier', 'passivePact')).toBe(true)
    expect(isEffectAllowedOn('mirrorCostModifier', 'activePact')).toBe(true)
    expect(isEffectAllowedOn('mirrorCostModifier', 'passiveAttack')).toBe(false)
    expect(isEffectAllowedOn('mirrorCostModifier', 'upgrade')).toBe(false)
  })
})

// ─── mirrorStatModifier ──────────────────────────────────────────────

describe('mirrorStatModifier params', () => {
  function apply(ref: EffectRef): unknown {
    const mode = getModeDefinition('test')
    return applyEffect(ref, createInitialState(mode), mode)
  }
  const rule = {
    type: 'mirrorStatModifier',
    source: 'generator:g0',
    field: 'r0',
    stage: 'multiplicative',
    perUnit: 0.02,
  }

  it('echoes the rule as a mirrorModifier output, cap optional', () => {
    expect(apply(rule)).toEqual({
      kind: 'mirrorModifier',
      source: 'generator:g0',
      field: 'r0',
      stage: 'multiplicative',
      perUnit: 0.02,
      cap: undefined,
    })
    expect(apply({ ...rule, cap: 0.5 })).toMatchObject({ cap: 0.5 })
  })

  it('requires every field of the rule', () => {
    for (const key of ['source', 'field', 'stage', 'perUnit'] as const) {
      const { [key]: _dropped, ...rest } = rule
      expect(() => apply(rest)).toThrow()
    }
  })

  // A pact is a bonus: a zero or negative rule would author a treaty that
  // penalizes its own signatory.
  it('rejects a non-positive perUnit or cap', () => {
    expect(() => apply({ ...rule, perUnit: 0 })).toThrow()
    expect(() => apply({ ...rule, perUnit: -0.1 })).toThrow()
    expect(() => apply({ ...rule, cap: 0 })).toThrow()
  })

  it('rejects an unknown stage', () => {
    expect(() => apply({ ...rule, stage: 'global' })).toThrow()
  })

  it('lives on pacts only, passive and active, and is not dynamic', () => {
    expect(isEffectAllowedOn('mirrorStatModifier', 'passivePact')).toBe(true)
    expect(isEffectAllowedOn('mirrorStatModifier', 'activePact')).toBe(true)
    expect(isEffectAllowedOn('mirrorStatModifier', 'upgrade')).toBe(false)
    expect(isEffectAllowedOn('mirrorStatModifier', 'passiveAttack')).toBe(false)
    // It reads the *partner's* state, which the data panel's live-bonus
    // section (owner-side) cannot show; the relations panel reports it instead.
    expect(isDynamicEffect('mirrorStatModifier')).toBe(false)
  })
})

// ─── pactProductionModifier ──────────────────────────────────────────

describe('pactProductionModifier params', () => {
  function apply(ref: EffectRef): unknown {
    const mode = getModeDefinition('test')
    return applyEffect(ref, createInitialState(mode), mode)
  }

  it('echoes the modifier as a pactModifier output', () => {
    expect(
      apply({
        type: 'pactProductionModifier',
        stage: 'multiplicative',
        field: 'clickIncome',
        value: 2,
      }),
    ).toEqual({
      kind: 'pactModifier',
      modifier: { stage: 'multiplicative', field: 'clickIncome', value: 2 },
    })
  })

  it('rejects a value that is not a bonus', () => {
    for (const [stage, value] of [
      ['multiplicative', 0.5],
      ['multiplicative', 1],
      ['additive', 0],
      ['additive', -1],
    ] as const) {
      expect(() =>
        apply({ type: 'pactProductionModifier', stage, field: 'clickIncome', value }),
      ).toThrow(/pactProductionModifier/)
    }
  })

  it('lives on pacts only, passive and active', () => {
    expect(isEffectAllowedOn('pactProductionModifier', 'passivePact')).toBe(true)
    expect(isEffectAllowedOn('pactProductionModifier', 'activePact')).toBe(true)
    expect(isEffectAllowedOn('pactProductionModifier', 'upgrade')).toBe(false)
    expect(isEffectAllowedOn('pactProductionModifier', 'activeAttack')).toBe(false)
  })
})

// ─── partnerAutoClick ────────────────────────────────────────────────

describe('partnerAutoClick params', () => {
  function apply(ref: EffectRef): unknown {
    const mode = getModeDefinition('test')
    return applyEffect(ref, createInitialState(mode), mode)
  }

  it('echoes the rate as a partnerAutoClick output', () => {
    expect(apply({ type: 'partnerAutoClick', clicksPerSec: 3 })).toEqual({
      kind: 'partnerAutoClick',
      clicksPerSec: 3,
    })
  })

  it('rejects a non-positive rate, and one faster than a human may click', () => {
    for (const clicksPerSec of [0, -1, MAX_CPS + 1]) {
      expect(() => apply({ type: 'partnerAutoClick', clicksPerSec })).toThrow()
    }
    expect(() => apply({ type: 'partnerAutoClick', clicksPerSec: MAX_CPS })).not.toThrow()
  })

  it('lives on active pacts only, and is directed at the partner', () => {
    expect(isEffectAllowedOn('partnerAutoClick', 'activePact')).toBe(true)
    expect(isEffectAllowedOn('partnerAutoClick', 'passivePact')).toBe(false)
    expect(isEffectAllowedOn('partnerAutoClick', 'upgrade')).toBe(false)
    expect(isPartnerDirectedEffect('partnerAutoClick')).toBe(true)
  })
})

// ─── pactSlots ───────────────────────────────────────────────────────

describe('pactSlots params', () => {
  function apply(ref: EffectRef): unknown {
    const mode = getModeDefinition('test')
    return applyEffect(ref, createInitialState(mode), mode)
  }

  it('echoes the grant as a pactSlots output', () => {
    expect(apply({ type: 'pactSlots', pactKind: 'passive', value: 2 })).toEqual({
      kind: 'pactSlots',
      pactKind: 'passive',
      value: 2,
    })
  })

  it('rejects a non-positive or fractional grant, and an unknown kind', () => {
    for (const bad of [
      { pactKind: 'passive', value: 0 },
      { pactKind: 'passive', value: 1.5 },
      { pactKind: 'both', value: 1 },
    ]) {
      expect(() => apply({ type: 'pactSlots', ...bad })).toThrow()
    }
  })

  it('lives on the mode and upgrades', () => {
    expect(isEffectAllowedOn('pactSlots', 'mode')).toBe(true)
    expect(isEffectAllowedOn('pactSlots', 'upgrade')).toBe(true)
    expect(isEffectAllowedOn('pactSlots', 'passivePact')).toBe(false)
  })
})

// ─── enemyPurchaseLock ───────────────────────────────────────────────

describe('enemyPurchaseLock params', () => {
  function apply(ref: EffectRef): unknown {
    const mode = getModeDefinition('test')
    return applyEffect(ref, createInitialState(mode), mode)
  }

  it('maps each target to what it bars', () => {
    expect(apply({ type: 'enemyPurchaseLock', target: 'upgrades' })).toEqual({
      kind: 'enemyPurchaseLock',
      targets: [{ scope: 'upgrade' }],
    })
    expect(apply({ type: 'enemyPurchaseLock', target: 'generators' })).toEqual({
      kind: 'enemyPurchaseLock',
      targets: [{ scope: 'generator' }],
    })
    expect(apply({ type: 'enemyPurchaseLock', target: 'purchases' })).toEqual({
      kind: 'enemyPurchaseLock',
      targets: [{ scope: 'upgrade' }, { scope: 'generator' }],
    })
    expect(apply({ type: 'enemyPurchaseLock', target: 'upgrade:u0' })).toEqual({
      kind: 'enemyPurchaseLock',
      targets: [{ scope: 'upgrade', id: 'u0' }],
    })
    expect(apply({ type: 'enemyPurchaseLock', target: 'generator:g0' })).toEqual({
      kind: 'enemyPurchaseLock',
      targets: [{ scope: 'generator', id: 'g0' }],
    })
  })

  // A catalog string like `enemyCostModifier`'s: the schema only checks it is a
  // string, `apply` stays inert on an unrecognized key, and boot rejects it.
  it('is inert for an unrecognized target and rejects a missing one', () => {
    for (const target of ['all', '']) {
      expect(apply({ type: 'enemyPurchaseLock', target })).toBeNull()
    }
    expect(() => apply({ type: 'enemyPurchaseLock' })).toThrow()
  })

  it('is authorable on an active attack only', () => {
    expect(isEffectAllowedOn('enemyPurchaseLock', 'activeAttack')).toBe(true)
    expect(isEffectAllowedOn('enemyPurchaseLock', 'passiveAttack')).toBe(false)
    expect(isEffectAllowedOn('enemyPurchaseLock', 'upgrade')).toBe(false)
    expect(isEffectAllowedOn('enemyPurchaseLock', 'mode')).toBe(false)
  })
})

// ─── Generator synergy effects ───────────────────────────────────────

describe('lowerTierBoost effect', () => {
  it('rejects a non-positive perUnit value', () => {
    const mode = getModeDefinition('test')
    expect(() =>
      applyEffect({ type: 'lowerTierBoost', perUnit: 0 }, createInitialState(mode), mode),
    ).toThrow(/perUnit/u)
  })

  it('boosts higher tiers by the units owned in lower tiers', () => {
    const mode = getModeDefinition('test')
    const state = createInitialState(mode)
    const [g0, g1] = mode.generators.map((g) => g.id)
    state.generators[g0] = 2
    state.generators[g1] = 3
    const out = applyEffect({ type: 'lowerTierBoost', perUnit: 0.1 }, state, mode) as Modifier[]
    // g1's two lower-tier units → ×(1 + 0.1 * 2) = ×1.2
    expect(out).toContainEqual({ stage: 'multiplicative', field: g1, value: 1.2 })
    // g0 has no lower tier to draw from.
    expect(out.some((m) => m.field === g0)).toBe(false)
  })

  it('emits nothing when no lower-tier units are owned', () => {
    const mode = getModeDefinition('test')
    const out = applyEffect({ type: 'lowerTierBoost', perUnit: 1 }, createInitialState(mode), mode)
    expect(out).toEqual([])
  })
})

describe('dominantGenerator effect', () => {
  it('rejects a multiplier less than or equal to 1', () => {
    const mode = getModeDefinition('test')
    expect(() =>
      applyEffect({ type: 'dominantGenerator', multiplier: 1 }, createInitialState(mode), mode),
    ).toThrow(/multiplier/u)
  })

  it('boosts only the single generator at the maximum owned count', () => {
    const mode = getModeDefinition('test')
    const state = createInitialState(mode)
    const [g0, g1] = mode.generators.map((g) => g.id)
    state.generators[g0] = 5
    state.generators[g1] = 4
    const out = applyEffect({ type: 'dominantGenerator', multiplier: 3 }, state, mode) as Modifier[]
    expect(out).toEqual([{ stage: 'multiplicative', field: g0, value: 3 }])
  })

  it('breaks ties at the maximum by definition order, boosting only the earliest generator', () => {
    const mode = getModeDefinition('test')
    const state = createInitialState(mode)
    const [g0, g1] = mode.generators.map((g) => g.id)
    state.generators[g0] = 5
    state.generators[g1] = 5
    const out = applyEffect({ type: 'dominantGenerator', multiplier: 3 }, state, mode) as Modifier[]
    expect(out).toEqual([{ stage: 'multiplicative', field: g0, value: 3 }])
  })

  it('returns null when no generators are owned', () => {
    const mode = getModeDefinition('test')
    expect(
      applyEffect({ type: 'dominantGenerator', multiplier: 3 }, createInitialState(mode), mode),
    ).toBeNull()
  })
})

describe('balancedGenerators effect', () => {
  it('rejects a multiplier less than or equal to 1', () => {
    const mode = getModeDefinition('test')
    expect(() =>
      applyEffect({ type: 'balancedGenerators', multiplier: 1 }, createInitialState(mode), mode),
    ).toThrow(/multiplier/u)
  })

  it('emits a per-resource multiplicative bonus when all generators are owned equally', () => {
    const mode = getModeDefinition('test')
    const state = createInitialState(mode)
    for (const gen of mode.generators) state.generators[gen.id] = 4
    expect(applyEffect({ type: 'balancedGenerators', multiplier: 2 }, state, mode)).toEqual(
      mode.resources.map((resource) => ({
        stage: 'multiplicative',
        field: resource,
        value: 2,
      })),
    )
  })

  it('scales the bonus when generator ownership is partially balanced', () => {
    const mode = getModeDefinition('test')
    const state = createInitialState(mode)
    // All resource generators equal except one unowned (meta generators take
    // no part). Derive the expected value from the generator count so the test
    // survives adding/removing generators.
    const ids = resourceGenerators(mode).map((gen) => gen.id)
    for (const id of ids) state.generators[id] = 2
    state.generators[ids[ids.length - 1]] = 0

    const n = ids.length
    const avg = (2 * (n - 1)) / n
    const deviation = (Math.abs(2 - avg) * (n - 1) + avg) / n
    const balanceRatio = 1 - deviation / avg
    const expected = 1 + balanceRatio * (2 - 1)

    expect(applyEffect({ type: 'balancedGenerators', multiplier: 2 }, state, mode)).toEqual(
      mode.resources.map((resource) => ({
        stage: 'multiplicative',
        field: resource,
        value: expected,
      })),
    )
  })

  it('returns null when ownership is too skewed for any bonus', () => {
    const mode = getModeDefinition('test')
    const state = createInitialState(mode)
    // A single generator carrying everything drives balanceRatio to <= 0.
    state.generators[mode.generators[0].id] = 10
    expect(applyEffect({ type: 'balancedGenerators', multiplier: 2 }, state, mode)).toBeNull()
  })

  it('returns null when no generators are owned', () => {
    const mode = getModeDefinition('test')
    expect(
      applyEffect({ type: 'balancedGenerators', multiplier: 2 }, createInitialState(mode), mode),
    ).toBeNull()
  })
})

describe('generatorCost effect', () => {
  it('rejects a generatorCost with a non-positive factor', () => {
    const mode = getModeDefinition('test')
    expect(() =>
      applyEffect(
        { type: 'generatorCost', generator: mode.generators[0].id, costFactor: 0 },
        createInitialState(mode),
        mode,
      ),
    ).toThrow(/costFactor/u)
  })

  it('emits a generatorCost output carrying both factors', () => {
    const mode = getModeDefinition('test')
    const gen = mode.generators[0].id
    expect(
      applyEffect(
        { type: 'generatorCost', generator: gen, costFactor: 0.95, scalingFactor: 0.98 },
        createInitialState(mode),
        mode,
      ),
    ).toEqual({ kind: 'generatorCost', generator: gen, costFactor: 0.95, scalingFactor: 0.98 })
  })

  it('is ignored by the production pipeline (collectModifiers drops cost outputs)', () => {
    const base = getModeDefinition('test')
    const gen = base.generators[0].id
    const withEffect: ModeDefinition = {
      ...base,
      effects: [
        ...(base.effects ?? []),
        { type: 'generatorCost', generator: gen, costFactor: 0.5 },
      ],
    }
    const state = createInitialState(withEffect)
    expect(collectModifiers(state, withEffect)).toEqual(collectModifiers(state, base))
  })
})

describe('panelUnlock effect', () => {
  it('emits a panelUnlock output naming the panel', () => {
    const mode = getModeDefinition('test')
    expect(
      applyEffect({ type: 'panelUnlock', panel: 'generators' }, createInitialState(mode), mode),
    ).toEqual({ kind: 'panelUnlock', panel: 'generators' })
  })

  it('is ignored by the production pipeline', () => {
    const base = getModeDefinition('test')
    const withEffect: ModeDefinition = {
      ...base,
      effects: [...(base.effects ?? []), { type: 'panelUnlock', panel: 'generators' }],
    }
    const state = createInitialState(withEffect)
    expect(collectModifiers(state, withEffect)).toEqual(collectModifiers(state, base))
  })
})

describe('generatorUnlock effect', () => {
  it('emits a generatorUnlock output naming the generator', () => {
    const mode = getModeDefinition('test')
    expect(
      applyEffect({ type: 'generatorUnlock', generator: 'g1' }, createInitialState(mode), mode),
    ).toEqual({ kind: 'generatorUnlock', generator: 'g1' })
  })

  it('is ignored by the production pipeline', () => {
    const base = getModeDefinition('test')
    const withEffect: ModeDefinition = {
      ...base,
      effects: [...(base.effects ?? []), { type: 'generatorUnlock', generator: 'g1' }],
    }
    const state = createInitialState(withEffect)
    expect(collectModifiers(state, withEffect)).toEqual(collectModifiers(state, base))
  })
})

describe('systemUnlock effect', () => {
  it('emits a systemUnlock output naming the system', () => {
    const mode = getModeDefinition('test')
    expect(
      applyEffect({ type: 'systemUnlock', system: 'click' }, createInitialState(mode), mode),
    ).toEqual({ kind: 'systemUnlock', system: 'click' })
  })

  it('is ignored by the production pipeline', () => {
    const base = getModeDefinition('test')
    const withEffect: ModeDefinition = {
      ...base,
      effects: [...(base.effects ?? []), { type: 'systemUnlock', system: 'highlight' }],
    }
    const state = createInitialState(withEffect)
    expect(collectModifiers(state, withEffect)).toEqual(collectModifiers(state, base))
  })

  it('rejects a system outside the unlockable set (closed enum)', () => {
    const mode = getModeDefinition('test')
    expect(() =>
      applyEffect({ type: 'systemUnlock', system: 'highlite' }, createInitialState(mode), mode),
    ).toThrow()
  })
})

describe('unlockAttack effect', () => {
  /** Extend the test mode with an upgrade whose `unlockAttack` effect names `attackId`. */
  function modeWithAttackUpgrade(upgradeId: string, attackId: string): ModeDefinition {
    const base = getModeDefinition('test')
    const upgrade: UpgradeDefinition = {
      id: upgradeId,
      cost: [{ r0: { baseCost: 10 } }],
      purchaseLimit: 1,
      effects: [{ type: 'unlockAttack', attack: attackId }],
    }
    return { ...base, upgrades: [...base.upgrades, upgrade] }
  }

  it('emits an attackUnlock output naming the attack', () => {
    const mode = getModeDefinition('test')
    expect(
      applyEffect({ type: 'unlockAttack', attack: 'a0' }, createInitialState(mode), mode),
    ).toEqual({ kind: 'attackUnlock', attack: 'a0' })
  })

  it('is ignored by the production pipeline', () => {
    const base = getModeDefinition('test')
    const withEffect: ModeDefinition = {
      ...base,
      effects: [...(base.effects ?? []), { type: 'unlockAttack', attack: 'a0' }],
    }
    const state = createInitialState(withEffect)
    expect(collectModifiers(state, withEffect)).toEqual(collectModifiers(state, base))
  })

  it('gates the attack on owning the unlocking upgrade (hidden by default)', () => {
    const mode = modeWithAttackUpgrade('atk-unlock', 'a0')

    const locked = createInitialState(mode)
    expect(isAttackUnlocked(locked, mode, 'a0')).toBe(false)
    expect(unlockedAttacks(locked, mode)).toEqual([])

    const unlocked = createInitialState(mode)
    unlocked.upgrades['atk-unlock'] = 1
    expect(isAttackUnlocked(unlocked, mode, 'a0')).toBe(true)
    expect(unlockedAttacks(unlocked, mode)).toEqual(['a0'])
  })

  it('reports an attack no upgrade names as locked', () => {
    const mode = getModeDefinition('test')
    expect(isAttackUnlocked(createInitialState(mode), mode, 'nope')).toBe(false)
  })
})

// ─── attackStat param validation ─────────────────────────────────────

describe('attackStat params', () => {
  const mode = getModeDefinition('test')
  const state = createInitialState(mode)

  it('echoes the authored adjustment, attack included', () => {
    expect(
      applyEffect(
        { type: 'attackStat', attack: 'a0', stat: 'power', op: 'mult', value: 2 },
        state,
        mode,
      ),
    ).toEqual({ kind: 'attackStat', attack: 'a0', stat: 'power', op: 'mult', value: 2 })
  })

  it('rejects a ref naming no attack', () => {
    expect(() =>
      applyEffect({ type: 'attackStat', stat: 'power', op: 'add', value: 1 }, state, mode),
    ).toThrow(/"attack"/)
  })

  it('rejects an unknown stat', () => {
    expect(() =>
      applyEffect(
        { type: 'attackStat', attack: 'a0', stat: 'nope', op: 'add', value: 1 },
        state,
        mode,
      ),
    ).toThrow()
  })

  it('accepts the duration stat, factor and offset alike', () => {
    expect(
      applyEffect(
        { type: 'attackStat', attack: 'a0', stat: 'duration', op: 'mult', value: 2 },
        state,
        mode,
      ),
    ).toEqual({ kind: 'attackStat', attack: 'a0', stat: 'duration', op: 'mult', value: 2 })
    expect(
      applyEffect(
        { type: 'attackStat', attack: 'a0', stat: 'duration', op: 'offset', value: 3 },
        state,
        mode,
      ),
    ).toEqual({ kind: 'attackStat', attack: 'a0', stat: 'duration', op: 'offset', value: 3 })
  })

  it('accepts the cooldown stat, factor and offset alike', () => {
    for (const [op, value] of [
      ['mult', 0.5],
      ['add', -0.2],
      ['offset', -2],
    ] as const) {
      expect(
        applyEffect({ type: 'attackStat', attack: 'a0', stat: 'cooldown', op, value }, state, mode),
      ).toEqual({ kind: 'attackStat', attack: 'a0', stat: 'cooldown', op, value })
    }
  })

  it('rejects a cooldown stat pointing the wrong way — a longer rest helps nobody', () => {
    for (const ref of [
      { stat: 'cooldown', op: 'mult', value: 2 },
      { stat: 'cooldown', op: 'add', value: 0.2 },
      { stat: 'cooldown', op: 'offset', value: 1 },
    ]) {
      expect(() => applyEffect({ type: 'attackStat', attack: 'a0', ...ref }, state, mode)).toThrow(
        /cooldown/u,
      )
    }
  })

  it('rejects a duration stat pointing the wrong way — a shorter window helps nobody', () => {
    for (const ref of [
      { stat: 'duration', op: 'mult', value: 0.5 },
      { stat: 'duration', op: 'add', value: -0.2 },
      { stat: 'duration', op: 'offset', value: -1 },
    ]) {
      expect(() => applyEffect({ type: 'attackStat', attack: 'a0', ...ref }, state, mode)).toThrow(
        /duration/u,
      )
    }
  })

  it('rejects an unknown op', () => {
    expect(() =>
      applyEffect(
        { type: 'attackStat', attack: 'a0', stat: 'power', op: 'divide', value: 2 },
        state,
        mode,
      ),
    ).toThrow()
  })

  // `offset` is the absolute op — seconds, on the one stat measured in them.
  it('accepts an offset on prepareTime', () => {
    expect(
      applyEffect(
        { type: 'attackStat', attack: 'a0', stat: 'prepareTime', op: 'offset', value: -1 },
        state,
        mode,
      ),
    ).toEqual({ kind: 'attackStat', attack: 'a0', stat: 'prepareTime', op: 'offset', value: -1 })
  })

  it('rejects an offset on a stat with no single unit', () => {
    // `power` has no unit (fraction / amount / count / debuff distance) and
    // `prepareCost` has one per currency, so neither can take a flat shift.
    expect(() =>
      applyEffect(
        { type: 'attackStat', attack: 'a0', stat: 'power', op: 'offset', value: 1 },
        state,
        mode,
      ),
    ).toThrow(/does not apply to stat 'power'/u)
    expect(() =>
      applyEffect(
        { type: 'attackStat', attack: 'a0', stat: 'prepareCost', op: 'offset', value: -100 },
        state,
        mode,
      ),
    ).toThrow(/does not apply to stat 'prepareCost'/u)
  })

  it('rejects a non-numeric value', () => {
    expect(() =>
      applyEffect(
        { type: 'attackStat', attack: 'a0', stat: 'power', op: 'mult', value: 'lots' },
        state,
        mode,
      ),
    ).toThrow()
  })

  it('is ignored by the production pipeline', () => {
    const withEffect: ModeDefinition = {
      ...mode,
      effects: [
        ...(mode.effects ?? []),
        { type: 'attackStat', attack: 'a0', stat: 'power', op: 'mult', value: 2 },
      ],
    }
    const fresh = createInitialState(withEffect)
    expect(collectModifiers(fresh, withEffect)).toEqual(collectModifiers(fresh, mode))
  })
})

// ─── attackStat value direction ──────────────────────────────────────
//
// The stat decides which way its value has to move: an upgrade-hosted effect
// helps the player who bought it (`baseModifier` is guarded the same way), so
// `power` may only grow and `prepareCost`/`prepareTime` may only shrink. Every
// op's neutral point is excluded with it, which is what makes an upgrade that
// buys nothing an error rather than a disappointment.

describe('attackStat value direction', () => {
  const mode = getModeDefinition('test')
  const state = createInitialState(mode)

  const attempt = (stat: string, op: string, value: unknown): (() => unknown) => {
    return () => applyEffect({ type: 'attackStat', attack: 'a0', stat, op, value }, state, mode)
  }

  it('lets an increasing stat only increase', () => {
    expect(attempt('power', 'mult', 1.5)).not.toThrow()
    expect(attempt('power', 'add', 0.5)).not.toThrow()
    expect(attempt('power', 'mult', 0.5)).toThrow(/improved by increasing it/u)
    expect(attempt('power', 'add', -0.5)).toThrow(/improved by increasing it/u)
  })

  it('lets a decreasing stat only decrease', () => {
    expect(attempt('prepareTime', 'mult', 0.5)).not.toThrow()
    expect(attempt('prepareTime', 'add', -0.5)).not.toThrow()
    expect(attempt('prepareTime', 'offset', -1)).not.toThrow()
    expect(attempt('prepareCost', 'mult', 0.5)).not.toThrow()
    // The self-nerfs: each is authorable arithmetic and each makes your own
    // attack worse, which is the whole reason the direction is checked.
    expect(attempt('prepareTime', 'mult', 2)).toThrow(/improved by decreasing it/u)
    expect(attempt('prepareTime', 'offset', 2)).toThrow(/improved by decreasing it/u)
    expect(attempt('prepareCost', 'add', 0.5)).toThrow(/improved by decreasing it/u)
  })

  it('rejects every neutral point — an upgrade must buy something', () => {
    expect(attempt('power', 'mult', 1)).toThrow(/got 1/u)
    expect(attempt('power', 'add', 0)).toThrow(/got 0/u)
    expect(attempt('prepareTime', 'mult', 1)).toThrow(/got 1/u)
    expect(attempt('prepareTime', 'offset', 0)).toThrow(/got 0/u)
  })

  it('rejects a mult at or below zero, whichever way the stat moves', () => {
    // `0` collapses the stat for every owned count and no later upgrade lifts it
    // back; a negative base flips sign with the parity of the owned count.
    expect(attempt('power', 'mult', 0)).toThrow()
    expect(attempt('power', 'mult', -2)).toThrow()
    expect(attempt('prepareCost', 'mult', 0)).toThrow()
    expect(attempt('prepareCost', 'mult', -0.5)).toThrow()
  })

  it('bounds a reducing add at -1, where one copy already zeroes the stat', () => {
    expect(attempt('prepareCost', 'add', -0.999)).not.toThrow()
    expect(attempt('prepareCost', 'add', -1)).toThrow(/between -1 and 0/u)
    expect(attempt('prepareCost', 'add', -1.5)).toThrow(/between -1 and 0/u)
  })

  it('refuses an implausible magnitude — a slipped exponent compounds', () => {
    expect(attempt('power', 'mult', 1e6)).not.toThrow()
    expect(attempt('power', 'mult', 1e7)).toThrow(/implausibly large/u)
    expect(attempt('power', 'add', 1e200)).toThrow(/implausibly large/u)
  })

  it('reports the pairing before the value, so the range quoted is the real one', () => {
    // `offset` is illegal on `power` whatever the number; quoting a range for an
    // op the stat cannot use would send the author after the wrong field.
    expect(attempt('power', 'offset', -1)).toThrow(/does not apply to stat 'power'/u)
  })

  it('covers every stat, so a new one cannot ship without a direction', () => {
    for (const stat of ATTACK_STATS) {
      const direction = ATTACK_STAT_DIRECTION[stat]
      expect(direction).toBeDefined()
      // The neutral multiplier is rejected for every stat, whichever way it
      // moves — the cheapest proof that the guard is wired to this stat at all.
      expect(attempt(stat, 'mult', 1)).toThrow()
      expect(attempt(stat, 'mult', direction === 'increase' ? 2 : 0.5)).not.toThrow()
    }
  })
})

// ─── drawback refs ───────────────────────────────────────────────────
//
// A ref flagged `drawback` is the cost half of a trade-off upgrade: its value
// must hurt the holder. The flag is strict both ways — an unflagged ref must
// help, a flagged one must hurt — so a sign typo fails on either side, and a
// flag left on a value that helps fails too. No-ops and broken values fail
// under either setting.

describe('drawback refs', () => {
  const mode = getModeDefinition('test')
  const state = createInitialState(mode)
  const parses = (ref: Record<string, unknown>): boolean => {
    try {
      applyEffect({ ...ref } as EffectRef, state, mode)
      return true
    } catch {
      return false
    }
  }
  const message = (ref: Record<string, unknown>): string => {
    try {
      applyEffect({ ...ref } as EffectRef, state, mode)
      return ''
    } catch (error) {
      return error instanceof Error ? error.message : String(error)
    }
  }

  describe('attackStat', () => {
    const ref = (stat: string, op: string, value: number, drawback?: boolean) => ({
      type: 'attackStat',
      attack: 'a0',
      stat,
      op,
      value,
      ...(drawback === undefined ? {} : { drawback }),
    })

    it('takes the wrong direction only when flagged', () => {
      expect(parses(ref('prepareTime', 'mult', 1.5, true))).toBe(true)
      expect(parses(ref('prepareTime', 'offset', 2, true))).toBe(true)
      expect(parses(ref('power', 'mult', 0.5, true))).toBe(true)
      expect(parses(ref('power', 'add', -0.5, true))).toBe(true)
      expect(parses(ref('prepareTime', 'mult', 1.5))).toBe(false)
      expect(parses(ref('power', 'mult', 0.5, false))).toBe(false)
    })

    it('rejects a flagged value that helps', () => {
      expect(parses(ref('power', 'mult', 2, true))).toBe(false)
      expect(parses(ref('prepareTime', 'mult', 0.5, true))).toBe(false)
      expect(message(ref('power', 'mult', 2, true))).toMatch(/untick drawback/u)
    })

    it('points at the flag only for a coherent move the other way', () => {
      expect(message(ref('prepareTime', 'mult', 2))).toMatch(/tick drawback/u)
      expect(message(ref('prepareTime', 'mult', 1))).not.toMatch(/drawback/u)
      expect(message(ref('power', 'mult', 1, true))).not.toMatch(/untick/u)
    })

    it('keeps the coherence bounds on a drawback', () => {
      // A shrinking power add zeroes at -1 exactly as a shrinking cost add does.
      expect(parses(ref('power', 'add', -0.999, true))).toBe(true)
      expect(parses(ref('power', 'add', -1, true))).toBe(false)
      expect(parses(ref('power', 'mult', 0, true))).toBe(false)
      expect(parses(ref('power', 'mult', -2, true))).toBe(false)
      expect(parses(ref('prepareTime', 'mult', 1e7, true))).toBe(false)
    })

    it('flips every stat', () => {
      for (const stat of ATTACK_STATS) {
        const hurts = ATTACK_STAT_DIRECTION[stat] === 'increase' ? 0.5 : 2
        expect(parses(ref(stat, 'mult', hurts, true))).toBe(true)
        expect(parses(ref(stat, 'mult', hurts))).toBe(false)
      }
    })
  })

  describe('baseModifier', () => {
    const ref = (stage: string, value: number, drawback?: boolean) => ({
      type: 'baseModifier',
      stage,
      field: 'r0',
      value,
      ...(drawback === undefined ? {} : { drawback }),
    })

    it('takes a penalty only when flagged, on every stage', () => {
      for (const [stage, penalty] of [
        ['additive', -1],
        ['increased', -0.3],
        ['multiplicative', 0.7],
      ] as const) {
        expect(parses(ref(stage, penalty, true))).toBe(true)
        expect(parses(ref(stage, penalty))).toBe(false)
        expect(message(ref(stage, penalty))).toMatch(/tick drawback/u)
      }
    })

    it('rejects a flagged bonus, a no-op, and a broken penalty', () => {
      expect(parses(ref('multiplicative', 2, true))).toBe(false)
      expect(message(ref('multiplicative', 2, true))).toMatch(/untick drawback/u)
      expect(parses(ref('additive', 0, true))).toBe(false)
      expect(parses(ref('multiplicative', 1, true))).toBe(false)
      expect(parses(ref('multiplicative', 0, true))).toBe(false)
      // `1 + Σ` reaches zero at -1: one copy would delete the target.
      expect(parses(ref('increased', -1, true))).toBe(false)
    })
  })

  describe('generatorCost and upgradeCost', () => {
    const gen = (fields: Record<string, number>, drawback?: boolean) => ({
      type: 'generatorCost',
      generator: 'g0',
      ...fields,
      ...(drawback === undefined ? {} : { drawback }),
    })
    const upg = (costFactor: number, drawback?: boolean) => ({
      type: 'upgradeCost',
      category: 'c0',
      costFactor,
      ...(drawback === undefined ? {} : { drawback }),
    })

    it('takes a discount unflagged and a markup flagged, never the reverse', () => {
      expect(parses(gen({ costFactor: 0.5 }))).toBe(true)
      expect(parses(gen({ costFactor: 1.5 }))).toBe(false)
      expect(parses(gen({ costFactor: 1.5 }, true))).toBe(true)
      expect(parses(gen({ scalingFactor: 1.1 }, true))).toBe(true)
      expect(parses(gen({ costFactor: 0.5 }, true))).toBe(false)
      expect(parses(upg(0.75))).toBe(true)
      expect(parses(upg(1.25))).toBe(false)
      expect(parses(upg(1.25, true))).toBe(true)
      expect(parses(upg(0.75, true))).toBe(false)
    })

    it('rejects a factor of 1 either way, and a ref that mixes directions', () => {
      expect(parses(gen({ costFactor: 1 }))).toBe(false)
      expect(parses(upg(1, true))).toBe(false)
      expect(parses(gen({ costFactor: 0.5, scalingFactor: 1.1 }))).toBe(false)
      expect(parses(gen({ costFactor: 0.5, scalingFactor: 1.1 }, true))).toBe(false)
      expect(message(gen({ costFactor: 0.5, scalingFactor: 1.1 }))).toMatch(
        /split the discount and the markup into two refs/,
      )
    })

    it('rejects a generatorCost that sets no factor, and an implausible markup', () => {
      expect(parses(gen({}))).toBe(false)
      expect(parses(gen({}, true))).toBe(false)
      expect(parses(upg(2e6, true))).toBe(false)
      expect(parses(gen({ scalingFactor: 2e6 }, true))).toBe(false)
    })
  })

  describe('batteryStat', () => {
    const ref = (stat: string, op: string, value: number, drawback?: boolean) => ({
      type: 'batteryStat',
      stat,
      op,
      value,
      ...(drawback === undefined ? {} : { drawback }),
    })

    it('helps unflagged and hurts flagged, for every stat and op', () => {
      for (const stat of BATTERY_STATS) {
        const up = BATTERY_STAT_DIRECTION[stat] === 'increase'
        expect(parses(ref(stat, 'add', up ? 1 : -1))).toBe(true)
        expect(parses(ref(stat, 'mult', up ? 2 : 0.5))).toBe(true)
        expect(parses(ref(stat, 'add', up ? -1 : 1))).toBe(false)
        expect(parses(ref(stat, 'mult', up ? 0.5 : 2))).toBe(false)
        expect(parses(ref(stat, 'add', up ? -1 : 1, true))).toBe(true)
        expect(parses(ref(stat, 'mult', up ? 0.5 : 2, true))).toBe(true)
        expect(parses(ref(stat, 'add', up ? 1 : -1, true))).toBe(false)
      }
    })

    it('judges an add by sign alone, since it lands in the stat’s own unit', () => {
      // A capacity cut of 5 is a drawback, not a multiplier zeroed past -1.
      expect(parses(ref('maxCharge', 'add', -5, true))).toBe(true)
      expect(parses(ref('drainRate', 'add', -5))).toBe(true)
    })

    it('rejects a no-op and a mult at or below zero either way', () => {
      expect(parses(ref('factor', 'add', 0))).toBe(false)
      expect(parses(ref('factor', 'mult', 1, true))).toBe(false)
      expect(parses(ref('maxCharge', 'mult', 0, true))).toBe(false)
      expect(parses(ref('factor', 'mult', -2))).toBe(false)
    })
  })
})

describe('unlockPact effect', () => {
  /** Extend the test mode with an upgrade whose `unlockPact` effect names `pactId`. */
  function modeWithPactUpgrade(upgradeId: string, pactId: string): ModeDefinition {
    const base = getModeDefinition('test')
    const upgrade: UpgradeDefinition = {
      id: upgradeId,
      cost: [{ r0: { baseCost: 10 } }],
      purchaseLimit: 1,
      effects: [{ type: 'unlockPact', pact: pactId }],
    }
    return { ...base, upgrades: [...base.upgrades, upgrade] }
  }

  it('emits a pactUnlock output naming the pact', () => {
    const mode = getModeDefinition('test')
    expect(applyEffect({ type: 'unlockPact', pact: 'p0' }, createInitialState(mode), mode)).toEqual(
      { kind: 'pactUnlock', pact: 'p0' },
    )
  })

  it('is ignored by the production pipeline', () => {
    const base = getModeDefinition('test')
    const withEffect: ModeDefinition = {
      ...base,
      effects: [...(base.effects ?? []), { type: 'unlockPact', pact: 'p0' }],
    }
    const state = createInitialState(withEffect)
    expect(collectModifiers(state, withEffect)).toEqual(collectModifiers(state, base))
  })

  it('gates the pact on owning the unlocking upgrade (hidden by default)', () => {
    const mode = modeWithPactUpgrade('pact-unlock', 'p0')

    const locked = createInitialState(mode)
    expect(isPactUnlocked(locked, mode, 'p0')).toBe(false)
    expect(unlockedPacts(locked, mode)).toEqual([])

    const unlocked = createInitialState(mode)
    unlocked.upgrades['pact-unlock'] = 1
    expect(isPactUnlocked(unlocked, mode, 'p0')).toBe(true)
    expect(unlockedPacts(unlocked, mode)).toEqual(['p0'])
  })

  it('reports a pact no upgrade names as locked', () => {
    const mode = getModeDefinition('test')
    expect(isPactUnlocked(createInitialState(mode), mode, 'nope')).toBe(false)
  })
})

// ─── Unlock gates granted by the mode's starting effects ─────────────
//
// The unlock family is legal on both hosts (`DEFAULT_EFFECT_HOSTS`), so an unlock
// authored in a tree's `startingEffects` must actually grant — with no owning
// upgrade, it grants unconditionally for the whole round. Each case below pairs
// the grant with the un-granted baseline, so it can only pass because the
// mode-level effect was read (not because the gate defaults open).

describe('unlock gates granted by mode-level starting effects', () => {
  /**
   * The test mode with its own `startingEffects` cleared: the un-granted baseline. Its
   * upgrade gates are kept (they're what makes each gate start closed), but the
   * mode-level list is emptied so these tests assert the mechanism rather than
   * whatever the evolving tree happens to author there.
   */
  function baseline(): ModeDefinition {
    return { ...getModeDefinition('test'), effects: [] }
  }

  /** The baseline plus `refs` as its mode-level starting effects. */
  function withStarting(...refs: EffectRef[]): ModeDefinition {
    return { ...baseline(), effects: refs }
  }

  it('panelUnlock opens a panel an upgrade otherwise gates', () => {
    const base = baseline()
    // The test tree gates the generators panel behind an upgrade, so an empty
    // state must not see it — this is the case a mode-level grant has to change.
    expect(isPanelUnlocked(createInitialState(base), base, 'generators')).toBe(false)

    const mode = withStarting({ type: 'panelUnlock', panel: 'generators' })
    expect(isPanelUnlocked(createInitialState(mode), mode, 'generators')).toBe(true)
  })

  it('generatorUnlock opens a generator an upgrade otherwise gates', () => {
    const base = baseline()
    const gated = base.generators.find(
      (g) => !isGeneratorUnlocked(createInitialState(base), g, base),
    )
    expect(gated).toBeDefined()

    const mode = withStarting({ type: 'generatorUnlock', generator: gated!.id })
    const unlocked = mode.generators.find((g) => g.id === gated!.id)!
    expect(isGeneratorUnlocked(createInitialState(mode), unlocked, mode)).toBe(true)
  })

  it('systemUnlock activates click, which an upgrade otherwise gates', () => {
    const base = baseline()
    const locked = { ...createInitialState(base), upgrades: {} }
    expect(isClickUnlocked(locked, base)).toBe(false)

    const mode = withStarting({ type: 'systemUnlock', system: 'click' })
    expect(isClickUnlocked(locked, mode)).toBe(true)
  })

  it('systemUnlock activates the highlight battery, which is hidden by default', () => {
    // The battery is the inverse default (no grant → hidden), and it implies an
    // active highlight, so the mode has to grant both.
    const base = baseline()
    expect(isHighlightBatteryActive(createInitialState(base), base)).toBe(false)

    const mode = withStarting(
      { type: 'systemUnlock', system: 'highlight' },
      { type: 'systemUnlock', system: 'highlightBattery' },
    )
    expect(isHighlightBatteryActive(createInitialState(mode), mode)).toBe(true)
  })

  it('unlockAttack grants an attack and lists it as unlocked', () => {
    const base = baseline()
    expect(isAttackUnlocked(createInitialState(base), base, 'a0')).toBe(false)

    const mode = withStarting({ type: 'unlockAttack', attack: 'a0' })
    const state = createInitialState(mode)
    expect(isAttackUnlocked(state, mode, 'a0')).toBe(true)
    expect(unlockedAttacks(state, mode)).toContain('a0')
  })

  it('unlockPact grants a pact and lists it as unlocked', () => {
    const base = baseline()
    expect(isPactUnlocked(createInitialState(base), base, 'p0')).toBe(false)

    const mode = withStarting({ type: 'unlockPact', pact: 'p0' })
    const state = createInitialState(mode)
    expect(isPactUnlocked(state, mode, 'p0')).toBe(true)
    expect(unlockedPacts(state, mode)).toContain('p0')
  })

  it('accessEnemyData grants an intel key that is hidden by default', () => {
    const base = baseline()
    expect(hasEnemyDataAccess(createInitialState(base), base, 'peakCps')).toBe(false)

    const mode = withStarting({ type: 'accessEnemyData', data: 'peakCps' })
    expect(hasEnemyDataAccess(createInitialState(mode), mode, 'peakCps')).toBe(true)
  })

  it('grants for the whole round — ownership never revokes a mode-level unlock', () => {
    const mode = withStarting({ type: 'panelUnlock', panel: 'generators' })
    const state = createInitialState(mode)
    // Nothing owned, everything owned: a grant with no owner is unconditional.
    expect(isPanelUnlocked(state, mode, 'generators')).toBe(true)
    for (const u of mode.upgrades) state.upgrades[u.id] = 1
    expect(isPanelUnlocked(state, mode, 'generators')).toBe(true)
  })

  it('leaves an unrelated gate of the same effect type closed', () => {
    // A mode-level grant must open only the key it names.
    const mode = withStarting({ type: 'panelUnlock', panel: 'somewhere-else' })
    expect(isPanelUnlocked(createInitialState(mode), mode, 'generators')).toBe(false)
  })
})

// ─── Multi-modifier array routing through collectModifiers ───────────

describe('collectModifiers routes multi-modifier effects', () => {
  const sumAdditive = (mods: readonly Modifier[], field: string): number =>
    mods.filter((m) => m.field === field && m.stage === 'additive').reduce((s, m) => s + m.value, 0)

  it('folds a synergy effect that returns several modifiers into generator output', () => {
    const base = getModeDefinition('test')
    const [g0, g1] = base.generators.map((g) => g.id)
    const g1Resource = producedResource(base.generators[1])!

    const withEffect: ModeDefinition = {
      ...base,
      effects: [...(base.effects ?? []), { type: 'lowerTierBoost', perUnit: 1 }],
    }
    const boosted = createInitialState(withEffect)
    boosted.generators[g0] = 1
    boosted.generators[g1] = 1
    const boostedMods = collectModifiers(boosted, withEffect)

    const baseline = createInitialState(base)
    baseline.generators[g0] = 1
    baseline.generators[g1] = 1
    const baselineMods = collectModifiers(baseline, base)

    // g1 gains ×(1 + 1·1) = ×2, so its production resource output strictly increases.
    expect(sumAdditive(boostedMods, g1Resource)).toBeGreaterThan(
      sumAdditive(baselineMods, g1Resource),
    )
  })
})

// ─── relativeModifier effect ─────────────────────────────────────────

describe('relativeModifier effect', () => {
  function applyRel(ref: EffectRef, mutate?: (s: PlayerState) => void): unknown {
    const mode = getModeDefinition('test')
    const state = createInitialState(mode)
    mutate?.(state)
    return applyEffect(ref, state, mode)
  }

  it('additive: feeds source × factor (factor defaults to 1)', () => {
    expect(
      applyRel(
        {
          type: 'relativeModifier',
          source: 'resource:r0',
          field: 'clickIncome',
          stage: 'additive',
        },
        (s) => {
          s.resources.r0 = 40
        },
      ),
    ).toEqual({ stage: 'additive', field: 'clickIncome', value: 40 })

    expect(
      applyRel(
        {
          type: 'relativeModifier',
          source: 'resource:r0',
          field: 'clickIncome',
          stage: 'additive',
          factor: 0.5,
        },
        (s) => {
          s.resources.r0 = 40
        },
      ),
    ).toEqual({ stage: 'additive', field: 'clickIncome', value: 20 })
  })

  it('increased: feeds the bare fraction source × factor', () => {
    expect(
      applyRel(
        {
          type: 'relativeModifier',
          source: 'resource:r0',
          field: 'r1',
          stage: 'increased',
          factor: 0.01,
        },
        (s) => {
          s.resources.r0 = 30
        },
      ),
    ).toEqual({ stage: 'increased', field: 'r1', value: 0.3 })
  })

  it('multiplicative: feeds 1 + source × factor (so 0 source is a no-op, not a wipe)', () => {
    expect(
      applyRel(
        {
          type: 'relativeModifier',
          source: 'resource:r0',
          field: 'r1',
          stage: 'multiplicative',
          factor: 0.1,
        },
        (s) => {
          s.resources.r0 = 30
        },
      ),
    ).toEqual({ stage: 'multiplicative', field: 'r1', value: 4 })
  })

  it('reads meta:peakCps as a source (peak-CPS click bonus)', () => {
    expect(
      applyRel(
        {
          type: 'relativeModifier',
          source: 'meta:peakCps',
          field: 'clickIncome',
          stage: 'additive',
        },
        (s) => {
          s.meta.peakCps = 13
        },
      ),
    ).toEqual({ stage: 'additive', field: 'clickIncome', value: 13 })
  })

  it('is inactive (null) when the source is non-positive', () => {
    expect(
      applyRel(
        {
          type: 'relativeModifier',
          source: 'resource:r0',
          field: 'clickIncome',
          stage: 'additive',
        },
        (s) => {
          s.resources.r0 = 0
        },
      ),
    ).toBeNull() // empty stockpile → inactive
    expect(
      applyRel({
        type: 'relativeModifier',
        source: 'meta:peakCps',
        field: 'clickIncome',
        stage: 'additive',
      }),
    ).toBeNull() // no peakCps in meta
  })

  it('rejects malformed params (unknown key / bad stage)', () => {
    const mode = getModeDefinition('test')
    const state = createInitialState(mode)
    expect(() =>
      applyEffect(
        { type: 'relativeModifier', source: 'resource:r0', field: 'clickIncome', stage: 'whoops' },
        state,
        mode,
      ),
    ).toThrow()
    expect(() =>
      applyEffect(
        {
          type: 'relativeModifier',
          source: 'resource:r0',
          field: 'clickIncome',
          stage: 'additive',
          extra: 1,
        },
        state,
        mode,
      ),
    ).toThrow()
  })

  it('rejects a non-positive factor on either stage but accepts a positive one', () => {
    for (const stage of ['additive', 'multiplicative'] as const) {
      for (const factor of [0, -1]) {
        expect(() =>
          applyRel({ type: 'relativeModifier', source: 'resource:r0', field: 'r0', stage, factor }),
        ).toThrow(/factor/u)
      }
    }
    expect(
      applyRel(
        {
          type: 'relativeModifier',
          source: 'resource:r0',
          field: 'clickIncome',
          stage: 'additive',
          factor: 2,
        },
        (s) => {
          s.resources.r0 = 10
        },
      ),
    ).toEqual({ stage: 'additive', field: 'clickIncome', value: 20 })
  })

  describe('sold-count sources', () => {
    const sold = (source: string, mutate?: (s: PlayerState) => void): unknown =>
      applyRel(
        { type: 'relativeModifier', source, field: 'r1', stage: 'multiplicative', factor: 0.02 },
        mutate,
      )
    const twoGenerators = (s: PlayerState): void => {
      s.generatorSales = { g0: { sold: 3, refunded: 30 }, g3: { sold: 2, refunded: 900 } }
    }

    it('is inactive before anything is sold', () => {
      expect(sold('sales:sold')).toBeNull()
      expect(sold('sales:sold:g0')).toBeNull()
    })

    it('sales:sold counts copies across every generator', () => {
      expect(sold('sales:sold', twoGenerators)).toEqual({
        stage: 'multiplicative',
        field: 'r1',
        value: 1 + 5 * 0.02,
      })
    })

    it('sales:sold:<gen> counts only that generator', () => {
      expect(sold('sales:sold:g3', twoGenerators)).toEqual({
        stage: 'multiplicative',
        field: 'r1',
        value: 1 + 2 * 0.02,
      })
      expect(sold('sales:sold:g1', twoGenerators)).toBeNull()
    })

    // g0–g2 are paid (and refund) in r1, g3 in r0.
    it('sales:refunded:<res> sums only the generators paid in that resource', () => {
      expect(sold('sales:refunded:r1', twoGenerators)).toEqual({
        stage: 'multiplicative',
        field: 'r1',
        value: 1 + 30 * 0.02,
      })
      expect(sold('sales:refunded:r0', twoGenerators)).toEqual({
        stage: 'multiplicative',
        field: 'r1',
        value: 1 + 900 * 0.02,
      })
    })

    it('sales:refunded:<gen> reads one generator', () => {
      expect(sold('sales:refunded:g3', twoGenerators)).toEqual({
        stage: 'multiplicative',
        field: 'r1',
        value: 1 + 900 * 0.02,
      })
      expect(sold('sales:refunded:g1', twoGenerators)).toBeNull()
      expect(sold('sales:refunded:r0')).toBeNull()
    })

    it('follows real sells through applyGeneratorSell', () => {
      expect(
        sold('sales:sold:g0', (s) => {
          s.generators.g0 = 4
          const mode = getModeDefinition('test')
          applyGeneratorSell(s, 'g0', mode)
          applyGeneratorSell(s, 'g0', mode)
        }),
      ).toEqual({ stage: 'multiplicative', field: 'r1', value: 1 + 2 * 0.02 })
    })
  })

  describe('steps', () => {
    const owned = (count: number, params: Partial<EffectRef> = {}): unknown =>
      applyRel(
        {
          type: 'relativeModifier',
          source: 'generators',
          field: 'r1',
          stage: 'increased',
          factor: 0.1,
          step: 10,
          ...params,
        },
        (s) => {
          s.generators.g0 = count
        },
      )

    it('pays once per full step and holds in between', () => {
      expect(owned(9)).toBeNull()
      expect(owned(10)).toEqual({ stage: 'increased', field: 'r1', value: 0.1 })
      expect(owned(19)).toEqual({ stage: 'increased', field: 'r1', value: 0.1 })
      expect(owned(25)).toEqual({ stage: 'increased', field: 'r1', value: 0.2 })
    })

    it('counts steps before the multiplicative 1 + …', () => {
      expect(owned(30, { stage: 'multiplicative' })).toEqual({
        stage: 'multiplicative',
        field: 'r1',
        value: 1 + 3 * 0.1,
      })
    })

    it('defaults to a step of 1, which drops a fractional source’s fraction', () => {
      const peak = (cps: number): unknown =>
        applyRel(
          {
            type: 'relativeModifier',
            source: 'meta:peakCps',
            field: 'clickIncome',
            stage: 'additive',
          },
          (s) => {
            s.meta.peakCps = cps
          },
        )
      expect(peak(3.7)).toEqual({ stage: 'additive', field: 'clickIncome', value: 3 })
      expect(peak(0.9)).toBeNull()
    })

    it('rejects a non-positive step', () => {
      for (const step of [0, -10]) expect(() => owned(10, { step })).toThrow(/step/u)
    })
  })

  describe('owned-copy and upgrade-level sources', () => {
    const read = (source: string, mutate?: (s: PlayerState) => void): unknown =>
      applyRel(
        { type: 'relativeModifier', source, field: 'r1', stage: 'increased', factor: 0.01 },
        mutate,
      )
    const owning = (s: PlayerState): void => {
      s.generators = { ...s.generators, g0: 4, g2: 3 }
      s.upgrades = { ...s.upgrades, uX: 5 }
    }

    it('generator:<gen> reads copies of that generator owned', () => {
      expect(read('generator:g0', owning)).toEqual({ stage: 'increased', field: 'r1', value: 0.04 })
      expect(read('generator:g1', owning)).toBeNull()
    })

    it('generators sums copies owned across every generator', () => {
      expect(read('generators', owning)).toEqual({ stage: 'increased', field: 'r1', value: 0.07 })
    })

    it('upgrade:<id> reads the upgrade level', () => {
      expect(read('upgrade:uX', owning)).toEqual({ stage: 'increased', field: 'r1', value: 0.05 })
      expect(read('upgrade:uX')).toBeNull()
    })

    it('grows with the level of the upgrade that carries it', () => {
      const base = getModeDefinition('test')
      const def: ModeDefinition = {
        ...base,
        upgrades: [
          ...base.upgrades,
          {
            id: 'uSelf',
            cost: [{ r0: { baseCost: 10 } }],
            purchaseLimit: 5,
            effects: [
              {
                type: 'relativeModifier',
                source: 'upgrade:uSelf',
                field: 'clickIncome',
                stage: 'additive',
                factor: 2,
              },
            ],
          },
        ],
      }
      const s = createInitialState(def)
      s.upgrades.uSelf = 3
      expect(collectModifiers(s, def)).toContainEqual({
        stage: 'additive',
        field: 'clickIncome',
        value: 6,
      })
    })
  })

  it('feeds a stockpile-relative bonus through collectModifiers when owned', () => {
    const base = getModeDefinition('test')
    const customUpgrade: UpgradeDefinition = {
      id: 'uRel',
      cost: [{ r0: { baseCost: 10 } }],
      purchaseLimit: 1,
      effects: [
        {
          type: 'relativeModifier',
          source: 'resource:r0',
          field: 'clickIncome',
          stage: 'additive',
          factor: 2,
        },
      ],
    }
    const def: ModeDefinition = { ...base, upgrades: [...base.upgrades, customUpgrade] }

    const owned = createInitialState(def)
    owned.upgrades.uRel = 1
    owned.resources.r0 = 25
    expect(collectModifiers(owned, def)).toContainEqual({
      stage: 'additive',
      field: 'clickIncome',
      value: 50,
    })
  })
})

// ─── relativeModifier validation (mode-aware catalog) ────────────────

describe('relativeModifier mode validation', () => {
  function withUpgrade(effect: EffectRef): ModeDefinition {
    const base = getModeDefinition('test')
    const u: UpgradeDefinition = {
      id: 'uBad',
      category: base.upgrades[0].category,
      cost: [{ r0: { baseCost: 1 } }],
      purchaseLimit: 1,
      effects: [effect],
    }
    // Flavor validation runs first, so give every flavor an entry for the
    // test upgrade — otherwise it trips before the relativeModifier check.
    const flavors = base.flavors.map((f) => ({
      ...f,
      upgrades: [...f.upgrades, { id: 'uBad', name: 'Bad', icon: '?', description: '' }],
    }))
    return { ...base, upgrades: [...base.upgrades, u], flavors }
  }

  it('accepts catalog source/field keys', () => {
    expect(() => {
      validateModeDefinition(
        'test',
        withUpgrade({
          type: 'relativeModifier',
          source: 'resource:r1',
          field: 'g0',
          stage: 'additive',
        }),
      )
    }).not.toThrow()
  })

  it('throws on an unknown source', () => {
    expect(() => {
      validateModeDefinition(
        'test',
        withUpgrade({
          type: 'relativeModifier',
          source: 'resource:r9',
          field: 'clickIncome',
          stage: 'additive',
        }),
      )
    }).toThrow(/unknown source 'resource:r9'/u)
  })

  it('accepts a sold-count source and rejects one naming an unknown generator', () => {
    const ref = (source: string): EffectRef => ({
      type: 'relativeModifier',
      source,
      field: 'r0',
      stage: 'multiplicative',
      factor: 0.01,
    })
    expect(() => {
      validateModeDefinition('test', withUpgrade(ref('sales:sold')))
    }).not.toThrow()
    expect(() => {
      validateModeDefinition('test', withUpgrade(ref('sales:sold:g3')))
    }).not.toThrow()
    expect(() => {
      validateModeDefinition('test', withUpgrade(ref('sales:sold:g99')))
    }).toThrow(/unknown source 'sales:sold:g99'/u)
  })

  it('accepts owned-copy and upgrade-level sources and rejects unknown ids', () => {
    const base = getModeDefinition('test')
    const check = (source: string): void => {
      validateModeDefinition(
        'test',
        withUpgrade({ type: 'relativeModifier', source, field: 'r0', stage: 'increased' }),
      )
    }
    for (const source of [
      'generators',
      'generator:g0',
      `upgrade:${base.upgrades[0].id}`,
      'upgrade:uBad',
    ])
      expect(() => {
        check(source)
      }).not.toThrow()
    expect(() => {
      check('generator:g99')
    }).toThrow(/unknown source 'generator:g99'/u)
    expect(() => {
      check('upgrade:nope')
    }).toThrow(/unknown source 'upgrade:nope'/u)
    // The whole-scope upgrade total isn't offered as a source.
    expect(() => {
      check('upgrades')
    }).toThrow(/unknown source 'upgrades'/u)
  })

  it('accepts refund sources and rejects an unknown suffix', () => {
    const check = (source: string): void => {
      validateModeDefinition(
        'test',
        withUpgrade({
          type: 'relativeModifier',
          source,
          field: 'r0',
          stage: 'multiplicative',
          factor: 0.0001,
        }),
      )
    }
    expect(() => {
      check('sales:refunded:r1')
    }).not.toThrow()
    expect(() => {
      check('sales:refunded:g2')
    }).not.toThrow()
    expect(() => {
      check('sales:refunded:r9')
    }).toThrow(/unknown source 'sales:refunded:r9'/u)
  })

  it('rejects a generator id equal to a resource key', () => {
    const base = getModeDefinition('test')
    // A fresh generator, kept in every flavor so flavor validation doesn't trip first.
    const def: ModeDefinition = {
      ...base,
      generators: [
        ...base.generators,
        { id: 'r1', cost: { r0: { baseCost: 1 } }, production: { resource: 'r0', rate: 1 } },
      ],
      flavors: base.flavors.map((f) => ({
        ...f,
        generators: [...f.generators, { id: 'r1', name: 'Shadow', icon: '?' }],
      })),
    }
    expect(() => {
      validateModeDefinition('test', def)
    }).toThrow(/collides with a resource key/u)
  })

  it('throws on an unknown target field', () => {
    expect(() => {
      validateModeDefinition(
        'test',
        withUpgrade({
          type: 'relativeModifier',
          source: 'meta:peakCps',
          field: 'nope',
          stage: 'additive',
        }),
      )
    }).toThrow(/unknown field 'nope'/u)
  })
})

// ─── production-field validation (baseModifier) ───────────────────────

describe('production field mode validation', () => {
  function withUpgrade(effect: EffectRef): ModeDefinition {
    const base = getModeDefinition('test')
    const u: UpgradeDefinition = {
      id: 'uProd',
      category: base.upgrades[0].category,
      cost: [{ r0: { baseCost: 1 } }],
      purchaseLimit: 1,
      effects: [effect],
    }
    const flavors = base.flavors.map((f) => ({
      ...f,
      upgrades: [...f.upgrades, { id: 'uProd', name: 'Prod', icon: '?', description: '' }],
    }))
    return { ...base, upgrades: [...base.upgrades, u], flavors }
  }

  it('accepts a base-producer field (bK)', () => {
    expect(() => {
      validateModeDefinition(
        'test',
        withUpgrade({ type: 'baseModifier', field: 'b0', stage: 'additive', value: 1 }),
      )
    }).not.toThrow()
  })

  it('throws on an out-of-range base-producer field', () => {
    expect(() => {
      validateModeDefinition(
        'test',
        withUpgrade({ type: 'baseModifier', field: 'b9', stage: 'additive', value: 1 }),
      )
    }).toThrow(/baseModifier targets unknown production field 'b9'/u)
  })

  it('throws on a baseModifier targeting an unknown field', () => {
    expect(() => {
      validateModeDefinition(
        'test',
        withUpgrade({ type: 'baseModifier', field: 'nope', stage: 'additive', value: 1 }),
      )
    }).toThrow(/baseModifier targets unknown production field 'nope'/u)
  })

  it('accepts the aggregate target fields (allResources / allGenerators)', () => {
    for (const field of ['allResources', 'allGenerators']) {
      expect(() => {
        validateModeDefinition(
          'test',
          withUpgrade({ type: 'baseModifier', field, stage: 'additive', value: 1 }),
        )
      }).not.toThrow()
    }
  })

  it('throws when a resource id collides with an aggregate sentinel', () => {
    const base = getModeDefinition('test')
    const def: ModeDefinition = {
      ...base,
      resources: [...base.resources, 'allResources'],
      flavors: base.flavors.map((f) => ({
        ...f,
        resources: [...f.resources, { key: 'allResources', displayName: 'X', icon: '?' }],
      })),
    }
    expect(() => {
      validateModeDefinition('test', def)
    }).toThrow(/aggregate-target sentinel/u)
  })

  it('throws when a generator id collides with an aggregate sentinel', () => {
    const base = getModeDefinition('test')
    const def: ModeDefinition = {
      ...base,
      generators: [
        ...base.generators,
        {
          id: 'allGenerators',
          cost: { r0: { baseCost: 1 } },
          production: { resource: 'r0', rate: 1 },
        },
      ],
      flavors: base.flavors.map((f) => ({
        ...f,
        generators: [...f.generators, { id: 'allGenerators', name: 'X', icon: '?' }],
      })),
    }
    expect(() => {
      validateModeDefinition('test', def)
    }).toThrow(/aggregate-target sentinel/u)
  })

  it('throws on a mode-level baseModifier targeting an unknown field', () => {
    const base = getModeDefinition('test')
    const def: ModeDefinition = {
      ...base,
      effects: [
        ...(base.effects ?? []),
        { type: 'baseModifier', stage: 'additive', field: 'b9', value: 1 },
      ],
    }
    expect(() => {
      validateModeDefinition('test', def)
    }).toThrow(/mode-level baseModifier targets unknown production field 'b9'/u)
  })

  it('throws when a generator id collides with the base-producer namespace', () => {
    const base = getModeDefinition('test')
    // Append a fresh generator whose id shadows the `bK` field namespace. Kept
    // in sync across every flavor so flavor validation doesn't trip first.
    const def: ModeDefinition = {
      ...base,
      generators: [
        ...base.generators,
        { id: 'b0', cost: { r0: { baseCost: 1 } }, production: { resource: 'r0', rate: 1 } },
      ],
      flavors: base.flavors.map((f) => ({
        ...f,
        generators: [...f.generators, { id: 'b0', name: 'Shadow', icon: '?' }],
      })),
    }
    expect(() => {
      validateModeDefinition('test', def)
    }).toThrow(/collides with the base-producer field namespace/u)
  })
})

describe('accessEnemyData mode validation', () => {
  // Build a test-mode variant whose extra upgrade reveals `data`, with a matching
  // flavor upgrade entry so flavor validation doesn't trip before the intel
  // checks.
  function withAccess(data: string): ModeDefinition {
    const base = getModeDefinition('test')
    const u: UpgradeDefinition = {
      id: 'uIntel',
      category: base.upgrades[0].category,
      cost: [{ r0: { baseCost: 1 } }],
      purchaseLimit: 1,
      effects: [{ type: 'accessEnemyData', data }],
    }
    const flavors = base.flavors.map((f) => ({
      ...f,
      upgrades: [...f.upgrades, { id: 'uIntel', name: 'Intel', icon: '?', description: '' }],
    }))
    return { ...base, upgrades: [...base.upgrades, u], flavors }
  }

  it('accepts the non-resource peak-CPS intel key', () => {
    expect(() => {
      validateModeDefinition('test', withAccess('peakCps'))
    }).not.toThrow()
  })

  it('throws on an unknown resource key', () => {
    expect(() => {
      validateModeDefinition('test', withAccess('r9'))
    }).toThrow(/unknown resource 'r9'/u)
  })

  it('throws if a resource key collides with a reserved intel key', () => {
    const base = getModeDefinition('test')
    const def: ModeDefinition = {
      ...base,
      resources: [...base.resources, 'peakCps'],
      flavors: base.flavors.map((f) => ({
        ...f,
        resources: [...f.resources, { key: 'peakCps', displayName: 'X', icon: '?' }],
      })),
    }
    expect(() => {
      validateModeDefinition('test', def)
    }).toThrow(/collides with a reserved/u)
  })
})

// ─── addressable-field catalog (shared by apply, validator, editor) ───

describe('addressable-field catalog', () => {
  it('builds source keys from stockpiles, peak CPS, owned copies, upgrade levels, and sales', () => {
    expect(addressableSourcesFor(['r0', 'r1'], ['u0'], ['g0', 'g1'])).toEqual([
      { key: 'resource:r0', label: 'r0 (stockpile)' },
      { key: 'resource:r1', label: 'r1 (stockpile)' },
      { key: 'meta:peakCps', label: 'Peak CPS' },
      { key: 'generators', label: 'Generators owned (all)' },
      { key: 'generator:g0', label: 'g0 (owned)' },
      { key: 'generator:g1', label: 'g1 (owned)' },
      { key: 'upgrade:u0', label: 'u0 (level)' },
      { key: 'sales:sold', label: 'Generators sold (all)' },
      { key: 'sales:sold:g0', label: 'g0 sold' },
      { key: 'sales:sold:g1', label: 'g1 sold' },
      { key: 'sales:refunded:r0', label: 'r0 refunded (all generators)' },
      { key: 'sales:refunded:r1', label: 'r1 refunded (all generators)' },
      { key: 'sales:refunded:g0', label: 'g0 refunded' },
      { key: 'sales:refunded:g1', label: 'g1 refunded' },
    ])
  })

  it('omits the generator sources when a mode has no generators', () => {
    const keys = addressableSourcesFor(['r0'], [], []).map((f) => f.key)
    expect(keys).toEqual(['resource:r0', 'meta:peakCps'])
  })

  it('builds target keys from special fields, resource rates, and generators', () => {
    expect(addressableTargetsFor(['r0'], ['g0', 'g1'])).toEqual([
      { key: 'clickIncome', label: 'Click income' },
      { key: 'r0', label: 'r0 (rate)' },
      { key: 'b0', label: 'r0 (base producer)' },
      { key: 'g0', label: 'g0 (output)' },
      { key: 'g1', label: 'g1 (output)' },
      { key: 'allResources', label: 'All resources (rate)' },
      { key: 'allGenerators', label: 'All generators (output)' },
    ])
  })

  it('builds enemy-debuff target keys from click income, the highlight factor, and rates', () => {
    expect(enemyDebuffTargetsFor(['r0', 'r1'])).toEqual([
      { key: 'clickIncome', label: 'Click income' },
      { key: HIGHLIGHT_FACTOR_TARGET, label: 'Highlight factor' },
      { key: 'r0', label: 'r0 (rate)' },
      { key: 'r1', label: 'r1 (rate)' },
    ])
  })

  // The two catalogs overlap rather than nest. Generator and base-producer
  // targets are debuffable by nothing (a debuff merges in after generator output
  // has been folded into rates); the highlight factor is debuff-only, since it
  // names no pipeline field at all and is resolved against the victim instead.
  it('overlaps the full catalog everywhere except the virtual highlight target', () => {
    const full = addressableTargetsFor(['r0', 'r1'], ['g0'])
    for (const target of enemyDebuffTargetsFor(['r0', 'r1'])) {
      if (target.key === HIGHLIGHT_FACTOR_TARGET) expect(full).not.toContainEqual(target)
      else expect(full).toContainEqual(target)
    }
    expect(full.map((f) => f.key)).not.toContain(HIGHLIGHT_FACTOR_TARGET)
  })

  it('omits allGenerators when a mode has no generators', () => {
    const keys = addressableTargetsFor(['r0'], []).map((f) => f.key)
    expect(keys).toContain('allResources')
    expect(keys).not.toContain('allGenerators')
  })

  it('the mode-level helpers delegate to the primitive ones', () => {
    const mode = getModeDefinition('test')
    expect(addressableSources(mode)).toEqual(
      addressableSourcesFor(
        mode.resources,
        mode.upgrades.map((u) => u.id),
        mode.generators.map((g) => g.id),
      ),
    )
    expect(addressableTargets(mode)).toEqual(
      addressableTargetsFor(
        mode.resources,
        mode.generators.map((g) => g.id),
      ),
    )
    expect(enemyDebuffTargets(mode)).toEqual(enemyDebuffTargetsFor(mode.resources))
  })
})

// ─── idler tree wiring (the upgrades that use relativeModifier) ───────

describe('idler relativeModifier upgrades', () => {
  const mode = getModeDefinition(DEFAULT_MODE)

  it('be-mr-bank gives +1% r0 base production per 1000 r0 held (multiplicative)', () => {
    const s = createInitialState(mode)
    s.upgrades['be-mr-bank'] = 1
    s.resources.r0 = 50_000 // 1 + 50000 * 0.00001 = 1.5
    expect(collectModifiers(s, mode)).toContainEqual({
      stage: 'multiplicative',
      field: 'b0',
      value: 1.5,
    })
  })

  it('be-sr-bank gives +1% r1 base production per 1000 r1 held (multiplicative)', () => {
    const s = createInitialState(mode)
    s.upgrades['be-sr-bank'] = 1
    s.resources.r1 = 100_000 // 1 + 100000 * 0.00001 = 2
    expect(collectModifiers(s, mode)).toContainEqual({
      stage: 'multiplicative',
      field: 'b1',
      value: 2,
    })
  })

  it('sc-pcps adds peak CPS to click income (additive)', () => {
    const s = createInitialState(mode)
    s.upgrades['sc-pcps'] = 1
    s.meta.peakCps = 9
    expect(collectModifiers(s, mode)).toContainEqual({
      stage: 'additive',
      field: 'clickIncome',
      value: 9,
    })
  })

  it('a bank bonus is inert with an empty stockpile', () => {
    const s = createInitialState(mode)
    s.upgrades['be-mr-bank'] = 1
    s.resources.r0 = 0
    expect(
      collectModifiers(s, mode).some((m) => m.stage === 'multiplicative' && m.field === 'r0'),
    ).toBe(false)
  })
})

// ─── idler tree wiring (the sell upgrades) ────────────────────────────

describe('idler sell upgrades', () => {
  const mode = getModeDefinition(DEFAULT_MODE)

  /** A player owning `g0` and `g3` copies and the given sell upgrades. */
  function seller(upgrades: Record<string, number>): PlayerState {
    const s = createInitialState(mode)
    s.upgrades = { ...s.upgrades, 'g1-g2': 1, 'g3-g4': 1, ...upgrades }
    s.generators = { ...s.generators, g0: 5, g3: 5 }
    return s
  }

  it('gs-refund raises the refund 10 points per level, to the tree cap', () => {
    expect(getGeneratorRefundRate(seller({ 'gs-refund': 1 }), mode, 'g0')).toBeCloseTo(0.6)
    expect(getGeneratorRefundRate(seller({ 'gs-refund': 3 }), mode, 'g3')).toBeCloseTo(0.8)
  })

  it('gs-surge adds +1 click income per sale for 10 s', () => {
    const s = seller({ 'gs-refund': 1, 'gs-surge': 1 })
    applyGeneratorSell(s, 'g0', mode)
    applyGeneratorSell(s, 'g0', mode)
    expect(collectModifiers(s, mode)).toContainEqual({
      stage: 'additive',
      field: 'clickIncome',
      value: 2,
    })
  })

  it('gs-reinvest gives +1% wood rate per 100 ale refunded', () => {
    const s = seller({ 'gs-refund': 1, 'gs-reinvest': 1 })
    s.generatorSales = { g0: { sold: 4, refunded: 2_500 } }
    expect(collectModifiers(s, mode)).toContainEqual({
      stage: 'multiplicative',
      field: 'r0',
      value: 1.25,
    })
  })

  it('gs-flip gives +2% ale rate per Tavern sold', () => {
    const s = seller({ 'gs-refund': 1, 'gs-flip': 1 })
    applyGeneratorSell(s, 'g3', mode)
    applyGeneratorSell(s, 'g3', mode)
    applyGeneratorSell(s, 'g0', mode) // not a Tavern: ignored
    expect(collectModifiers(s, mode)).toContainEqual({
      stage: 'multiplicative',
      field: 'r1',
      value: 1.04,
    })
  })
})
