// @game/shared — headless queue-strategy simulation engine.
//
// Drives a QueueStrategy through a headless game loop. The engine walks the
// action list with a single cursor, embodying one primitive: "advance simulated
// time until the current action's condition holds, then apply it and move on."
//   - instant actions (set_highlight, set_click_rate) apply with no time passing
//   - buy / buy_generator / activate_* block until they can fire (count = N
//     back-to-back units)
//   - wait blocks on an explicit predicate
//   - under the `timestamps` timing, an action with an `at` also blocks until
//     the round clock reaches it
// A replayed match adds what isn't a decision: recorded clicks (on the clock
// in both timings), the outcomes of the player's own strikes, and the
// opponent's strikes and effects (see `QueueStrategy.incoming`).
// The round timer is the hard stop; whatever's left in the queue is reported as
// not-reached.

import { MAX_CPS, TICK_INTERVAL_MS, MAX_RESOURCE } from '../game-config.js'
import {
  applyResourceRevert,
  attackReverts,
  attackShiftsHighlight,
  attackSteals,
  dueAttacks,
  generatorStealCount,
  resolveAttackStrike,
  resourceRevertChanges,
  resourceStealAmount,
  revertLookbackSec,
  shiftHighlight,
  sweepDebuffWindows,
} from '../attacks.js'
import { sweepCooldowns } from '../cooldowns.js'
import { readGameSec } from '../game-clock.js'
import { recordResourceSample } from '../resource-history.js'
import type { ResourceSample } from '../resource-history.js'
import type { LoggedStrike } from '../match-log.js'
import {
  collectModifiers,
  createInitialState,
  getModeDefinition,
  resolveEnemyDebuffs,
} from '../modes/index.js'
import { pactModifiers, sweepPactWindows } from '../pacts.js'
import { applyMilestoneClaim, claimableMilestones, settleRaces } from '../milestones.js'
import { countClicks } from '../counts.js'
import type { PactBonus } from '../pacts.js'
import { ATTACKS_SUFFERED_META_KEY } from '../prerequisites.js'
import { isClickUnlocked } from '../unlock-gates.js'
import type { ModeDefinition } from '../modes/types.js'
import type { Modifier } from '../modifiers/types.js'
import {
  applyPassiveTick,
  computeClickIncome,
  computePassiveRates,
  creditResource,
} from '../modifiers/pipeline.js'
import { advanceHighlightBattery } from '../highlight-battery.js'
import type { GameMode, UpgradeDefinition } from '../types.js'
import { applySimAction } from './apply.js'
import type { QueueStrategy, SimAction, WaitCondition } from './strategy.js'

// ─── Result types ────────────────────────────────────────────────────

export interface TickSnapshot {
  tick: number
  timeSec: number
  score: number
  resources: Record<string, number>
  incomePerSec: Record<string, number>
  /** Comma-joined labels of actions applied during this tick (for chart markers). */
  event: string
}

export interface SimEvent {
  /** Derived fire-time — an output of the run, not authored. */
  timeSec: number
  /** Index into the strategy's action list; `-1` for what no action fired. */
  index: number
  /**
   * The action kind, or what happened without one: `strike` — one of the
   * player's own strikes landed; `hit` — an opponent's strike landed on them.
   */
  kind: SimAction['kind'] | 'strike' | 'hit'
  label: string
  /**
   * Under the `timestamps` timing: how long after its `at` the action fired,
   * when it fired late. The replay's main signal — "this change delayed u7 by
   * 11.8 s".
   */
  lateSec?: number
}

export interface NotReached {
  index: number
  action: SimAction
  /**
   * Why it never (fully) fired: a permanent block ('maxed' | 'prerequisite' |
   * 'choice-group' | 'locked' | 'unknown'), the last transient block
   * ('unaffordable', 'cooling-down', 'time-gated', …), 'waiting' or 'scheduled' (its `at`
   * never came) when the round ended mid-block, or 'round-ended' for actions the
   * cursor never reached.
   */
  reason: string
  /** For a partially-applied count buy: how many units/levels did fire. */
  boughtSoFar?: number
}

export interface SimResult {
  name: string
  mode: GameMode
  snapshots: TickSnapshot[]
  finalScore: number
  events: SimEvent[]
  notReached: NotReached[]
  /** Whether the goal was met (timed: always; score: target hit; race: goal upgrade bought). */
  goalReached: boolean
  /** Recorded clicks dropped because clicking wasn't unlocked yet at their time. */
  wastedClicks: number
}

/**
 * When the simulation stops:
 * - `timed`: run for exactly `durationSec`.
 * - `score`: run until score ≥ `target` (or the safety cap is hit).
 * - `race_to_buy`: keep running the queue while, every tick, *also* attempting
 *   to buy the goal upgrade (`upgradeId`, or the mode's `goalType: 'buy-upgrade'`
 *   upgrade if omitted). Stop the instant that purchase succeeds — even if the
 *   upgrade isn't in the queue. Falls back to queue-completion if no goal
 *   upgrade can be resolved. Bounded by the safety cap.
 */
export type SimGoal =
  | { kind: 'timed'; durationSec: number }
  | { kind: 'score'; target: number; safetyCapSec?: number }
  | { kind: 'race_to_buy'; upgradeId?: string; safetyCapSec?: number }

/**
 * When an action may fire:
 * - `asap` — as soon as it can, in order; `at` is ignored.
 * - `timestamps` — as soon as it can, but never before its `at`. Replays a
 *   recorded match on the clock it was played on.
 */
export type SimTiming = 'asap' | 'timestamps'

/**
 * Fallback cap for open-ended goals (`score`, `race_to_buy`) that never resolve.
 * Generous (20 min) so a legitimate race to an expensive goal upgrade isn't cut
 * short — the sim still breaks the instant the goal is met.
 */
export const DEFAULT_SIM_CAP_SEC = 1200

export interface SimulateOptions {
  /** Override the mode definition instead of resolving from the registry (tests). */
  modeDef?: ModeDefinition
  /** Override the round length; defaults to the mode's timed goal, else 35s. */
  roundDurationSec?: number
  /** Termination condition. Defaults to a timed goal of `roundDurationSec`. */
  goal?: SimGoal
  /** When actions may fire. Defaults to `asap`. */
  timing?: SimTiming
}

/**
 * Slack for comparing round times. Recorded times are multiples of the tick, so
 * this only absorbs float noise in an `at` that came from elsewhere.
 */
const TIME_EPSILON = 1e-9

// ─── Engine ──────────────────────────────────────────────────────────

export function simulate(strategy: QueueStrategy, options?: SimulateOptions): SimResult {
  const modeDef = options?.modeDef ?? getModeDefinition(strategy.mode)
  const upgradeMap: ReadonlyMap<string, UpgradeDefinition> = new Map(
    modeDef.upgrades.map((u) => [u.id, u]),
  )
  const state = createInitialState(modeDef, strategy.perks ?? [])
  const timing = options?.timing ?? 'asap'

  const timedGoal = modeDef.goals.find((g) => g.type === 'timed')
  const defaultDurationSec =
    options?.roundDurationSec ?? (timedGoal?.type === 'timed' ? timedGoal.durationSec : 35)
  const goal: SimGoal = options?.goal ?? { kind: 'timed', durationSec: defaultDurationSec }

  const tickSec = TICK_INTERVAL_MS / 1000
  // Timed runs exactly `durationSec`; open-ended goals loop up to a safety cap
  // and break early when their condition is met (checked at the end of each tick).
  const capSec =
    goal.kind === 'timed' ? goal.durationSec : (goal.safetyCapSec ?? DEFAULT_SIM_CAP_SEC)
  const totalTicks = Math.round((capSec * 1000) / TICK_INTERVAL_MS)

  // Race-to-buy target: the explicit upgrade, else the mode's goal-tagged
  // ("buy-upgrade") upgrade. If neither resolves, race falls back to
  // queue-completion. The upgrade need NOT appear in the strategy queue — we
  // attempt it every tick independently.
  const raceTargetId =
    goal.kind === 'race_to_buy'
      ? (goal.upgradeId ?? modeDef.upgrades.find((u) => u.goalType === 'buy-upgrade')?.id)
      : undefined
  const raceBuy: SimAction | null = raceTargetId ? { kind: 'buy', upgradeId: raceTargetId } : null
  let stoppedEarly = false

  const snapshots: TickSnapshot[] = []
  const events: SimEvent[] = []
  const notReached: NotReached[] = []

  // ── Engine state ──
  let cursor = 0
  let activeCursor = -1 // which cursor `remainingCount`/`waitStartSec` describe
  let remainingCount = 0 // units left for the current buy/buy_generator action
  let waitStartSec: number | null = null // when the current `seconds` wait began
  let lastBlock: string | null = null // the current action's last transient block
  let clickCps = 0 // background clicking policy (set_click_rate)
  let clickResource: string | undefined
  /** Where gifted clicks land: the last resource clicked, as on the server. */
  let lastClickResource: string | undefined

  // ── Recorded match (all empty for a hand-written strategy) ──
  const clicks = strategy.clicks ?? []
  let clickIdx = 0
  let wastedClicks = 0
  /** Recorded clicks within the last second, for `meta.peakCps`. */
  const recentClicks: { t: number; count: number }[] = []
  let recentClickCount = 0

  const incomingStrikes = strategy.incoming?.strikes ?? []
  let incomingIdx = 0
  const inbound = strategy.incoming?.inbound ?? []
  let inboundIdx = 0
  // A replay takes its race results from the log, as the server settled them
  // against the opponent; a strategy with no opponent wins every race it meets.
  const soloRaces = strategy.incoming === undefined
  let debuffs: readonly Modifier[] = []
  let pactBonuses: readonly PactBonus[] = []
  let autoClicksPerSec = 0

  /** Logged outcomes of the player's own strikes, per attack, in landing order. */
  const outcomes = new Map<string, LoggedStrike[]>()
  for (const strike of strategy.outcomes ?? []) {
    const list = outcomes.get(strike.attack) ?? []
    list.push(strike)
    outcomes.set(strike.attack, list)
  }
  const landed = new Map<string, number>()

  /**
   * This player's recent stockpile, for the opponent's recorded rewinds to read
   * — sampled as the server samples it, and kept as far back as the furthest
   * of those rewinds reaches at its logged power. Nothing is kept when none of
   * the incoming strikes rewinds.
   */
  const history: ResourceSample[] = []
  let historyKeepSec = 0
  for (const strike of incomingStrikes) {
    const def = modeDef.attacks.find((a) => a.id === strike.attack)
    for (const out of def ? attackReverts(def, state, modeDef) : []) {
      historyKeepSec = Math.max(historyKeepSec, revertLookbackSec(out, strike.power))
    }
  }
  const sampleHistory = (): void => {
    if (historyKeepSec <= 0) return
    recordResourceSample(history, readGameSec(state), state.resources, historyKeepSec)
  }

  /**
   * Everything that prices this player's income: their own modifiers, then the
   * opponent's debuffs and the pact bonuses in force, resolved against this
   * state — the order `Match.incomeModifiersFor` builds on the server.
   */
  const incomeModifiers = (): Modifier[] => {
    const own = collectModifiers(state, modeDef)
    if (debuffs.length === 0 && pactBonuses.length === 0) return own
    return [
      ...own,
      ...resolveEnemyDebuffs(debuffs, state, modeDef),
      ...resolveEnemyDebuffs(pactModifiers(pactBonuses), state, modeDef),
    ]
  }

  const label = (action: SimAction): string => {
    switch (action.kind) {
      case 'buy':
        return `buy:${action.upgradeId}`
      case 'buy_generator':
        return `gen:${action.generatorId}`
      case 'sell_generator':
        return `sell:${action.generatorId}`
      case 'set_highlight':
        return action.highlight === null ? 'highlight:off' : `highlight:${action.highlight}`
      case 'set_click_rate':
        return `click:${action.cps}`
      case 'wait':
        return 'wait'
      case 'activate_attack':
        return `attack:${action.attackId}`
      case 'activate_pact':
        return `pact:${action.pactId}`
      case 'claim_milestone':
        return `milestone:${action.milestoneId}`
    }
  }

  const record = (timeSec: number, action: SimAction): void => {
    const event: SimEvent = { timeSec, index: cursor, kind: action.kind, label: label(action) }
    if (timing === 'timestamps' && action.at !== undefined) {
      const late = timeSec - action.at
      if (late > TIME_EPSILON) event.lateSec = Math.round(late * 1000) / 1000
    }
    events.push(event)
  }

  const isWaitSatisfied = (cond: WaitCondition, timeSec: number): boolean => {
    if (cond.kind === 'seconds')
      return waitStartSec !== null && timeSec - waitStartSec >= cond.seconds
    return (state.resources[cond.resource] ?? 0) >= cond.amount
  }

  /** Whether `action` must still wait for its `at` under the current timing. */
  const isScheduledLater = (action: SimAction, timeSec: number): boolean =>
    timing === 'timestamps' && action.at !== undefined && timeSec + TIME_EPSILON < action.at

  // Walk the cursor as far as possible at the given time: drain instant actions,
  // buy every affordable unit, and stop at the first action that must block.
  const processCursor = (timeSec: number): void => {
    while (cursor < strategy.actions.length) {
      const action = strategy.actions[cursor]
      // Not its time yet: block before the action starts, so a `wait`'s seconds
      // count from when it was allowed to begin.
      if (isScheduledLater(action, timeSec)) return

      // Lazily initialize per-action state the first time we sit on this cursor.
      if (cursor !== activeCursor) {
        activeCursor = cursor
        remainingCount =
          action.kind === 'buy' || action.kind === 'buy_generator' ? (action.count ?? 1) : 0
        waitStartSec = action.kind === 'wait' && action.until.kind === 'seconds' ? timeSec : null
        lastBlock = null
      }

      switch (action.kind) {
        case 'set_click_rate':
          clickCps = action.cps
          clickResource = action.resource
          record(timeSec, action)
          cursor++
          continue
        case 'set_highlight':
          applySimAction(state, action, modeDef, upgradeMap)
          record(timeSec, action)
          cursor++
          continue
        case 'sell_generator': {
          // Instant and non-blocking (a sell can never be transient). Surface a
          // permanent failure instead of swallowing it — selling what you don't
          // own is an authoring bug worth reporting.
          const result = applySimAction(state, action, modeDef, upgradeMap)
          if (result.status === 'applied') {
            record(timeSec, action)
          } else if (result.status === 'permanent') {
            notReached.push({ index: cursor, action, reason: result.reason })
          }
          cursor++
          continue
        }
        case 'wait':
          if (isWaitSatisfied(action.until, timeSec)) {
            cursor++
            continue
          }
          return // predicate not met yet — block
        case 'activate_attack':
        case 'activate_pact':
        case 'claim_milestone': {
          const result = applySimAction(state, action, modeDef, upgradeMap)
          if (result.status === 'transient') {
            lastBlock = result.reason
            return
          }
          if (result.status === 'applied') record(timeSec, action)
          else notReached.push({ index: cursor, action, reason: result.reason })
          cursor++
          continue
        }
        case 'buy':
        case 'buy_generator': {
          while (remainingCount > 0) {
            const result = applySimAction(state, action, modeDef, upgradeMap)
            if (result.status === 'applied') {
              record(timeSec, action)
              remainingCount--
              continue
            }
            if (result.status === 'transient') {
              lastBlock = result.reason
              return // unaffordable — block
            }
            // Permanent block: give up on the rest of this action's count.
            notReached.push({
              index: cursor,
              action,
              reason: result.reason,
              boughtSoFar: (action.count ?? 1) - remainingCount,
            })
            remainingCount = 0
          }
          cursor++
          continue
        }
      }
    }
  }

  // ── The recorded match, replayed at time `timeSec` ──

  /**
   * Land the player's own strikes that are due. The opponent isn't simulated,
   * so each strike lands on a stand-in holding what the real victim held at the
   * real strike (its logged outcome) — sized by *this* run's attack power, and
   * resolved by the server's own `resolveAttackStrike`, which also opens the
   * debuff window and starts the cooldown on this player. A rewind finds no
   * history on the stand-in and takes nothing: what it takes only matters to
   * the opponent, who isn't simulated.
   */
  const landOwnStrikes = (timeSec: number): void => {
    const due = dueAttacks(state, readGameSec(state))
    if (due.length === 0) return
    for (const pending of due) {
      const def = modeDef.attacks.find((a) => a.id === pending.attack)
      if (!def) continue
      const n = landed.get(def.id) ?? 0
      landed.set(def.id, n + 1)
      const logged = outcomes.get(def.id)?.[n]
      const victim = createInitialState(modeDef)
      victim.resources = { ...logged?.held.resources }
      victim.generators = { ...logged?.held.generators }
      resolveAttackStrike(state, victim, def, modeDef, [])
      events.push({ timeSec, index: -1, kind: 'strike', label: `strike:${def.id}` })
    }
    state.pendingAttacks = state.pendingAttacks.filter((p) => !due.includes(p))
  }

  /**
   * Land the opponent's recorded strikes. Each steal is re-sized from the
   * attack as authored in *this* mode definition, the attacker's logged power
   * and room under each generator's limit, and what this player holds now — so
   * a balance change to a steal, or to how much this player holds when hit,
   * reaches the result. A highlight shift moves this player's highlight as it
   * stands, by the server's own rule.
   */
  const landIncomingStrikes = (timeSec: number): void => {
    while (
      incomingIdx < incomingStrikes.length &&
      incomingStrikes[incomingIdx].t <= timeSec + TIME_EPSILON
    ) {
      const strike = incomingStrikes[incomingIdx++]
      state.meta[ATTACKS_SUFFERED_META_KEY] =
        ((state.meta[ATTACKS_SUFFERED_META_KEY] as number | undefined) ?? 0) + 1
      const def = modeDef.attacks.find((a) => a.id === strike.attack)
      // A rewind reads this player's own history, which the replay keeps.
      for (const revert of def ? attackReverts(def, state, modeDef) : []) {
        const changes = resourceRevertChanges(
          revert,
          state.resources,
          history,
          timeSec,
          strike.power,
        )
        applyResourceRevert(state.resources, changes)
      }
      // A steal effect doesn't read its holder's state, so evaluating the
      // attack's effects against this player yields the attacker's steals.
      for (const steal of def ? attackSteals(def, state, modeDef) : []) {
        if (steal.kind === 'resourceSteal') {
          const held = state.resources[steal.resource] ?? 0
          state.resources[steal.resource] = held - resourceStealAmount(steal, held, strike.power)
        } else {
          const owned = state.generators[steal.generator] ?? 0
          const room = strike.room?.[steal.generator] ?? Infinity
          state.generators[steal.generator] =
            owned - generatorStealCount(steal, owned, strike.power, room)
        }
      }
      // A highlight shift is a rule on this player's own highlight, so it
      // replays from the state as it stands, like the server applied it.
      if (def && attackShiftsHighlight(def, state, modeDef)) shiftHighlight(state, modeDef)
      events.push({ timeSec, index: -1, kind: 'hit', label: `hit:${strike.attack}` })
    }
  }

  /** Bring what reaches this player from outside up to `timeSec`. */
  const applyInbound = (timeSec: number): void => {
    while (inboundIdx < inbound.length && inbound[inboundIdx].t <= timeSec + TIME_EPSILON) {
      const change = inbound[inboundIdx++]
      if (change.debuffs) debuffs = change.debuffs
      if (change.pactBonuses) pactBonuses = change.pactBonuses
      if (change.autoClicksPerSec !== undefined) autoClicksPerSec = change.autoClicksPerSec
      if (change.races) state.races = { won: [...change.races.won], lost: [...change.races.lost] }
      // Stamped on the state, where every price check reads them — as the
      // server's `syncCostFactors` does. Absent rather than empty, likewise.
      const { incomingCostFactors, incomingPurchaseLocks, incomingRefundFactor, pactCostFactors } =
        change
      if (incomingCostFactors) {
        if (incomingCostFactors.length > 0) state.incomingCostFactors = incomingCostFactors
        else delete state.incomingCostFactors
      }
      if (incomingPurchaseLocks) {
        if (incomingPurchaseLocks.length > 0) state.incomingPurchaseLocks = incomingPurchaseLocks
        else delete state.incomingPurchaseLocks
      }
      if (incomingRefundFactor !== undefined) {
        if (incomingRefundFactor < 1) state.incomingRefundFactor = incomingRefundFactor
        else delete state.incomingRefundFactor
      }
      if (pactCostFactors) {
        if (pactCostFactors.length > 0) state.pactCostFactors = pactCostFactors
        else delete state.pactCostFactors
      }
    }
  }

  /** Credit the recorded clicks up to `timeSec`, each at this tick's click income. */
  const creditRecordedClicks = (timeSec: number): void => {
    while (clickIdx < clicks.length && clicks[clickIdx].t <= timeSec + TIME_EPSILON) {
      const bucket = clicks[clickIdx++]
      if (!isClickUnlocked(state, modeDef)) {
        wastedClicks += bucket.count
        continue
      }
      // Peak CPS: the most clicks in any one-second window, as the server
      // tracks it (an approximation — it measures real time between clicks).
      recentClicks.push({ t: bucket.t, count: bucket.count })
      recentClickCount += bucket.count
      while (recentClicks[0].t <= bucket.t - 1) recentClickCount -= recentClicks.shift()!.count
      const prevPeak = (state.meta.peakCps as number | undefined) ?? 0
      state.meta.peakCps = Math.max(prevPeak, recentClickCount)

      const res = modeDef.resources.includes(bucket.resource)
        ? bucket.resource
        : modeDef.scoreResource
      const income = computeClickIncome(incomeModifiers())
      creditResource(state, res, income * bucket.count, modeDef.scoreResource)
      countClicks(state, bucket.count)
      lastClickResource = res
    }
  }

  /**
   * Everything that happens at round time `timeSec` after income: strikes land
   * (as the server resolves them after its income tick), then the inbound
   * changes logged for this instant come into force, then this instant's clicks
   * and actions — the order a server batch arriving now would meet.
   */
  const atTime = (timeSec: number): void => {
    const gameSec = readGameSec(state)
    sweepDebuffWindows(state, gameSec)
    sweepCooldowns(state, gameSec)
    sweepPactWindows(state, gameSec)
    landOwnStrikes(timeSec)
    landIncomingStrikes(timeSec)
    applyInbound(timeSec)
    creditRecordedClicks(timeSec)
    if (soloRaces) settleRaces([state], modeDef)
    if (strategy.autoClaimMilestones) {
      for (const milestone of claimableMilestones(state, modeDef))
        applyMilestoneClaim(state, milestone.id, modeDef)
    }
    processCursor(timeSec)
    if (soloRaces) settleRaces([state], modeDef)
  }

  // The starting amounts, as the server seeds them before any action.
  sampleHistory()

  // Apply everything doable at t=0 (leading highlight/click-rate, waits already
  // satisfied, buys affordable from the starting resources) before any income.
  atTime(0)

  for (let tick = 0; tick < totalTicks; tick++) {
    const timeSec = (tick + 1) * tickSec

    // 0) this player's stockpile as the last instant left it, as the server
    // samples it at the start of its tick.
    sampleHistory()

    // 1) passive + generator income. The battery advances first: its charge
    // feeds the modifiers collected next (see `advanceHighlightBattery`).
    advanceHighlightBattery(state, modeDef, tickSec)
    const modifiers = incomeModifiers()
    applyPassiveTick(state, modeDef.resources, modeDef.scoreResource, modifiers, tickSec)

    // 1b) clicks gifted by the opponent's pacts, priced with the same modifiers
    // and landing where the player last clicked (`Match.applyAutoClicks`).
    if (autoClicksPerSec > 0 && isClickUnlocked(state, modeDef)) {
      const gift = computeClickIncome(modifiers) * autoClicksPerSec * tickSec
      creditResource(state, lastClickResource ?? modeDef.scoreResource, gift, modeDef.scoreResource)
    }

    // 2) background clicking at the current policy rate
    if (clickCps > 0 && isClickUnlocked(state, modeDef)) {
      const cps = Math.min(clickCps, MAX_CPS)
      // Mirror peak CPS into meta BEFORE computing click income, so a
      // `relativeModifier` sourced from `meta:peakCps` sees it (matches server).
      const prevPeak = (state.meta.peakCps as number | undefined) ?? 0
      state.meta.peakCps = Math.max(prevPeak, cps)
      const clickIncome = computeClickIncome(incomeModifiers())
      const gain = clickIncome * cps * tickSec
      const res =
        clickResource && modeDef.resources.includes(clickResource)
          ? clickResource
          : modeDef.scoreResource
      creditResource(state, res, gain, modeDef.scoreResource)
      countClicks(state, cps * tickSec)
      lastClickResource = res
    }

    // 3) strikes, inbound effects, recorded clicks, then the queue
    const eventsBefore = events.length
    atTime(timeSec)

    // 3b) race-to-buy: independently attempt the goal purchase (not queue-driven).
    // The race is won once the target is owned, whoever bought it: a replayed
    // match log queues its own `buy:goal`, which can fire first under `asap`.
    if (raceTargetId && (state.upgrades[raceTargetId] ?? 0) > 0) {
      stoppedEarly = true
    } else if (
      raceBuy &&
      applySimAction(state, raceBuy, modeDef, upgradeMap).status === 'applied'
    ) {
      events.push({ timeSec, index: -1, kind: 'buy', label: label(raceBuy) })
      stoppedEarly = true
    }

    const tickEvents = events.slice(eventsBefore).map((e) => e.label)

    // 4) snapshot
    const rates = computePassiveRates(incomeModifiers(), modeDef.resources)
    snapshots.push({
      tick,
      timeSec,
      score: state.score,
      resources: { ...state.resources },
      incomePerSec: rates,
      event: tickEvents.join(', '),
    })

    // 5) goal reached? (open-ended goals only) — stop once satisfied.
    if (goal.kind === 'score' && state.score >= goal.target) {
      stoppedEarly = true
      break
    }
    if (goal.kind === 'race_to_buy') {
      // With a target: stop when it was bought (set above). Without one: fall
      // back to stopping when the whole queue has completed.
      if (raceBuy ? stoppedEarly : cursor >= strategy.actions.length) {
        stoppedEarly = true
        break
      }
    }
  }

  // Report anything left in the queue when the run ended on time / at the cap.
  // A run that stopped early because its goal was met skips this — the leftover
  // actions simply weren't needed.
  if (!stoppedEarly && cursor < strategy.actions.length) {
    const current = strategy.actions[cursor]
    const endSec = snapshots.at(-1)?.timeSec ?? 0
    notReached.push({
      index: cursor,
      action: current,
      reason: blockReasonAtRoundEnd(current, endSec),
      ...(current.kind === 'buy' || current.kind === 'buy_generator'
        ? { boughtSoFar: (current.count ?? 1) - remainingCount }
        : {}),
    })
    for (let i = cursor + 1; i < strategy.actions.length; i++) {
      notReached.push({ index: i, action: strategy.actions[i], reason: 'round-ended' })
    }
  }

  const goalReached =
    goal.kind === 'timed'
      ? true
      : goal.kind === 'score'
        ? state.score >= goal.target
        : raceBuy
          ? stoppedEarly // race with a target: was it bought?
          : cursor >= strategy.actions.length // race fallback: queue completed

  return {
    name: strategy.name,
    mode: strategy.mode,
    snapshots,
    finalScore:
      state.score >= MAX_RESOURCE / 100 ? state.score : Math.round(state.score * 100) / 100,
    events,
    notReached,
    goalReached,
    wastedClicks,
  }

  function blockReasonAtRoundEnd(action: SimAction, endSec: number): string {
    if (isScheduledLater(action, endSec)) return 'scheduled'
    if (action.kind === 'wait') return 'waiting'
    // A blocked purchase or activation reports what held it last; a purchase
    // that never got a reason was waiting on income.
    if (lastBlock !== null && activeCursor === cursor) return lastBlock
    if (action.kind === 'buy' || action.kind === 'buy_generator') return 'unaffordable'
    return 'round-ended'
  }
}
