/**
 * Conditions: a test on one player's own state (see {@link Condition}), the
 * one condition model shared by milestones (claimable once theirs holds) and
 * `conditional` effects (which hold their `then` effects while theirs holds,
 * and their `otherwise` effects while it doesn't).
 *
 * Every condition is a pure function of a `PlayerState` (and the mode), so the
 * server, client prediction and the simulator judge it the same way, with no
 * latch: a conditional switches back the moment its condition stops holding.
 *
 * `production` is the one measure that needs the production pipeline, which
 * lives above this module (`collectModifiers` in `modes/index.ts`, whose
 * imports would close a cycle back to here). The pipeline installs itself
 * with {@link setProductionProbe} at load. While a rate is measured, every
 * conditional effect is suspended (see {@link conditionalsSuspended}), so the
 * rate a conditional reads never includes a conditional's own bonus: no
 * feedback loop, no flicker at the threshold, and no order between two
 * conditionals.
 */
import { z } from 'zod'

import { countOf } from './counts.js'
import type { ModeDefinition } from './modes/types.js'
import type {
  Condition,
  EffectRef,
  MilestoneCondition,
  MilestoneConditionType,
  PlayerState,
} from './types.js'

// ─── Schemas ─────────────────────────────────────────────────────────

const count = z.number().int().positive()

/** The condition kinds a milestone may ask for (see `MilestoneCondition`). */
const MILESTONE_CONDITION_SCHEMAS = [
  z.strictObject({
    type: z.literal('earned'),
    resource: z.string(),
    amount: z.number().positive(),
  }),
  z.strictObject({ type: z.literal('generators'), generator: z.string().optional(), count }),
  z.strictObject({ type: z.literal('upgrades'), upgrade: z.string().optional(), count }),
  z.strictObject({ type: z.literal('clicks'), count }),
  z.strictObject({ type: z.literal('attacks'), count }),
  z.strictObject({ type: z.literal('generatorsBought'), generator: z.string().optional(), count }),
  z.strictObject({ type: z.literal('upgradesBought'), upgrade: z.string().optional(), count }),
] as const

/** What a milestone asks for (see `MilestoneCondition`). */
export const MilestoneConditionSchema = z.discriminatedUnion('type', [
  ...MILESTONE_CONDITION_SCHEMAS,
])

/** Any condition (see {@link Condition}): the milestone kinds plus the live ones. */
export const ConditionSchema = z.discriminatedUnion('type', [
  ...MILESTONE_CONDITION_SCHEMAS,
  z.strictObject({
    type: z.literal('holding'),
    resource: z.string(),
    amount: z.number().positive(),
  }),
  z.strictObject({
    type: z.literal('production'),
    resource: z.string(),
    amount: z.number().positive(),
  }),
  z.strictObject({ type: z.literal('peakCps'), amount: z.number().positive() }),
])

/** Every condition kind, in the order the editor offers them. */
export const CONDITION_TYPES: readonly Condition['type'][] = ConditionSchema.options.map(
  (o) => o.shape.type.value,
)

/** The condition kinds a milestone may ask for. */
export const MILESTONE_CONDITION_TYPES: readonly MilestoneConditionType[] =
  MilestoneConditionSchema.options.map((o) => o.shape.type.value)

/** Whether `condition` is of a kind a milestone may ask for. */
export function isMilestoneCondition(condition: Condition): condition is MilestoneCondition {
  return (MILESTONE_CONDITION_TYPES as readonly string[]).includes(condition.type)
}

// ─── Reading a condition ─────────────────────────────────────────────

/** Where a player stands on a condition: `current` toward `target`. */
export interface ConditionProgress {
  readonly current: number
  readonly target: number
}

/** The number a condition asks for: its `amount` or its `count`. */
export function conditionTarget(condition: Condition): number {
  return 'amount' in condition ? condition.amount : condition.count
}

/** Whether a condition counts whole things (a `count`), rather than an amount. */
export function isCountCondition(condition: Condition): boolean {
  return 'count' in condition
}

/** The sum of a record's values. */
function total(record: Readonly<Record<string, number>>): number {
  let sum = 0
  for (const value of Object.values(record)) sum += value
  return sum
}

/**
 * What the player's own passive pipeline produces per second, per resource,
 * with every conditional effect suspended. Installed by the pipeline (see the
 * module comment).
 */
type ProductionProbe = (
  state: Readonly<PlayerState>,
  mode: ModeDefinition,
) => Readonly<Record<string, number>>

let productionProbe: ProductionProbe | null = null

/** Install the production measure (called once, by `modes/index.ts`, at load). */
export function setProductionProbe(probe: ProductionProbe): void {
  productionProbe = probe
}

/** How many production measures are running (nested calls are possible, never recursive). */
let measuring = 0

/**
 * Whether conditional effects are switched off right now: true only while a
 * `production` condition measures the rate it reads. A suspended conditional
 * holds neither of its branches.
 */
export function conditionalsSuspended(): boolean {
  return measuring > 0
}

/** `resource`'s rate from the player's own pipeline, with conditionals suspended. */
function measureProduction(
  state: Readonly<PlayerState>,
  mode: ModeDefinition,
  resource: string,
): number {
  if (!productionProbe) throw new Error('No production probe installed (load modes/index.js)')
  measuring++
  try {
    return productionProbe(state, mode)[resource] ?? 0
  } finally {
    measuring--
  }
}

/**
 * Read a condition on `state`: the one place a condition is judged, for a
 * milestone's claim and card, a conditional effect, and the UI alike. A
 * milestone condition needs no mode; the live kinds do (`production` runs the
 * pipeline).
 */
export function conditionProgress(
  state: Readonly<PlayerState>,
  condition: MilestoneCondition,
): ConditionProgress
export function conditionProgress(
  state: Readonly<PlayerState>,
  condition: Condition,
  mode: ModeDefinition,
): ConditionProgress
export function conditionProgress(
  state: Readonly<PlayerState>,
  condition: Condition,
  mode?: ModeDefinition,
): ConditionProgress {
  const target = conditionTarget(condition)
  switch (condition.type) {
    case 'earned':
      return { current: state.earned?.[condition.resource] ?? 0, target }
    case 'generators':
      return {
        current:
          condition.generator === undefined
            ? total(state.generators)
            : (state.generators[condition.generator] ?? 0),
        target,
      }
    case 'upgrades':
      return {
        current:
          condition.upgrade === undefined
            ? total(state.upgrades)
            : (state.upgrades[condition.upgrade] ?? 0),
        target,
      }
    case 'clicks':
    case 'attacks':
      return { current: countOf(state, condition.type), target }
    case 'generatorsBought':
      return { current: countOf(state, 'generatorsBought', condition.generator), target }
    case 'upgradesBought':
      return { current: countOf(state, 'upgradesBought', condition.upgrade), target }
    case 'holding':
      return { current: state.resources[condition.resource] ?? 0, target }
    case 'production':
      if (!mode) throw new Error('A production condition needs the mode')
      return { current: measureProduction(state, mode, condition.resource), target }
    case 'peakCps': {
      const peak = state.meta.peakCps
      return { current: typeof peak === 'number' ? peak : 0, target }
    }
  }
}

/** Whether `condition` holds on `state` now. */
export function isConditionMet(
  state: Readonly<PlayerState>,
  condition: Condition,
  mode: ModeDefinition,
): boolean {
  const { current, target } = conditionProgress(state, condition, mode)
  return current >= target
}

// ─── Conditional effects ─────────────────────────────────────────────

/** The registered type name of the conditional effect (see `seed/conditional.ts`). */
export const CONDITIONAL_EFFECT = 'conditional'

/**
 * A conditional effect's params: while `condition` holds, the player holds the
 * `then` effects; while it doesn't, the `otherwise` effects (none when
 * absent). Each branch effect is a regular effect ref, held as if it sat
 * where the conditional sits (same owned count).
 */
export interface ConditionalParams {
  readonly condition: Condition
  readonly then: readonly EffectRef[]
  readonly otherwise?: readonly EffectRef[]
}

/**
 * Which way a conditional points right now: `then` while its condition holds,
 * `otherwise` while it doesn't, `suspended` while a rate is being measured.
 */
export type ConditionalSide = 'then' | 'otherwise' | 'suspended'

/** Which side of a conditional is in force for `state`. */
export function conditionalSide(
  params: ConditionalParams,
  state: Readonly<PlayerState>,
  mode: ModeDefinition,
): ConditionalSide {
  if (conditionalsSuspended()) return 'suspended'
  return isConditionMet(state, params.condition, mode) ? 'then' : 'otherwise'
}

const NO_EFFECTS: readonly EffectRef[] = []

/** The effects a conditional holds for `state` now (none while suspended). */
export function conditionalBranch(
  params: ConditionalParams,
  state: Readonly<PlayerState>,
  mode: ModeDefinition,
): readonly EffectRef[] {
  const side = conditionalSide(params, state, mode)
  if (side === 'then') return params.then
  if (side === 'otherwise') return params.otherwise ?? NO_EFFECTS
  return NO_EFFECTS
}
