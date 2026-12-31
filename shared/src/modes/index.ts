import type { LayerAccumulator, Modifier } from '../modifiers/types.js'
import { accumulate, computePassiveRates, freshLayer, layerFactor } from '../modifiers/pipeline.js'
import {
  ALL_GENERATORS_FIELD,
  ALL_RESOURCES_FIELD,
  HIGHLIGHTED_FIELD,
  INCOMING_CLICK_INCOME_FIELD,
} from '../modifiers/types.js'
import type {
  AttackDefinition,
  Condition,
  EffectRef,
  EnemyCostFactor,
  GameMode,
  GeneratorDefinition,
  Goal,
  GoalChoice,
  Grant,
  PlayerState,
  PurchaseLock,
  PurchaseTarget,
  QuickGoal,
  RandomGoalChoice,
  UpgradeDefinition,
} from '../types.js'
import type { ModeDefinition, ModeFlavor } from './types.js'
import {
  CONDITIONAL_EFFECT,
  conditionProgress,
  conditionTarget,
  isCountCondition,
  isMilestoneCondition,
  setProductionProbe,
  type ConditionalParams,
  type ConditionProgress,
} from '../conditions.js'
import { readHighlight } from '../highlight.js'
import {
  BATTERY_DEFAULTS,
  BATTERY_FLOORS,
  BATTERY_STATS,
  batteryFactor,
} from '../highlight-battery.js'
// `attacks.ts` imports `isAttackUnlocked` from here in turn; the cycle is safe
// because neither module reads the other at load time, only inside functions.
import { ATTACK_STATS, attackStatsFor, collectAttackParams } from '../attacks.js'
import { scaleCostFactor, scaleDebuffValue } from '../modifiers/value-guard.js'
import { recordPurchaseTime } from '../game-clock.js'
import { countUpgradeBought } from '../counts.js'
import { isTimeEffectType, timedUpgradeIds } from '../time-bonus.js'
import { getPrerequisiteUpgradeIds, validateUpgradePrerequisites } from '../prerequisites.js'
import { validateUpgradeChoiceGroups } from '../upgrade-groups.js'
import { getUpgradeNextCost, upgradeCostFactors } from '../upgrade-costs.js'
import { isMaxed, validateUpgradeLimits } from '../upgrade-limit.js'
import { anchorGeneratorCurves, collectGeneratorCostFactors } from '../generators.js'
import {
  MIN_TARGET_SCORE,
  MAX_TARGET_SCORE,
  MIN_ROUND_DURATION_SEC,
  MAX_ROUND_DURATION_SEC,
} from '../game-config.js'
// Importing from the effects barrel ensures seed effects are registered
// whenever `collectModifiers` is reachable (incl. tests that import this module).
import {
  applyEffect,
  conditionalParamsOf,
  effectHosts,
  forEachHeldEffectOutput,
  forEachHeldEffectSource,
  isDynamicEffect,
  isEffectAllowedOn,
  isPartnerDirectedEffect,
  normalizeEffectOutputs,
  prepareEffect,
} from '../effects/index.js'
import {
  addressableSources,
  addressableTargets,
  ENEMY_STAT_SCORE_KEY,
  enemyDebuffTargets,
  enemyStatKeys,
  HIGHLIGHT_FACTOR_TARGET,
  NON_RESOURCE_INTEL_KEYS,
  parsePurchaseTarget,
  purchaseTargets,
  RESERVED_TARGET_KEYS,
  enemyDataResourceKey,
} from '../effects/index.js'
import type { BaseModifierOutput, EffectHost, EffectOutput } from '../effects/index.js'
import {
  allAttackIds,
  allPactIds,
  attackGate,
  enemyDataGate,
  isGranted,
  isHighlightActive,
  isHighlightOnClicks,
  pactGate,
  panelGate,
} from '../unlock-gates.js'

// ─── Validation ──────────────────────────────────────────────────────

/** How each effect host reads in an authoring error message. */
const HOST_LABELS: Record<EffectHost, string> = {
  mode: 'the mode',
  upgrade: 'an upgrade',
  passiveAttack: 'a passive attack',
  activeAttack: 'an active attack',
  passivePact: 'a passive pact',
  activePact: 'an active pact',
  perk: 'a perk',
  milestone: 'a milestone',
  conditional: 'a conditional effect',
}

/**
 * The effect types whose outputs the enemy-debuff collectors gather — and so
 * the ones that, on an active attack, consume its `durationSec` window. The
 * authoring-side twin of `isDebuffOutput` (which judges the *output*): the
 * validator sees refs, not outputs, and must not run effects to judge them.
 */
const DEBUFF_EFFECT_TYPES: ReadonlySet<string> = new Set([
  'enemyProductionModifier',
  'enemyCostModifier',
  'enemyPurchaseLock',
])

/**
 * The active-attack effect types with no magnitude for the attacker's `power`
 * to scale: a purchase lock (its lever is `duration`) and a highlight shift (a
 * move has no size).
 */
const SIZELESS_EFFECT_TYPES: ReadonlySet<string> = new Set([
  'enemyPurchaseLock',
  'shiftEnemyHighlight',
])

/** The debuff effect types as they read in an authoring error message. */
const DEBUFF_EFFECT_NAMES = [...DEBUFF_EFFECT_TYPES].join(' / ')

/**
 * Validate that a single flavor's display data covers exactly the mode's
 * mechanics (same resource keys, an entry per upgrade/generator, no orphans).
 * Every flavor must satisfy this independently, so players on different flavors
 * see consistent UI for the same shared simulation.
 */
function validateFlavor(id: string, def: ModeDefinition, f: ModeFlavor): void {
  const where = `flavor '${f.id}'`

  // Resource keys must match exactly (same set, same count)
  const mechKeys = new Set(def.resources)
  const flavorKeys = new Set(f.resources.map((r) => r.key))
  if (mechKeys.size !== flavorKeys.size || ![...mechKeys].every((k) => flavorKeys.has(k)))
    throw new Error(`[${id}] ${where}: resources keys don't match mode.resources`)

  // Every mechanical upgrade must have a flavor entry
  for (const u of def.upgrades) {
    if (!f.upgrades.some((fu) => fu.id === u.id))
      throw new Error(`[${id}] ${where}: missing flavor for upgrade '${u.id}'`)
  }

  // Every mechanical generator must have a flavor entry
  for (const g of def.generators) {
    if (!f.generators.some((fg) => fg.id === g.id))
      throw new Error(`[${id}] ${where}: missing flavor for generator '${g.id}'`)
  }

  // Every mechanical attack must have a flavor entry
  for (const a of def.attacks) {
    if (!f.attacks.some((fa) => fa.id === a.id))
      throw new Error(`[${id}] ${where}: missing flavor for attack '${a.id}'`)
  }

  // Every mechanical pact must have a flavor entry
  for (const p of def.pacts) {
    if (!f.pacts.some((fp) => fp.id === p.id))
      throw new Error(`[${id}] ${where}: missing flavor for pact '${p.id}'`)
  }

  // No orphan flavor entries (flavor references nonexistent mechanic)
  for (const fu of f.upgrades) {
    if (!def.upgrades.some((u) => u.id === fu.id))
      throw new Error(`[${id}] ${where}: references unknown upgrade '${fu.id}'`)
  }
  for (const fg of f.generators) {
    if (!def.generators.some((g) => g.id === fg.id))
      throw new Error(`[${id}] ${where}: references unknown generator '${fg.id}'`)
  }
  for (const fa of f.attacks) {
    if (!def.attacks.some((a) => a.id === fa.id))
      throw new Error(`[${id}] ${where}: references unknown attack '${fa.id}'`)
  }
  for (const fp of f.pacts) {
    if (!def.pacts.some((p) => p.id === fp.id))
      throw new Error(`[${id}] ${where}: references unknown pact '${fp.id}'`)
  }

  // Perks: a flavor entry for each, none for an unknown one
  const flavorPerks = f.perks ?? []
  for (const p of def.perks ?? []) {
    if (!flavorPerks.some((fp) => fp.id === p.id))
      throw new Error(`[${id}] ${where}: missing flavor for perk '${p.id}'`)
  }
  for (const fp of flavorPerks) {
    if (!(def.perks ?? []).some((p) => p.id === fp.id))
      throw new Error(`[${id}] ${where}: references unknown perk '${fp.id}'`)
  }

  // Milestones: a flavor entry for each, none for an unknown one
  const flavorMilestones = f.milestones ?? []
  for (const m of def.milestones ?? []) {
    if (!flavorMilestones.some((fm) => fm.id === m.id))
      throw new Error(`[${id}] ${where}: missing flavor for milestone '${m.id}'`)
  }
  for (const fm of flavorMilestones) {
    if (!(def.milestones ?? []).some((m) => m.id === fm.id))
      throw new Error(`[${id}] ${where}: references unknown milestone '${fm.id}'`)
  }

  // Categories: a name for each, none for an unknown one
  const mechCategories = new Set((def.categories ?? []).map((c) => c.id))
  const flavorCategories = f.categories ?? []
  for (const c of mechCategories) {
    if (!flavorCategories.some((fc) => fc.id === c))
      throw new Error(`[${id}] ${where}: missing flavor for category '${c}'`)
  }
  for (const fc of flavorCategories) {
    if (!mechCategories.has(fc.id))
      throw new Error(`[${id}] ${where}: references unknown category '${fc.id}'`)
  }
}

/**
 * Validate a mode's upgrade categories, when it has any: unique ids, every
 * upgrade in a declared category, and no prerequisite reaching into another
 * category, since the tree map draws each category as its own island and the
 * edge would cross the gutter between them. A category may be empty: goal
 * filtering empties the trophy's category in most rounds, and the map skips it.
 */
function validateCategories(id: string, def: ModeDefinition): void {
  if (!def.categories) return
  if (def.categories.length === 0) throw new Error(`[${id}] mode has an empty category list`)
  const categories = new Set<string>()
  for (const c of def.categories) {
    if (categories.has(c.id)) throw new Error(`[${id}] duplicate category id '${c.id}'`)
    categories.add(c.id)
  }

  const categoryOf = new Map(def.upgrades.map((u) => [u.id, u.category]))
  for (const u of def.upgrades) {
    if (u.category === undefined || !categories.has(u.category))
      throw new Error(`[${id}] upgrade '${u.id}' is in unknown category '${String(u.category)}'`)
    for (const req of getPrerequisiteUpgradeIds(u.prerequisites)) {
      const reqCategory = categoryOf.get(req)
      if (reqCategory !== undefined && reqCategory !== u.category)
        throw new Error(
          `[${id}] upgrade '${u.id}' (category '${u.category}') requires '${req}' from category '${reqCategory}' — prerequisites can't cross categories`,
        )
    }
  }
}

/** One slot-budgeted system, as `checkStartingSlotBudget` reads it from refs. */
interface SlotBudgetedSystem {
  /** For the error message: `attack`, `pact`. */
  readonly noun: string
  /** The unlock effect's ref type and the param naming the entity. */
  readonly unlockType: string
  readonly idField: string
  /** The grant effect's ref type and the param naming the kind. */
  readonly grantType: string
  readonly kindField: string
  /** The mode's entities by id — only their `kind` and `slotCost` are read. */
  readonly entities: ReadonlyMap<
    string,
    { readonly id: string; readonly kind: string; readonly slotCost?: number }
  >
}

/**
 * The slot-budget rules a mode must satisfy at boot, for one system:
 *
 * - `slotCost` is a positive whole number of slots (the schema covers the
 *   file path; this covers a programmatically built mode);
 * - the mode's starting effects must not unlock more slots of a capped kind
 *   than its base grant has — the round would open over budget, which no
 *   purchase can repair;
 * - every entity of a capped kind must fit the greatest limit a player could
 *   ever reach (the base plus every grant bought to its reachable level
 *   limit, `upgradeLimits`), or it can never be held.
 *
 * A kind no grant names (on the mode or on any upgrade, owned or not) is
 * uncapped and needs no check.
 */
function checkStartingSlotBudget(
  id: string,
  def: ModeDefinition,
  upgradeLimits: ReadonlyMap<string, number>,
  system: SlotBudgetedSystem,
): void {
  for (const entity of system.entities.values()) {
    const cost = entity.slotCost
    if (cost !== undefined && !(Number.isInteger(cost) && cost > 0))
      throw new Error(
        `[${id}] ${system.noun} '${entity.id}' has slotCost ${cost} — it must be a positive whole number of slots`,
      )
  }
  // Slots the starting unlocks of each kind fill, each entity charged once
  // however many refs name it.
  const startingUnlocks = new Map<string, Set<string>>()
  for (const ref of def.effects ?? []) {
    if (ref.type !== system.unlockType) continue
    const target = ref[system.idField]
    if (typeof target !== 'string') continue
    const entity = system.entities.get(target)
    if (!entity) continue // an unknown entity fills no slot; the reference check reports it
    let ids = startingUnlocks.get(entity.kind)
    if (!ids) {
      ids = new Set()
      startingUnlocks.set(entity.kind, ids)
    }
    ids.add(target)
  }
  const cappedKinds = new Set<string>()
  const add = (into: Map<string, number>, kind: string, value: number): void => {
    into.set(kind, (into.get(kind) ?? 0) + value)
  }
  /** Slots `refs` grant per kind at `levels` levels; notes every kind they name as capped. */
  const grantsOf = (
    refs: readonly EffectRef[] | undefined,
    levels: number,
  ): Map<string, number> => {
    const grants = new Map<string, number>()
    for (const ref of refs ?? []) {
      if (ref.type !== system.grantType) continue
      const kind = ref[system.kindField]
      if (kind !== 'active' && kind !== 'passive') continue // the schema's to reject
      cappedKinds.add(kind)
      if (typeof ref.value === 'number') add(grants, kind, ref.value * levels)
    }
    return grants
  }
  const baseSlots = grantsOf(def.effects, 1)
  // The greatest limit a player could ever reach: the base plus every grant a
  // player can actually own, bought to its purchase limit (infinite when any
  // is unlimited). A `comingSoon` node is never bought, so it grants nothing;
  // within a choice group only one node is ever owned, so a group contributes
  // its single most generous member per kind, not the sum. Prerequisites are
  // not walked — a raise gated behind a node nobody can own still counts — so
  // the bound is an upper estimate: it never rejects a valid mode, and may let
  // a dead entity through a gate this check does not see.
  const reachableSlots = new Map(baseSlots)
  const bestInGroup = new Map<string, Map<string, number>>()
  for (const u of def.upgrades) {
    if (u.comingSoon) {
      grantsOf(u.effects, 0) // still caps the kinds it names
      continue
    }
    const grants = grantsOf(u.effects, upgradeLimits.get(u.id) ?? u.purchaseLimit)
    if (u.choiceGroup === undefined) {
      for (const [kind, value] of grants) add(reachableSlots, kind, value)
      continue
    }
    let best = bestInGroup.get(u.choiceGroup)
    if (!best) {
      best = new Map()
      bestInGroup.set(u.choiceGroup, best)
    }
    for (const [kind, value] of grants) best.set(kind, Math.max(best.get(kind) ?? 0, value))
  }
  for (const best of bestInGroup.values())
    for (const [kind, value] of best) add(reachableSlots, kind, value)
  for (const kind of cappedKinds) {
    let held = 0
    for (const target of startingUnlocks.get(kind) ?? [])
      held += system.entities.get(target)?.slotCost ?? 1
    const base = baseSlots.get(kind) ?? 0
    if (held > base)
      throw new Error(
        `[${id}] the mode's starting effects unlock ${held} slot(s) of ${kind} ${system.noun}s but grant only ${base} ${kind} ${system.noun} slot(s) — the round would open over budget, which no purchase can repair`,
      )
    // Unlocks are monotonic, so the starting unlocks fill their slots for the
    // whole round: every other entity has to fit beside them.
    const reachable = reachableSlots.get(kind) ?? 0
    const starting = startingUnlocks.get(kind)
    for (const entity of system.entities.values()) {
      if (entity.kind !== kind || starting?.has(entity.id)) continue
      const cost = entity.slotCost ?? 1
      if (held + cost > reachable)
        throw new Error(
          `[${id}] ${kind} ${system.noun} '${entity.id}' takes ${cost} slot(s) but at most ${reachable} ${kind} ${system.noun} slot(s) can ever be granted${held > 0 ? `, ${held} of them filled by the starting unlocks` : ''} — it can never be held`,
        )
    }
  }
}

/** Validate a mode's mechanics and flavor. Called once per mode at startup. */
export function validateModeDefinition(id: string, def: ModeDefinition): void {
  // At least one flavor (also enforced by the schema), with unique ids so a
  // selector can address them and `getModeFlavor` resolves deterministically.
  if (def.flavors.length === 0) throw new Error(`[${id}] mode has no flavors`)
  const seen = new Set<string>()
  for (const f of def.flavors) {
    if (seen.has(f.id)) throw new Error(`[${id}] duplicate flavor id '${f.id}'`)
    seen.add(f.id)
    validateFlavor(id, def, f)
  }

  // Authored goals must sit inside the creator-tunable bounds: the room clamps
  // every goal update to them, so an out-of-range default would be silently
  // rewritten the moment the creator selects it.
  for (const goal of def.goals) {
    if (goal.type === 'target-score') {
      if (goal.target < MIN_TARGET_SCORE || goal.target > MAX_TARGET_SCORE)
        throw new Error(
          `[${id}] target-score goal target ${goal.target} is outside ${MIN_TARGET_SCORE}–${MAX_TARGET_SCORE}`,
        )
    } else if (goal.type === 'timed') {
      if (goal.durationSec < MIN_ROUND_DURATION_SEC || goal.durationSec > MAX_ROUND_DURATION_SEC)
        throw new Error(
          `[${id}] timed goal duration ${goal.durationSec}s is outside ${MIN_ROUND_DURATION_SEC}–${MAX_ROUND_DURATION_SEC}s`,
        )
    }
  }

  // `upgradeLimit` raises come first: the checks below that bound an upgrade's
  // level read the greatest limit it could reach, not its authored one.
  const upgradeLimits = validateUpgradeLimits(id, def)

  // Prerequisite expression validation
  validateUpgradePrerequisites(def.upgrades, upgradeLimits)
  validateUpgradeChoiceGroups(def.upgrades)
  validateCategories(id, def)

  // highlightEnabled ↔ initialMeta consistency. The *key* must be present, but
  // `null` is a valid value — it means the round opens with nothing highlighted
  // (see `readHighlight`). Requiring the key keeps that an authored choice rather
  // than an omission.
  if (def.highlightEnabled && !('highlight' in def.initialMeta))
    throw new Error(`[${id}] highlightEnabled is true but initialMeta has no 'highlight' key`)

  // The sell refund must stay below a rebuy's price (see `SellRefundSettings`).
  // The schema bounds a tree file; this covers a mode built in code too.
  if (def.sellRefund) {
    const { rate, max } = def.sellRefund
    if (!(rate > 0 && rate <= max && max < 1))
      throw new Error(
        `[${id}] sellRefund needs 0 < rate ≤ max < 1 (has rate ${rate}, max ${max}): a refund at or above the price lets a sell and rebuy make money`,
      )
  }

  // Referential integrity for generator-targeting effects: `generatorCost`,
  // `generatorUnlock`, `generatorLimit`, `generatorRefund` and `sellSurge` all name a generator by id (the
  // generic effect schema only checks it's a string), so a typo would otherwise
  // be silently ignored at runtime. These are the effects that point at another
  // mechanic, so the check is targeted by type.
  const generatorsById = new Map(def.generators.map((g) => [g.id, g]))
  const generatorHosts = [
    { where: 'mode', refs: def.effects },
    ...def.upgrades.map((u) => ({ where: `upgrade '${u.id}'`, refs: u.effects })),
    ...levelOneSources(def),
  ]
  for (const { where, refs } of generatorHosts) {
    for (const ref of withBranches(refs)) {
      if (
        ref.type !== 'generatorCost' &&
        ref.type !== 'generatorUnlock' &&
        ref.type !== 'generatorLimit' &&
        ref.type !== 'generatorRefund' &&
        ref.type !== 'sellSurge'
      )
        continue
      // A refund raise with no room under the cap would be bought and do
      // nothing, the `generatorLimit` reasoning below.
      if (
        ref.type === 'generatorRefund' &&
        (def.sellRefund?.max ?? 0) <= (def.sellRefund?.rate ?? 1)
      )
        throw new Error(
          `[${id}] ${where} generatorRefund has no room to raise the refund: set the mode's sellRefund.max above its rate`,
        )
      const target = ref.generator
      if (typeof target !== 'string') continue
      if (
        target === ALL_GENERATORS_FIELD &&
        (ref.type === 'generatorRefund' || ref.type === 'sellSurge')
      )
        continue
      const gen = generatorsById.get(target)
      if (!gen)
        throw new Error(
          `[${id}] ${where} ${ref.type} effect references unknown generator '${target}'`,
        )
      // Raising an unlimited generator's cap means nothing: the node would be
      // bought and do nothing.
      if (ref.type === 'generatorLimit' && gen.limit === undefined)
        throw new Error(
          `[${id}] ${where} generatorLimit raises generator '${target}', which has no limit`,
        )
    }
  }

  // An upgrade's cost is a list of options, of which a buy pays one. The tree
  // schema requires at least one; this covers a mode built in code. Every
  // currency named must be a resource, or the price could never be paid.
  const payable = new Set(def.resources)
  for (const u of def.upgrades) {
    if (u.cost.length === 0) throw new Error(`[${id}] upgrade '${u.id}' has no cost option`)
    for (const option of u.cost) {
      for (const currency of Object.keys(option)) {
        if (!payable.has(currency))
          throw new Error(
            `[${id}] upgrade '${u.id}' cost references unknown resource '${currency}'`,
          )
      }
    }
  }

  // Generators are single-currency: their cost map must have exactly one entry.
  // (Upgrades may be multi-currency; generators are not, since their purchase,
  // affordability, and UI all assume one paying resource.)
  for (const g of def.generators) {
    // A generator id shaped like a base-producer field (`bK`) would collide in
    // the addressable-target catalog and be shadowed by the base-layer route in
    // the pipeline (`resolveField`). Reject it so a modifier can never ambiguously
    // target "generator b0" vs "base producer of resource 0".
    if (/^b\d+$/u.test(g.id))
      throw new Error(
        `[${id}] generator id '${g.id}' collides with the base-producer field namespace (bK); rename it`,
      )
    const currencies = Object.keys(g.cost)
    if (currencies.length !== 1)
      throw new Error(
        `[${id}] generator '${g.id}' must cost exactly one currency (has ${currencies.length})`,
      )
    // The tree schema covers files; this covers a mode built in code.
    if (g.limit !== undefined && !(Number.isInteger(g.limit) && g.limit > 0))
      throw new Error(
        `[${id}] generator '${g.id}' has limit ${g.limit} — it must be a positive whole number of copies`,
      )
  }

  // A generator id equal to a resource key would make `sales:refunded:<x>`
  // ambiguous (one resource's refunds, or one generator's), and the target
  // catalog lists both as plain keys too.
  for (const g of def.generators) {
    if (def.resources.includes(g.id))
      throw new Error(`[${id}] generator id '${g.id}' collides with a resource key; rename it`)
  }

  // A resource or generator id equal to an aggregate sentinel would be shadowed
  // by the fan-out branch in `collectRawModifiers`, making a modifier ambiguous
  // between "this one target" and "all of them". Reject it like the `bK`
  // collision above.
  for (const key of [...def.resources, ...def.generators.map((g) => g.id)]) {
    if (key === ALL_RESOURCES_FIELD || key === ALL_GENERATORS_FIELD)
      throw new Error(
        `[${id}] id '${key}' collides with an aggregate-target sentinel (allResources/allGenerators); rename it`,
      )
  }

  // `unlockAttack` effects name an attack by id; validate against the mode's
  // attacks so an authored typo fails loudly instead of unlocking nothing.
  const attackIds = new Set(def.attacks.map((a) => a.id))
  for (const u of def.upgrades) {
    for (const ref of u.effects ?? []) {
      if (ref.type !== 'unlockAttack') continue
      const target = ref.attack
      if (typeof target === 'string' && !attackIds.has(target))
        throw new Error(
          `[${id}] upgrade '${u.id}' unlockAttack effect references unknown attack '${target}'`,
        )
    }
  }

  // `attackStat` effects scale an attack's numbers, naming the attack by id.
  // Validate the id the same way — a typo would silently buff nothing — and
  // reject a stat aimed at an attack that has no such field:
  // `prepareCost`/`prepareTime`/`duration`/`cooldown` are forbidden on a passive
  // attack (see below), so
  // a stat pointed at one is authored dead weight.
  //
  // The schema (`guardScaledStatValue`) has already judged each value on its
  // own; what it cannot see is the *context* — how many copies the owning
  // upgrade sells, and what the named attack actually authors. Every check here
  // asks one question in that context: does this ref still do something at every
  // level a player can buy?
  const attacksById = new Map(def.attacks.map((a) => [a.id, a]))
  const checkAttackStat = (where: string, ref: EffectRef, purchaseLimit: number): void => {
    if (ref.type !== 'attackStat') return
    // A negative `add` resolves as `1 + value × owned`, so it reaches `0` at
    // `1/|value|` copies and is floored (useless) from there on. Rejecting it
    // when the owning upgrade can be bought that many times is what stops a
    // track whose last levels are bought and do nothing — `mult`, which decays
    // asymptotically, is the op for a reduction meant to keep stacking. No
    // attack is named in this check: it is arithmetic on the ref alone.
    const value = ref.value
    if (
      ref.op === 'add' &&
      typeof value === 'number' &&
      value < 0 &&
      1 + value * purchaseLimit <= 0
    )
      throw new Error(
        `[${id}] ${where} attackStat 'add' of ${value} reaches a zero multiplier at ${Math.ceil(-1 / value)} copies, within the upgrade's purchase limit of ${purchaseLimit} — use 'mult' for a reduction that keeps stacking`,
      )

    const target = ref.attack
    // A missing id is the schema's to reject (`prepareEffect`, below).
    if (typeof target !== 'string') return
    const attack = attacksById.get(target)
    if (!attack)
      throw new Error(`[${id}] ${where} attackStat effect references unknown attack '${target}'`)
    if (typeof ref.stat !== 'string') return
    // An unknown stat string is the schema's to reject (`prepareEffect`, below),
    // not this check's — otherwise a typo reads as a kind mismatch.
    const known: readonly string[] = ATTACK_STATS
    const legal: readonly string[] = attackStatsFor(attack.kind)
    if (!known.includes(ref.stat)) return
    if (!legal.includes(ref.stat))
      throw new Error(
        `[${id}] ${where} attackStat effect moves '${ref.stat}' on passive attack '${target}', which is never activated (only an active attack has a prepare cost, delay, window or cooldown)`,
      )

    // A stat must have something to move. Both fields are optional on an active
    // attack (a free attack, an attack that strikes on the next tick), and
    // scaling a zero cost or a zero delay is arithmetic on nothing — the same
    // dead weight the kind check above rejects, one level finer.
    const delaySec = attack.prepareTimeSec ?? 0
    if (ref.stat === 'prepareTime' && delaySec <= 0)
      throw new Error(
        `[${id}] ${where} attackStat moves 'prepareTime' on attack '${target}', which has no prepare delay to move`,
      )
    if (ref.stat === 'prepareCost' && Object.keys(attack.prepareCost ?? {}).length === 0)
      throw new Error(
        `[${id}] ${where} attackStat moves 'prepareCost' on attack '${target}', which is free to activate`,
      )
    const windowSec = attack.durationSec ?? 0
    if (ref.stat === 'duration' && windowSec <= 0)
      throw new Error(
        `[${id}] ${where} attackStat moves 'duration' on attack '${target}', which opens no debuff window`,
      )
    const cooldownSec = attack.cooldownSec ?? 0
    if (ref.stat === 'cooldown' && cooldownSec <= 0)
      throw new Error(
        `[${id}] ${where} attackStat moves 'cooldown' on attack '${target}', which has no cooldown to move`,
      )
    // A purchase lock or a highlight shift has no magnitude, so `power` has
    // nothing to scale on an attack whose effects are all of those —
    // `duration` is a lock's lever. An attack with *any* other effect keeps
    // `power` legal, since a raid that steals and locks still has a steal to
    // scale.
    const effects = attack.effects ?? []
    const sizeless = effects.length > 0 && effects.every((e) => SIZELESS_EFFECT_TYPES.has(e.type))
    if (ref.stat === 'power' && sizeless)
      throw new Error(
        `[${id}] ${where} attackStat moves 'power' on attack '${target}', whose only effects are purchase locks or highlight shifts — neither has a magnitude to scale`,
      )
    // An offset at least as deep as the authored seconds floors them to zero at
    // a single copy, so every later copy is bought and does nothing — the
    // absolute twin of the `add` check above, and the reason that one needs no
    // attack. A negative offset is a bonus on the delay and the cooldown, and a
    // `drawback` on the debuff window; the arithmetic is the same either way.
    const offsetSeconds: Partial<Record<string, readonly [string, number]>> = {
      prepareTime: ['delay', delaySec],
      cooldown: ['cooldown', cooldownSec],
      duration: ['debuff window', windowSec],
    }
    const offsetTarget = ref.op === 'offset' ? offsetSeconds[ref.stat] : undefined
    if (offsetTarget && typeof value === 'number' && value <= -offsetTarget[1])
      throw new Error(
        `[${id}] ${where} attackStat 'offset' of ${value}s already floors attack '${target}'s ${offsetTarget[1]}s ${offsetTarget[0]} to 0 at one copy, leaving every later copy inert`,
      )
  }
  for (const ref of def.effects ?? []) checkAttackStat('mode-level', ref, 1)
  for (const u of def.upgrades) {
    for (const ref of u.effects ?? [])
      checkAttackStat(`upgrade '${u.id}'`, ref, upgradeLimits.get(u.id) ?? u.purchaseLimit)
  }

  // A `batteryStat` ref that, on its own, clamps its stat to the floor within
  // the purchase limit leaves every copy from there on bought and inert — the
  // battery twin of the `attackStat` `add` check, judged against the defaults.
  const checkBatteryStat = (where: string, ref: EffectRef, purchaseLimit: number): void => {
    if (ref.type !== 'batteryStat' || typeof ref.value !== 'number') return
    const stat = BATTERY_STATS.find((s) => s === ref.stat)
    if (stat === undefined) return
    const { value } = ref
    const base = BATTERY_DEFAULTS[stat]
    const floor = BATTERY_FLOORS[stat]
    let copies: number | undefined
    if (ref.op === 'add' && value < 0) copies = Math.ceil((floor - base) / value)
    // `maxCharge`'s epsilon floor is a divide-by-zero guard: a `mult` only decays toward it.
    else if (ref.op === 'mult' && value < 1 && floor > Number.EPSILON)
      copies = Math.ceil(Math.log(floor / base) / Math.log(value))
    if (copies !== undefined && copies <= purchaseLimit)
      throw new Error(
        `[${id}] ${where} batteryStat '${String(ref.op)}' of ${value} clamps '${stat}' to its floor of ${floor} at ${copies} copies, within the purchase limit of ${purchaseLimit} — shrink the value or the limit`,
      )
  }
  for (const ref of withBranches(def.effects)) checkBatteryStat('mode-level', ref, 1)
  for (const u of def.upgrades) {
    for (const ref of withBranches(u.effects))
      checkBatteryStat(`upgrade '${u.id}'`, ref, upgradeLimits.get(u.id) ?? u.purchaseLimit)
  }
  for (const { where, refs } of levelOneSources(def)) {
    for (const ref of withBranches(refs)) checkBatteryStat(where, ref, 1)
  }

  // A `drawback` `increased` `baseModifier` subtracts from its target's
  // `(1 + Σ)` bucket at every owned level, so — like a negative `attackStat`
  // `add` — it zeroes the bucket at `1/|value|` copies, and every copy from
  // there on is bought and does nothing. (The schema keeps a single copy above
  // `-1`; only the purchase limit can say whether the track goes too far.) A
  // `multiplicative` penalty decays without reaching zero, and an `additive`
  // one subtracts from a rate that depends on live generator counts, so boot
  // cannot judge either.
  for (const u of def.upgrades) {
    const purchaseLimit = upgradeLimits.get(u.id) ?? u.purchaseLimit
    for (const ref of withBranches(u.effects)) {
      if (ref.type !== 'baseModifier' || ref.stage !== 'increased') continue
      const value = ref.value
      if (typeof value === 'number' && value < 0 && 1 + value * purchaseLimit <= 0)
        throw new Error(
          `[${id}] upgrade '${u.id}' baseModifier 'increased' of ${value} zeroes its target at ${Math.ceil(-1 / value)} copies, within the upgrade's purchase limit of ${purchaseLimit} — use 'multiplicative' for a penalty that keeps stacking`,
        )
    }
  }

  // `attackSlots` / `pactSlots`: a kind is capped once any grant names it,
  // and the base budget is whatever the mode's own starting effects grant.
  // Starting effects can also *unlock* attacks or pacts, each of which fills
  // its `slotCost` in slots — so a mode whose starting unlocks of a kind
  // outweigh its base cap would open the round already over budget, in a
  // state the purchase gate can never repair; and an entity heavier than any
  // limit a player could ever reach is never held. Judged by ref fields, as
  // every check here is: the validator sees refs, not outputs. A kind no grant
  // names is uncapped and needs no check; capping one kind but not the other
  // is legal.
  checkStartingSlotBudget(id, def, upgradeLimits, {
    noun: 'attack',
    unlockType: 'unlockAttack',
    idField: 'attack',
    grantType: 'attackSlots',
    kindField: 'attackKind',
    entities: attacksById,
  })
  checkStartingSlotBudget(id, def, upgradeLimits, {
    noun: 'pact',
    unlockType: 'unlockPact',
    idField: 'pact',
    grantType: 'pactSlots',
    kindField: 'pactKind',
    entities: new Map(def.pacts.map((p) => [p.id, p])),
  })

  // `attackAlert`: a reveal grant shows the *name* on a warning, so a
  // mode whose grants reveal but never grant a lead has a node that is bought
  // and does nothing — there is no warning to put the name on. Judged by ref
  // fields; a lead on the mode or on any upgrade (owned or not) is enough.
  {
    const alerts = { grantsLead: false, revealOnly: [] as string[] }
    const noteAlert = (where: string, ref: EffectRef): void => {
      if (ref.type !== 'attackAlert') return
      if (typeof ref.leadSec === 'number' && ref.leadSec > 0) alerts.grantsLead = true
      else if (ref.revealAttack === true) alerts.revealOnly.push(where)
    }
    for (const ref of def.effects ?? []) noteAlert('the mode', ref)
    for (const u of def.upgrades)
      for (const ref of u.effects ?? []) noteAlert(`upgrade '${u.id}'`, ref)
    if (alerts.revealOnly.length > 0 && !alerts.grantsLead)
      throw new Error(
        `[${id}] ${alerts.revealOnly[0]} has an attackAlert reveal but no attackAlert in the mode grants a lead (leadSec) — there is no warning to put the name on`,
      )
  }

  // `unlockPact` effects name a pact by id; validate against the mode's pacts
  // so an authored typo fails loudly instead of unlocking nothing.
  const pactIds = new Set(def.pacts.map((p) => p.id))
  for (const u of def.upgrades) {
    for (const ref of u.effects ?? []) {
      if (ref.type !== 'unlockPact') continue
      const target = ref.pact
      if (typeof target === 'string' && !pactIds.has(target))
        throw new Error(
          `[${id}] upgrade '${u.id}' unlockPact effect references unknown pact '${target}'`,
        )
    }
  }

  // `accessEnemyData` effects name a resource (optionally `:rate`-suffixed) by
  // key; validate it the same way so an authored typo fails loudly instead of
  // silently revealing nothing at runtime.
  const resourceKeys = new Set(def.resources)
  // Reserved non-resource intel keys (e.g. peak CPS) must not collide with a
  // real resource, or their whitelist below would mask a genuine typo.
  for (const intelKey of NON_RESOURCE_INTEL_KEYS) {
    if (resourceKeys.has(intelKey))
      throw new Error(
        `[${id}] resource key '${intelKey}' collides with a reserved non-resource intel key`,
      )
  }
  // The enemy-stat catalog's `score` key names no resource either.
  if (resourceKeys.has(ENEMY_STAT_SCORE_KEY))
    throw new Error(
      `[${id}] resource key '${ENEMY_STAT_SCORE_KEY}' collides with a reserved enemy-stat key`,
    )
  const nonResourceIntel = new Set(NON_RESOURCE_INTEL_KEYS)
  for (const u of def.upgrades) {
    for (const ref of u.effects ?? []) {
      if (ref.type !== 'accessEnemyData') continue
      const target = ref.data
      if (typeof target === 'string' && nonResourceIntel.has(target)) continue // non-resource intel
      if (typeof target === 'string' && !resourceKeys.has(enemyDataResourceKey(target)))
        throw new Error(
          `[${id}] upgrade '${u.id}' accessEnemyData effect references unknown resource '${target}'`,
        )
    }
  }

  // `relativeModifier` effects name a `source` (a state field to read) and a
  // `field` (the modifier target). Both are mode-specific, so the generic schema
  // only checks they're strings; validate them against the addressable-field
  // catalog so an authored typo refuses to boot instead of silently reading or
  // writing nothing at runtime. Covers mode-level and upgrade-level refs.
  const sourceKeys = new Set(addressableSources(def).map((f) => f.key))
  const targetKeys = new Set(addressableTargets(def).map((f) => f.key))
  const checkRelativeModifier = (where: string, ref: EffectRef): void => {
    if (ref.type !== 'relativeModifier') return
    if (typeof ref.source === 'string' && !sourceKeys.has(ref.source))
      throw new Error(
        `[${id}] ${where} relativeModifier effect references unknown source '${ref.source}'`,
      )
    if (typeof ref.field === 'string' && !targetKeys.has(ref.field))
      throw new Error(
        `[${id}] ${where} relativeModifier effect references unknown field '${ref.field}'`,
      )
  }
  for (const ref of withBranches(def.effects)) checkRelativeModifier('mode-level', ref)
  for (const u of def.upgrades) {
    for (const ref of withBranches(u.effects)) checkRelativeModifier(`upgrade '${u.id}'`, ref)
  }

  // `baseModifier` effects name a production `field` the generic schema only
  // checks is a string. Validate it against the same target catalog as
  // `relativeModifier` (which now includes each resource's base producer `bK`
  // alongside its global `rK`, generator ids, and the two specials) so an
  // authored typo — or a base/global mix-up like `b9` — refuses to boot instead
  // of landing on a dead field the pipeline silently ignores.
  const checkProductionField = (where: string, field: unknown): void => {
    if (typeof field === 'string' && !targetKeys.has(field))
      throw new Error(
        `[${id}] ${where} targets unknown production field '${field}' (expected a resource rate 'rK', base producer 'bK', generator id, 'allResources'/'allGenerators', or 'clickIncome')`,
      )
  }
  const checkBaseModifier = (where: string, ref: EffectRef): void => {
    if (ref.type === 'baseModifier' || ref.type === 'sellSurge')
      checkProductionField(`${where} ${ref.type}`, ref.field)
  }
  for (const ref of withBranches(def.effects)) checkBaseModifier('mode-level', ref)
  for (const u of def.upgrades) {
    for (const ref of withBranches(u.effects)) checkBaseModifier(`upgrade '${u.id}'`, ref)
  }
  for (const a of def.attacks) {
    for (const ref of a.effects ?? []) checkBaseModifier(`attack '${a.id}'`, ref)
  }
  for (const { where, refs } of levelOneSources(def)) {
    for (const ref of withBranches(refs)) checkBaseModifier(where, ref)
  }

  // Time-clock effects (`timeScaledModifier` / `timeFactorBoost` /
  // `timeRetroactive` / `highlightSurge`) all name a `clock` — the upgrade
  // whose purchase starts the timer. It's an upgrade id the generic schema
  // only checks is a string, and a typo would leave the clock permanently
  // unstarted (a payout that never activates, a boost nobody reads), so
  // validate it against the tree. The payout's `field` goes through the same
  // production catalog as `baseModifier`. A surge must be its own clock, or a
  // copied node would fire when the original is bought.
  const upgradeIds = new Set(def.upgrades.map((u) => u.id))
  const checkTimeEffect = (where: string, ref: EffectRef): void => {
    if (!isTimeEffectType(ref.type)) return
    if (typeof ref.clock === 'string' && !upgradeIds.has(ref.clock))
      throw new Error(
        `[${id}] ${where} ${ref.type} effect references unknown clock upgrade '${ref.clock}'`,
      )
    if (ref.type === 'timeScaledModifier')
      checkProductionField(`${where} timeScaledModifier`, ref.field)
  }
  for (const ref of def.effects ?? []) checkTimeEffect('mode-level', ref)
  for (const u of def.upgrades) {
    for (const ref of u.effects ?? []) {
      checkTimeEffect(`upgrade '${u.id}'`, ref)
      if (ref.type === 'highlightSurge' && ref.clock !== u.id)
        throw new Error(
          `[${id}] upgrade '${u.id}' highlightSurge effect's clock must be '${u.id}', not '${String(ref.clock)}'`,
        )
    }
  }

  // Effect placement. Each host is read by different code and keeps different
  // output kinds, so a ref on the wrong one doesn't misbehave — it silently does
  // nothing. Every effect declares where it may live (defaulting to the
  // production-pipeline hosts), so this is one generic check rather than a
  // special case per offensive effect.
  const checkHost = (where: string, host: EffectHost, refs: readonly EffectRef[]): void => {
    for (const ref of refs) {
      if (isEffectAllowedOn(ref.type, host)) continue
      throw new Error(
        `[${id}] ${where} carries a '${ref.type}' effect, which only applies on ${effectHosts(
          ref.type,
        )
          .map((h) => HOST_LABELS[h])
          .join(' / ')} — here it would silently do nothing`,
      )
    }
  }
  checkHost('the mode', 'mode', def.effects ?? [])
  for (const u of def.upgrades) checkHost(`upgrade '${u.id}'`, 'upgrade', u.effects ?? [])
  for (const attack of def.attacks) {
    checkHost(
      `${attack.kind} attack '${attack.id}'`,
      attack.kind === 'passive' ? 'passiveAttack' : 'activeAttack',
      attack.effects ?? [],
    )
  }
  // A pact that doesn't involve the enemy is an upgrade: a `baseModifier` here
  // is a placement error by the effect's own default hosts, and the offensive
  // effects are attack-only by theirs — one generic check covers both.
  for (const pact of def.pacts) {
    checkHost(
      `${pact.kind} pact '${pact.id}'`,
      pact.kind === 'passive' ? 'passivePact' : 'activePact',
      pact.effects ?? [],
    )
  }

  // A reserved target names something that isn't a resource, so a mode declaring
  // a resource by that name would make an authored target ambiguous — the same
  // reasoning as the intel-key collision above.
  for (const reserved of RESERVED_TARGET_KEYS) {
    if (resourceKeys.has(reserved))
      throw new Error(`[${id}] resource key '${reserved}' collides with a reserved modifier target`)
  }

  // `enemyProductionModifier` effects (carried by passive attacks) name a
  // `field` — the opponent-pipeline target. It's a mode-specific string the
  // generic schema only checks is present, so validate it against the
  // *enemy-debuff* target catalog (resource rates, `clickIncome`, and the virtual
  // highlight-factor target). Generator-id targets are rejected here because the
  // debuff merges into the opponent's pipeline after generator output is folded,
  // so they'd silently do nothing (see `enemyDebuffTargetsFor`). Both stages are
  // legal on `highlightFactor`: a multiplicative debuff scales the highlight
  // bonus, an additive one subtracts from the factor (clamped at neutral by
  // `resolveEnemyDebuffs`, which reads the composite either way).
  const debuffTargetKeys = new Set(enemyDebuffTargets(def).map((f) => f.key))
  for (const attack of def.attacks) {
    for (const ref of attack.effects ?? []) {
      if (ref.type !== 'enemyProductionModifier') continue
      if (typeof ref.field === 'string' && !debuffTargetKeys.has(ref.field))
        throw new Error(
          `[${id}] attack '${attack.id}' enemyProductionModifier effect references unknown or unsupported field '${ref.field}' (only resource rates, 'clickIncome' and '${HIGHLIGHT_FACTOR_TARGET}' can be debuffed)`,
        )
    }
  }

  // `enemyCostModifier` and `enemyPurchaseLock` name a `target` from the shared
  // purchase-target catalog — a whole scope (`upgrades` / `generators`), both
  // (`purchases`), or one entity (`upgrade:<id>` / `generator:<id>`). Like the
  // debuff `field` above it's a mode-specific string the generic schema only
  // checks is present, so validate it against the catalog: a typo (or an id
  // that no longer exists) would otherwise author an attack that silently does
  // nothing.
  const purchaseTargetKeys = new Set(purchaseTargets(def).map((f) => f.key))
  for (const attack of def.attacks) {
    for (const ref of attack.effects ?? []) {
      if (ref.type !== 'enemyCostModifier' && ref.type !== 'enemyPurchaseLock') continue
      if (typeof ref.target === 'string' && !purchaseTargetKeys.has(ref.target))
        throw new Error(
          `[${id}] attack '${attack.id}' ${ref.type} effect references unknown purchase target '${ref.target}' (expected 'upgrades', 'generators', 'purchases', 'upgrade:<id>' or 'generator:<id>')`,
        )
    }
  }

  // `mirrorCostModifier` (on a pact) names a `target` from the same catalog;
  // checked the same way, worded for pacts. Its factors are `(0, 1)` by schema —
  // a pact is a discount by definition — and that bound is re-checked here for a
  // programmatically built mode, as `durationSec <= 0` is for attacks.
  for (const pact of def.pacts) {
    for (const ref of pact.effects ?? []) {
      if (ref.type !== 'mirrorCostModifier') continue
      if (typeof ref.target === 'string' && !purchaseTargetKeys.has(ref.target))
        throw new Error(
          `[${id}] pact '${pact.id}' mirrorCostModifier effect references unknown purchase target '${ref.target}' (expected 'upgrades', 'generators', 'purchases', 'upgrade:<id>' or 'generator:<id>')`,
        )
      for (const knob of ['costFactor', 'scalingFactor'] as const) {
        const factor = ref[knob]
        if (typeof factor === 'number' && !(factor > 0 && factor < 1))
          throw new Error(
            `[${id}] pact '${pact.id}' mirrorCostModifier ${knob} must be between 0 and 1 (a pact is a discount); got ${factor}`,
          )
      }
    }
  }

  // `mirrorStatModifier` (on a pact) names a `source` — an enemy stat — and a
  // `field` — the beneficiary's pipeline target. Both are mode-specific strings
  // the schema only checks are present; validate them against the enemy-stat
  // catalog and the enemy-debuff target catalog (the same set a debuff may hit,
  // for the same reason: a pact bonus merges in after generator output is
  // folded). The highlight-factor rule is copied from the attack check. The
  // positivity of `perUnit` / `cap` is the schema's on the file path and
  // re-checked here for a programmatically built mode.
  const statKeys = new Set(enemyStatKeys(def).map((f) => f.key))
  for (const pact of def.pacts) {
    for (const ref of pact.effects ?? []) {
      if (ref.type !== 'mirrorStatModifier') continue
      if (typeof ref.source === 'string' && !statKeys.has(ref.source))
        throw new Error(
          `[${id}] pact '${pact.id}' mirrorStatModifier effect references unknown enemy stat '${ref.source}' (expected a resource key, '<resource>:rate', 'peakCps', 'score', 'upgrades', 'generators', 'upgrade:<id>' or 'generator:<id>')`,
        )
      if (typeof ref.field === 'string' && !debuffTargetKeys.has(ref.field))
        throw new Error(
          `[${id}] pact '${pact.id}' mirrorStatModifier effect references unknown or unsupported field '${ref.field}' (only resource rates, 'clickIncome' and '${HIGHLIGHT_FACTOR_TARGET}' can be boosted from a pact)`,
        )
      if (ref.field === HIGHLIGHT_FACTOR_TARGET && ref.stage !== 'multiplicative')
        throw new Error(
          `[${id}] pact '${pact.id}' mirrorStatModifier effect targets '${HIGHLIGHT_FACTOR_TARGET}' with stage '${String(ref.stage)}' — only 'multiplicative' is supported (the highlight factor is a multiplier)`,
        )
      for (const knob of ['perUnit', 'cap'] as const) {
        const value = ref[knob]
        if (typeof value === 'number' && !(value > 0))
          throw new Error(
            `[${id}] pact '${pact.id}' mirrorStatModifier ${knob} must be positive (a pact is a bonus); got ${value}`,
          )
      }
    }
  }

  // `pactProductionModifier` (a flat pact bonus) lands on the same catalog as a
  // mirrored one, with the same highlight-factor rule; its value's direction is
  // the schema's `guardModifierValue('bonus')`.
  for (const pact of def.pacts) {
    for (const ref of pact.effects ?? []) {
      if (ref.type !== 'pactProductionModifier') continue
      if (typeof ref.field === 'string' && !debuffTargetKeys.has(ref.field))
        throw new Error(
          `[${id}] pact '${pact.id}' pactProductionModifier effect references unknown or unsupported field '${ref.field}' (only resource rates, 'clickIncome' and '${HIGHLIGHT_FACTOR_TARGET}' can be boosted from a pact)`,
        )
      if (ref.field === HIGHLIGHT_FACTOR_TARGET && ref.stage !== 'multiplicative')
        throw new Error(
          `[${id}] pact '${pact.id}' pactProductionModifier effect targets '${HIGHLIGHT_FACTOR_TARGET}' with stage '${String(ref.stage)}' — only 'multiplicative' is supported (the highlight factor is a multiplier)`,
        )
    }
  }

  // A partner-directed effect (a gift such as `partnerAutoClick`, flagged
  // `partnerDirected` in the registry) acts on the signer's partner, which
  // `mutual` ("the partner gets the same buff") would make ambiguous — the gift
  // flowing both ways? Rejected until a pact wants that. `partnerAutoClick`
  // itself also credits the partner's clicks, so it needs a mode with clicks.
  // (The effect's hosts already keep it active-only.)
  for (const pact of def.pacts) {
    for (const ref of pact.effects ?? []) {
      if (isPartnerDirectedEffect(ref.type) && pact.mutual === true)
        throw new Error(
          `[${id}] pact '${pact.id}' carries the partner-directed effect '${ref.type}' but is mutual — a gift to the partner cannot also be shared back`,
        )
      if (ref.type === 'partnerAutoClick' && !def.clicksEnabled)
        throw new Error(
          `[${id}] pact '${pact.id}' carries partnerAutoClick, but the mode has clicks disabled — there is no click income to credit`,
        )
    }
  }

  // Active-pact cost/timing — the attack rules below with the strike removed. An
  // active pact that carries effects is *activated* (pay `activationCost`, wait
  // the optional `prepareTimeSec`, stay in force `durationSec`), so cost and
  // duration must be present; a passive pact is always-on and never activated,
  // so declaring any timing field is a mistake. Effect-less active pacts stay
  // legal — they're placeholders.
  for (const pact of def.pacts) {
    const timing =
      pact.activationCost !== undefined ||
      pact.prepareTimeSec !== undefined ||
      pact.durationSec !== undefined ||
      pact.cooldownSec !== undefined
    if (pact.kind === 'passive') {
      if (timing)
        throw new Error(
          `[${id}] passive pact '${pact.id}' declares activationCost/prepareTimeSec/durationSec/cooldownSec, but a passive pact is always-on and never activated`,
        )
      continue
    }
    if ((pact.effects?.length ?? 0) > 0) {
      if (Object.keys(pact.activationCost ?? {}).length === 0)
        throw new Error(
          `[${id}] active pact '${pact.id}' carries effects but has no activationCost`,
        )
      if (pact.durationSec === undefined)
        throw new Error(`[${id}] active pact '${pact.id}' carries effects but has no durationSec`)
    }
    // The schema's bounds cover the file path; these cover a programmatically
    // built mode.
    if (pact.prepareTimeSec !== undefined && !(pact.prepareTimeSec >= 0))
      throw new Error(`[${id}] active pact '${pact.id}' has a negative prepareTimeSec`)
    if (pact.durationSec !== undefined && !(pact.durationSec > 0))
      throw new Error(`[${id}] active pact '${pact.id}' has a non-positive durationSec`)
    if (pact.cooldownSec !== undefined && !(pact.cooldownSec > 0))
      throw new Error(`[${id}] active pact '${pact.id}' has a non-positive cooldownSec`)
    for (const currency of Object.keys(pact.activationCost ?? {})) {
      if (!resourceKeys.has(currency))
        throw new Error(
          `[${id}] active pact '${pact.id}' activationCost references unknown resource '${currency}'`,
        )
    }
  }

  // Active-attack cost/timing + `stealResource` integrity. An active attack that
  // carries effects is *activated* (pay `prepareCost`, wait `prepareTimeSec`,
  // strike), so both fields must be present and well-formed; a passive attack is
  // always-on and never activated, so declaring either is an authoring mistake.
  // Effect-less active attacks stay legal — they're placeholders.
  for (const attack of def.attacks) {
    const hasEffects = (attack.effects?.length ?? 0) > 0
    const hasCost = attack.prepareCost !== undefined && Object.keys(attack.prepareCost).length > 0
    // The effects that consume a debuff window (`durationSec`) on an active
    // attack. Judged by ref type rather than by running the effect, as the steal
    // checks below do — the type is what the author wrote.
    const hasDebuff = (attack.effects ?? []).some((ref) => DEBUFF_EFFECT_TYPES.has(ref.type))

    if (attack.kind === 'passive') {
      if (attack.prepareCost !== undefined || attack.prepareTimeSec !== undefined)
        throw new Error(
          `[${id}] passive attack '${attack.id}' declares prepareCost/prepareTimeSec, but passive attacks are always-on and never activated`,
        )
      if (attack.durationSec !== undefined)
        throw new Error(
          `[${id}] passive attack '${attack.id}' declares durationSec, but a passive attack is always-on — a window is meaningless`,
        )
      if (attack.cooldownSec !== undefined)
        throw new Error(
          `[${id}] passive attack '${attack.id}' declares cooldownSec, but a passive attack is always-on and never activated — there is nothing to rest from`,
        )
    } else {
      // active
      if (hasEffects) {
        if (!hasCost)
          throw new Error(
            `[${id}] active attack '${attack.id}' carries effects but has no prepareCost`,
          )
        if (attack.prepareTimeSec === undefined)
          throw new Error(
            `[${id}] active attack '${attack.id}' carries effects but has no prepareTimeSec`,
          )
      }
      if (attack.prepareTimeSec !== undefined && attack.prepareTimeSec < 0)
        throw new Error(`[${id}] active attack '${attack.id}' has a negative prepareTimeSec`)
      // A debuff window is consumed only by the debuff effects, and only they
      // consume it: a debuff effect with no window would be gathered never (the
      // attack would silently do nothing — the failure mode the host check
      // exists to prevent), and a window on an all-steal attack is authored
      // dead weight the countdown UI would show with nothing in it. The
      // schema's `.positive()` covers the file path; this covers a
      // programmatically built mode, as the `prepareTimeSec < 0` check does.
      if (hasDebuff && attack.durationSec === undefined)
        throw new Error(
          `[${id}] active attack '${attack.id}' carries a debuff effect (${DEBUFF_EFFECT_NAMES}) but has no durationSec — on an active attack a debuff applies for a window, and without one it would never apply`,
        )
      if (!hasDebuff && attack.durationSec !== undefined)
        throw new Error(
          `[${id}] active attack '${attack.id}' declares durationSec but carries no debuff effect — only ${DEBUFF_EFFECT_NAMES} consume a window`,
        )
      // Two locks on one attack that overlap (the same target twice, or a
      // single entity inside a whole scope another lock already bars) leave the
      // second authored dead weight — the same class of mistake as a window on
      // an all-steal attack. Judged by the authored `target`, as every check
      // here is.
      const locked: PurchaseTarget[] = []
      for (const ref of attack.effects ?? []) {
        if (ref.type !== 'enemyPurchaseLock' || typeof ref.target !== 'string') continue
        // An unknown target is rejected by the catalog check above.
        for (const t of parsePurchaseTarget(ref.target) ?? []) {
          const overlaps = locked.some(
            (s) =>
              s.scope === t.scope && (s.id === undefined || t.id === undefined || s.id === t.id),
          )
          if (overlaps)
            throw new Error(
              `[${id}] active attack '${attack.id}' carries enemyPurchaseLock effects that overlap on ${t.id ?? `all ${t.scope}s`} — the window already bars it once`,
            )
          locked.push(t)
        }
      }
      if (attack.durationSec !== undefined && attack.durationSec <= 0)
        throw new Error(
          `[${id}] active attack '${attack.id}' has a non-positive durationSec (a window no tick could gather)`,
        )
      // No effect requirement, unlike `durationSec`: a rest is meaningful on a
      // steal too. The schema's `.positive()` covers the file path.
      if (attack.cooldownSec !== undefined && attack.cooldownSec <= 0)
        throw new Error(
          `[${id}] active attack '${attack.id}' has a non-positive cooldownSec (a rest of no length — omit the field)`,
        )
      for (const currency of Object.keys(attack.prepareCost ?? {})) {
        if (!resourceKeys.has(currency))
          throw new Error(
            `[${id}] active attack '${attack.id}' prepareCost references unknown resource '${currency}'`,
          )
      }
    }

    // `stealResource` may only ride an active attack, and must name a real
    // resource. Checked for every attack so a misplaced steal on a passive attack
    // fails loudly rather than silently never resolving.
    for (const ref of attack.effects ?? []) {
      if (ref.type !== 'stealResource') continue
      if (attack.kind !== 'active')
        throw new Error(
          `[${id}] attack '${attack.id}' carries a stealResource effect but is not active (steals resolve on a strike, which only active attacks have)`,
        )
      if (typeof ref.resource === 'string' && !resourceKeys.has(ref.resource))
        throw new Error(
          `[${id}] attack '${attack.id}' stealResource effect references unknown resource '${ref.resource}'`,
        )
      // The take is authored as *either* a share (`fraction`) or a flat quantity
      // (`amount`). The effect's schema already rejects both-or-neither, but as a
      // union it can only report "Invalid input" — so name the mistake here,
      // ahead of the `prepareEffect` pass below that raises the zod error.
      const hasFraction = ref.fraction !== undefined
      const hasAmount = ref.amount !== undefined
      if (hasFraction && hasAmount)
        throw new Error(
          `[${id}] attack '${attack.id}' stealResource effect sets both 'fraction' and 'amount' — use exactly one (a share of the victim's stockpile, or a flat quantity)`,
        )
      if (!hasFraction && !hasAmount)
        throw new Error(
          `[${id}] attack '${attack.id}' stealResource effect sets neither 'fraction' nor 'amount' — use exactly one (a share of the victim's stockpile, or a flat quantity)`,
        )
    }

    // `stealGenerator` — the generator-side twin, checked the same way: active
    // attacks only, a real generator id, and exactly one of `fraction`/`count`.
    for (const ref of attack.effects ?? []) {
      if (ref.type !== 'stealGenerator') continue
      if (attack.kind !== 'active')
        throw new Error(
          `[${id}] attack '${attack.id}' carries a stealGenerator effect but is not active (steals resolve on a strike, which only active attacks have)`,
        )
      if (typeof ref.generator === 'string' && !generatorsById.has(ref.generator))
        throw new Error(
          `[${id}] attack '${attack.id}' stealGenerator effect references unknown generator '${ref.generator}'`,
        )
      const hasFraction = ref.fraction !== undefined
      const hasCount = ref.count !== undefined
      if (hasFraction && hasCount)
        throw new Error(
          `[${id}] attack '${attack.id}' stealGenerator effect sets both 'fraction' and 'count' — use exactly one (a share of the victim's copies, or a flat number of copies)`,
        )
      if (!hasFraction && !hasCount)
        throw new Error(
          `[${id}] attack '${attack.id}' stealGenerator effect sets neither 'fraction' nor 'count' — use exactly one (a share of the victim's copies, or a flat number of copies)`,
        )
    }
  }

  // Effect refs: resolve + parse once up front, so unknown types or malformed
  // params fail at startup rather than mid-tick. Also warms the per-ref cache.
  for (const ref of def.effects ?? []) prepareEffect(ref)
  for (const u of def.upgrades) {
    for (const ref of u.effects ?? []) prepareEffect(ref)
  }
  for (const attack of def.attacks) {
    for (const ref of attack.effects ?? []) prepareEffect(ref)
  }
  for (const pact of def.pacts) {
    for (const ref of pact.effects ?? []) prepareEffect(ref)
  }

  validatePerks(id, def)
  validateMilestones(id, def)
  validateConditionals(id, def)
  validateTradeOffs(id, def)
}

/**
 * The levers a ref pulls: its type and non-numeric params (target, stat, `op`
 * or `stage`), once per numeric param it sets. A lever is one arithmetic
 * bucket: refs in it sum (`add`) or compound (`mult`), so two on one upgrade
 * are always expressible as one ref. Different ops or stages are different
 * levers — `(1 + a·n) × m^n` is no single ref.
 */
function effectLevers(ref: EffectRef): string[] {
  const params = Object.entries(ref)
    .filter(([key]) => key !== 'type' && key !== 'drawback')
    .sort(([a], [b]) => a.localeCompare(b))
  const target = params
    .filter(([, value]) => typeof value !== 'number')
    .map(([key, value]) => `${key} '${String(value)}'`)
    .join(', ')
  return params
    .filter(([, value]) => typeof value === 'number')
    .map(([key]) => `${ref.type} ${key}${target ? ` on ${target}` : ''}`)
}

/**
 * `refs` followed by every branch effect of the conditionals among them (see
 * `seed/conditional.ts`), for the per-type checks: a branch effect is held as
 * if it sat where its conditional sits, so it is checked there too. Reads the
 * raw ref, since these checks run before the refs are parsed; a malformed
 * branch list adds nothing here and fails its own parse in
 * {@link validateConditionals}.
 */
function withBranches(refs: readonly EffectRef[] | undefined): readonly EffectRef[] {
  if (!refs?.some((r) => r.type === CONDITIONAL_EFFECT)) return refs ?? []
  const out: EffectRef[] = []
  for (const ref of refs) {
    out.push(ref)
    if (ref.type !== CONDITIONAL_EFFECT) continue
    for (const branch of [ref.then, ref.otherwise]) {
      if (!Array.isArray(branch)) continue
      for (const item of branch as unknown[])
        if (
          typeof item === 'object' &&
          item !== null &&
          typeof (item as EffectRef).type === 'string'
        )
          out.push(item as EffectRef)
    }
  }
  return out
}

/**
 * A condition names a known resource, generator or upgrade, and asks for a
 * positive number (a whole one for a count). The schema already holds the
 * number positive on the file path; this covers a mode built in code too.
 */
function validateCondition(where: string, condition: Condition, def: ModeDefinition): void {
  const target = conditionTarget(condition)
  if (!(Number.isFinite(target) && target > 0))
    throw new Error(`${where} asks for ${target} — it must be positive`)
  if (isCountCondition(condition) && !Number.isInteger(target))
    throw new Error(`${where} asks for ${target} — a count must be a whole number`)
  if ('resource' in condition && !def.resources.includes(condition.resource))
    throw new Error(`${where} names unknown resource '${condition.resource}'`)
  if (
    'generator' in condition &&
    condition.generator !== undefined &&
    !def.generators.some((g) => g.id === condition.generator)
  )
    throw new Error(`${where} names unknown generator '${condition.generator}'`)
  if (
    'upgrade' in condition &&
    condition.upgrade !== undefined &&
    !def.upgrades.some((u) => u.id === condition.upgrade)
  )
    throw new Error(`${where} names unknown upgrade '${condition.upgrade}'`)
}

/**
 * Conditional effects, wherever they sit (the mode, an upgrade, a perk, a
 * milestone's reward): the params parse, the condition names known things,
 * and every branch effect parses and is allowed both on a conditional's branch
 * (`'conditional'`, the effects whose collectors look inside one) and on the
 * host the conditional sits on. A conditional can't sit on an attack or a pact:
 * its own hosts leave them out, which the generic placement checks enforce.
 */
function validateConditionals(id: string, def: ModeDefinition): void {
  const hosts: { where: string; host: EffectHost; refs: readonly EffectRef[] }[] = [
    { where: 'the mode', host: 'mode', refs: def.effects ?? [] },
    ...def.upgrades.map((u) => ({
      where: `upgrade '${u.id}'`,
      host: 'upgrade' as const,
      refs: u.effects ?? [],
    })),
    ...(def.perks ?? []).map((p) => ({
      where: `perk '${p.id}'`,
      host: 'perk' as const,
      refs: p.effects ?? [],
    })),
    ...(def.milestones ?? []).map((m) => ({
      where: `milestone '${m.id}'`,
      host: 'milestone' as const,
      refs: m.reward.effects,
    })),
  ]
  for (const { where: at, host, refs } of hosts) {
    for (const ref of refs) {
      if (ref.type !== CONDITIONAL_EFFECT) continue
      const where = `[${id}] ${at} conditional`
      const params = conditionalParamsOf(ref)!
      validateCondition(where, params.condition, def)
      for (const branch of [params.then, params.otherwise ?? []]) {
        for (const inner of branch) {
          const allowed = isEffectAllowedOn(inner.type, 'conditional')
          if (!allowed || !isEffectAllowedOn(inner.type, host))
            throw new Error(
              `${where} holds a '${inner.type}' effect, which ${
                allowed
                  ? `can't sit on ${HOST_LABELS[host]}`
                  : "a conditional can't hold: its collector never looks inside one"
              } — here it would silently do nothing`,
            )
          prepareEffect(inner)
          // A cost-curve change is anchored forward-only when the upgrade that
          // makes it is bought (`anchorGeneratorCurves`). A condition flips
          // with no purchase, so a branch `scalingFactor` would re-price every
          // copy already owned, back and forth.
          if (inner.type === 'generatorCost' && inner.scalingFactor !== undefined)
            throw new Error(
              `${where} holds a generatorCost with a scalingFactor, which a conditional can't: a cost curve only changes forward from a purchase, and a condition flips without one — use costFactor`,
            )
        }
      }
    }
  }
}

/**
 * The effect sources held at level 1 besides the mode itself — each perk, and
 * each milestone's reward — labelled for boot errors. The checks that run over
 * every held source read these beside the mode and the upgrades.
 */
function levelOneSources(def: ModeDefinition): { where: string; refs: readonly EffectRef[] }[] {
  return [
    ...(def.perks ?? []).map((p) => ({ where: `perk '${p.id}'`, refs: p.effects ?? [] })),
    ...(def.milestones ?? []).map((m) => ({
      where: `milestone '${m.id}'`,
      refs: m.reward.effects,
    })),
  ]
}

/**
 * Milestones: unique ids; a condition names a known resource, generator or
 * upgrade (the schema already holds its number positive); a deadline is
 * positive and only on a timed milestone, which must have one; and the reward
 * grants something or holds an effect, each effect one a milestone may carry.
 */
function validateMilestones(id: string, def: ModeDefinition): void {
  const seen = new Set<string>()
  for (const milestone of def.milestones ?? []) {
    const where = `[${id}] milestone '${milestone.id}'`
    if (seen.has(milestone.id)) throw new Error(`[${id}] duplicate milestone id '${milestone.id}'`)
    seen.add(milestone.id)
    const { condition, reward, untilSec } = milestone
    const timed = milestone.type === 'timed'
    if (timed && untilSec === undefined) throw new Error(`${where} is timed but has no untilSec`)
    if (!timed && untilSec !== undefined)
      throw new Error(`${where} has an untilSec but isn't timed — it would do nothing`)
    if (untilSec !== undefined && !(Number.isFinite(untilSec) && untilSec > 0))
      throw new Error(`${where} has untilSec ${untilSec} — it must be positive`)
    if (!isMilestoneCondition(condition))
      throw new Error(
        `${where} asks for a '${(condition as Condition).type}' condition, which a milestone can't: it drops through ordinary play, so a ready card would go back to unclaimable`,
      )
    validateCondition(where, condition, def)
    if (!validateGrant(where, reward.grant, def) && reward.effects.length === 0)
      throw new Error(`${where} rewards nothing`)
    for (const ref of reward.effects) {
      if (isEffectAllowedOn(ref.type, 'milestone')) {
        prepareEffect(ref)
        continue
      }
      throw new Error(
        `${where} carries a '${ref.type}' effect, which only applies on ${effectHosts(ref.type)
          .map((h) => HOST_LABELS[h])
          .join(' / ')} — here it would silently do nothing`,
      )
    }
  }
}

/**
 * A bonus and a `drawback` on the same lever of one upgrade or perk net to a
 * single change — a smaller bonus, a disguised nerf, or nothing at all — so the
 * trade-off is empty. A real one pulls a different lever (a cheaper generator
 * that produces less, a stronger attack that takes longer to prepare).
 */
function validateTradeOffs(id: string, def: ModeDefinition): void {
  const hosts = [
    ...def.upgrades.map((u) => ({ where: `upgrade '${u.id}'`, refs: u.effects ?? [] })),
    ...levelOneSources(def),
  ]
  for (const { where, refs } of hosts) {
    const bonusLevers = new Set(refs.filter((r) => r.drawback !== true).flatMap(effectLevers))
    for (const ref of refs) {
      if (ref.drawback !== true) continue
      const lever = effectLevers(ref).find((l) => bonusLevers.has(l))
      if (lever)
        throw new Error(
          `[${id}] ${where} has a bonus and a drawback on the same lever (${lever}): they net to a single change, so the trade-off is empty — author the net value as one ref, or move the drawback to a different lever`,
        )
    }
  }
}

/**
 * A grant (a perk's start, a milestone's reward) names known resources,
 * generators and upgrades, never a goal or coming-soon upgrade, each with a
 * positive amount (a whole number for a count). Returns whether it grants
 * anything.
 */
function validateGrant(where: string, grant: Grant | undefined, def: ModeDefinition): boolean {
  if (!grant) return false
  const resources = new Set(def.resources)
  const generators = new Set(def.generators.map((g) => g.id))
  const upgrades = new Map(def.upgrades.map((u) => [u.id, u]))
  for (const [key, amount] of Object.entries(grant.resources ?? {})) {
    if (!resources.has(key)) throw new Error(`${where} grants unknown resource '${key}'`)
    if (!(Number.isFinite(amount) && amount > 0))
      throw new Error(`${where} grants ${amount} of '${key}' — it must be positive`)
  }
  const checkCount = (kind: string, key: string, count: number): void => {
    if (!(Number.isInteger(count) && count > 0))
      throw new Error(
        `${where} grants ${count} of ${kind} '${key}' — it must be a positive whole number`,
      )
  }
  for (const [key, count] of Object.entries(grant.generators ?? {})) {
    if (!generators.has(key)) throw new Error(`${where} grants unknown generator '${key}'`)
    checkCount('generator', key, count)
  }
  for (const [key, count] of Object.entries(grant.upgrades ?? {})) {
    const upgrade = upgrades.get(key)
    if (!upgrade) throw new Error(`${where} grants unknown upgrade '${key}'`)
    // A goal trophy only wins when bought, so a granted one could never be won.
    if (upgrade.goalType !== undefined || upgrade.comingSoon)
      throw new Error(`${where} grants '${key}', a goal or coming-soon upgrade`)
    checkCount('upgrade', key, count)
  }
  return [grant.resources, grant.generators, grant.upgrades].some(
    (part) => Object.keys(part ?? {}).length > 0,
  )
}

/**
 * Perks: unique ids; each grants something at the start or holds an effect; a
 * start grant names known resources, generators and upgrades (never a goal or
 * coming-soon one); and every held effect is one a perk may carry. A player may
 * hold every perk, so the grants summed over all of them must not take an
 * upgrade past its `purchaseLimit` or a generator past its `limit`. Also checks
 * that each `upgradeCost` effect, wherever it is authored, names a known
 * category.
 */
function validatePerks(id: string, def: ModeDefinition): void {
  const generators = new Map(def.generators.map((g) => [g.id, g]))
  const upgrades = new Map(def.upgrades.map((u) => [u.id, u]))
  const generatorTotals = new Map<string, number>()
  const upgradeTotals = new Map<string, number>()
  const seen = new Set<string>()
  for (const perk of def.perks ?? []) {
    const where = `[${id}] perk '${perk.id}'`
    if (seen.has(perk.id)) throw new Error(`[${id}] duplicate perk id '${perk.id}'`)
    seen.add(perk.id)
    const { start, effects = [] } = perk
    if (!validateGrant(where, start, def) && effects.length === 0)
      throw new Error(`${where} grants nothing and holds no effect`)
    for (const [key, count] of Object.entries(start?.generators ?? {}))
      generatorTotals.set(key, (generatorTotals.get(key) ?? 0) + count)
    for (const [key, count] of Object.entries(start?.upgrades ?? {}))
      upgradeTotals.set(key, (upgradeTotals.get(key) ?? 0) + count)
    for (const ref of effects) {
      if (isEffectAllowedOn(ref.type, 'perk')) {
        prepareEffect(ref)
        continue
      }
      throw new Error(
        `${where} carries a '${ref.type}' effect, which only applies on ${effectHosts(ref.type)
          .map((h) => HOST_LABELS[h])
          .join(' / ')} — here it would silently do nothing`,
      )
    }
  }
  for (const [key, total] of generatorTotals) {
    const limit = generators.get(key)?.limit
    if (limit !== undefined && total > limit)
      throw new Error(
        `[${id}] perks grant ${total} of generator '${key}' between them, past its limit of ${limit}`,
      )
  }
  for (const [key, total] of upgradeTotals) {
    const upgrade = upgrades.get(key)
    const level = (upgrade?.startOwned ? 1 : 0) + total
    if (upgrade && level > upgrade.purchaseLimit)
      throw new Error(
        `[${id}] perks grant upgrade '${key}' up to level ${level} between them, past its limit of ${upgrade.purchaseLimit}`,
      )
  }

  const categories = new Set((def.categories ?? []).map((c) => c.id))
  const hosts = [
    { where: 'the mode', refs: def.effects ?? [] },
    ...def.upgrades.map((u) => ({ where: `upgrade '${u.id}'`, refs: u.effects ?? [] })),
    ...levelOneSources(def),
  ]
  for (const { where, refs } of hosts) {
    for (const ref of withBranches(refs)) {
      if (ref.type !== 'upgradeCost') continue
      if (typeof ref.category === 'string' && !categories.has(ref.category))
        throw new Error(
          `[${id}] ${where} upgradeCost effect names unknown category '${ref.category}'`,
        )
    }
  }
}

// ─── Registry ────────────────────────────────────────────────────────

/**
 * Loaded mode definitions, keyed by mode id. Empty at import: modes are loaded
 * at runtime from their (server-served) tree files via `loadTree` (see
 * `shared/src/tree/codec.ts`), not baked into the bundle. Call `loadTree` once
 * at startup before any `getModeDefinition` call (server reads the file from
 * disk; the client fetches it from the server).
 */
const MODE_REGISTRY = new Map<GameMode, ModeDefinition>()

/**
 * Register a validated mode definition under its id. Idempotent: re-registering
 * the same id overwrites it. Called by `loadTree` after parsing + validating a
 * tree file; not meant to be called with hand-built definitions.
 */
export function registerMode(id: GameMode, def: ModeDefinition): void {
  MODE_REGISTRY.set(id, def)
}

/**
 * Look up the mode definition for a GameMode. Throws if the mode has not been
 * loaded yet — a missing load is a boot-order bug that should surface loudly.
 */
export function getModeDefinition(mode: GameMode): ModeDefinition {
  const def = MODE_REGISTRY.get(mode)
  if (!def) {
    throw new Error(`Mode '${mode}' is not loaded — call loadTree() at startup before use`)
  }
  return def
}

/**
 * Look up a mode definition, or `undefined` if it has not been loaded. Unlike
 * {@link getModeDefinition} this never throws — for callers that must degrade
 * gracefully when a mode's tree isn't loaded (e.g. the balance registry).
 */
export function getModeDefinitionOrUndefined(mode: GameMode): ModeDefinition | undefined {
  return MODE_REGISTRY.get(mode)
}

/** All currently-loaded mode definitions (registration order). */
export function getLoadedModeDefinitions(): ModeDefinition[] {
  return [...MODE_REGISTRY.values()]
}

/**
 * The mode new rooms start on. Its tree (`trees/idler.json`) must always exist —
 * the server refuses to boot without it.
 */
export const DEFAULT_MODE: GameMode = 'idler'

/**
 * Ids of every loaded mode, in registration order. Modes are discovered at
 * runtime (the server scans `shared/trees/`; the client loads the server's
 * list), so this is empty until the trees are loaded. Used for input
 * validation and the lobby picker.
 */
export function getAvailableModes(): GameMode[] {
  return [...MODE_REGISTRY.keys()]
}

/** Whether `mode` names a loaded mode — the check for untrusted mode ids. */
export function isAvailableMode(mode: unknown): mode is GameMode {
  return typeof mode === 'string' && MODE_REGISTRY.has(mode)
}

/** Get the default goal for a mode (first in the goals array). */
export function getDefaultGoal(mode: GameMode): Goal {
  return getModeDefinition(mode).goals[0]
}

/** The creator's "roll a goal at match start" pick, offered beside the mode's goals. */
export const RANDOM_GOAL: RandomGoalChoice = { type: 'random', label: '🎲 Random' }

/**
 * The choice `type` names on `mode`: one of the mode's goals, or `RANDOM_GOAL`
 * when there is more than one goal to roll between. `undefined` otherwise.
 */
export function findGoalChoice(mode: GameMode, type: string): GoalChoice | undefined {
  const goals = getModeDefinition(mode).goals
  if (type === 'random') return goals.length > 1 ? RANDOM_GOAL : undefined
  return goals.find((g) => g.type === type)
}

/**
 * The authoritative choice for an untrusted goal payload: `null` when it names
 * nothing `mode` offers; otherwise our own `RANDOM_GOAL`, or the predefined goal
 * with the client's tunable clamped onto it (see `customizeGoal`). The label,
 * safety cap and any extra fields come from our data, never from the payload.
 */
export function sanitizeGoalChoice(mode: GameMode, requested: unknown): GoalChoice | null {
  if (!requested || typeof requested !== 'object' || !('type' in requested)) return null
  if (typeof requested.type !== 'string') return null
  const base = findGoalChoice(mode, requested.type)
  if (!base) return null
  if (base.type === 'random') return base
  // Same `type` as `base`, so it reads as that goal; only its tunable is used.
  return customizeGoal(base, requested as Goal)
}

/**
 * Whether `choice` names something a room on `mode` may hold. Only the `type`
 * matters — use `sanitizeGoalChoice` to get a goal whose every field is ours.
 */
export function isAvailableGoalChoice(mode: GameMode, choice: unknown): choice is GoalChoice {
  return sanitizeGoalChoice(mode, choice) !== null
}

/**
 * The concrete goal a match plays for a room's pick: a goal passes through,
 * `random` rolls one of the mode's goals. `random` is injectable for tests.
 */
export function resolveGoal(
  mode: GameMode,
  choice: GoalChoice,
  random: () => number = Math.random,
): Goal {
  if (choice.type !== 'random') return choice
  const goals = getModeDefinition(mode).goals
  return goals[Math.min(goals.length - 1, Math.floor(random() * goals.length))]
}

/**
 * The goals the quick-match picker offers: each goal type some loaded mode
 * has, once, as the first mode to have it defines it (registration order).
 */
export function getQuickGoals(): Goal[] {
  const byType = new Map<Goal['type'], Goal>()
  for (const mode of MODE_REGISTRY.values()) {
    for (const goal of mode.goals) if (!byType.has(goal.type)) byType.set(goal.type, goal)
  }
  return [...byType.values()]
}

/** The quick-match pick for an untrusted value: a goal type some mode offers, else `random`. */
export function sanitizeQuickGoal(requested: unknown): QuickGoal {
  return getQuickGoals().find((g) => g.type === requested)?.type ?? 'random'
}

/**
 * The mode and goal a quick match plays for its pick: a random mode among those
 * that offer the goal type, at that mode's tuning of it; for `random`, any mode
 * and any of its goals. `random` is injectable for tests.
 */
export function resolveQuickGoal(
  pick: QuickGoal,
  random: () => number = Math.random,
): { mode: GameMode; goal: Goal } {
  const roll = <T>(items: readonly T[]): T =>
    items[Math.min(items.length - 1, Math.floor(random() * items.length))]
  const offering = getAvailableModes().filter(
    (m) => pick === 'random' || getModeDefinition(m).goals.some((g) => g.type === pick),
  )
  // A pick no mode offers (sanitized away upstream) falls back to any mode.
  const mode = roll(offering.length > 0 ? offering : getAvailableModes())
  const goals = getModeDefinition(mode).goals
  return { mode, goal: goals.find((g) => g.type === pick) ?? roll(goals) }
}

/**
 * Apply a creator's custom value (target score / duration) onto a predefined
 * goal, clamping it to safe bounds. Non-customizable fields (label, safety cap)
 * always come from `base`, so the result is authoritative regardless of what
 * the client sent. Returns `base` unchanged for goal types without a tunable.
 */
export function customizeGoal(base: Goal, requested: Goal): Goal {
  if (base.type === 'target-score' && requested.type === 'target-score') {
    return { ...base, target: clampInt(requested.target, MIN_TARGET_SCORE, MAX_TARGET_SCORE) }
  }
  if (base.type === 'timed' && requested.type === 'timed') {
    return {
      ...base,
      durationSec: clampInt(requested.durationSec, MIN_ROUND_DURATION_SEC, MAX_ROUND_DURATION_SEC),
    }
  }
  return base
}

function clampInt(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min
  return Math.min(max, Math.max(min, Math.round(value)))
}

/** Upgrades visible/valid under the given goal — filters out goal-tagged upgrades whose tag doesn't match. */
export function getAvailableUpgrades(
  mode: ModeDefinition,
  goal: Goal | null,
): readonly UpgradeDefinition[] {
  return mode.upgrades.filter((u) => !u.goalType || u.goalType === goal?.type)
}

// ─── Initial State ───────────────────────────────────────────────────

/** Create a fresh player state for a given mode, holding the given perks (see `PerkDefinition`). */
export function createInitialState(
  mode: ModeDefinition,
  perks: readonly string[] = [],
): PlayerState {
  const state: PlayerState = {
    score: 0,
    resources: { ...mode.initialResources },
    upgrades: Object.fromEntries(mode.upgrades.map((u) => [u.id, u.startOwned ? 1 : 0])),
    generators: Object.fromEntries(mode.generators.map((g) => [g.id, 0])),
    pendingAttacks: [],
    meta: structuredClone(mode.initialMeta),
  }
  if (perks.length === 0) return state
  // Each perk's start grant, once, on top of the mode's starting state. From
  // here on they are ordinary holdings: spent, sold and stolen like any other.
  // Granted resources are not score, the same as the mode's own starting ones.
  state.perks = [...perks]
  const held = perks.map((id) => {
    const perk = mode.perks?.find((p) => p.id === id)
    if (!perk) throw new Error(`unknown perk '${id}'`)
    return perk.start ?? {}
  })
  // Upgrades before generators, so a granted cost-scaling upgrade sets the
  // curve the granted generators start on rather than re-anchoring it.
  const timed = timedUpgradeIds(mode)
  for (const start of held) {
    for (const [key, count] of Object.entries(start.upgrades ?? {})) {
      for (let i = 0; i < count; i++) {
        grantUpgradeLevel(state, key, mode)
        recordPurchaseTime(state, key, timed.has(key))
      }
    }
  }
  for (const start of held) {
    for (const [key, amount] of Object.entries(start.resources ?? {}))
      state.resources[key] = (state.resources[key] ?? 0) + amount
    for (const [key, count] of Object.entries(start.generators ?? {}))
      state.generators[key] = (state.generators[key] ?? 0) + count
  }
  return state
}

// ─── Purchase Helpers ─────────────────────────────────────────────────

/** Whether an upgrade can be purchased infinitely. */
export function isUnlimited(upgrade: UpgradeDefinition): boolean {
  return upgrade.purchaseLimit === Infinity
}

// ─── Highlight ────────────────────────────────────────────────────────
//
// The `is*Unlocked` / `is*Active` system predicates live in `unlock-gates`.

/**
 * Apply a highlight selection to `state`, returning whether it was accepted.
 *
 * The one validator for the mechanic: the highlight must be unlocked and not on
 * clicks (there is nothing to pick then), and the selection must be either a
 * resource this mode declares or `null` (release).
 * Every writer goes through here — the server's player and bot paths, the
 * client's prediction and its reconciliation replay, and the simulator — so a
 * selection can't be legal on one and silently dropped on another.
 */
export function applyHighlightSelection(
  state: PlayerState,
  mode: ModeDefinition,
  highlight: string | null,
): boolean {
  if (!isHighlightActive(state, mode) || isHighlightOnClicks(state, mode)) return false
  if (highlight !== null && !mode.resources.includes(highlight)) return false
  state.meta.highlight = highlight
  return true
}

/**
 * The multiplicative bonus currently applied to the highlighted resource:
 * `highlightMultiplier` effects — mode-level (always on) and owned upgrades
 * (compounding `multiplier ^ owned`, matching `collectModifiers`) — times the
 * highlight battery's current factor, times every open `highlightSurge` window
 * (a raw modifier, so applied verbatim).
 *
 * Returns `1` when nothing boosts the highlight, and also while the bonus has
 * nowhere to land (nothing highlighted and not on clicks). Otherwise independent
 * of *which* resource is highlighted (the factor only moves between resources).
 */
export function getHighlightMultiplier(state: Readonly<PlayerState>, mode: ModeDefinition): number {
  // No target → no bonus lands anywhere, so report neutral rather than the
  // battery factor alone.
  if (getHighlightTarget(state, mode) === null) return 1
  let mult = batteryFactor(state, mode)
  forEachHeldEffectOutput(state, mode, 'highlightMultiplier', (out, owned) => {
    if ('kind' in out && out.kind === 'baseModifier' && out.stage === 'multiplicative') {
      mult *= out.value ** owned
    }
  })
  forEachHeldEffectOutput(state, mode, 'highlightSurge', (out) => {
    if (!('kind' in out) && out.stage === 'multiplicative') mult *= out.value
  })
  return mult
}

/**
 * The pipeline field the highlight bonus lands on for this player right now:
 * every click (`clickIncome`) while a `highlightOnClicks` grant is in force,
 * else the highlighted resource's production (its resource id), or `null` while
 * nothing is highlighted.
 *
 * The one place that decides it, so every highlight bonus follows it: the
 * `highlightMultiplier` effects and the lantern (`collectModifiers`), and the
 * incoming highlight debuffs and pact boosts (`resolveEnemyDebuffs`).
 */
export function getHighlightTarget(
  state: Readonly<PlayerState>,
  mode: ModeDefinition,
): string | null {
  return isHighlightOnClicks(state, mode) ? 'clickIncome' : readHighlight(state)
}

/**
 * Whether a UI panel is currently accessible for this player. A panel is gated by
 * any `panelUnlock` effect naming it: locked until that grant is in force (an
 * owned upgrade, or the mode's starting effects, which grant for the whole round).
 * Panels nothing unlocks are always available. (See `unlock-gates` for the reverse
 * index this and the other unlock gates share — `isPanelUnlocked` runs every frame
 * via the tab-lock refresh, so the check is an O(grants-for-this-panel) lookup,
 * not a full tree scan.)
 */
export function isPanelUnlocked(
  state: Readonly<PlayerState>,
  mode: ModeDefinition,
  panelId: string,
): boolean {
  const gate = panelGate(mode, panelId)
  if (!gate) return true // nothing gates this panel → always available
  return isGranted(state, gate)
}

/**
 * Whether an attack is available to this player. Granted by an `unlockAttack`
 * effect naming it — an owned upgrade's, or one of the mode's starting effects.
 * Unlike `isPanelUnlocked`, an attack nothing unlocks is *hidden* by default
 * (attacks only appear once unlocked). The attack itself has no behavior yet —
 * this gates its appearance in the attack panel.
 */
export function isAttackUnlocked(
  state: Readonly<PlayerState>,
  mode: ModeDefinition,
  attackId: string,
): boolean {
  return isGranted(state, attackGate(mode, attackId))
}

/** The attack ids this player has unlocked, in mode declaration order. */
export function unlockedAttacks(state: Readonly<PlayerState>, mode: ModeDefinition): string[] {
  return allAttackIds(mode).filter((id) => isAttackUnlocked(state, mode, id))
}

/**
 * Whether a pact is available to this player. Granted by an `unlockPact` effect
 * naming it — an owned upgrade's, or one of the mode's starting effects. Unlike
 * `isPanelUnlocked`, a pact nothing unlocks is *hidden* by default (pacts only
 * appear once unlocked). Unlocking is what puts a passive pact in force (see
 * `pactsInForce`), so this gates both its appearance in the international
 * relationship panel and its buffs.
 */
export function isPactUnlocked(
  state: Readonly<PlayerState>,
  mode: ModeDefinition,
  pactId: string,
): boolean {
  return isGranted(state, pactGate(mode, pactId))
}

/** The pact ids this player has unlocked, in mode declaration order. */
export function unlockedPacts(state: Readonly<PlayerState>, mode: ModeDefinition): string[] {
  return allPactIds(mode).filter((id) => isPactUnlocked(state, mode, id))
}

/**
 * Whether the viewing player may see a slice of opponent intel (e.g.
 * `'resources'`) in the espionage panel. Granted by an `accessEnemyData` effect
 * naming that key — an owned upgrade's, or one of the mode's starting effects.
 * Unlike `isPanelUnlocked`, an ungranted key is *hidden* by default (a key nothing
 * grants is never visible). `state` is the *viewer's* own state — the spy unlocks
 * visibility into the opponent.
 */
export function hasEnemyDataAccess(
  state: Readonly<PlayerState>,
  mode: ModeDefinition,
  dataKey: string,
): boolean {
  return isGranted(state, enemyDataGate(mode, dataKey))
}

// ─── Modifier Collection ─────────────────────────────────────────────

/** The modifier pass's raw result, before generator output is folded into resources. */
interface CollectedModifiers {
  /** Everything the pipeline consumes directly (resource + click tracks). */
  readonly modifiers: Modifier[]
  /**
   * Per-generator bonuses, keyed by generator id (an entry per declared
   * generator): `add` is per unit, before the owned count.
   */
  readonly generatorModifiers: Map<string, LayerAccumulator>
}

/**
 * Expand a sentinel `field` into the concrete targets it stands for
 * ({@link ALL_RESOURCES_FIELD} → every resource, {@link ALL_GENERATORS_FIELD} →
 * every generator id, {@link HIGHLIGHTED_FIELD} → wherever the highlight lands
 * per {@link getHighlightTarget}, possibly nowhere), or `null` if `field` isn't
 * a sentinel. The single source of truth for what each sentinel means, shared by
 * the pipeline routing (which *applies* each target) and the dynamic-bonus
 * report (which *lists* them), so the two can never disagree.
 */
function expandSentinelField(
  field: string,
  state: Readonly<PlayerState>,
  mode: ModeDefinition,
): readonly string[] | null {
  if (field === ALL_RESOURCES_FIELD) return mode.resources
  if (field === ALL_GENERATORS_FIELD) return mode.generators.map((g) => g.id)
  if (field === HIGHLIGHTED_FIELD) {
    const target = getHighlightTarget(state, mode)
    return target === null ? [] : [target]
  }
  return null
}

/**
 * Run the modifier pass: mode-level effects, owned upgrades and perks, with
 * generator-targeted modifiers held back in their own accumulators rather than
 * folded into resource rates. Shared by {@link collectModifiers} (which folds
 * them) and {@link collectGeneratorOutputs} (which reports them).
 */
function collectRawModifiers(
  state: Readonly<PlayerState>,
  mode: ModeDefinition,
): CollectedModifiers {
  const modifiers: Modifier[] = []

  const generatorIds = new Set(mode.generators.map((g) => g.id))
  const generatorModifiers = new Map<string, LayerAccumulator>()
  for (const gen of mode.generators) generatorModifiers.set(gen.id, freshLayer())

  // Route a single state-derived modifier: an aggregate sentinel fans out into
  // one call per concrete target; generator-targeted ones accumulate into the
  // per-generator totals; everything else is pushed directly. Sentinels are
  // expanded here, so the pure pipeline never sees one.
  const routeModifier = (mod: Modifier): void => {
    const expanded = expandSentinelField(mod.field, state, mode)
    if (expanded) {
      for (const field of expanded) routeModifier({ ...mod, field })
      return
    }
    if (generatorIds.has(mod.field)) {
      accumulate(generatorModifiers.get(mod.field)!, mod.stage, mod.value)
    } else {
      modifiers.push(mod)
    }
  }

  // Route a `baseModifier` output with the owning upgrade's owned-count
  // compounding: additive and increased scale linearly (× owned) — the point of
  // `increased` is that levels add up — while multiplicative compounds
  // (^ owned). An aggregate sentinel fans out after compounding; generator-
  // targeted bonuses feed the per-generator accumulator (additive per-unit ×
  // owned, applied again per generator below); everything else is pushed to the
  // pipeline.
  const routeBaseModifier = (o: BaseModifierOutput, owned: number): void => {
    const expanded = expandSentinelField(o.field, state, mode)
    if (expanded) {
      for (const field of expanded) routeBaseModifier({ ...o, field }, owned)
      return
    }
    const value = o.stage === 'multiplicative' ? o.value ** owned : o.value * owned
    if (generatorIds.has(o.field)) {
      accumulate(generatorModifiers.get(o.field)!, o.stage, value)
    } else {
      modifiers.push({ stage: o.stage, field: o.field, value })
    }
  }

  // Route an effect's outputs. Production `Modifier`s feed the pipeline verbatim;
  // `baseModifier`s feed it with owned-count compounding — per-upgrade effects
  // pass the owning upgrade's owned count, while mode-level effects (no count)
  // apply once (`owned ?? 1`). Cost-track outputs (`GeneratorCostOutput`) and
  // the unlock outputs belong to other subsystems and are ignored here.
  const routeEffect = (
    out: EffectOutput | readonly EffectOutput[] | null,
    owned?: number,
  ): void => {
    for (const o of normalizeEffectOutputs(out)) {
      if ('kind' in o && o.kind === 'baseModifier') {
        routeBaseModifier(o, owned ?? 1)
      } else if (!('kind' in o)) {
        // A raw pipeline modifier is the one output with no `kind` tag. (A
        // kinded output that also carries a `stage` — a pact's `mirrorModifier`
        // rule — is not a modifier yet; its collector resolves it.)
        routeModifier(o)
      }
    }
  }

  // Every held source: the mode's own effects at level 1, then each owned
  // upgrade's at its owned count, which drives `baseModifier` compounding
  // (state-derived effects ignore it).
  forEachHeldEffectSource(state, mode, (refs, owned) => {
    for (const ref of refs) routeEffect(applyEffect(ref, state, mode), owned)
  })

  // The highlight battery multiplies whatever the highlight boosts on top of
  // what `highlightMultiplier` effects already gave it. Applied here rather than
  // as a registered effect for two reasons: its parameters are *already* folded
  // across every owning upgrade by `collectBatteryParams`, so routing it through
  // `routeBaseModifier` would compound the owned count a second time; and an
  // effect that reads the battery would close an import cycle
  // (`effects/index` → seed → `highlight-battery` → `effects/index`).
  const factor = batteryFactor(state, mode)
  if (factor !== 1)
    routeModifier({ stage: 'multiplicative', field: HIGHLIGHTED_FIELD, value: factor })

  return { modifiers, generatorModifiers }
}

/**
 * How much one generator produces, broken into the parts that compose it:
 * `effective = (ratePerUnit + additivePerUnit) × owned × (1 + increased) × multiplier`.
 *
 * These are the generator's *own* numbers — resource-wide stages (highlight,
 * global multipliers, enemy debuffs) apply afterwards to the resource as a
 * whole, so a generator's delivered share of a rate can exceed `effective`.
 */
export interface GeneratorOutput {
  /** How many of this generator the player owns (0 for unowned). */
  readonly owned: number
  /** The generator's authored rate, per unit. */
  readonly ratePerUnit: number
  /** Additive bonuses granted to this generator, per unit. */
  readonly additivePerUnit: number
  /** Summed `increased` fractions on this generator's output (0 = none; 0.3 = +30%). */
  readonly increased: number
  /** Multiplicative bonuses on this generator's total output (1 = none). */
  readonly multiplier: number
  /** What this generator feeds the pipeline, before resource-wide stages. */
  readonly effective: number
}

/** Compose one generator's output from its authored rate + accumulated bonuses. */
function generatorOutput(
  gen: GeneratorDefinition,
  owned: number,
  acc: Readonly<LayerAccumulator>,
): GeneratorOutput {
  const ratePerUnit = gen.production.rate
  return {
    owned,
    ratePerUnit,
    additivePerUnit: acc.add,
    increased: acc.inc,
    multiplier: acc.mult,
    effective: (ratePerUnit + acc.add) * owned * layerFactor(acc),
  }
}

/**
 * Collect all active modifiers for a player: mode-level effects + owned upgrades.
 * This is the bridge between game domain types and the pure pipeline.
 *
 * Generator-targeted bonuses are folded here: each owned generator contributes
 * its {@link GeneratorOutput.effective} rate as one additive modifier on the
 * resource it produces (see {@link collectGeneratorOutputs} for the parts).
 */
export function collectModifiers(state: Readonly<PlayerState>, mode: ModeDefinition): Modifier[] {
  const { modifiers, generatorModifiers } = collectRawModifiers(state, mode)

  for (const gen of mode.generators) {
    const owned = state.generators[gen.id] ?? 0
    if (owned <= 0) continue
    const { effective } = generatorOutput(gen, owned, generatorModifiers.get(gen.id)!)
    modifiers.push({ stage: 'additive', field: gen.production.resource, value: effective })
  }

  return modifiers
}

/**
 * The rate a `production` condition reads (see `conditions.ts`): the player's
 * own passive rates, which `conditionProgress` measures with every conditional
 * suspended. Installed here because the pipeline can't be imported from
 * there without a cycle.
 */
setProductionProbe((state, mode) =>
  computePassiveRates(collectModifiers(state, mode), mode.resources),
)

/**
 * Decompose every generator's output into its authored rate, the additive
 * bonuses it has been granted, and its multiplier — the parts `collectModifiers`
 * collapses into a single number. For display (the data panel's per-generator
 * rows); the pipeline itself only needs the composed rate.
 *
 * Every declared generator gets an entry, including unowned ones (`owned: 0`,
 * `effective: 0`) — their bonus accumulators are still reported, so a caller can
 * show what a generator *would* produce.
 */
export function collectGeneratorOutputs(
  state: Readonly<PlayerState>,
  mode: ModeDefinition,
): Record<string, GeneratorOutput> {
  const { generatorModifiers } = collectRawModifiers(state, mode)
  const outputs: Record<string, GeneratorOutput> = {}
  for (const gen of mode.generators) {
    const owned = state.generators[gen.id] ?? 0
    outputs[gen.id] = generatorOutput(gen, owned, generatorModifiers.get(gen.id)!)
  }
  return outputs
}

/**
 * Attribution of one resource's passive rate to the systems that produce it.
 * `base + generators` always equals `total` (the same number the header shows),
 * and `byGenerator` sums to `generators`. See {@link computeRateBreakdown}.
 */
export interface ResourceRateBreakdown {
  /** Authoritative per-second rate (matches `computePassiveRates`). */
  total: number
  /**
   * The base producer: the mode's starting effects, *including* every
   * upgrade boost applied to them. Upgrades are not a bucket of their own — a
   * base-boosting upgrade shows up here, a generator-boosting one in
   * `generators`.
   */
  base: number
  /** Contribution of all generators producing this resource. */
  generators: number
  /** Per-generator contribution (owned generators producing this resource). */
  byGenerator: Record<string, number>
}

/** Shallow player-state clone with every generator un-owned. */
function playerWithoutGenerators(state: Readonly<PlayerState>): PlayerState {
  return {
    score: state.score,
    resources: { ...state.resources },
    upgrades: { ...state.upgrades },
    generators: {},
    pendingAttacks: [...state.pendingAttacks],
    meta: structuredClone(state.meta),
  }
}

/**
 * Decompose each resource's passive rate into base / generator contributions,
 * for display (e.g. the data panel).
 *
 * The generator bucket is measured by *differencing* the full pipeline against
 * the pipeline with no generators owned, so shared multiplicative stages
 * (highlight, global multipliers, debuffs) cancel and the two buckets telescope
 * back to the authoritative total — regardless of how the modifiers compose.
 * Optional `debuffs` (from `collectEnemyDebuffs`) are merged in so the total
 * matches the income the server actually applies.
 *
 * `byGenerator` splits the generator bucket across owned generators in
 * proportion to their *effective* output (`collectGeneratorOutputs`, i.e. after
 * their own additive/multiplicative bonuses); generators are mutually additive,
 * so this preserves the exact bucket sum. Weighting by the authored rate instead
 * would misattribute the bucket whenever a bonus targets one generator — a
 * ×3-boosted tier would report the same share as an unboosted one.
 *
 * Upgrades are deliberately *not* a bucket: they have no standalone output, they
 * scale whichever producer they target. An upgrade boosting generator output is
 * folded into `generators`, one boosting the base producer into `base`.
 */
export function computeRateBreakdown(
  state: Readonly<PlayerState>,
  mode: ModeDefinition,
  debuffs: readonly Modifier[] = [],
): Record<string, ResourceRateBreakdown> {
  const { resources } = mode
  const rateFor = (player: Readonly<PlayerState>): Record<string, number> =>
    computePassiveRates([...collectModifiers(player, mode), ...debuffs], resources)

  const total = rateFor(state)
  const noGen = rateFor(playerWithoutGenerators(state))

  // Effective generator output per resource, for proportionally splitting the
  // generator bucket across the individual generators that feed it.
  const outputs = collectGeneratorOutputs(state, mode)
  const genOutByResource = new Map<string, { total: number; byId: Record<string, number> }>()
  for (const gen of mode.generators) {
    const { effective } = outputs[gen.id]
    if (effective <= 0) continue
    const entry = genOutByResource.get(gen.production.resource) ?? { total: 0, byId: {} }
    entry.total += effective
    entry.byId[gen.id] = (entry.byId[gen.id] ?? 0) + effective
    genOutByResource.set(gen.production.resource, entry)
  }

  const result: Record<string, ResourceRateBreakdown> = {}
  for (const r of resources) {
    const t = total[r] ?? 0
    const base = noGen[r] ?? 0
    const generators = t - base

    const byGenerator: Record<string, number> = {}
    const out = genOutByResource.get(r)
    if (out && out.total > 0) {
      for (const [id, effective] of Object.entries(out.byId)) {
        byGenerator[id] = generators * (effective / out.total)
      }
    }

    result[r] = { total: t, base, generators, byGenerator }
  }
  return result
}

/**
 * One owned upgrade's *live* contribution: the modifiers its state-dependent
 * effects emit for the state it was collected against. See
 * {@link collectDynamicBonuses}.
 */
export interface DynamicBonus {
  /** The owned upgrade these modifiers come from. */
  readonly upgradeId: string
  /** What it is contributing right now (never empty). */
  readonly modifiers: readonly Modifier[]
}

/**
 * Snapshot what every owned *dynamic* upgrade is worth at this instant, for
 * display (e.g. the data panel's live-bonuses section).
 *
 * Only effects flagged `dynamic` (see `EffectDef.dynamic`) are read — a bank
 * that scales with the stockpile, a synergy that tracks generator ownership.
 * Flat bonuses are excluded on purpose: their value is already printed on the
 * upgrade card, so re-listing them would bury the numbers that actually move.
 * An upgrade whose dynamic effects are all currently inactive (no generators
 * owned, empty stockpile) is omitted entirely.
 *
 * Dynamic effects emit raw {@link Modifier}s, which are applied verbatim — no
 * owned-count compounding — so what's reported here is exactly what the
 * pipeline receives. Mode-level effects are out of scope: they're always-on and
 * have no upgrade to name in the UI.
 */
export function collectDynamicBonuses(
  state: Readonly<PlayerState>,
  mode: ModeDefinition,
): DynamicBonus[] {
  const bonuses: DynamicBonus[] = []
  for (const upgrade of mode.upgrades) {
    if ((state.upgrades[upgrade.id] ?? 0) <= 0) continue
    const modifiers: Modifier[] = []
    for (const ref of upgrade.effects ?? []) {
      if (!isDynamicEffect(ref.type)) continue
      for (const out of normalizeEffectOutputs(applyEffect(ref, state, mode))) {
        // Only raw pipeline modifiers are reportable here. A dynamic effect that
        // returns a *kinded* output (e.g. a `baseModifier`) is skipped — the UI
        // has no owned-count-compounded value to show for it. Keep dynamic
        // effects emitting raw `Modifier`s if their live worth should surface.
        if ('kind' in out || !('stage' in out)) continue
        // Fan out a sentinel to its concrete targets so the report matches the
        // pipeline (and the panel can collapse "all resources").
        const expanded = expandSentinelField(out.field, state, mode)
        if (expanded) for (const field of expanded) modifiers.push({ ...out, field })
        else modifiers.push(out)
      }
    }
    if (modifiers.length > 0) bonuses.push({ upgradeId: upgrade.id, modifiers })
  }
  return bonuses
}

/** Where a held conditional sits: the mode, or an owned upgrade, a perk or a claimed milestone. */
export interface ConditionalSource {
  readonly kind: 'mode' | 'upgrade' | 'perk' | 'milestone'
  /** The upgrade, perk or milestone id; absent for the mode. */
  readonly id?: string
}

/** One conditional effect a player holds, and where its condition stands. */
export interface HeldConditional {
  readonly source: ConditionalSource
  readonly params: ConditionalParams
  readonly progress: ConditionProgress
  /** The branch in force: `then` while the condition holds, else `otherwise`. */
  readonly side: 'then' | 'otherwise'
}

/**
 * Every conditional effect the player holds, in held-walk order (the mode,
 * owned upgrades, perks, claimed milestones), with its condition's progress
 * and the branch in force: for display (the data panel's live bonuses). The
 * branch is judged on the same reading as the pipeline's, so what is shown is
 * what is paid.
 */
export function collectHeldConditionals(
  state: Readonly<PlayerState>,
  mode: ModeDefinition,
): HeldConditional[] {
  const held: HeldConditional[] = []
  const visit = (source: ConditionalSource, refs: readonly EffectRef[] | undefined): void => {
    for (const ref of refs ?? []) {
      const params = conditionalParamsOf(ref)
      if (!params) continue
      const progress = conditionProgress(state, params.condition, mode)
      const side = progress.current >= progress.target ? 'then' : 'otherwise'
      held.push({ source, params, progress, side })
    }
  }
  visit({ kind: 'mode' }, mode.effects)
  for (const upgrade of mode.upgrades)
    if ((state.upgrades[upgrade.id] ?? 0) > 0)
      visit({ kind: 'upgrade', id: upgrade.id }, upgrade.effects)
  for (const id of state.perks ?? [])
    visit({ kind: 'perk', id }, mode.perks?.find((p) => p.id === id)?.effects)
  for (const id of state.milestones ?? [])
    visit({ kind: 'milestone', id }, mode.milestones?.find((m) => m.id === id)?.reward.effects)
  return held
}

/**
 * Collect the *offensive* modifiers a player's attacks currently inflict on the
 * **opponent**. These are gathered from `attacker` but applied to the other
 * player's pipeline (merge them with the defender's own `collectModifiers`
 * output before running `computePassiveRates` / `applyPassiveTick`).
 *
 * Two sources, walked by {@link attacksInForce}: every unlocked `passive`
 * attack (always-on), and every `active` attack whose debuff window is open
 * (see `resolveAttackStrike`). Each attack's `enemyModifier`-emitting effects
 * (e.g. `enemyProductionModifier`) become raw {@link Modifier}s (no owned-count
 * compounding — an attack is unlocked or it isn't). The attacker's state is
 * passed to `applyEffect` so state-relative debuffs can read it; today's effects
 * are state-independent.
 *
 * The authored value is scaled by the attacker's `power`
 * ({@link collectAttackParams}) via {@link scaleDebuffValue} — which moves the
 * *distance from neutral*, so a stronger debuff means `0.9 → 0.8`, never
 * `0.9 → 1.8`.
 *
 * Debuffs come out **as authored**, which can include the virtual
 * {@link HIGHLIGHT_FACTOR_TARGET} field. Run them through
 * {@link resolveEnemyDebuffs} before handing them to the pipeline.
 */
export function collectEnemyDebuffs(
  attacker: Readonly<PlayerState>,
  mode: ModeDefinition,
): Modifier[] {
  const debuffs: Modifier[] = []
  for (const attack of attacksInForce(attacker, mode)) {
    const { power } = collectAttackParams(attacker, mode, attack.id)
    for (const ref of attack.effects ?? []) {
      for (const out of normalizeEffectOutputs(applyEffect(ref, attacker, mode))) {
        if (!('kind' in out) || out.kind !== 'enemyModifier') continue
        const { stage, field, value } = out.modifier
        debuffs.push({ stage, field, value: scaleDebuffValue(stage, value, power) })
      }
    }
  }
  return debuffs
}

/**
 * The floor a highlight debuff can drag the effective factor down to. Held at
 * neutral (×1) on purpose: an incoming debuff can cancel the highlight bonus but
 * never invert it into a penalty, so a debuffed highlight is never *worse* than
 * releasing.
 */
export const HIGHLIGHT_DEBUFF_FLOOR = 1

/**
 * The victim's effective highlight factor once incoming highlight debuffs scale
 * its **bonus**, not the whole factor.
 *
 * `factor` is the composite F (`getHighlightMultiplier`: battery × every
 * `highlightMultiplier` × any open `highlightSurge`). The highlight-factor
 * debuffs fold as
 *
 *   F' = max(1, 1 + (F − 1)·∏vₘ + Σvₐ)
 *
 * over their multiplicative values (vₘ ∈ (0,1)) and additive ones (vₐ < 0).
 * Scaling the bonus above neutral — rather than the whole factor — makes one
 * authored value mean "your highlight investment is worth N% less" at every
 * point on the curve, instead of erasing a small factor while barely denting a
 * large one. A multiplicative debuff shrinks the bonus (F' stays > 1); an
 * additive one subtracts from the factor and can cancel the bonus entirely, but
 * the {@link HIGHLIGHT_DEBUFF_FLOOR} clamps it at neutral — never a penalty.
 *
 * Returns `factor` unchanged when there is no bonus to cut (F ≤ 1) — an
 * uninvested highlight takes no debuff, and it keeps the F' / F ratio safe.
 */
export function debuffedHighlightFactor(factor: number, debuffs: readonly Modifier[]): number {
  if (factor <= 1) return factor
  let mult = 1
  let add = 0
  for (const debuff of debuffs) {
    if (debuff.field !== HIGHLIGHT_FACTOR_TARGET) continue
    if (debuff.stage === 'multiplicative') mult *= debuff.value
    else add += debuff.value
  }
  return Math.max(HIGHLIGHT_DEBUFF_FLOOR, 1 + (factor - 1) * mult + add)
}

/**
 * The attacks whose offensive effects `attacker` is inflicting right now, in a
 * stable order: every unlocked **passive** attack (always-on), then every
 * **active** attack with an open debuff window, in the order the windows were
 * opened. The single walk both enemy-debuff collectors share, so "what is in
 * force" can't be answered differently for production than for prices.
 *
 * The window pass deliberately skips the unlock re-check the passive pass makes:
 * the strike already landed and was paid for, so whether the gating upgrade is
 * still held is not a question the engine should be able to answer differently
 * (unlocks are monotonic today, so this is future-proofing, not a behavior
 * change). Expiry is judged here, at read time, against the attacker's own
 * `meta.gameSec` — an expired window the server has not swept yet contributes
 * nothing, which is what makes the sweep hygiene rather than correctness. A
 * window naming an unknown attack is skipped.
 */
function attacksInForce(attacker: Readonly<PlayerState>, mode: ModeDefinition): AttackDefinition[] {
  const attackById = new Map(mode.attacks.map((a) => [a.id, a]))
  const inForce: AttackDefinition[] = []
  for (const attackId of unlockedAttacks(attacker, mode)) {
    const attack = attackById.get(attackId)
    if (attack?.kind === 'passive') inForce.push(attack)
  }
  for (const { attack } of windowsInForce(attacker, mode)) inForce.push(attack)
  return inForce
}

/**
 * The window pass of {@link attacksInForce} on its own: every **active** attack
 * with an open debuff window, paired with when that window closes, in the order
 * the windows were opened. Split out so a collector that needs the expiry (the
 * purchase lock's victim-side countdown) reads it from the same walk rather
 * than re-deriving "which windows are open" on its own.
 */
function windowsInForce(
  attacker: Readonly<PlayerState>,
  mode: ModeDefinition,
): { attack: AttackDefinition; expiresAtSec: number }[] {
  const attackById = new Map(mode.attacks.map((a) => [a.id, a]))
  const gameSec = (attacker.meta.gameSec as number | undefined) ?? 0
  const open: { attack: AttackDefinition; expiresAtSec: number }[] = []
  for (const window of attacker.activeDebuffs ?? []) {
    if (window.expiresAtSec <= gameSec) continue
    const attack = attackById.get(window.attack)
    if (attack?.kind === 'active') open.push({ attack, expiresAtSec: window.expiresAtSec })
  }
  return open
}

/**
 * Collect the *purchase embargo* a player's attacks currently inflict on the
 * **opponent** — the third `attacksInForce` consumer, beside
 * {@link collectEnemyDebuffs} and {@link collectEnemyCostFactors}. Gathered
 * from `attacker`'s open windows only: `enemyPurchaseLock` is active-only by
 * host declaration, so the passive pass has nothing to contribute and is
 * skipped rather than walked for nothing.
 *
 * One entry per target (a whole scope, or one upgrade / generator), carrying
 * the latest expiry among the windows locking it, so two overlapping locks read
 * as one lock that lifts when the last closes. **No `power` scaling** — a lock
 * has no magnitude. The result is
 * stamped onto the victim's {@link PlayerState.incomingPurchaseLocks} by the
 * server, which is where every purchase path reads it from.
 */
export function collectEnemyPurchaseLocks(
  attacker: Readonly<PlayerState>,
  mode: ModeDefinition,
): PurchaseLock[] {
  const byTarget = new Map<string, PurchaseLock>()
  for (const { attack, expiresAtSec } of windowsInForce(attacker, mode)) {
    for (const ref of attack.effects ?? []) {
      for (const out of normalizeEffectOutputs(applyEffect(ref, attacker, mode))) {
        if (!('kind' in out) || out.kind !== 'enemyPurchaseLock') continue
        for (const target of out.targets) {
          const key = `${target.scope}:${target.id ?? ''}`
          const prev = byTarget.get(key)
          if (prev === undefined || expiresAtSec > prev.untilSec)
            byTarget.set(key, { ...target, untilSec: expiresAtSec })
        }
      }
    }
  }
  return [...byTarget.values()]
}

/**
 * Collect the *offensive cost inflation* a player's attacks currently inflict
 * on the **opponent** — the cost-path twin of {@link collectEnemyDebuffs},
 * gathered from `attacker` and applied to the other player's prices.
 *
 * The same two sources ({@link attacksInForce}: unlocked passive attacks and
 * open active-attack windows), and each `enemyCost`-emitting effect
 * contributes once (no owned-count compounding — an attack is unlocked or it
 * isn't), with both factors scaled by the attacker's `power` through
 * {@link scaleCostFactor}: `1 + (f - 1) × power`, the growth portion again
 * rather than the whole factor. The result is stamped onto the victim's
 * {@link PlayerState.incomingCostFactors} by the server, which is where every
 * price path reads it from; unlike a production debuff there is nothing to
 * resolve against the victim afterwards, so no `resolve*` step is needed.
 */
export function collectEnemyCostFactors(
  attacker: Readonly<PlayerState>,
  mode: ModeDefinition,
): EnemyCostFactor[] {
  const factors: EnemyCostFactor[] = []
  for (const attack of attacksInForce(attacker, mode)) {
    const { power } = collectAttackParams(attacker, mode, attack.id)
    for (const ref of attack.effects ?? []) {
      for (const out of normalizeEffectOutputs(applyEffect(ref, attacker, mode))) {
        if (!('kind' in out) || out.kind !== 'enemyCost') continue
        factors.push({
          scope: out.scope,
          ...(out.id !== undefined ? { id: out.id } : {}),
          ...(out.costFactor !== undefined
            ? { costFactor: scaleCostFactor(out.costFactor, power) }
            : {}),
          ...(out.scalingFactor !== undefined
            ? { scalingFactor: scaleCostFactor(out.scalingFactor, power) }
            : {}),
        })
      }
    }
  }
  return factors
}

/**
 * Collect the *refund cut* a player's attacks currently inflict on the
 * **opponent**: the factor the other player's generator sell refund is
 * multiplied by, `1` when nothing is in force.
 *
 * The same {@link attacksInForce} walk as its siblings (`enemyRefundModifier`
 * is passive-only, so in practice only the unlocked passive attacks
 * contribute). Each cut is scaled by the attacker's `power` the way a
 * multiplicative production debuff is ({@link scaleDebuffValue}: the distance
 * from neutral, floored at `MIN_DEBUFF_FACTOR`), with no owned-count
 * compounding, and several cuts multiply. The result is stamped onto the
 * victim's {@link PlayerState.incomingRefundFactor} by the server.
 */
export function collectEnemyRefundFactor(
  attacker: Readonly<PlayerState>,
  mode: ModeDefinition,
): number {
  let factor = 1
  for (const attack of attacksInForce(attacker, mode)) {
    const { power } = collectAttackParams(attacker, mode, attack.id)
    for (const ref of attack.effects ?? []) {
      for (const out of normalizeEffectOutputs(applyEffect(ref, attacker, mode))) {
        if (!('kind' in out) || out.kind !== 'enemyRefund') continue
        factor *= scaleDebuffValue('multiplicative', out.refundFactor, power)
      }
    }
  }
  return factor
}

/**
 * Resolve authored enemy debuffs against the player they land on, turning them
 * into modifiers the production pipeline can consume.
 *
 * Real pipeline targets pass through untouched, except `clickIncome`, which is
 * rewritten to {@link INCOMING_CLICK_INCOME_FIELD} so the click track can tell
 * the victim's own click power from the enemy's drain (see `ClickLayers`). Every
 * {@link
 * HIGHLIGHT_FACTOR_TARGET} entry names no field — it scales the victim's
 * *highlight bonus* (see {@link debuffedHighlightFactor}), which the pipeline
 * can't express directly — so they are folded into a single multiplicative
 * modifier on whichever resource `victim` is holding: the ratio F' / F between
 * the debuffed and live composite factor — or on every click, when the
 * highlight boosts clicks ({@link getHighlightTarget}), so a debuff always bites
 * where the bonus is. One modifier, not one per entry, so the bonus is scaled
 * once rather than re-dividing the ratio against F.
 *
 * Unlike a plain rate debuff this reads the victim's live composite F, so it
 * must run against the state each side actually holds — which is why the wire
 * carries debuffs *unresolved* and every call site passes `mode`.
 *
 * A released highlight (or an uninvested one, F ≤ 1) drops the entry — there is
 * no bonus for the factor to scale. The debuff is clamped at neutral, so a held
 * highlight is never worse than a released one.
 */
export function resolveEnemyDebuffs(
  debuffs: readonly Modifier[],
  victim: Readonly<PlayerState>,
  mode: ModeDefinition,
): Modifier[] {
  const target = getHighlightTarget(victim, mode)
  const resolved: Modifier[] = []
  let hasHighlightDebuff = false
  for (const debuff of debuffs) {
    if (debuff.field === HIGHLIGHT_FACTOR_TARGET) hasHighlightDebuff = true
    else if (debuff.field === 'clickIncome')
      resolved.push({ ...debuff, field: INCOMING_CLICK_INCOME_FIELD })
    else resolved.push(debuff)
  }
  if (hasHighlightDebuff && target !== null) {
    const factor = getHighlightMultiplier(victim, mode)
    const debuffed = debuffedHighlightFactor(factor, debuffs)
    if (debuffed !== factor)
      resolved.push({ stage: 'multiplicative', field: target, value: debuffed / factor })
  }
  return resolved
}

/**
 * The multiplicative bonus-scale incoming highlight debuffs apply to this
 * player's highlight — ∏ of the *multiplicative* {@link HIGHLIGHT_FACTOR_TARGET}
 * values, or `1` when none.
 *
 * For the espionage panel's release-independent warning ("your highlight bonus
 * is cut by N%", N = (1 − this)·100): the multiplicative scale means the same
 * thing whether or not a resource is held, so it can warn a released player that
 * holding is worth less than the tree claims. Additive highlight debuffs are
 * excluded — their bite depends on the live factor, so they have no
 * release-independent percentage and surface in the data panel's held factor
 * instead. Not for income; {@link resolveEnemyDebuffs} owns the pipeline path.
 */
export function highlightDebuffFactor(debuffs: readonly Modifier[]): number {
  let factor = 1
  for (const debuff of debuffs) {
    if (debuff.field === HIGHLIGHT_FACTOR_TARGET && debuff.stage === 'multiplicative')
      factor *= debuff.value
  }
  return factor
}

// ─── Purchase ────────────────────────────────────────────────────────

/**
 * Apply an upgrade purchase to the player state.
 * Deducts cost option `option` (an index into the upgrade's `cost`) and grants
 * the upgrade. Mutates `state` in place.
 *
 * Callers are responsible for validating that the purchase is legal, the option
 * included.
 */
export function applyPurchase(
  state: PlayerState,
  upgradeId: string,
  mode: ModeDefinition,
  option: number,
): void {
  const def = mode.upgrades.find((u) => u.id === upgradeId)
  if (!def) return

  if (isMaxed(state, mode, def)) return
  const owned = state.upgrades[upgradeId] ?? 0

  // Deduct each currency in the cost map, at the price the player is actually
  // quoted (enemy cost inflation included — the same factors `purchaseBlockReason`
  // checked affordability against).
  const cost = getUpgradeNextCost(def, owned, upgradeCostFactors(state, mode, upgradeId), option)
  for (const [currency, amount] of Object.entries(cost)) {
    state.resources[currency] = (state.resources[currency] ?? 0) - amount
  }

  // Grant upgrade
  grantUpgradeLevel(state, upgradeId, mode)
  countUpgradeBought(state, upgradeId)

  // Date the purchase. Every level is kept for the upgrades a time clock reads
  // (`timedUpgradeIds`), whose levels are priced individually; everything else
  // keeps just its first buy, so a cheap unlimited upgrade can't grow the
  // broadcast state one entry per click.
  recordPurchaseTime(state, upgradeId, timedUpgradeIds(mode).has(upgradeId))
}

/**
 * Add one level of `upgradeId`, re-anchoring any generator cost curve whose own
 * scaling the new level changes (see `anchorGeneratorCurves`). The single place
 * an upgrade level is granted, so every purchase path prices generators alike.
 */
export function grantUpgradeLevel(
  state: PlayerState,
  upgradeId: string,
  mode: ModeDefinition,
): void {
  const def = mode.upgrades.find((u) => u.id === upgradeId)
  const touchesCost = def?.effects?.some((e) => e.type === 'generatorCost') ?? false
  const before = touchesCost ? collectGeneratorCostFactors(state, mode, 'own') : undefined
  state.upgrades[upgradeId] = (state.upgrades[upgradeId] ?? 0) + 1
  if (before) anchorGeneratorCurves(state, mode, before)
}
