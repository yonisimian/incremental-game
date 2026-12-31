import type {
  AttackDefinition,
  EffectRef,
  Goal,
  GeneratorDefinition,
  PactDefinition,
  MilestoneDefinition,
  PerkDefinition,
  UpgradeDefinition,
} from '../types.js'

// ─── Flavor Types ────────────────────────────────────────────────────

/** Display metadata for a single resource. */
export interface ResourceFlavor {
  /** Abstract resource key (e.g. 'r0', 'r1'). Matches keys in resources[]. */
  readonly key: string
  /** Human-readable name shown in UI (e.g. 'Wood', 'Gold'). */
  readonly displayName: string
  /** Emoji icon (e.g. '🪵', '💰'). */
  readonly icon: string
  /** Optional CSS class applied to the resource item (e.g., 'gold'). */
  readonly className?: string
}

/** Display metadata for a single upgrade. */
export interface UpgradeFlavor {
  /** Upgrade id (matches UpgradeDefinition.id). */
  readonly id: string
  /** Display name (e.g. '🪓 Sharpened Axes'). */
  readonly name: string
  /** Single-glyph icon shown on the upgrade-tree node (e.g. '🪓'). */
  readonly icon: string
  /** Display description (e.g. 'Highlight boost → 4×'). */
  readonly description: string
}

/** Display metadata for a single generator. */
export interface GeneratorFlavor {
  /** Generator id (matches GeneratorDefinition.id). */
  readonly id: string
  /** Display name (e.g. 'Woodcutter'). */
  readonly name: string
  /** Display icon (e.g. '🪓'). */
  readonly icon: string
}

/** Display metadata for a single attack. */
export interface AttackFlavor {
  /** Attack id (matches AttackDefinition.id). */
  readonly id: string
  /** Display name (e.g. 'Raid'). */
  readonly name: string
  /** Display icon (e.g. '⚔️'). */
  readonly icon: string
  /** Display description (shown under the attack in the panel). */
  readonly description: string
}

/** Display metadata for a single pact. */
export interface PactFlavor {
  /** Pact id (matches PactDefinition.id). */
  readonly id: string
  /** Display name (e.g. 'Trade Agreement'). */
  readonly name: string
  /** Display icon (e.g. '🤝'). */
  readonly icon: string
  /** Display description (shown under the pact in the panel). */
  readonly description: string
}

/** Display metadata for a single perk. */
export interface PerkFlavor {
  /** Perk id (matches PerkDefinition.id). */
  readonly id: string
  readonly name: string
  readonly icon: string
  /** What the perk does, shown on its card in the pick screen. */
  readonly description: string
}

/** Display metadata for a milestone. */
export interface MilestoneFlavor {
  /** Milestone id (matches MilestoneDefinition.id). */
  readonly id: string
  readonly name: string
  readonly icon: string
  /** What the reward does, shown on the milestone's card. The condition text is generated. */
  readonly description: string
}

/** Display metadata for an upgrade category. */
export interface CategoryFlavor {
  /** Category id (matches CategoryDefinition.id). */
  readonly id: string
  /** Display name, on the category's island label on the tree map (e.g. 'Attack'). */
  readonly name: string
  /** Icon on the category's island label, above the name. */
  readonly icon: string
  /** `#rrggbb` tint of the category's island on the tree map, and its label. */
  readonly color: string
}

/** Cosmetic skin for a mode — all display strings, icons, labels. */
export interface ModeFlavor {
  /** Stable flavor key, unique within the mode (e.g. 'medieval', 'scifi'). */
  readonly id: string
  /** Human-readable mode name shown in UI (e.g. 'Clicker', 'Idler'). */
  readonly displayName: string
  /** CSS class applied to the playing-screen root (e.g. 'theme-medieval'). */
  readonly themeClass: string
  /** Label for the score in scoreboards/end screens (e.g. 'Score', 'Total'). */
  readonly scoreLabel: string
  /** Resource display metadata, ordered for the header bar. */
  readonly resources: readonly ResourceFlavor[]
  /** Whether to show click-based stats (Clicks, Peak CPS) on the end screen. */
  readonly showClickStats: boolean
  /** Upgrade display data, looked up by id via helpers. */
  readonly upgrades: readonly UpgradeFlavor[]
  /** Generator display data, looked up by id via helpers. */
  readonly generators: readonly GeneratorFlavor[]
  /** Attack display data, looked up by id via helpers. */
  readonly attacks: readonly AttackFlavor[]
  /** Pact display data, looked up by id via helpers. */
  readonly pacts: readonly PactFlavor[]
  /** Category display data, when the mode has categories. */
  readonly categories?: readonly CategoryFlavor[]
  /** Perk display data. Absent = the mode has no perks. */
  readonly perks?: readonly PerkFlavor[]
  /** Milestone display data. Absent = the mode has no milestones. */
  readonly milestones?: readonly MilestoneFlavor[]
}

/** A group of upgrades, drawn as one island on the tree map. */
export interface CategoryDefinition {
  /** Abstract category id (e.g. 'c0'); the name lives in the flavor. */
  readonly id: string
}

// ─── Mode Definition ─────────────────────────────────────────────────

/**
 * A mode's generator sell refund: the share of a copy's price a sale pays back
 * (`rate`), and the most `generatorRefund` effects may raise it to (`max`).
 * Both in `(0, 1)` with `rate ≤ max`. The cap must stay below 1: a sold copy is
 * rebought at the price its refund is based on (pact discounts included), so a
 * refund at or above it prints money.
 */
interface SellRefundSettings {
  /** Share of a copy's price a sale refunds before any upgrade (`0.5` = half). */
  readonly rate: number
  /** The most upgrades may raise the refund to. */
  readonly max: number
}

/** Full definition of a game mode — replaces ModeConfig. */
export interface ModeDefinition {
  /** Resource keys this mode uses (e.g., ['r0'] or ['r0', 'r1']). */
  readonly resources: readonly string[]
  /** Which resource counts toward the score. */
  readonly scoreResource: string
  /** Upgrade definitions for this mode (with modifier data). */
  readonly upgrades: readonly UpgradeDefinition[]
  /**
   * Upgrade categories, each drawn as an island on the tree map. Each
   * upgrade names its own in `UpgradeDefinition.category`. Absent = the mode is
   * one tree (modes built in code, such as test stubs).
   */
  readonly categories?: readonly CategoryDefinition[]
  /** Available win conditions for this mode. */
  readonly goals: readonly Goal[]
  /** Whether manual clicks are allowed. */
  readonly clicksEnabled: boolean
  /** Whether the mode supports highlight cycling (Tab key, set_highlight action). */
  readonly highlightEnabled: boolean
  /** Starting resource balances for a new round. */
  readonly initialResources: Readonly<Record<string, number>>
  /** Starting mode-specific metadata (e.g., idler highlight). */
  readonly initialMeta: Readonly<Record<string, unknown>>
  /** Generator buildings available in this mode (may be empty). */
  readonly generators: readonly GeneratorDefinition[]
  /**
   * How much of a generator's price a sale refunds (see {@link SellRefundSettings}).
   * Absent = `GENERATOR_SELL_REFUND_RATE`, with nothing able to raise it.
   */
  readonly sellRefund?: SellRefundSettings
  /** Attacks available in this mode (may be empty). Unlock-gated; see `attacks.ts`. */
  readonly attacks: readonly AttackDefinition[]
  /** Pacts available in this mode (may be empty). Unlock-gated; see `pacts.ts`. */
  readonly pacts: readonly PactDefinition[]
  /** Perks a player may pick before the round (see `PerkDefinition`). Absent = none. */
  readonly perks?: readonly PerkDefinition[]
  /** Milestones a player may claim during the round (see `MilestoneDefinition`). Absent = none. */
  readonly milestones?: readonly MilestoneDefinition[]
  /**
   * Declarative effects applied to every player in this mode — the bonuses a
   * round starts with (a flat base rate is a `baseModifier` ref here, applied
   * once since no upgrade owns it) plus any state-derived effect that applies
   * unconditionally. Each ref names a registered effect plus its params (see
   * `shared/src/effects`). Authored as the tree file's `startingEffects`.
   */
  readonly effects?: readonly EffectRef[]
  /**
   * Cosmetic display data — names, icons, labels, theme class. A mode ships one
   * or more flavors (at least one); all describe the same mechanics (keyed by
   * stable ids), so players can pick different flavors and still compete in the
   * same match. Resolve the active one with `getModeFlavor`.
   */
  readonly flavors: readonly ModeFlavor[]
}
