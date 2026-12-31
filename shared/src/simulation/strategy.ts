// @game/shared — timeline-free strategy model for the headless simulator.
//
// A strategy is an *ordered queue* of actions with NO timestamps: the author
// controls order, the engine (see `simulate.ts`) derives timing by advancing
// simulated time until each action can fire, then moving to the next.
//
// The zod schema is the trust boundary for save/load. It validates the shape
// (kinds, positive counts, cps within [0, MAX_CPS]); validating that referenced
// upgrade/generator/resource IDs exist for a given mode is a separate,
// mode-aware step (`validateStrategyForMode` below).

import { z } from 'zod'

import { MAX_CPS } from '../game-config.js'
import { ClickBucketSchema, InboundChangeSchema, LoggedStrikeSchema } from '../match-log.js'
import { isAvailableMode } from '../modes/index.js'
import type { ModeDefinition } from '../modes/types.js'

// ─── Wait conditions ─────────────────────────────────────────────────
//
// v1 ships only the two zero-cost predicates. `clicks` and `resource_gained`
// are deferred (they need new engine state) — see the plan's "Deferred to future
// work" section.

const WaitConditionSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('seconds'), seconds: z.number().positive() }),
  z.strictObject({
    kind: z.literal('resource_at_least'),
    resource: z.string(),
    amount: z.number().positive(),
  }),
])

// ─── Actions ─────────────────────────────────────────────────────────

/**
 * The earliest round time (seconds) an action may fire. Only the `timestamps`
 * timing honors it (see `SimulateOptions.timing`); a replayed match sets it on
 * every action, a hand-written strategy usually leaves it out.
 */
const at = { at: z.number().min(0).optional() }

const SimActionSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('buy'),
    upgradeId: z.string(),
    /** How many levels to buy back-to-back; each blocks until affordable. Default 1. */
    count: z.number().int().positive().optional(),
    /**
     * The cost option to pay (an index into the upgrade's `cost`), as a replayed
     * match records it. Absent pays the first affordable option, as the bot does.
     */
    costOption: z.number().int().min(0).optional(),
    ...at,
  }),
  z.strictObject({
    kind: z.literal('buy_generator'),
    generatorId: z.string(),
    /** How many units to buy back-to-back; each blocks until affordable. Default 1. */
    count: z.number().int().positive().optional(),
    ...at,
  }),
  z.strictObject({ kind: z.literal('sell_generator'), generatorId: z.string(), ...at }),
  // `null` releases the highlight — a real selection, not an omission, so it
  // round-trips through save files rather than being dropped as falsy.
  z.strictObject({ kind: z.literal('set_highlight'), highlight: z.string().nullable(), ...at }),
  z.strictObject({
    kind: z.literal('set_click_rate'),
    resource: z.string().optional(),
    cps: z.number().min(0).max(MAX_CPS),
    ...at,
  }),
  z.strictObject({ kind: z.literal('wait'), until: WaitConditionSchema, ...at }),
  // Blocks like a buy until the attack (pact) can be activated, then pays for it.
  z.strictObject({ kind: z.literal('activate_attack'), attackId: z.string(), ...at }),
  z.strictObject({ kind: z.literal('activate_pact'), pactId: z.string(), ...at }),
  // Blocks until the milestone's condition is met, then claims it.
  z.strictObject({ kind: z.literal('claim_milestone'), milestoneId: z.string(), ...at }),
])

/**
 * What the opponent did to this player, replayed at its recorded times: the
 * strikes that landed on them, and the changes in what reached them from
 * outside (debuffs, cost inflation, purchase locks, pact bonuses, gifted
 * clicks). The opponent isn't simulated, so this stays on the recorded clock in
 * both timings.
 */
const IncomingSchema = z.strictObject({
  strikes: z.array(LoggedStrikeSchema),
  inbound: z.array(InboundChangeSchema),
})

export const QueueStrategySchema = z.strictObject({
  /** Schema version for forward-compatible save files. */
  version: z.literal(1),
  name: z.string(),
  /** A loaded mode's id — modes are discovered at runtime, so load trees first. */
  mode: z.string().refine(isAvailableMode, { error: 'unknown or unloaded mode' }),
  /** The perks the run starts with, as picked before a round (none when absent). */
  perks: z.array(z.string()).optional(),
  /**
   * Claim every milestone the moment its condition is met, outside the action
   * queue, so a balance run needn't list each claim. Absent = only the queued
   * `claim_milestone` actions claim.
   */
  autoClaimMilestones: z.boolean().optional(),
  /** Processed strictly in order; timed only by their optional `at`. */
  actions: z.array(SimActionSchema),
  /**
   * Recorded clicks, in round-time order. Effort, not decisions, so they run on
   * the clock in both timings rather than in the action queue.
   */
  clicks: z.array(ClickBucketSchema).optional(),
  /**
   * What this player's own strikes found, in landing order: the nth activation
   * of an attack lands the nth outcome of that attack, sized by the replay's
   * own power against the logged holdings.
   */
  outcomes: z.array(LoggedStrikeSchema).optional(),
  incoming: IncomingSchema.optional(),
})

export type WaitCondition = z.infer<typeof WaitConditionSchema>
export type SimAction = z.infer<typeof SimActionSchema>
export type QueueStrategy = z.infer<typeof QueueStrategySchema>

/** Narrowed per-kind action types, for consumers that handle one kind at a time. */
export type BuyAction = Extract<SimAction, { kind: 'buy' }>
export type BuyGeneratorAction = Extract<SimAction, { kind: 'buy_generator' }>
export type SellGeneratorAction = Extract<SimAction, { kind: 'sell_generator' }>
export type SetHighlightAction = Extract<SimAction, { kind: 'set_highlight' }>
export type SetClickRateAction = Extract<SimAction, { kind: 'set_click_rate' }>
export type WaitAction = Extract<SimAction, { kind: 'wait' }>
export type ActivateAttackAction = Extract<SimAction, { kind: 'activate_attack' }>
export type ActivatePactAction = Extract<SimAction, { kind: 'activate_pact' }>
export type ClaimMilestoneAction = Extract<SimAction, { kind: 'claim_milestone' }>

/**
 * Parse and structurally validate raw strategy data (the save/load trust
 * boundary). Throws a `ZodError` on malformed input. Does NOT check that
 * referenced IDs exist for the mode — call `validateStrategyForMode` for that.
 */
export function parseStrategy(raw: unknown): QueueStrategy {
  return QueueStrategySchema.parse(raw)
}

// ─── Canonical serialization (save/load round-trip stability) ─────────
//
// Emit JSON with a fixed key order and pretty-printing so that load → edit →
// save produces clean git diffs. Order is authoritative and preserved verbatim
// (no re-sort of actions); only the *key* order within each object is fixed.

function canonicalWait(until: WaitCondition): Record<string, unknown> {
  return until.kind === 'seconds'
    ? { kind: 'seconds', seconds: until.seconds }
    : { kind: 'resource_at_least', resource: until.resource, amount: until.amount }
}

function canonicalAction(action: SimAction): Record<string, unknown> {
  const body = canonicalActionBody(action)
  return action.at === undefined ? body : { ...body, at: action.at }
}

function canonicalActionBody(action: SimAction): Record<string, unknown> {
  switch (action.kind) {
    case 'buy':
      return {
        kind: 'buy',
        upgradeId: action.upgradeId,
        ...(action.count !== undefined && { count: action.count }),
        ...(action.costOption !== undefined && { costOption: action.costOption }),
      }
    case 'buy_generator':
      return {
        kind: 'buy_generator',
        generatorId: action.generatorId,
        ...(action.count !== undefined && { count: action.count }),
      }
    case 'sell_generator':
      return { kind: 'sell_generator', generatorId: action.generatorId }
    case 'set_highlight':
      return { kind: 'set_highlight', highlight: action.highlight }
    case 'set_click_rate':
      return {
        kind: 'set_click_rate',
        ...(action.resource !== undefined && { resource: action.resource }),
        cps: action.cps,
      }
    case 'wait':
      return { kind: 'wait', until: canonicalWait(action.until) }
    case 'activate_attack':
      return { kind: 'activate_attack', attackId: action.attackId }
    case 'activate_pact':
      return { kind: 'activate_pact', pactId: action.pactId }
    case 'claim_milestone':
      return { kind: 'claim_milestone', milestoneId: action.milestoneId }
  }
}

/**
 * Serialize a strategy to canonical, pretty-printed JSON (trailing newline).
 * Key order is fixed (`version, name, mode`, the optional `perks` and
 * `autoClaimMilestones`, `actions`,
 * then the optional recorded sections; `kind` first and `at` last per action)
 * so repeated save round-trips are byte-stable and git diffs stay minimal.
 */
export function serializeStrategy(strategy: QueueStrategy): string {
  const canonical = {
    version: strategy.version,
    name: strategy.name,
    mode: strategy.mode,
    ...(strategy.perks && { perks: strategy.perks }),
    ...(strategy.autoClaimMilestones !== undefined && {
      autoClaimMilestones: strategy.autoClaimMilestones,
    }),
    actions: strategy.actions.map(canonicalAction),
    ...(strategy.clicks && { clicks: strategy.clicks }),
    ...(strategy.outcomes && { outcomes: strategy.outcomes }),
    ...(strategy.incoming && { incoming: strategy.incoming }),
  }
  return `${JSON.stringify(canonical, null, 2)}\n`
}

/**
 * Verify that every upgrade / generator / resource referenced by the strategy
 * exists in the given mode. Returns a list of human-readable problems (empty =
 * valid). Kept separate from the zod schema because it needs the mode.
 */
export function validateStrategyForMode(strategy: QueueStrategy, mode: ModeDefinition): string[] {
  const problems: string[] = []
  const upgradeIds = new Set(mode.upgrades.map((u) => u.id))
  const generatorIds = new Set(mode.generators.map((g) => g.id))
  const resources = new Set(mode.resources)
  const attackIds = new Set(mode.attacks.map((a) => a.id))
  const pactIds = new Set(mode.pacts.map((p) => p.id))
  const perkIds = new Set(mode.perks?.map((p) => p.id))
  const milestoneIds = new Set(mode.milestones?.map((m) => m.id))

  const seenPerks = new Set<string>()
  for (const perk of strategy.perks ?? []) {
    if (!perkIds.has(perk)) problems.push(`perks: unknown perk "${perk}"`)
    else if (seenPerks.has(perk)) problems.push(`perks: "${perk}" listed twice`)
    seenPerks.add(perk)
  }

  strategy.actions.forEach((action, i) => {
    const at = `action ${i} (${action.kind})`
    switch (action.kind) {
      case 'buy':
        if (!upgradeIds.has(action.upgradeId))
          problems.push(`${at}: unknown upgrade "${action.upgradeId}"`)
        break
      case 'buy_generator':
        if (!generatorIds.has(action.generatorId))
          problems.push(`${at}: unknown generator "${action.generatorId}"`)
        break
      case 'sell_generator':
        if (!generatorIds.has(action.generatorId))
          problems.push(`${at}: unknown generator "${action.generatorId}"`)
        break
      case 'set_highlight':
        // `null` is the release, so there's no resource to check.
        if (action.highlight !== null && !resources.has(action.highlight))
          problems.push(`${at}: unknown resource "${action.highlight}"`)
        break
      case 'set_click_rate':
        if (action.resource !== undefined && !resources.has(action.resource))
          problems.push(`${at}: unknown resource "${action.resource}"`)
        break
      case 'wait':
        if (action.until.kind === 'resource_at_least' && !resources.has(action.until.resource))
          problems.push(`${at}: unknown resource "${action.until.resource}"`)
        break
      case 'activate_attack':
        if (!attackIds.has(action.attackId))
          problems.push(`${at}: unknown attack "${action.attackId}"`)
        break
      case 'activate_pact':
        if (!pactIds.has(action.pactId)) problems.push(`${at}: unknown pact "${action.pactId}"`)
        break
      case 'claim_milestone':
        if (!milestoneIds.has(action.milestoneId))
          problems.push(`${at}: unknown milestone "${action.milestoneId}"`)
        break
    }
  })
  for (const resource of new Set(strategy.clicks?.map((c) => c.resource)))
    if (!resources.has(resource)) problems.push(`clicks: unknown resource "${resource}"`)
  const strikes = [...(strategy.outcomes ?? []), ...(strategy.incoming?.strikes ?? [])]
  for (const attack of new Set(strikes.map((s) => s.attack)))
    if (!attackIds.has(attack)) problems.push(`strikes: unknown attack "${attack}"`)

  return problems
}
