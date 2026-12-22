/**
 * The pipeline stages a modifier can target, in application order. The single
 * source of truth for the stage set — the `Modifier.stage` type and every schema
 * enum derive from this, so adding a stage is a one-line change here.
 */
export const MODIFIER_STAGES = ['additive', 'multiplicative'] as const

/** A pipeline stage a modifier targets, derived from {@link MODIFIER_STAGES}. */
export type ModifierStage = (typeof MODIFIER_STAGES)[number]

/**
 * Sentinel `field` targeting **every declared resource** at once (each on its
 * global layer). An authoring convenience: `collectModifiers` fans it out into
 * one concrete per-resource modifier, so the pure pipeline never sees it.
 */
export const ALL_RESOURCES_FIELD = 'allResources'

/**
 * Sentinel `field` targeting **every declared generator's output** at once.
 * `collectModifiers` fans it out across the per-generator accumulators (with the
 * same owned-count compounding a single-generator `field` gets), so it is folded
 * into resource rates before the pipeline runs.
 */
export const ALL_GENERATORS_FIELD = 'allGenerators'

/**
 * Pipeline `field` for an **incoming** (enemy) click-income debuff. Never
 * authored — attacks target `clickIncome`, and `resolveEnemyDebuffs` rewrites
 * the field to this one so the click track can apply own and incoming modifiers
 * in a defined order instead of in array order.
 */
export const INCOMING_CLICK_INCOME_FIELD = 'clickIncome:incoming'

/**
 * Sentinel `field` for **whatever the highlight boosts right now**: the
 * highlighted resource's production, or — once the player holds a
 * `highlightOnClicks` upgrade — their clicks on it. Never authored: the
 * `highlightMultiplier` effect emits it, and `collectModifiers` resolves it
 * against the player's state (`getHighlightTarget`), so the pure pipeline never
 * sees it.
 */
export const HIGHLIGHTED_FIELD = 'highlighted'

/** Prefix of a per-resource click field — see {@link clickIncomeOnField}. */
const CLICK_INCOME_ON_PREFIX = 'clickIncome@'

/**
 * Pipeline `field` scaling the player's own click power **only on clicks that
 * credit `resource`** (e.g. `clickIncome@r1`). Never authored: it is where the
 * highlight lands once it moves onto clicks. `computeClickIncome` folds it into
 * the own layer when asked for a click on that resource, and ignores it otherwise.
 */
export function clickIncomeOnField(resource: string): string {
  return `${CLICK_INCOME_ON_PREFIX}${resource}`
}

/** The resource a {@link clickIncomeOnField} names, or `null` for any other field. */
export function clickIncomeOnResource(field: string): string | null {
  return field.startsWith(CLICK_INCOME_ON_PREFIX)
    ? field.slice(CLICK_INCOME_ON_PREFIX.length)
    : null
}

/** A single declarative modifier — pure data, serializable. */
export interface Modifier {
  readonly stage: ModifierStage
  /**
   * The production field to target, interpreted by the pipeline:
   *  - `clickIncome` — the standalone click income track (the player's own).
   *  - {@link INCOMING_CLICK_INCOME_FIELD} — an enemy debuff on that track.
   *  - {@link clickIncomeOnField} (`clickIncome@rK`) — the player's own click
   *    power, but only on clicks that credit `rK` (where a highlight moved onto
   *    clicks lands).
   *  - `bK` (e.g. `b0`) — the **base producer** of the K-th declared resource
   *    (native floor + `b`-targeted upgrades); isolated so a base boost never
   *    leaks into generator output.
   *  - a resource id (e.g. `r0`) — the resource's **global** layer: all of its
   *    production (base + every generator), what a "boost everything" effect and
   *    folded generator output both feed.
   *  - a generator id (e.g. `g0`) — a single generator, folded into its per-unit
   *    total by `collectModifiers` before it ever reaches the pipeline.
   *  - {@link ALL_RESOURCES_FIELD} — every declared resource's **global** layer
   *    at once; expanded to one per-resource modifier by `collectModifiers`.
   *  - {@link ALL_GENERATORS_FIELD} — every declared generator's output at once;
   *    expanded across the per-generator accumulators by `collectModifiers`.
   *  - {@link HIGHLIGHTED_FIELD} — whatever the highlight boosts; resolved by
   *    `collectModifiers`.
   */
  readonly field: string
  /**
   * For additive: the flat value to add.
   * For multiplicative/global: the factor to multiply by.
   */
  readonly value: number
}

/**
 * The additive + multiplicative accumulators for one production layer of a
 * resource. Neutral element is `{ add: 0, mult: 1 }`; a layer contributes
 * `add · mult`.
 */
export interface LayerAccumulator {
  add: number
  mult: number
}

/**
 * The two production layers of a single resource. The final rate combines them:
 * `(base.add·base.mult + global.add) · global.mult`.
 *
 * - `base`: the isolated **base producer** — native floor plus `bK`-targeted
 *   modifiers. `base.mult` scales *only* this layer, so a base boost cannot
 *   reach generator output.
 * - `global`: everything else that is production of this resource — folded
 *   generator output and `rK`-targeted ("affect everything") modifiers.
 *   `global.mult` wraps the base subtotal too, so a global boost scales base
 *   *and* generators.
 *
 * There is deliberately no separate "generator" layer: no effect targets the
 * generator *aggregate* (per-generator bonuses are folded in `collectModifiers`),
 * so an aggregate multiplier would have no emitter — generator output is simply
 * additive into `global`.
 */
export interface ResourceLayers {
  base: LayerAccumulator
  global: LayerAccumulator
}

/**
 * The click track's two accumulators, composed as
 * `own.add · own.mult · incoming.mult + incoming.add` (floored at 0).
 *
 * The player's own modifiers build their click power; an incoming multiplier
 * then scales the finished figure, and an incoming flat drain comes off last,
 * unscaled — so a `−2` debuff always costs exactly 2. Separate accumulators
 * make the result independent of modifier order.
 */
interface ClickLayers {
  own: LayerAccumulator
  incoming: LayerAccumulator
}

/** Result of running the modifier pipeline. */
export interface ModifierContext {
  /** Per-click income accumulators (see {@link ClickLayers}). */
  clickIncome: ClickLayers
  /** Per-resource production layers, keyed by resource id. */
  resources: Record<string, ResourceLayers>
}
