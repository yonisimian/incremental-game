import { z } from 'zod'

import { PREREQUISITE_META_KEYS } from '../prerequisites.js'
import type { PrerequisiteExpression } from '../types.js'

/**
 * On-disk schema version. Bump when the file shape changes incompatibly; a file
 * at any other version is rejected (see `parseTreeFile` in `codec.ts`).
 */
export const CURRENT_TREE_VERSION = 7

// ─── Leaf schemas ────────────────────────────────────────────────────

/** A position is the offset from a node's layout parent (roots: from the origin). */
const PositionSchema = z.strictObject({ x: z.number(), y: z.number() })

/**
 * A single currency's cost: `base` (level-0 price) plus optional per-level
 * scaling. Absent `scaleType`/`scaleFactor` = flat. Shared by upgrades and
 * generators (see the runtime `CostEntry`).
 *
 * `scaleType` and `scaleFactor` must co-occur: a scaled entry needs both, and a
 * flat entry carries neither. Refusing the half-specified states keeps the file
 * the single source of truth (rather than silently degrading to flat at runtime).
 */
const CostEntrySchema = z
  .strictObject({
    baseCost: z.number().positive(),
    scaleType: z.enum(['linear', 'exponential']).optional(),
    scaleFactor: z.number().positive().optional(),
  })
  .refine((e) => (e.scaleType === undefined) === (e.scaleFactor === undefined), {
    error: 'scaleType and scaleFactor must be set together (or both omitted for a flat cost)',
  })

/** Cost as a `currency → CostEntry` map (e.g. `{ r0: { baseCost: 15 } }`). */
const CostSchema = z.record(z.string(), CostEntrySchema)

/**
 * An upgrade's cost options: one or more cost maps, of which a buy pays exactly
 * one (see the runtime `UpgradeDefinition.cost`).
 */
const UpgradeCostSchema = z.array(CostSchema).min(1)

/**
 * Recursive AND/OR prerequisite expression. Annotated with the existing runtime
 * type so the inferred file shape matches the engine's `PrerequisiteExpression`.
 */
const PrerequisiteSchema: z.ZodType<PrerequisiteExpression> = z.lazy(() =>
  z.discriminatedUnion('type', [
    z.strictObject({
      type: z.literal('upgrade'),
      id: z.string(),
      minLevel: z.number().int().min(1).optional(),
    }),
    z.strictObject({
      type: z.literal('meta'),
      key: z.enum(PREREQUISITE_META_KEYS),
      min: z.number().int().min(1),
    }),
    z.strictObject({ type: z.literal('all'), items: z.array(PrerequisiteSchema) }),
    z.strictObject({ type: z.literal('any'), items: z.array(PrerequisiteSchema) }),
  ]),
)

/**
 * A declarative effect ref: a `type` discriminant plus inline params. This is the
 * one deliberately **loose** schema — params are kept verbatim and validated
 * per-effect by the registry once the tree is assembled into a `ModeDefinition`
 * (see `validateModeDefinition`), since each effect owns its own param schema.
 */
const EffectRefSchema = z.looseObject({ type: z.string() })

const GoalSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('timed'), label: z.string(), durationSec: z.number() }),
  z.strictObject({
    type: z.literal('target-score'),
    label: z.string(),
    target: z.number(),
    safetyCapSec: z.number(),
  }),
  z.strictObject({ type: z.literal('buy-upgrade'), label: z.string(), safetyCapSec: z.number() }),
])

const GeneratorSchema = z.strictObject({
  id: z.string(),
  cost: CostSchema,
  production: z.strictObject({ resource: z.string(), rate: z.number() }),
  /** Most copies a player may hold before raises; absent = unlimited. */
  limit: z.number().int().positive().optional(),
})

/**
 * An attack — a stable id, its kind, and the offensive effects it carries.
 * Active attacks also carry a `prepareCost` (paid on activation) and a
 * `prepareTimeSec` (delay before the strike lands), plus a `durationSec` when
 * the strike opens a debuff window and an optional `cooldownSec` (the rest
 * after the attack finishes before it can be activated again). Effects are validated
 * per-effect by the registry once assembled into a `ModeDefinition` (see
 * `validateModeDefinition`), which also enforces the cost/timing rules. Display
 * data is its flavor.
 */
const AttackSchema = z.strictObject({
  id: z.string(),
  kind: z.enum(['active', 'passive']),
  prepareCost: CostSchema.optional(),
  prepareTimeSec: z.number().min(0).optional(),
  durationSec: z.number().positive().optional(),
  cooldownSec: z.number().positive().optional(),
  slotCost: z.number().int().positive().optional(),
  effects: z.array(EffectRefSchema).optional(),
})

/**
 * A pact — a stable id, its kind, whether it is `mutual` (the partner benefits
 * too), and the buff effects it carries. Active pacts also carry an
 * `activationCost` and a `durationSec` (the window), plus an optional
 * `prepareTimeSec` (the delay before the window opens) and `cooldownSec`.
 * Effects are validated per-effect by the registry once assembled into a
 * `ModeDefinition` (see `validateModeDefinition`), which also
 * enforces the active/passive field rules. Display data is its flavor.
 */
const PactSchema = z.strictObject({
  id: z.string(),
  kind: z.enum(['active', 'passive']),
  mutual: z.boolean().optional(),
  activationCost: CostSchema.optional(),
  prepareTimeSec: z.number().min(0).optional(),
  durationSec: z.number().positive().optional(),
  cooldownSec: z.number().positive().optional(),
  slotCost: z.number().int().positive().optional(),
  effects: z.array(EffectRefSchema).optional(),
})

// ─── Flavor schemas ──────────────────────────────────────────────────

const ResourceFlavorSchema = z.strictObject({
  key: z.string(),
  displayName: z.string(),
  icon: z.string(),
  className: z.string().optional(),
})

const UpgradeFlavorSchema = z.strictObject({
  id: z.string(),
  name: z.string(),
  icon: z.string(),
  description: z.string(),
})

const GeneratorFlavorSchema = z.strictObject({ id: z.string(), name: z.string(), icon: z.string() })

const AttackFlavorSchema = z.strictObject({
  id: z.string(),
  name: z.string(),
  icon: z.string(),
  description: z.string(),
})

/** Display data for an upgrade category: its island's label, icon and color on the tree map. */
const CategoryFlavorSchema = z.strictObject({
  id: z.string(),
  name: z.string(),
  icon: z.string(),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/, 'expected a #rrggbb color'),
})

const PactFlavorSchema = z.strictObject({
  id: z.string(),
  name: z.string(),
  icon: z.string(),
  description: z.string(),
})

const PerkFlavorSchema = z.strictObject({
  id: z.string(),
  name: z.string(),
  icon: z.string(),
  description: z.string(),
})

const MilestoneFlavorSchema = z.strictObject({
  id: z.string(),
  name: z.string(),
  icon: z.string(),
  description: z.string(),
})

const ModeFlavorSchema = z.strictObject({
  /** Stable flavor key, unique within the mode (e.g. 'medieval', 'scifi'). */
  id: z.string(),
  displayName: z.string(),
  themeClass: z.string(),
  scoreLabel: z.string(),
  resources: z.array(ResourceFlavorSchema),
  showClickStats: z.boolean(),
  upgrades: z.array(UpgradeFlavorSchema),
  generators: z.array(GeneratorFlavorSchema),
  /** Attack display data. Optional in the file (defaults to none) for back-compat. */
  attacks: z.array(AttackFlavorSchema).default([]),
  /** Pact display data. Optional in the file (defaults to none) for back-compat. */
  pacts: z.array(PactFlavorSchema).default([]),
  /** Category display data, one entry per category. */
  categories: z.array(CategoryFlavorSchema),
  /** Perk display data. Optional in the file (defaults to none). */
  perks: z.array(PerkFlavorSchema).default([]),
  /** Milestone display data. Optional in the file (defaults to none). */
  milestones: z.array(MilestoneFlavorSchema).default([]),
})

// ─── Upgrade tree node (serializable authoring form) ─────────────────

/**
 * Serializable authoring node. Mirrors `UpgradeTreeNode` but with two file-format
 * differences: `purchaseLimit` is `number | null` (`null` = unlimited, since JSON
 * cannot encode `Infinity`), and `position` is expressed as a relative `offset`.
 * The `codec` maps `null → Infinity` and flattens offsets to absolute positions.
 */
const UpgradeNodeSchema = z
  .strictObject({
    id: z.string(),
    cost: UpgradeCostSchema,
    /** Max purchases; `null` means unlimited (maps to `Infinity` at runtime). */
    purchaseLimit: z.number().nullable(),
    choiceGroup: z.string().optional(),
    choiceLabel: z.string().optional(),
    comingSoon: z.boolean().optional(),
    startOwned: z.boolean().optional(),
    prerequisites: PrerequisiteSchema.optional(),
    goalType: z.enum(['timed', 'target-score', 'buy-upgrade']).optional(),
    effects: z.array(EffectRefSchema).optional(),
    offset: PositionSchema,
    get children() {
      return z.array(UpgradeNodeSchema).optional()
    },
  })
  .check((ctx) => {
    // A one-shot upgrade (purchaseLimit === 1) is only ever bought at level 0,
    // where scaling never applies. Forbid authoring scaling on such a node so the
    // file stays the single source of truth rather than carrying inert scaling
    // (which the editor greys out but must never silently ship).
    const node = ctx.value
    if (node.purchaseLimit !== 1) return
    node.cost.forEach((option, index) => {
      for (const [currency, entry] of Object.entries(option)) {
        if (entry.scaleType !== undefined || entry.scaleFactor !== undefined) {
          ctx.issues.push({
            code: 'custom',
            input: entry,
            path: ['cost', index, currency],
            message: `one-shot upgrade '${node.id}' (purchaseLimit 1) must not scale cost; remove scaleType/scaleFactor from '${currency}'`,
          })
        }
      }
    })
  })

// ─── Category (a group of top-level upgrades) ────────────────────────

/**
 * A named group of the tree's top-level upgrades, drawn as an island on the
 * tree map. `id` is abstract (`c0`, `c1`, …); the name lives in the flavor.
 * Array order is the order the editor's arrows step through.
 */
const CategorySchema = z.strictObject({
  id: z.string(),
  upgrades: z.array(UpgradeNodeSchema),
})

// ─── Perk ────────────────────────────────────────────────────────────

/** Counts a grant gives: positive whole numbers. */
const GrantCountsSchema = z.record(z.string(), z.number().int().positive())

/** Holdings given once (see `Grant`): a perk's start, a milestone's reward. */
const GrantSchema = z.strictObject({
  resources: z.record(z.string(), z.number().positive()).optional(),
  generators: GrantCountsSchema.optional(),
  upgrades: GrantCountsSchema.optional(),
})

/** A perk: what it grants once at round start, and the effects it holds all round. */
const PerkSchema = z.strictObject({
  id: z.string().min(1),
  start: GrantSchema.optional(),
  effects: z.array(EffectRefSchema).optional(),
})

// ─── Milestone ───────────────────────────────────────────────────────

/** What a milestone asks for (see `MilestoneCondition`). */
const MilestoneConditionSchema = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('earned'),
    resource: z.string(),
    amount: z.number().positive(),
  }),
  z.strictObject({
    type: z.literal('generators'),
    generator: z.string().optional(),
    count: z.number().int().positive(),
  }),
  z.strictObject({
    type: z.literal('upgrades'),
    upgrade: z.string().optional(),
    count: z.number().int().positive(),
  }),
  z.strictObject({ type: z.literal('clicks'), count: z.number().int().positive() }),
  z.strictObject({ type: z.literal('attacks'), count: z.number().int().positive() }),
  z.strictObject({
    type: z.literal('generatorsBought'),
    generator: z.string().optional(),
    count: z.number().int().positive(),
  }),
  z.strictObject({
    type: z.literal('upgradesBought'),
    upgrade: z.string().optional(),
    count: z.number().int().positive(),
  }),
])

/** A milestone: its condition, and the reward a player claims once it is met. */
const MilestoneSchema = z.strictObject({
  id: z.string().min(1),
  type: z.enum(['regular', 'race', 'timed']).optional(),
  untilSec: z.number().positive().optional(),
  condition: MilestoneConditionSchema,
  reward: z.strictObject({
    effects: z.array(EffectRefSchema).default([]),
    grant: GrantSchema.optional(),
  }),
})

// ─── Top-level tree file ─────────────────────────────────────────────

/**
 * The complete on-disk shape of a mode: everything that is pure data (the whole
 * `ModeDefinition` minus executable behavior), with upgrades in nested authoring
 * form. `parseTree` (see `codec.ts`) is the single boundary that turns this into
 * a runtime `ModeDefinition`.
 */
export const TreeFileSchema = z.strictObject({
  version: z.literal(CURRENT_TREE_VERSION),
  // No `id`: a tree's mode id is its file name (`trees/<mode>.json`), passed to
  // `loadTree` by whoever read the file.
  resources: z.array(z.string()),
  scoreResource: z.string(),
  clicksEnabled: z.boolean(),
  highlightEnabled: z.boolean(),
  /**
   * Generator sell refund: the base `rate` and the `max` that `generatorRefund`
   * upgrades may raise it to (see `SellRefundSettings`). Optional in the file
   * (absent = `GENERATOR_SELL_REFUND_RATE`, not raisable).
   */
  sellRefund: z
    .strictObject({ rate: z.number().gt(0).lt(1), max: z.number().gt(0).lt(1) })
    .optional(),
  initialResources: z.record(z.string(), z.number()),
  initialMeta: z.record(z.string(), z.unknown()),
  /**
   * Mode-level effects: the bonuses every player starts the round with, plus any
   * state-derived effect that applies unconditionally. This is the *only*
   * mode-wide production channel — a flat starting rate is authored here as a
   * `baseModifier` ref, which `collectRawModifiers` applies exactly once (no
   * owning upgrade, so no owned-count compounding). Optional in the file
   * (defaults to none).
   */
  startingEffects: z.array(EffectRefSchema).default([]),
  generators: z.array(GeneratorSchema),
  /** Attacks available in this mode. Optional in the file (defaults to none). */
  attacks: z.array(AttackSchema).default([]),
  /** Pacts available in this mode. Optional in the file (defaults to none). */
  pacts: z.array(PactSchema).default([]),
  /** Perks a player may pick before the round. Optional in the file (defaults to none). */
  perks: z.array(PerkSchema).default([]),
  /** Milestones a player may claim during the round. Optional in the file (defaults to none). */
  milestones: z.array(MilestoneSchema).default([]),
  goals: z.array(GoalSchema),
  /**
   * Cosmetic skins for this mode (at least one). Mechanics are keyed by stable
   * ids, so every flavor describes the same upgrades/generators/resources —
   * players can pick different flavors and still compete in the same match.
   */
  flavors: z.array(ModeFlavorSchema).min(1),
  /** The upgrade tree, grouped into categories (at least one). */
  categories: z.array(CategorySchema).min(1),
})

/** A validated tree file (inferred from {@link TreeFileSchema}). */
export type TreeFile = z.infer<typeof TreeFileSchema>

/** A serializable authoring node (inferred from its schema). */
export type TreeUpgradeNode = z.infer<typeof UpgradeNodeSchema>

/** A serializable category: an id plus its top-level upgrade nodes. */
export type TreeCategory = z.infer<typeof CategorySchema>
