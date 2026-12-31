// @game/shared — the match log: a server-side record of one round, both
// players, for replay in the strategy simulator and for balance analysis.
//
// The server records it (`MatchRecorder`) and ships it in `ROUND_END.log`.
// Every time is the round clock (`meta.gameSec`), never wall-clock, so the
// countdown, pauses and action batching don't distort it. The zod schema is the
// trust boundary for a log loaded from a file; the server builds the type
// directly.

import { z } from 'zod'

import { MODIFIER_STAGES } from './modifiers/types.js'
import type { Goal } from './types.js'

// ─── Pieces shared with the strategy format ──────────────────────────

/** Accepted clicks on `resource` applied at round time `t` (one tick's worth). */
export const ClickBucketSchema = z.strictObject({
  t: z.number().min(0),
  resource: z.string(),
  count: z.number().int().positive(),
})

/**
 * One strike as the server resolved it. `power` and `held` are what a replay
 * needs to re-size the steals under a different balance (see
 * `resourceStealAmount`): `power` is the attacker's, `held` is what the victim
 * held of each steal target just before the strike. `room` is how many more
 * copies of each *limited* generator target the attacker could hold (see
 * `generatorRoom`), since that also caps a generator steal; a generator it
 * doesn't list was unlimited.
 */
export const LoggedStrikeSchema = z.strictObject({
  t: z.number().min(0),
  attack: z.string(),
  power: z.number(),
  held: z.strictObject({
    resources: z.record(z.string(), z.number()),
    generators: z.record(z.string(), z.number()),
  }),
  room: z.record(z.string(), z.number().int().min(0)).optional(),
})

const ModifierSchema = z.strictObject({
  stage: z.enum(MODIFIER_STAGES),
  field: z.string(),
  value: z.number(),
})

const CostScopeSchema = z.enum(['upgrade', 'generator'])

const EnemyCostFactorSchema = z.strictObject({
  scope: CostScopeSchema,
  id: z.string().optional(),
  costFactor: z.number().optional(),
  scalingFactor: z.number().optional(),
})

/**
 * A change in what reaches a player from outside — the opponent's attacks and
 * the pacts in force — from round time `t` on. Each present field is its full
 * new value; an absent field is unchanged. Debuffs and pact bonuses are kept
 * **unresolved** (as `STATE_UPDATE` carries them), so a replay resolves them
 * against its own state: a highlight debuff lands on whatever the replayed
 * player highlights.
 */
export const InboundChangeSchema = z.strictObject({
  t: z.number().min(0),
  debuffs: z.array(ModifierSchema).optional(),
  pactBonuses: z
    .array(z.strictObject({ pact: z.string(), modifiers: z.array(ModifierSchema) }))
    .optional(),
  incomingCostFactors: z.array(EnemyCostFactorSchema).optional(),
  incomingPurchaseLocks: z
    .array(
      z.strictObject({ scope: CostScopeSchema, id: z.string().optional(), untilSec: z.number() }),
    )
    .optional(),
  incomingRefundFactor: z.number().gt(0).max(1).optional(),
  pactCostFactors: z
    .array(EnemyCostFactorSchema.extend({ id: z.string(), pact: z.string() }))
    .optional(),
  autoClicksPerSec: z.number().min(0).optional(),
})

/** A conditional pact of the player's whose condition the enemy met at round time `t`. */
export const PactMetSchema = z.strictObject({ t: z.number().min(0), pact: z.string() })

export type PactMet = z.infer<typeof PactMetSchema>
export type ClickBucket = z.infer<typeof ClickBucketSchema>
export type LoggedStrike = z.infer<typeof LoggedStrikeSchema>
export type InboundChange = z.infer<typeof InboundChangeSchema>

// ─── The log ─────────────────────────────────────────────────────────

/** An accepted action, stamped with the round time the server applied it. */
const LoggedActionSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    t: z.number().min(0),
    kind: z.literal('buy'),
    upgradeId: z.string(),
    /** The cost option paid (an index into the upgrade's `cost`); absent = the first. */
    costOption: z.number().int().min(0).optional(),
  }),
  z.strictObject({
    t: z.number().min(0),
    kind: z.literal('buy_generator'),
    generatorId: z.string(),
  }),
  z.strictObject({
    t: z.number().min(0),
    kind: z.literal('sell_generator'),
    generatorId: z.string(),
  }),
  z.strictObject({
    t: z.number().min(0),
    kind: z.literal('set_highlight'),
    highlight: z.string().nullable(),
  }),
  z.strictObject({
    t: z.number().min(0),
    kind: z.literal('activate_attack'),
    attackId: z.string(),
  }),
  z.strictObject({ t: z.number().min(0), kind: z.literal('activate_pact'), pactId: z.string() }),
])

/** Score at a whole round second, rounded to 6 significant digits (the round's last sample is exact). */
const SampleSchema = z.strictObject({
  t: z.number().min(0),
  score: z.number(),
})

const PlayerLogSchema = z.strictObject({
  bot: z.boolean(),
  actions: z.array(LoggedActionSchema),
  clicks: z.array(ClickBucketSchema),
  /** Strikes this player launched. Their victim's incoming strikes are this list. */
  strikes: z.array(LoggedStrikeSchema),
  inbound: z.array(InboundChangeSchema),
  samples: z.array(SampleSchema),
  /** The perks this player picked before the round. Absent = none. */
  perks: z.array(z.string()).optional(),
  /** When the enemy met this player's conditional pacts. Absent = never. */
  pactsMet: z.array(PactMetSchema).optional(),
})

/**
 * The goal the round was played under. Validated loosely (it's only shown and
 * used for the replay's length); the server writes the real `Goal`.
 */
const GoalSchema = z.custom<Goal>(
  (v) => typeof v === 'object' && v !== null && typeof (v as { type?: unknown }).type === 'string',
)

export const MatchLogSchema = z.strictObject({
  version: z.literal(1),
  mode: z.string(),
  matchId: z.string(),
  goal: GoalSchema,
  /**
   * How long the round ran on the round clock (`meta.gameSec` at the end) —
   * the length a replay runs. Can be a tick short of the wall-clock duration
   * the end screen shows: the tick that ends the round pays no income.
   */
  durationSec: z.number().min(0),
  result: z.strictObject({
    /** Seat index of the winner, or `draw`. */
    winner: z.union([z.literal(0), z.literal(1), z.literal('draw')]),
    reason: z.enum(['complete', 'safety-cap', 'quit', 'forfeit']),
    scores: z.tuple([z.number(), z.number()]),
  }),
  players: z.tuple([PlayerLogSchema, PlayerLogSchema]),
})

export type LoggedAction = z.infer<typeof LoggedActionSchema>
export type PlayerLog = z.infer<typeof PlayerLogSchema>
export type MatchLog = z.infer<typeof MatchLogSchema>

/** Parse and validate a match log loaded from a file. Throws a `ZodError` on bad input. */
export function parseMatchLog(raw: unknown): MatchLog {
  return MatchLogSchema.parse(raw)
}
