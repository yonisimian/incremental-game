import { z } from 'zod'

import type { EffectDef, EnemyDataAccessOutput } from '../types.js'

/**
 * Suffix marking an `accessEnemyData` key as the per-second *rate* of a resource
 * (e.g. `'r0:rate'`) rather than its stockpile (`'r0'`). Single source of truth
 * shared by the effect, mode validation, the espionage panel, and the editor's
 * key dropdown so the convention can't drift.
 */
export const ENEMY_DATA_RATE_SUFFIX = ':rate'

/**
 * Intel key revealing the opponent's peak clicks-per-second (`meta.peakCps`).
 * Unlike the per-resource keys it names no resource, so `validateModeDefinition`
 * whitelists it and the editor dropdown offers it alongside the resource keys.
 */
export const ENEMY_DATA_CPS_KEY = 'peakCps'

/**
 * Intel key revealing a feed of the opponent's purchases (`OpponentView.purchases`).
 * Names no resource — the base grant reveals only that a purchase happened and
 * when. The deeper keys below add per-event detail (see {@link PurchaseEvent}).
 */
export const ENEMY_DATA_PURCHASES_KEY = 'purchases'

/**
 * Intel key revealing each purchase's *kind* (`'upgrade'` vs `'generator'`) in
 * the feed, without naming the specific item. Builds on {@link ENEMY_DATA_PURCHASES_KEY}.
 */
export const ENEMY_DATA_PURCHASE_KIND_KEY = 'purchaseKind'

/**
 * Intel key revealing the abstract *id* of the opponent's **upgrade** purchases,
 * which the client resolves to a name/icon via the mode flavor. Builds on
 * {@link ENEMY_DATA_PURCHASE_KIND_KEY}; generator ids stay hidden.
 */
export const ENEMY_DATA_PURCHASE_UPGRADE_KEY = 'purchaseUpgradeId'

/**
 * Intel key revealing the abstract *id* of the opponent's **generator** purchases,
 * which the client resolves to a name/icon via the mode flavor. Builds on
 * {@link ENEMY_DATA_PURCHASE_KIND_KEY}; upgrade ids stay hidden.
 */
export const ENEMY_DATA_PURCHASE_GENERATOR_KEY = 'purchaseGeneratorId'

/**
 * Intel key revealing which perks the opponent took before the round
 * (`OpponentView.perks`). The pick itself is never shown; only this grant
 * reveals it, so knowing the opponent's build is something you research.
 */
export const ENEMY_DATA_PERKS_KEY = 'perks'

/**
 * Intel key revealing which milestones the opponent has claimed
 * (`OpponentView.milestones`). A lost race already says the opponent met it
 * first; this says what they took, races or not.
 */
export const ENEMY_DATA_MILESTONES_KEY = 'milestones'

/**
 * Intel keys that name no resource — their display data lives in a flavor's
 * `intel` list rather than `resources`, and `validateModeDefinition` accepts
 * them on an `accessEnemyData` effect without resolving them to a resource. New
 * non-resource intel keys (more are coming) are added here.
 */
export const NON_RESOURCE_INTEL_KEYS: readonly string[] = [
  ENEMY_DATA_CPS_KEY,
  ENEMY_DATA_PURCHASES_KEY,
  ENEMY_DATA_PURCHASE_KIND_KEY,
  ENEMY_DATA_PURCHASE_UPGRADE_KEY,
  ENEMY_DATA_PURCHASE_GENERATOR_KEY,
  ENEMY_DATA_PERKS_KEY,
  ENEMY_DATA_MILESTONES_KEY,
]

/** The two intel keys a resource exposes: its stockpile and its per-second rate. */
export function enemyDataKeysFor(resourceKey: string): [string, string] {
  return [resourceKey, `${resourceKey}${ENEMY_DATA_RATE_SUFFIX}`]
}

/** The resource a `data` key refers to, stripping an optional `:rate` suffix. */
export function enemyDataResourceKey(data: string): string {
  return data.endsWith(ENEMY_DATA_RATE_SUFFIX)
    ? data.slice(0, -ENEMY_DATA_RATE_SUFFIX.length)
    : data
}

/**
 * Schema for the `accessEnemyData` effect's params.
 *
 * While the owning upgrade is held, the named slice of opponent intel becomes
 * visible in the espionage panel: a resource key (e.g. `'r0'`) reveals that
 * resource's stockpile, and a `':rate'`-suffixed key (e.g. `'r0:rate'`) reveals
 * its per-second production. The editor offers both per resource as a dropdown.
 * Like `generatorCost`'s `generator`, the field is a plain `z.string()` (not a
 * `z.enum`) so the schema-driven editor form can introspect it — the valid set
 * is enforced by the dropdown, validated against the mode's resources at load
 * (`validateModeDefinition`), and tolerated by `hasEnemyDataAccess` (an unknown
 * key reveals nothing rather than erroring).
 */
const schema = z.strictObject({
  data: z.string(),
})

/** Params for the `accessEnemyData` effect (inferred from its schema). */
export type AccessEnemyDataParams = z.infer<typeof schema>

/**
 * State-independent: echoes the authored intel key as an
 * {@link EnemyDataAccessOutput}. Whether the gate is actually satisfied (the
 * viewer owns the upgrade) is decided by `hasEnemyDataAccess`, which owns this
 * output.
 */
function apply(p: AccessEnemyDataParams): EnemyDataAccessOutput {
  return { kind: 'enemyDataAccess', data: p.data }
}

export const accessEnemyData: EffectDef<AccessEnemyDataParams> = { schema, apply }
