import type { PrerequisiteMetaKey } from './prerequisites.js'

/**
 * Recursive prerequisite expression with AND / OR semantics.
 *
 * `upgrade` tests owned levels. `meta` tests a number the server keeps on
 * `PlayerState.meta`: `attacksSuffered`, how many enemy strikes have landed
 * on this player, or `gameSec`, the round's game clock (a time gate). It is
 * the only prerequisite kind that reads live state rather than the tree, which
 * is what lets a node unlock in response to what the *opponent* did, or once
 * enough time has passed. Its `key` is drawn from a whitelist
 * (`PREREQUISITE_META_KEYS`) so a typo fails at boot instead of locking the
 * node for good.
 */
export type PrerequisiteExpression =
  | { readonly type: 'all'; readonly items: readonly PrerequisiteExpression[] }
  | { readonly type: 'any'; readonly items: readonly PrerequisiteExpression[] }
  | {
      readonly type: 'upgrade'
      readonly id: string
      readonly minLevel?: number
    }
  | {
      readonly type: 'meta'
      readonly key: PrerequisiteMetaKey
      /** Satisfied once `state.meta[key]` reaches this (a positive integer; seconds for `gameSec`). */
      readonly min: number
    }

export type UpgradePrerequisites = PrerequisiteExpression

/**
 * A game mode id — the file name of its tree in `shared/trees/` (`<mode>.json`).
 * Modes are discovered at runtime, so this is an open string; check untrusted
 * ids with `isAvailableMode`.
 */
export type GameMode = string

/** A 2D position on the upgrade-tree canvas (logical units; render-time scale applies). */
export interface UpgradePosition {
  readonly x: number
  readonly y: number
}

/**
 * The cost of a single currency, with optional per-level scaling. `baseCost` is
 * the level-0 price. When `scaleType`/`scaleFactor` are absent the cost is flat;
 * `linear` grows additively (`baseCost + scaleFactor*level`) and `exponential`
 * compounds (`baseCost * scaleFactor**level`). Shared by upgrades and generators.
 */
export interface CostEntry {
  readonly baseCost: number
  readonly scaleType?: 'linear' | 'exponential'
  readonly scaleFactor?: number
}

/**
 * A declarative, serializable reference to a registered effect: a `type`
 * discriminant plus inline params (validated by the effect's `parse` when
 * applied). See `shared/src/effects` for the registry and implementations.
 */
export interface EffectRef {
  readonly type: string
  readonly [param: string]: unknown
}

/** One way to pay for an upgrade level: a currency→{@link CostEntry} map, all paid. */
export type UpgradeCostOption = Readonly<Record<string, CostEntry>>

/** Static definition of an upgrade (cost, modifiers, prerequisites). */
export interface UpgradeDefinition {
  readonly id: string
  /**
   * The ways to pay for a level, the **cost options**: at least one, each a
   * currency→{@link CostEntry} map (e.g. `[{ r0: { baseCost: 15 } }]`). A buy
   * pays exactly one option in full (`PlayerAction.costOption` names which).
   * Each currency carries its own optional per-level scaling. An empty option is
   * free.
   */
  readonly cost: readonly UpgradeCostOption[]
  /**
   * Maximum number of times this upgrade can be purchased.
   * Use `1` for one-shot, `Infinity` for unlimited, or a finite number for a cap.
   */
  readonly purchaseLimit: number
  /**
   * Which upgrades belong to the same mutually exclusive choice group.
   * Purchasing one choice prevents buying any other upgrade in the same group.
   */
  readonly choiceGroup?: string
  /** Optional human-readable label for the choice group. */
  readonly choiceLabel?: string
  /** Shown on the tree but never purchasable — a feature announced ahead of its release. */
  readonly comingSoon?: boolean
  /** Every player starts the round owning one level of this upgrade. */
  readonly startOwned?: boolean
  /**
   * Which upgrades must be owned before this one is buyable: a recursive
   * `all` / `any` expression over upgrade and meta requirements.
   */
  readonly prerequisites?: UpgradePrerequisites
  /**
   * Hand-placed position on the tree canvas. All upgrades are tree upgrades,
   * so this is the node's canvas anchor.
   */
  readonly position?: UpgradePosition
  /** Id of the category this upgrade sits in (see `ModeDefinition.categories`). */
  readonly category?: string
  /**
   * If set, this upgrade only exists when the active goal's type matches.
   * Used for goal-specific "trophy" upgrades (e.g., buy-upgrade goal's win
   * condition). Untagged upgrades are always available.
   */
  readonly goalType?: Goal['type']
  /**
   * Declarative, state-derived effects emitted when this upgrade is owned.
   * Each ref names a registered effect plus its params (see `shared/src/effects`).
   */
  readonly effects?: readonly EffectRef[]
}

/**
 * Holdings given once: extra resources, generator copies and owned upgrade
 * levels. A perk's `start` is applied by `createInitialState`, on top of the
 * mode's starting state; a milestone's `reward.grant` by `applyMilestoneClaim`.
 * After that they are ordinary holdings.
 */
export interface Grant {
  readonly resources?: Readonly<Record<string, number>>
  readonly generators?: Readonly<Record<string, number>>
  readonly upgrades?: Readonly<Record<string, number>>
}

/**
 * A perk: a bonus a player picks before the round and holds for all of it.
 * `start` is granted once at round start; `effects` are held for the whole
 * round, as if the perk were an upgrade owned at level 1 (only effects allowed
 * on the `'perk'` host). At least one of the two. Display data lives in
 * `PerkFlavor`.
 */
export interface PerkDefinition {
  readonly id: string
  readonly start?: Grant
  readonly effects?: readonly EffectRef[]
}

/**
 * A condition on one player's own state (see `conditions.ts`), judged live as
 * `current >= target` by `conditionProgress`. The one condition model: a
 * milestone asks for one before it can be claimed (`MilestoneCondition`, the
 * kinds that never drop through ordinary spending), and a `conditional` effect
 * switches between its `then` and `otherwise` effects on one (every kind).
 *
 * - `earned`: total of `resource` earned this round (`PlayerState.earned`).
 * - `generators`: copies owned now of `generator`, or of every generator.
 * - `upgrades`: levels owned now of `upgrade`, or of every upgrade.
 * - `clicks`: clicks made this round.
 * - `attacks`: attacks launched this round.
 * - `generatorsBought`: copies of `generator` (or of any) bought this round;
 *   unlike `generators`, selling doesn't undo it.
 * - `upgradesBought`: levels of `upgrade` (or of any) bought this round.
 * - `holding`: `amount` of `resource` held now. Spending drops it, so a
 *   milestone may not ask for it.
 * - `production`: `resource` produced per second now, by the player's own
 *   passive pipeline with every conditional effect left out (so a conditional
 *   can't feed the rate it reads), and without enemy debuffs or pact bonuses.
 *   Not on a milestone: a highlight switch moves it.
 * - `peakCps`: the player's peak clicks per second this round
 *   (`meta.peakCps`, stamped by the server). Never drops. Not on a milestone
 *   for now.
 *
 * `clicks`, `attacks`, `generatorsBought` and `upgradesBought` read
 * `PlayerState.counts` (see `counts.ts`).
 */
export type Condition =
  | { readonly type: 'earned'; readonly resource: string; readonly amount: number }
  | { readonly type: 'generators'; readonly generator?: string; readonly count: number }
  | { readonly type: 'upgrades'; readonly upgrade?: string; readonly count: number }
  | { readonly type: 'clicks'; readonly count: number }
  | { readonly type: 'attacks'; readonly count: number }
  | { readonly type: 'generatorsBought'; readonly generator?: string; readonly count: number }
  | { readonly type: 'upgradesBought'; readonly upgrade?: string; readonly count: number }
  | { readonly type: 'holding'; readonly resource: string; readonly amount: number }
  | { readonly type: 'production'; readonly resource: string; readonly amount: number }
  | { readonly type: 'peakCps'; readonly amount: number }

/** The condition kinds a milestone may ask for: the ones that never drop through spending. */
export type MilestoneConditionType =
  | 'earned'
  | 'generators'
  | 'upgrades'
  | 'clicks'
  | 'attacks'
  | 'generatorsBought'
  | 'upgradesBought'

/**
 * What a milestone asks for, judged on the player's live state when they claim
 * it (see `milestoneProgress`): a {@link Condition} of a kind that only drops
 * when the player chooses to (selling), never through ordinary spending.
 */
export type MilestoneCondition = Extract<Condition, { readonly type: MilestoneConditionType }>

/**
 * What claiming a milestone gives: `effects` held from the claim to the end of
 * the round, and `grant`, holdings given once at the claim. At least one of
 * the two.
 */
export interface MilestoneReward {
  readonly effects: readonly EffectRef[]
  readonly grant?: Grant
}

/**
 * How a milestone is won:
 *
 * - `regular`: every player may claim it once its condition holds.
 * - `race`: only the first player to meet the condition may claim it (both,
 *   on a tie). The server decides who met it first (`PlayerState.races`).
 * - `timed`: the claim must happen before round second `untilSec`.
 */
export type MilestoneType = 'regular' | 'race' | 'timed'

/**
 * A milestone: a reward a player claims by hand once its condition is met.
 * Every player may claim each one once. A claimed milestone's reward effects
 * are held at level 1, like a perk's (only effects allowed on the
 * `'milestone'` host). Display data lives in `MilestoneFlavor`.
 */
export interface MilestoneDefinition {
  readonly id: string
  /** Absent = `regular`. */
  readonly type?: MilestoneType
  /** A `timed` milestone's deadline, in round seconds (`meta.gameSec`). Only on `timed`. */
  readonly untilSec?: number
  readonly condition: MilestoneCondition
  readonly reward: MilestoneReward
}

/**
 * The race milestones the server has settled for a player (see
 * `MilestoneType`): `won` ones they may claim, `lost` ones the opponent met
 * first. Stamped by the server; the client and the simulator only read it.
 */
export interface MilestoneRaces {
  readonly won: readonly string[]
  readonly lost: readonly string[]
}

/** Static definition of a generator building (repeatable, scaling cost). */
export interface GeneratorDefinition {
  readonly id: string
  /**
   * Cost as a currency→{@link CostEntry} map. Generators are single-currency
   * (enforced by `validateModeDefinition`), so this holds exactly one entry.
   */
  readonly cost: Readonly<Record<string, CostEntry>>
  /** What this generator produces. */
  readonly production: {
    readonly resource: string
    readonly rate: number
  }
  /**
   * The most copies a player may hold, before `generatorLimit` raises (see
   * `generatorLimit` in `generators.ts`). A positive integer; absent means
   * unlimited. Buying and the attacker's side of a steal both stop at it.
   */
  readonly limit?: number
}

/** Whether an attack is triggered (`active`) or always-on (`passive`). */
export type AttackKind = 'active' | 'passive'

/**
 * Static definition of an attack: a stable id, its kind, and the offensive
 * effects it carries. Attacks are unlocked via an `unlockAttack` effect and
 * shown in the attack panel. A `passive` attack's effects (e.g.
 * `enemyProductionModifier`) apply continuously to the *opponent's* production
 * while the attack is unlocked — gathered by `collectEnemyDebuffs`. An `active`
 * attack is *activated* by paying its `prepareCost`; after `prepareTimeSec` game
 * seconds it strikes, resolving its effects once against the opponent (e.g.
 * `stealResource`). An active attack may also carry the passive vocabulary
 * (`enemyProductionModifier` / `enemyCostModifier`): those open a *debuff
 * window* of `durationSec` game seconds when the strike lands, tracked on the
 * attacker as `PlayerState.activeDebuffs`. Once the attack *finishes* — its
 * window closes, or the strike lands when it opens none — an optional
 * `cooldownSec` rest starts (`PlayerState.cooldowns`), during which it cannot
 * be activated again. Display data lives in
 * `AttackFlavor`. `kind` groups attacks into separate blocks in the panel.
 */
export interface AttackDefinition {
  readonly id: string
  readonly kind: AttackKind
  /**
   * What activating this attack costs, paid up front at activation. Same shape as
   * upgrade/generator costs, but evaluated at level 0 — attacks have no cost
   * curve, so each activation costs the same and `scaleType`/`scaleFactor` go
   * unused (`scaledCost(entry, 0)` is the evaluation point). Required for an
   * `active` attack that carries effects; forbidden on a `passive` one (which is
   * always-on and never activated).
   */
  readonly prepareCost?: Readonly<Record<string, CostEntry>>
  /**
   * Seconds between activation and the strike landing. Measured in *game* seconds
   * (`meta.gameSec`), so it freezes with the round rather than tracking wall
   * clock. `0` strikes on the next tick. Required alongside `prepareCost` on an
   * active attack with effects; forbidden on a passive one.
   */
  readonly prepareTimeSec?: number
  /**
   * Seconds the strike's debuff effects stay in force, in *game* seconds (so it
   * freezes with the round, like `prepareTimeSec`). Active attacks only, and
   * required when the attack carries a window-consuming effect
   * (`enemyProductionModifier` / `enemyCostModifier`); forbidden on a passive
   * attack, which is always-on by definition, and on an active attack whose
   * effects are all steals (a window with nothing in it). One window per
   * *attack*, not per effect — several debuff effects on one attack share it.
   */
  readonly durationSec?: number
  /**
   * Seconds after this attack *finishes* before it can be activated again, in
   * game seconds (so it freezes with the round). The attack finishes when its
   * debuff window closes, or at the strike when it opens no window. Stamped at
   * the strike, when both ends are known, into `PlayerState.cooldowns`. Active
   * attacks only; optional (none = re-activatable at once). Unlike `durationSec`
   * it needs no particular effect — a rest is meaningful on a steal too.
   */
  readonly cooldownSec?: number
  /**
   * Slots of its kind's budget (`attackSlots`) this takes while held — a strong
   * one can cost several. Positive integer; absent means `1`. Inert when the
   * mode does not cap the kind.
   */
  readonly slotCost?: number
  /**
   * Offensive effects this attack carries. Each ref names a registered effect
   * plus its params. On a *passive* attack an `enemyModifier`-emitting effect
   * applies continuously to the opponent; on an *active* attack a
   * `resourceSteal`-emitting effect resolves once, when the attack strikes, and
   * an `enemyModifier`/`enemyCost`-emitting one applies for `durationSec` from
   * the strike. Optional (an effect-less attack is a placeholder).
   */
  readonly effects?: readonly EffectRef[]
}

/** Whether a pact is actively maintained (`active`) or always-on (`passive`). */
export type PactKind = 'active' | 'passive'

/**
 * Static definition of a pact: a stable id, its kind, and the buffs it carries.
 * Pacts are unlocked via an `unlockPact` effect and shown in the international
 * relationship panel. A `passive` pact's effects apply continuously while it is
 * unlocked — gathered by the collectors in `pacts.ts` — and describe a benefit
 * the owner draws *from the opponent*: a discount on what the enemy already
 * bought (`mirrorCostModifier`), a production bonus scaled by an enemy stat
 * (`mirrorStatModifier`). An `active` pact is *activated* for its
 * `activationCost`: after an optional `prepareTimeSec` its effects are in
 * force for `durationSec` game seconds (`PlayerState.activePacts`), then it
 * rests for `cooldownSec`.
 * Display data lives in `PactFlavor`. `kind` groups pacts into separate blocks
 * in the panel.
 */
export interface PactDefinition {
  readonly id: string
  readonly kind: PactKind
  /**
   * Whether the pact's effects also resolve for the partner, reading the owner
   * as *their* enemy — a treaty both sides benefit from. A one-sided pact
   * benefits its owner only. Default false.
   */
  readonly mutual?: boolean
  /**
   * The buffs this pact carries. On a passive pact each `mirrorCost`-emitting
   * effect applies to the owner's prices and each `mirrorModifier`-emitting one
   * to the owner's production, continuously while unlocked (and, if `mutual`,
   * to the partner's too). Optional — an effect-less pact is a placeholder.
   */
  readonly effects?: readonly EffectRef[]
  /**
   * What activating this pact costs, paid up front — the pact twin of an
   * attack's `prepareCost`, evaluated at level 0 (no cost curve). Required on
   * an active pact that carries effects; forbidden on a passive one.
   */
  readonly activationCost?: Readonly<Record<string, CostEntry>>
  /**
   * Game seconds between activation and the window opening — the pact twin of
   * an attack's `prepareTimeSec`, frozen with the round like every timing.
   * Absent or `0` opens the window on the activating tick. Active pacts only;
   * forbidden on a passive one.
   */
  readonly prepareTimeSec?: number
  /**
   * Game seconds the pact stays in force once its window opens (after
   * `prepareTimeSec`). Required on an active pact that carries effects;
   * forbidden on a passive one.
   */
  readonly durationSec?: number
  /**
   * Game seconds the pact rests after its window closes before it can be
   * activated again (`PlayerState.cooldowns`, `kind: 'pact'`). Active pacts
   * only; optional.
   */
  readonly cooldownSec?: number
  /**
   * Slots of its kind's budget (`pactSlots`) this takes while held — a strong
   * one can cost several. Positive integer; absent means `1`. Inert when the
   * mode does not cap the kind.
   */
  readonly slotCost?: number
}

/** One generator's sells this round (`PlayerState.generatorSales`). */
export interface GeneratorSales {
  /** Copies sold. */
  readonly sold: number
  /** Total refunded for them, in the generator's cost currency. */
  readonly refunded: number
}

/** Full state of a single player within a match. */
export interface PlayerState {
  /** Total score. */
  score: number
  /** Spendable resources, keyed by resource name. */
  resources: Record<string, number>
  /** Owned upgrades. 0 = not owned, 1 = one-shot owned, n = purchase count. */
  upgrades: Record<string, number>
  /** Owned generators, keyed by generator ID. */
  generators: Record<string, number>
  /**
   * Per-generator base cost replacing the authored one, keyed by generator ID.
   * Written by `anchorGeneratorCurves` when an upgrade changes a generator's own
   * cost scaling, so the new growth applies from the current copy on instead of
   * repricing copies already bought. Absent (the default) = the authored base.
   */
  generatorCostBases?: Record<string, number>
  /** This round's sells by generator ID, written by `applyGeneratorSell`. Absent until the first sell. */
  generatorSales?: Record<string, GeneratorSales>
  /** Active attacks that have been paid for and are waiting out their preparation. */
  pendingAttacks: PendingAttack[]
  /**
   * The perks this player picked before the round (see `PerkDefinition`),
   * fixed for the whole round. Absent = none.
   */
  perks?: readonly string[]
  /**
   * The milestones this player has claimed, in claim order (see
   * `MilestoneDefinition`). Absent = none.
   */
  milestones?: readonly string[]
  /**
   * Total of each resource earned this round, kept by `creditResource`: every
   * credit counts (clicks, production, steals), while starting resources, perk
   * grants and refunds don't. Never drops. Absent until the first credit.
   */
  earned?: Record<string, number>
  /**
   * Things done this round, which never drop: clicks, attacks launched,
   * generator copies and upgrade levels bought, one key each (see `counts.ts`).
   * Kept by the shared functions that apply each action. Absent until the first.
   */
  counts?: Record<string, number>
  /** The race milestones settled for this player, stamped by the server. Absent = none yet. */
  races?: MilestoneRaces
  /**
   * Cost inflation the opponent's unlocked passive attacks currently inflict on
   * this player, stamped by the server (see `collectEnemyCostFactors`). Absent
   * when none is active, which is the default.
   *
   * Every price the player is quoted or charged reads this — via
   * `incomingCostFactors` — so the client's optimistic purchase and the server's
   * validation are computed from the same numbers. Like `pendingAttacks` (and
   * unlike `meta`) it is an engine-level, wire-stable field reasoned about during
   * reconciliation, which is why it lives here rather than in mode metadata.
   *
   * Affects only *future* purchases: already-owned levels and copies are
   * untouched, and a refund is deliberately priced without it (see
   * `getGeneratorSellRefund`).
   */
  incomingCostFactors?: EnemyCostFactor[]
  /**
   * Purchase scopes the opponent's open attack windows currently bar this
   * player from buying (see `collectEnemyPurchaseLocks`), stamped by the server
   * beside `incomingCostFactors` and absent when none, which is the default.
   *
   * Read by every purchase path — server validation, the client's optimistic
   * buy and its reconcile replay, the card — so both sides refuse the same
   * buys (`purchaseBlockReason` / `generatorBlockReason` → `'locked-by-attack'`).
   * Presence is what blocks; `untilSec` is for the victim's countdown only, so
   * a client whose clock has drifted still agrees with the server on *whether*
   * a buy goes through. Selling and attack activation never consult it.
   */
  incomingPurchaseLocks?: PurchaseLock[]
  /**
   * What the opponent's passive attacks currently multiply this player's
   * generator sell refund by (see `collectEnemyRefundFactor`), in `(0, 1)`,
   * stamped by the server beside `incomingCostFactors` and absent when no cut
   * is in force, which is the default (read as `1`).
   *
   * Read by every refund path — `applyGeneratorSell` on the server and in the
   * client's optimistic sell and reconcile replay, and the card's Sell label —
   * so both sides credit the same integer.
   */
  incomingRefundFactor?: number
  /**
   * Discounts the pacts in force grant on this player's prices (see
   * `collectPactCostFactors`), stamped by the server on the same cadence as
   * `incomingCostFactors` and read by every price path through
   * `pactCostFactors`. Absent when nothing is in force, which is the default.
   *
   * The friendly twin of `incomingCostFactors`: same wire-stable, reconciled
   * treatment (a replayed optimistic buy is priced as the server priced it),
   * and the two commute on the same item since both are multiplicative. Always
   * concrete `{ scope, id }` entries — a whole-scope pact target is expanded at
   * stamp time to the entities the partner is ahead on — and tagged with the
   * granting pact so the relations panel can say which treaty is paying.
   */
  pactCostFactors?: PactCostFactor[]
  /**
   * Debuff windows this player's *landed* active attacks are currently
   * inflicting on the opponent (see `resolveAttackStrike`). Absent when none is
   * open, which is the default — the same convention as `incomingCostFactors`.
   *
   * Stored on the **attacker**, not the victim: `collectEnemyDebuffs` and
   * `collectEnemyCostFactors` are attacker-keyed and already gather from attack
   * definitions, so a window makes them one filter longer, and the attacker's
   * own client can show "active for N s". Correctness comes from the read-time
   * expiry filter in those collectors; the server's tick sweep only bounds the
   * array. Never predicted client-side — the strike lands server-side and the
   * field arrives like any other reconciled `PlayerState` field.
   */
  activeDebuffs?: ActiveDebuff[]
  /**
   * Activations resting after their effect ended (see `cooldowns.ts`). Stamped
   * server-side when the end time is known — for an attack, at the strike — and
   * judged at read time by `cooldownUntilSec`, so the server's tick sweep is
   * hygiene. Absent when empty. Never predicted for attacks, only carried, like
   * `activeDebuffs`.
   */
  cooldowns?: Cooldown[]
  /**
   * Windows of this player's *activated* active pacts that have not closed yet
   * — still preparing, or open (see `applyPactActivation`). Absent when none.
   * Unlike `activeDebuffs` this **is predicted** client-side: the activation
   * stamps both ends of the window on the spot, with no strike in between, so
   * the client can push it exactly as the server will. Judged at read time;
   * the server's sweep is hygiene.
   */
  activePacts?: ActivePact[]
  /** Mode-specific metadata (e.g., idler highlight). */
  meta: Record<string, unknown>
}

/**
 * An offensive debuff window opened by a landed active attack — the timed twin
 * of {@link PendingAttack}, one step later in the attack's life. Created by
 * `resolveAttackStrike`, read by the enemy-debuff collectors while
 * `meta.gameSec < expiresAtSec`, and swept by the server once expired.
 */
export interface ActiveDebuff {
  /** Attack id (matches {@link AttackDefinition.id}). */
  readonly attack: string
  /** `meta.gameSec` value at which the window closes. */
  readonly expiresAtSec: number
}

/**
 * The window of an activated active pact, on the signer's state: preparing
 * while `meta.gameSec < opensAtSec`, in force from `opensAtSec` until
 * `expiresAtSec`.
 */
export interface ActivePact {
  /** Pact id (matches {@link PactDefinition.id}). */
  readonly pact: string
  /** The signer's `meta.gameSec` value at which the window opens (the end of preparation). */
  readonly opensAtSec: number
  /** The signer's `meta.gameSec` value at which the window closes. */
  readonly expiresAtSec: number
}

/**
 * A rest after an activation's effect ended: until `meta.gameSec` reaches
 * `untilSec` the activation is refused. `kind` keeps attack and pact ids in
 * separate namespaces, so one list serves both.
 */
export interface Cooldown {
  readonly kind: 'attack' | 'pact'
  /** Attack or pact id, per `kind`. */
  readonly id: string
  /** `meta.gameSec` value at which the cooldown lifts. */
  readonly untilSec: number
}

/** Which kind of priced entity a cost factor applies to. */
export type CostScope = 'upgrade' | 'generator'

/**
 * What a purchase target names (see `parsePurchaseTarget`): a whole scope, or
 * (with `id`) a single entity of it.
 */
export interface PurchaseTarget {
  readonly scope: CostScope
  /** The one upgrade / generator named; absent for the whole scope. */
  readonly id?: string
}

/**
 * One purchase embargo an opponent's open attack window inflicts, as stamped on
 * the victim (see {@link PlayerState.incomingPurchaseLocks}). One entry per
 * target — two windows locking the same target collapse into the one that
 * closes last.
 */
export interface PurchaseLock extends PurchaseTarget {
  /**
   * The victim's `meta.gameSec` at which the lock lifts — the latest
   * `expiresAtSec` among the windows locking this target. Both players' game
   * clocks advance together, so the attacker's window expiry reads directly as
   * the victim's countdown. Display only; presence is what blocks.
   */
  readonly untilSec: number
}

/**
 * One cost inflation inflicted by an opponent's passive attack, resolved from an
 * `enemyCostModifier` effect's authored target into the structural form the
 * price paths consume.
 *
 * `id` absent means every entity of that `scope` — "all upgrades cost 25% more";
 * present names a single upgrade or generator. At least one of the two factors
 * is set (the effect schema enforces it); an omitted one is neutral.
 */
export interface EnemyCostFactor {
  readonly scope: CostScope
  /** A specific upgrade/generator id, or absent for every entity of the scope. */
  readonly id?: string
  /** Multiplies the base cost (e.g. `1.25` = 25% dearer). */
  readonly costFactor?: number
  /** Multiplies the growth portion of the cost curve. */
  readonly scalingFactor?: number
}

/**
 * One discount a pact in force grants on the beneficiary's prices, as stamped on
 * them (see {@link PlayerState.pactCostFactors}). The same structural form as an
 * {@link EnemyCostFactor} — the price paths fold both the same way — with the
 * entity always named (a scope-wide pact target is expanded at stamp time) and
 * the granting pact recorded for display.
 */
export interface PactCostFactor extends EnemyCostFactor {
  /** The upgrade/generator this discount is in force on. */
  readonly id: string
  /** Pact id (matches {@link PactDefinition.id}) this discount comes from. */
  readonly pact: string
}

/**
 * An activated attack waiting out its preparation time before it strikes.
 * Created by `applyAttackActivation` and drained by the server's strike
 * resolution once `meta.gameSec` reaches `readyAtSec`. Unlike `meta`, this is an
 * engine-level, wire-stable field reasoned about during reconciliation.
 */
export interface PendingAttack {
  /** Attack id (matches {@link AttackDefinition.id}). */
  readonly attack: string
  /** `meta.gameSec` value at which it strikes. */
  readonly readyAtSec: number
}

/** Possible action types a client can send. */
export type ActionType =
  | 'click'
  | 'buy'
  | 'buy_generator'
  | 'sell_generator'
  | 'set_highlight'
  | 'activate_attack'
  | 'activate_pact'
  | 'claim_milestone'

/** A single player action with a timestamp. */
export interface PlayerAction {
  type: ActionType
  /** Unix timestamp (ms) when the action occurred on the client. */
  timestamp: number
  /** For 'buy' actions: the upgrade to purchase. */
  upgradeId?: string
  /**
   * For 'buy' actions: which of the upgrade's cost options to pay, an index
   * into `UpgradeDefinition.cost`. Absent pays the first.
   */
  costOption?: number
  /** For 'buy_generator' / 'sell_generator' actions: the generator to buy or sell. */
  generatorId?: string
  /**
   * For 'set_highlight' actions: which resource to highlight, or `null` to
   * release the highlight (see `readHighlight`). `undefined` means the action
   * carries no selection at all and is dropped.
   */
  highlight?: string | null
  /** For 'click' actions: which resource the click credits (defaults to the score resource). */
  resource?: string
  /** For 'activate_attack' actions: which attack to activate. */
  attackId?: string
  /** For 'activate_pact' actions: which pact to activate. */
  pactId?: string
  /** For 'claim_milestone' actions: which milestone to claim. */
  milestoneId?: string
}

// ─── Goal / Win Condition ────────────────────────────────────────────

/** Timed goal — highest score when the clock runs out wins. */
export interface TimedGoal {
  readonly type: 'timed'
  readonly label: string
  readonly durationSec: number
}

/** Target-score goal — first player to reach the target wins. */
export interface TargetScoreGoal {
  readonly type: 'target-score'
  readonly label: string
  readonly target: number
  /** Maximum match length to prevent infinite games (seconds). */
  readonly safetyCapSec: number
}

/** Buy-upgrade goal — first player to buy a goal-tagged "trophy" upgrade wins. */
export interface BuyUpgradeGoal {
  readonly type: 'buy-upgrade'
  readonly label: string
  /** Maximum match length; on expiry, winner is derived from score. */
  readonly safetyCapSec: number
}

/** A win condition for a round. */
export type Goal = TimedGoal | TargetScoreGoal | BuyUpgradeGoal

/**
 * Room-only "surprise me" pick: the server rolls one of the mode's goals when
 * the match starts. A room rematch keeps the pick, so it rolls again; a quick
 * rematch replays the goal that was rolled. The server resolves it before
 * building a `Match`, which always plays a concrete `Goal`.
 */
export interface RandomGoalChoice {
  readonly type: 'random'
  readonly label: string
}

/** What a room creator can select: a concrete goal, or a roll at match start. */
export type GoalChoice = Goal | RandomGoalChoice

/**
 * What a quick-match player asks for: one goal type, played at its default
 * tuning, or `random` — any goal, so they pair with whoever waits longest.
 */
export type QuickGoal = Goal['type'] | 'random'

/** Match outcome. */
export type MatchWinner = 'player' | 'opponent' | 'draw'
