/**
 * The addressable-field catalog: the set of state scalars an effect may *read*
 * (sources) and the production-pipeline fields it may *feed* (targets), derived
 * from a {@link ModeDefinition}. Both are mode-specific (resource/generator keys
 * vary per mode), so this can't be a static zod enum baked into an effect's
 * schema — it's computed from the mode and consumed in three places:
 *
 *  - `relativeModifier`'s `apply` parses a `source` key through {@link
 *    readSourceValue};
 *  - `validateModeDefinition` rejects any `relativeModifier` whose `source`/
 *    `field` isn't in the catalog, so a typo refuses to boot;
 *  - (later) the `/dev.html` editor renders `source`/`field` as dropdowns whose
 *    labels are each entry's human description.
 *
 * Sources: resource *stockpiles*, the live peak-CPS meta value, generators
 * owned and upgrade levels, and this round's generator sales
 * (`PlayerState.generatorSales`). Score and resource rates are out of scope for
 * now (they can be added here without touching the effect).
 */

import type { CostScope, PlayerState, PurchaseTarget } from '../types.js'
import type { ModeDefinition } from '../modes/types.js'
import { getGeneratorSalesTotals } from '../generator-sales.js'
import {
  ALL_GENERATORS_FIELD,
  ALL_RESOURCES_FIELD,
  INCOMING_CLICK_INCOME_FIELD,
} from '../modifiers/types.js'

/** Namespace prefix for a resource-stockpile source (e.g. `resource:r0`). */
const RESOURCE_SOURCE_PREFIX = 'resource:'
/** The sole meta source: the player's live peak CPS. */
const PEAK_CPS_SOURCE = 'meta:peakCps'
/**
 * Copies sold this round: alone (`sales:sold`) every generator, or with a
 * generator id appended (`sales:sold:g0`) just that one.
 */
const SALES_SOLD_SOURCE = 'sales:sold'
/**
 * Refunded this round, with a resource or a generator id appended:
 * `sales:refunded:r1` sums every generator paid in `r1`, `sales:refunded:g0`
 * is one generator's refunds (in its cost currency). Never one sum over all
 * resources, which would add unlike amounts. Resource keys and generator ids
 * can't collide (`validateModeDefinition`), so the suffix is unambiguous.
 */
const SALES_REFUNDED_PREFIX = 'sales:refunded:'

/**
 * Reserved enemy-debuff target: the victim's *highlight factor*.
 *
 * Unlike every other target this names no pipeline field — the highlight bonus
 * is folded into whichever resource the victim is holding, so there is nothing
 * standing to address. It is a **virtual** target, translated against the victim
 * by `resolveEnemyDebuffs` before the pipeline ever sees it.
 */
export const HIGHLIGHT_FACTOR_TARGET = 'highlightFactor'

/**
 * Target keys that name something other than a resource. A mode declaring a
 * resource by one of these names would make the authored target ambiguous, so
 * `validateModeDefinition` rejects the collision.
 */
export const RESERVED_TARGET_KEYS: readonly string[] = [
  'clickIncome',
  INCOMING_CLICK_INCOME_FIELD,
  HIGHLIGHT_FACTOR_TARGET,
]

/** One addressable field: its stable key plus a human label for the editor. */
export interface AddressableField {
  readonly key: string
  readonly label: string
}

/** The full catalog for a mode: what may be read, and what may be fed. */
export interface AddressableFields {
  readonly sources: readonly AddressableField[]
  readonly targets: readonly AddressableField[]
}

/**
 * Source keys a `relativeModifier` may read, built from raw resource keys
 * (stockpiles), peak CPS, upgrade ids (levels), and generator ids (copies owned,
 * and sales). The `*For` form takes primitives so the `/dev.html` editor — which
 * holds a `TreeFile`, not a `ModeDefinition` — can share one source of truth for
 * the key format with the runtime and validator.
 *
 * Owned copies and upgrade levels use the entity keys of the enemy-cost targets
 * (`generators`, `generator:<id>`, `upgrade:<id>`), as a pact's enemy stats do:
 * one vocabulary per concept. {@link readEntityCount} reads them.
 */
export function addressableSourcesFor(
  resourceKeys: readonly string[],
  upgradeIds: readonly string[],
  generatorIds: readonly string[],
): AddressableField[] {
  return [
    ...resourceKeys.map((key) => ({
      key: `${RESOURCE_SOURCE_PREFIX}${key}`,
      label: `${key} (stockpile)`,
    })),
    { key: PEAK_CPS_SOURCE, label: 'Peak CPS' },
    ...(generatorIds.length > 0
      ? [{ key: ALL_GENERATORS_TARGET, label: 'Generators owned (all)' }]
      : []),
    ...generatorIds.map((id) => ({
      key: entityCostTargetKey('generator', id),
      label: `${id} (owned)`,
    })),
    ...upgradeIds.map((id) => ({
      key: entityCostTargetKey('upgrade', id),
      label: `${id} (level)`,
    })),
    ...(generatorIds.length > 0
      ? [{ key: SALES_SOLD_SOURCE, label: 'Generators sold (all)' }]
      : []),
    ...generatorIds.map((id) => ({ key: `${SALES_SOLD_SOURCE}:${id}`, label: `${id} sold` })),
    ...(generatorIds.length > 0
      ? resourceKeys.map((key) => ({
          key: `${SALES_REFUNDED_PREFIX}${key}`,
          label: `${key} refunded (all generators)`,
        }))
      : []),
    ...generatorIds.map((id) => ({
      key: `${SALES_REFUNDED_PREFIX}${id}`,
      label: `${id} refunded`,
    })),
  ]
}

/**
 * The resource or generator id a sales source ends with (`sales:sold:g0` →
 * `g0`, `sales:refunded:r1` → `r1`), or `null` for any other source, the bare
 * `sales:sold` included. Resource keys and generator ids never collide, so the
 * id alone names the entity. The editor uses this to find and rename the
 * sources that point at a resource or generator.
 */
export function salesSourceEntity(source: string): string | null {
  for (const prefix of [`${SALES_SOLD_SOURCE}:`, SALES_REFUNDED_PREFIX])
    if (source.startsWith(prefix)) return source.slice(prefix.length)
  return null
}

/** `source` with its trailing id replaced, for a sales source (see {@link salesSourceEntity}). */
export function renameSalesSourceEntity(source: string, newId: string): string {
  const id = salesSourceEntity(source)
  return id === null ? source : `${source.slice(0, -id.length)}${newId}`
}

/**
 * Source keys a `relativeModifier` may read in this mode (stockpiles, peak CPS,
 * generators owned, upgrade levels, sales).
 */
export function addressableSources(mode: ModeDefinition): AddressableField[] {
  return addressableSourcesFor(
    mode.resources,
    mode.upgrades.map((u) => u.id),
    mode.generators.map((g) => g.id),
  )
}

/**
 * Target keys a `relativeModifier` may feed, built from raw resource keys
 * (per-second rates) and generator ids (output, folded by `collectModifiers`),
 * plus the two special `ModifierContext` fields. The `*For` form takes
 * primitives for the editor (see {@link addressableSourcesFor}).
 *
 * Each resource contributes two targets: `rK` (its global layer — all
 * production) and `bK` (its isolated base producer — see {@link
 * ResourceLayers}). `bK` uses the resource's *index*, so `b0` is the base
 * producer of `resourceKeys[0]`.
 *
 * Two aggregate sentinels are offered when they'd have a target to hit: {@link
 * ALL_RESOURCES_FIELD} (every resource's global layer) and {@link
 * ALL_GENERATORS_FIELD} (every generator's output). They let one modifier fan
 * out instead of authoring a copy per resource/generator.
 */
export function addressableTargetsFor(
  resourceKeys: readonly string[],
  generatorIds: readonly string[],
): AddressableField[] {
  return [
    { key: 'clickIncome', label: 'Click income' },
    ...resourceKeys.map((key) => ({ key, label: `${key} (rate)` })),
    ...resourceKeys.map((key, i) => ({ key: `b${i}`, label: `${key} (base producer)` })),
    ...generatorIds.map((id) => ({ key: id, label: `${id} (output)` })),
    ...(resourceKeys.length > 0
      ? [{ key: ALL_RESOURCES_FIELD, label: 'All resources (rate)' }]
      : []),
    ...(generatorIds.length > 0
      ? [{ key: ALL_GENERATORS_FIELD, label: 'All generators (output)' }]
      : []),
  ]
}

/**
 * Target keys a `relativeModifier` may feed in this mode: the two special
 * `ModifierContext` fields, each resource (a per-second rate), and each
 * generator (its output is folded by `collectModifiers`).
 */
export function addressableTargets(mode: ModeDefinition): AddressableField[] {
  return addressableTargetsFor(
    mode.resources,
    mode.generators.map((g) => g.id),
  )
}

/**
 * Target keys an *offensive* `enemyProductionModifier` (carried by a passive
 * attack) may feed on the opponent. Neither a subset nor a superset of {@link
 * addressableTargetsFor} — the sets overlap:
 *
 *  - per-second resource rates (merged on the passive-income path) and
 *    `clickIncome` (merged when a click is credited — see the server's
 *    `applyClick`) are shared with the full catalog;
 *  - {@link HIGHLIGHT_FACTOR_TARGET} is debuff-only and *virtual*, resolved
 *    against the victim by `resolveEnemyDebuffs` rather than fed to a field;
 *  - generator ids and base producers are absent: a debuff merges in after
 *    `collectModifiers` has folded generator output into resource rates, so they
 *    would silently do nothing.
 */
export function enemyDebuffTargetsFor(resourceKeys: readonly string[]): AddressableField[] {
  return [
    { key: 'clickIncome', label: 'Click income' },
    { key: HIGHLIGHT_FACTOR_TARGET, label: 'Highlight factor' },
    ...resourceKeys.map((key) => ({ key, label: `${key} (rate)` })),
  ]
}

/** Offensive-debuff target keys for this mode (click income + highlight + rates). */
export function enemyDebuffTargets(mode: ModeDefinition): AddressableField[] {
  return enemyDebuffTargetsFor(mode.resources)
}

/** Target naming *every* upgrade the victim might buy. */
export const ALL_UPGRADES_TARGET = 'upgrades'
/** Target naming *every* generator the victim might buy. */
export const ALL_GENERATORS_TARGET = 'generators'
/** Target naming every upgrade *and* every generator. */
export const ALL_PURCHASES_TARGET = 'purchases'
/** Namespace prefix for a single-upgrade target (e.g. `upgrade:u3`). */
const UPGRADE_TARGET_PREFIX = 'upgrade:'
/** Namespace prefix for a single-generator target (e.g. `generator:g1`). */
const GENERATOR_TARGET_PREFIX = 'generator:'

/**
 * Target keys for an *offensive* effect aimed at what the opponent buys — the
 * `target` of `enemyCostModifier` and `enemyPurchaseLock`: each whole scope,
 * both scopes at once, then one namespaced key per upgrade and generator.
 *
 * A single namespaced key rather than a `scope` + `id` pair, following
 * `accessEnemyData`'s `data` and `relativeModifier`'s `source`: it makes an
 * inconsistent pair (scope `upgrade`, a generator's id) *unrepresentable*, so
 * the `/dev.html` picker can't author something the boot-time validator would
 * reject. {@link parsePurchaseTarget} turns a key back into the structural form
 * the price and lock paths consume.
 */
export function purchaseTargetsFor(
  upgradeIds: readonly string[],
  generatorIds: readonly string[],
): AddressableField[] {
  return [
    { key: ALL_UPGRADES_TARGET, label: 'All upgrades' },
    { key: ALL_GENERATORS_TARGET, label: 'All generators' },
    { key: ALL_PURCHASES_TARGET, label: 'All upgrades and generators' },
    ...upgradeIds.map((id) => ({
      key: entityCostTargetKey('upgrade', id),
      label: `${id} (upgrade)`,
    })),
    ...generatorIds.map((id) => ({
      key: entityCostTargetKey('generator', id),
      label: `${id} (generator)`,
    })),
  ]
}

/**
 * The namespaced key naming one entity — `upgrade:<id>` / `generator:<id>` —
 * the inverse of {@link parsePurchaseTarget} for a single-entity target. The
 * editor rebuilds keys through this when an id is renamed, so the prefix
 * spelling lives here alone.
 */
export function entityCostTargetKey(scope: CostScope, id: string): string {
  return `${scope === 'upgrade' ? UPGRADE_TARGET_PREFIX : GENERATOR_TARGET_PREFIX}${id}`
}

/** Purchase-target keys for this mode. */
export function purchaseTargets(mode: ModeDefinition): AddressableField[] {
  return purchaseTargetsFor(
    mode.upgrades.map((u) => u.id),
    mode.generators.map((g) => g.id),
  )
}

/**
 * Split an authored purchase target into what it hits: one whole scope, both
 * (for {@link ALL_PURCHASES_TARGET}), or a single entity with its id. Returns
 * `null` for an unrecognized key, so `apply` stays inert on a bad ref even
 * though `validateModeDefinition` already rejects one at boot — the same
 * contract as {@link readSourceValue}.
 */
export function parsePurchaseTarget(target: string): PurchaseTarget[] | null {
  if (target === ALL_UPGRADES_TARGET) return [{ scope: 'upgrade' }]
  if (target === ALL_GENERATORS_TARGET) return [{ scope: 'generator' }]
  if (target === ALL_PURCHASES_TARGET) return [{ scope: 'upgrade' }, { scope: 'generator' }]
  if (target.startsWith(UPGRADE_TARGET_PREFIX))
    return [{ scope: 'upgrade', id: target.slice(UPGRADE_TARGET_PREFIX.length) }]
  if (target.startsWith(GENERATOR_TARGET_PREFIX))
    return [{ scope: 'generator', id: target.slice(GENERATOR_TARGET_PREFIX.length) }]
  return null
}

/**
 * The count an entity key names on `state`: copies of a generator owned or an
 * upgrade's level (`generator:<id>`, `upgrade:<id>`), or a whole scope summed
 * (`generators`, `upgrades`, `purchases` = both). An entity the player has none
 * of reads `0`. `null` for a key that names no entity, so a caller can fall
 * through to its other keys. Shared by `relativeModifier`'s sources and a
 * pact's enemy stats.
 */
export function readEntityCount(state: Readonly<PlayerState>, key: string): number | null {
  const targets = parsePurchaseTarget(key)
  if (!targets) return null
  let sum = 0
  for (const target of targets) {
    const counts = target.scope === 'upgrade' ? state.upgrades : state.generators
    if (target.id !== undefined) sum += counts[target.id] ?? 0
    else for (const n of Object.values(counts)) sum += n
  }
  return sum
}

/** The combined source/target catalog for a mode. */
export function listAddressableFields(mode: ModeDefinition): AddressableFields {
  return { sources: addressableSources(mode), targets: addressableTargets(mode) }
}

/**
 * Read the scalar a `source` key names from player state. Returns `null` for an
 * unrecognized key (so `apply` stays inert on a bad ref even though
 * `validateModeDefinition` already rejects one at boot). A missing resource /
 * meta value, a generator never sold or not owned, or an upgrade not bought,
 * reads as `0`.
 */
export function readSourceValue(
  source: string,
  state: Readonly<PlayerState>,
  mode: ModeDefinition,
): number | null {
  if (source === SALES_SOLD_SOURCE) return getGeneratorSalesTotals(state, mode).sold
  if (source.startsWith(`${SALES_SOLD_SOURCE}:`)) {
    const id = source.slice(SALES_SOLD_SOURCE.length + 1)
    return state.generatorSales?.[id]?.sold ?? 0
  }
  if (source.startsWith(SALES_REFUNDED_PREFIX)) {
    const key = source.slice(SALES_REFUNDED_PREFIX.length)
    if (!mode.resources.includes(key)) return state.generatorSales?.[key]?.refunded ?? 0
    return getGeneratorSalesTotals(state, mode).refunded[key] ?? 0
  }
  if (source === PEAK_CPS_SOURCE) {
    const v = state.meta.peakCps
    return typeof v === 'number' ? v : 0
  }
  if (source.startsWith(RESOURCE_SOURCE_PREFIX)) {
    const key = source.slice(RESOURCE_SOURCE_PREFIX.length)
    return state.resources[key] ?? 0
  }
  return readEntityCount(state, source)
}
