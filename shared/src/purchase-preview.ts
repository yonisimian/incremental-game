/**
 * Purchase preview: what buying an upgrade level or a generator would change,
 * in the player's own current numbers ("🪵 Base 10 → 15 /s").
 *
 * Computed by *what-if*, not per-effect math: copy the state, grant the
 * purchase, run the same pipeline the header runs, and diff the two. So every
 * effect — synergies, stockpile banks, time clocks, owned-count compounding,
 * aggregate fan-out, and whatever gets registered later — previews correctly
 * with nothing per effect to keep in sync.
 *
 * Only the **grant** is applied; the cost is not deducted. The question is
 * "what does this add", and deducting would make a stockpile-scaling effect
 * preview a drop that has nothing to do with the upgrade itself.
 */

import { collectAutoClicks } from './auto-clicks.js'
import { recordPurchaseTime } from './game-clock.js'
import { getGeneratorBulkCost, resolveGeneratorDef } from './generators.js'
import { generatorCostCurrency } from './generator-sales.js'
import { computeClickIncome, computeIncome, computePassiveRates } from './modifiers/pipeline.js'
import type { Modifier } from './modifiers/types.js'
import {
  collectGeneratorOutputs,
  collectModifiers,
  computeRateBreakdown,
  grantUpgradeLevel,
} from './modes/index.js'
import type { ModeDefinition } from './modes/types.js'
import { timedUpgradeIds } from './time-bonus.js'
import type { PlayerState } from './types.js'

/** The thing being previewed. */
export type PreviewPurchase =
  | { readonly kind: 'upgrade'; readonly id: string }
  | { readonly kind: 'generator'; readonly id: string; readonly count?: number }

/** One stat's value now and after the purchase. */
export interface StatChange {
  readonly before: number
  readonly after: number
}

/**
 * A resource's production change, as the rows that say it best — chosen by
 * which production layer the purchase moves (see {@link previewPurchase}).
 * Every figure is delivered production, the same numbers the data panel shows.
 */
export interface ResourceChange {
  /** The base producer. Present when the purchase boosts it. */
  readonly base?: StatChange
  /** All of the resource's production — always shown, as the bottom line. */
  readonly total: StatChange
  /** Each generator whose own output moves, by id, in mode order. */
  readonly byGenerator?: Readonly<Record<string, StatChange>>
  /** All generators producing this resource. Present with `byGenerator`. */
  readonly generators?: StatChange
}

/** A generator's price change, in the currency it's paid in. */
export interface GeneratorCostChange extends StatChange {
  readonly currency: string
}

/**
 * How many copies ahead a generator cost change is priced over. A curve-only
 * reduction leaves the next copy's price alone (see `anchorGeneratorCurves`),
 * so a single copy would show nothing for it.
 */
export const PREVIEW_COST_COPIES = 10

/** What a purchase would change. Empty when it changes nothing it can price. */
export interface PurchasePreview {
  /** Per resource, in mode order; only resources whose production moved. */
  readonly resources: Readonly<Record<string, ResourceChange>>
  /** Per-click income, when clicks are enabled and it moved. */
  readonly click?: StatChange
  /** The player's own automatic clicks per second, when they moved. */
  readonly autoClicks?: StatChange
  /**
   * The price of the next {@link PREVIEW_COST_COPIES} copies, per generator
   * whose price moved, in mode order.
   */
  readonly generatorCosts?: Readonly<Record<string, GeneratorCostChange>>
}

/**
 * Modifiers from outside the player's own state (enemy debuffs, pact bonuses),
 * resolved against a given player. Applied to both sides, so `before` is
 * exactly the figure the header shows.
 */
export type ExternalModifiers = (player: Readonly<PlayerState>) => readonly Modifier[]

/** Relative tolerance below which a change is float noise, not a change. */
const EPSILON = 1e-9

function changed(before: number, after: number): boolean {
  return Math.abs(after - before) > EPSILON * Math.max(1, Math.abs(before))
}

/** Whether a preview has anything to show. */
export function isEmptyPreview(preview: PurchasePreview): boolean {
  return (
    preview.click === undefined &&
    preview.autoClicks === undefined &&
    preview.generatorCosts === undefined &&
    Object.keys(preview.resources).length === 0
  )
}

/** A copy of `state` with the purchase granted (cost not deducted). */
function withPurchase(
  state: Readonly<PlayerState>,
  mode: ModeDefinition,
  purchase: PreviewPurchase,
): PlayerState {
  const next = structuredClone(state) as PlayerState
  if (purchase.kind === 'upgrade') {
    grantUpgradeLevel(next, purchase.id, mode)
    // Dated like a real buy, so a time clock previews from "bought just now".
    recordPurchaseTime(next, purchase.id, timedUpgradeIds(mode).has(purchase.id))
  } else {
    next.generators[purchase.id] = (next.generators[purchase.id] ?? 0) + (purchase.count ?? 1)
  }
  return next
}

/** The production figures {@link previewPurchase} compares, for one state. */
interface Snapshot {
  /** Per resource: the raw base-producer layer (`base.add · base.mult`). */
  readonly baseLayer: Record<string, number>
  /** Per generator: its own output, before resource-wide stages. */
  readonly generatorOutput: Record<string, number>
  /** Delivered figures: base / generators / per-generator / total. */
  readonly breakdown: ReturnType<typeof computeRateBreakdown>
}

function snapshot(
  player: Readonly<PlayerState>,
  mode: ModeDefinition,
  external: ExternalModifiers,
): Snapshot {
  const extra = external(player)
  const layers = computeIncome([...collectModifiers(player, mode), ...extra], mode.resources)
  const baseLayer: Record<string, number> = {}
  for (const r of mode.resources) {
    const { add, mult } = layers.resources[r].base
    baseLayer[r] = add * mult
  }
  const generatorOutput: Record<string, number> = {}
  for (const [id, out] of Object.entries(collectGeneratorOutputs(player, mode))) {
    generatorOutput[id] = out.effective
  }
  return { baseLayer, generatorOutput, breakdown: computeRateBreakdown(player, mode, extra) }
}

/** The rows for one resource, or `null` when its production doesn't move. */
function resourceChange(
  r: string,
  mode: ModeDefinition,
  before: Snapshot,
  after: Snapshot,
): ResourceChange | null {
  const b = before.breakdown[r]
  const a = after.breakdown[r]
  const pair = (x: number, y: number): StatChange => ({ before: x, after: y })

  const baseMoved = changed(before.baseLayer[r], after.baseLayer[r])
  const byGenerator: Record<string, StatChange> = {}
  for (const gen of mode.generators) {
    if (gen.production.resource !== r) continue
    if (!changed(before.generatorOutput[gen.id], after.generatorOutput[gen.id])) continue
    // `byGenerator` lists only generators that produce something.
    const x = (b.byGenerator[gen.id] as number | undefined) ?? 0
    const y = (a.byGenerator[gen.id] as number | undefined) ?? 0
    byGenerator[gen.id] = pair(x, y)
  }
  const generatorsMoved = Object.keys(byGenerator).length > 0
  // A boost to neither layer that still moves the rate is resource-wide (a
  // global multiplier, the highlight): the total alone says it.
  if (!baseMoved && !generatorsMoved && !changed(b.total, a.total)) return null
  return {
    ...(baseMoved ? { base: pair(b.base, a.base) } : {}),
    ...(generatorsMoved ? { byGenerator, generators: pair(b.generators, a.generators) } : {}),
    total: pair(b.total, a.total),
  }
}

/**
 * What `purchase` would change for `state`, per resource and per click.
 * Stats that don't move are left out, so a purchase with no production effect
 * (a panel unlock, an attack) previews empty — see {@link isEmptyPreview}.
 *
 * The rows follow the layer the purchase moves, so each says where the bonus
 * lands, and Total is always the bottom line: a base boost shows Base and
 * Total; a resource-wide boost, Total alone (its base share would be noise); a
 * generator boost (or a generator buy), each generator whose output moves, all
 * generators together, and Total.
 */
export function previewPurchase(
  state: Readonly<PlayerState>,
  mode: ModeDefinition,
  purchase: PreviewPurchase,
  external: ExternalModifiers = () => [],
): PurchasePreview {
  const after = withPurchase(state, mode, purchase)
  const snapBefore = snapshot(state, mode, external)
  const snapAfter = snapshot(after, mode, external)

  const resources: Record<string, ResourceChange> = {}
  for (const r of mode.resources) {
    const change = resourceChange(r, mode, snapBefore, snapAfter)
    if (change) resources[r] = change
  }

  const generatorCosts = costChanges(state, after, mode)
  const preview = { resources, ...(generatorCosts ? { generatorCosts } : {}) }
  if (!mode.clicksEnabled) return preview
  const clickBefore = computeClickIncome([...collectModifiers(state, mode), ...external(state)])
  const clickAfter = computeClickIncome([...collectModifiers(after, mode), ...external(after)])
  const autoBefore = collectAutoClicks(state, mode)
  const autoAfter = collectAutoClicks(after, mode)
  return {
    ...preview,
    ...(changed(clickBefore, clickAfter)
      ? { click: { before: clickBefore, after: clickAfter } }
      : {}),
    ...(changed(autoBefore, autoAfter)
      ? { autoClicks: { before: autoBefore, after: autoAfter } }
      : {}),
  }
}

/**
 * Each generator whose next copies' price moves, or `undefined` when none does.
 * Both sides price from the current owned count, so a generator buy (which only
 * moves along the curve) shows no change.
 */
function costChanges(
  before: Readonly<PlayerState>,
  after: Readonly<PlayerState>,
  mode: ModeDefinition,
): Record<string, GeneratorCostChange> | undefined {
  const result: Record<string, GeneratorCostChange> = {}
  for (const gen of mode.generators) {
    const owned = before.generators[gen.id] ?? 0
    const price = (s: Readonly<PlayerState>): number =>
      getGeneratorBulkCost(resolveGeneratorDef(gen, s, mode, 'buy'), owned, PREVIEW_COST_COPIES)
    const x = price(before)
    const y = price(after)
    if (changed(x, y))
      result[gen.id] = { currency: generatorCostCurrency(gen), before: x, after: y }
  }
  return Object.keys(result).length > 0 ? result : undefined
}

/** Copies of one generator to price the gain of (see {@link generatorGains}). */
export interface GeneratorGainQuery {
  readonly id: string
  readonly count: number
}

/**
 * For each query, how much buying `count` more copies of generator `id` would
 * add to the rate of the resource it produces — the same total-rate delta a
 * {@link previewPurchase} generator buy implies, so synergies (a copy boosting
 * other tiers) and resource-wide stages (highlight, debuffs) are included.
 * Results are in query order.
 *
 * The batch form for the generators panel, which prices every card's Buy 1
 * and Buy max on each update: the "before" pipeline runs once for them all.
 */
export function generatorGains(
  state: Readonly<PlayerState>,
  mode: ModeDefinition,
  queries: readonly GeneratorGainQuery[],
  external: ExternalModifiers = () => [],
): number[] {
  const rates = (player: Readonly<PlayerState>): Record<string, number> =>
    computePassiveRates([...collectModifiers(player, mode), ...external(player)], mode.resources)
  const before = rates(state)
  return queries.map(({ id, count }) => {
    const gen = mode.generators.find((g) => g.id === id)
    if (!gen || count <= 0) return 0
    const r = gen.production.resource
    const after = rates(withPurchase(state, mode, { kind: 'generator', id, count }))
    return after[r] - before[r]
  })
}
