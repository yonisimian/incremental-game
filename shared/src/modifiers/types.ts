/**
 * The pipeline stages a modifier can target, in application order. The single
 * source of truth for the stage set — the `Modifier.stage` type and every schema
 * enum derive from this, so adding a stage is a one-line change here.
 *
 *  - `additive` — a flat amount, summed.
 *  - `increased` — a fractional bonus (`0.1` = +10%), **summed** per target into
 *    one bucket that applies as `(1 + Σ)`. Many percent bonuses on one target
 *    add up rather than compound.
 *  - `multiplicative` — a true factor, multiplied into every other factor.
 */
export const MODIFIER_STAGES = ['additive', 'increased', 'multiplicative'] as const

/**
 * The stages an enemy debuff may use — a subset of {@link MODIFIER_STAGES}.
 * The debuff paths (power scaling, the highlight-factor cut, the incoming click
 * track) are built for a flat drain and a factor only, so an `increased` debuff
 * is refused at the schema rather than half-supported.
 */
export const DEBUFF_STAGES = [
  'additive',
  'multiplicative',
] as const satisfies readonly ModifierStage[]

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
 * `highlightOnClicks` grant — every click. Never authored: the
 * `highlightMultiplier` effect emits it, and `collectModifiers` resolves it
 * against the player's state (`getHighlightTarget`), so the pure pipeline never
 * sees it.
 */
export const HIGHLIGHTED_FIELD = 'highlighted'

/** A single declarative modifier — pure data, serializable. */
export interface Modifier {
  readonly stage: ModifierStage
  /**
   * The production field to target, interpreted by the pipeline:
   *  - `clickIncome` — the standalone click income track (the player's own).
   *  - {@link INCOMING_CLICK_INCOME_FIELD} — an enemy debuff on that track.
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
   * For increased: the fraction to add to the target's bucket (`0.1` = +10%).
   * For multiplicative: the factor to multiply by.
   */
  readonly value: number
}

/**
 * The additive, increased and multiplicative accumulators for one production
 * layer (or the click track). Neutral element is `{ add: 0, inc: 0, mult: 1 }`;
 * a layer contributes `add · (1 + inc) · mult` (see `layerFactor`).
 */
export interface LayerAccumulator {
  add: number
  /** Summed `increased` fractions — one bucket per layer. */
  inc: number
  mult: number
}

/**
 * The two production layers of a single resource. The final rate combines them:
 * `(base.add·F(base) + global.add) · F(global)`, where `F(l) = (1 + l.inc)·l.mult`.
 *
 * - `base`: the isolated **base producer** — native floor plus `bK`-targeted
 *   modifiers. `base`'s factor scales *only* this layer, so a base boost cannot
 *   reach generator output.
 * - `global`: everything else that is production of this resource — folded
 *   generator output and `rK`-targeted ("affect everything") modifiers.
 *   `global`'s factor wraps the base subtotal too, so a global boost scales base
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
 * `own.add · (1 + own.inc) · own.mult · incoming.mult + incoming.add` (floored
 * at 0).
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
