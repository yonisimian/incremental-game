import { randomUUID } from 'node:crypto'
import WebSocket from 'ws'
import {
  BROADCAST_INTERVAL_MS,
  COUNTDOWN_SEC,
  RECONNECT_GRACE_SEC,
  SEAT_REPLACED_CLOSE_CODE,
  PERK_PICK_SEC,
  PERKS_OFF,
  QUICK_PERK_PICK_SEC,
  clampPerkPick,
  completePerkPick,
  drawPerkOffer,
  isPerkSelection,
  isValidPerkPick,
  perkOfferSize,
  TICK_INTERVAL_MS,
  MAX_RESOURCE,
  getAvailableUpgrades,
  getDefaultGoal,
  getModeDefinition,
  createInitialState,
  collectModifiers,
  collectEnemyDebuffs,
  collectEnemyCostFactors,
  collectEnemyRefundFactor,
  collectEnemyPurchaseLocks,
  collectPactBonuses,
  collectPactCostFactors,
  pactModifiers,
  pactsInForce,
  sharedPacts,
  sharedPactWindows,
  resolveEnemyDebuffs,
  computePassiveRates,
  computeClickIncome,
  applyPassiveTick,
  advanceHighlightBattery,
  applyPurchase,
  applyGeneratorPurchase,
  creditResource,
  applyGeneratorSell,
  applyAttackActivation,
  dueAttacks,
  applyPactActivation,
  applySpySend,
  isSpyOut,
  spyBlockReason,
  isValidPactActivation,
  sweepDebuffWindows,
  sweepPactWindows,
  resolveAttackStrike,
  sweepCooldowns,
  collectPartnerAutoClicks,
  hasEnemyDataAccess,
  enemyDataKeysFor,
  ENEMY_DATA_CPS_KEY,
  ENEMY_DATA_PURCHASES_KEY,
  ENEMY_DATA_PERKS_KEY,
  ENEMY_DATA_PURCHASE_KIND_KEY,
  ENEMY_DATA_PURCHASE_UPGRADE_KEY,
  ENEMY_DATA_PURCHASE_GENERATOR_KEY,
  isClickUnlocked,
  applyHighlightSelection,
  ATTACKS_SUFFERED_META_KEY,
  collectAttackAlert,
  incomingAttacksWithin,
  attackSteals,
  generatorRoom,
  collectAttackParams,
  advanceGameSec,
  readGameSec,
  recordResourceSample,
  revertReachSec,
} from '@game/shared'
import type {
  ClientMessage,
  PerkPickSettings,
  GameMode,
  LoggedAction,
  LoggedStrike,
  MatchLog,
  Goal,
  MatchWinner,
  Modifier,
  ModeDefinition,
  OpponentView,
  PactBonus,
  PartnerSnapshot,
  PlayerAction,
  PurchaseEvent,
  AttackEvent,
  PlayerState,
  ResourceSample,
  MatchResumedMessage,
  RoundEndMessage,
  RoundEndReason,
  RoundStartMessage,
  ServerMessage,
  StateUpdateMessage,
  UpgradeDefinition,
} from '@game/shared'
import {
  isValidClick,
  isValidPurchase,
  isValidGeneratorPurchase,
  isValidGeneratorSell,
  isValidAttackActivation,
} from './validation.js'
import type { BotStrategy } from './bot.js'
import { MatchRecorder } from './match-recorder.js'
import type { Seat } from './match-recorder.js'
import { elapsedGameSeconds, realTimeDelay } from './runtime-config.js'

// ─── Types ───────────────────────────────────────────────────────────

/** The opponent data one spy brought back, and the round time it did. */
type SpyReport = OpponentIntel & { readonly reportAtSec: number }

/** The part of the opponent view gated by `accessEnemyData`. */
type OpponentIntel = Pick<OpponentView, 'resources' | 'rates' | 'peakCps' | 'perks' | 'purchases'>

interface MatchPlayer {
  readonly id: string
  readonly name: string
  /** `null` while their connection is down (see {@link Match.handleDisconnect}), and for the bot. */
  ws: WebSocket | null
  /**
   * While their connection is down: forfeits the match when the reconnect
   * grace runs out. `null` while connected.
   */
  graceTimer: ReturnType<typeof setTimeout> | null
  /** When {@link graceTimer} fires (`performance.now()` ms), to tell the opponent what is left. */
  graceEndsAtMs: number
  state: PlayerState
  ackSeq: number
  recentClickTimestamps: number[]
  stats: {
    totalClicks: number
    peakCps: number
    upgradesPurchased: string[]
  }
  /**
   * Recent purchase log (oldest first) for the espionage feed. Records every
   * upgrade/generator buy with round-elapsed time, kind, abstract id, and a
   * monotonic {@link LoggedPurchase.seq}; the opponent view redacts detail by
   * intel tier and forwards each event once (see {@link opponentViewFor}).
   */
  purchases: LoggedPurchase[]
  /**
   * In a mode with spies: what this player's last spy brought back, shown until
   * the next report. `null` until the first. Its `purchases` are a delta like
   * the live feed's, taken out when a broadcast delivers them.
   */
  spyReport: SpyReport | null
  /** Next purchase sequence number to assign (monotonic, never reset). */
  purchaseSeq: number
  /**
   * As a *viewer*: the highest opponent purchase `seq` already forwarded to this
   * player's espionage feed. `null` until the feed is first unlocked — on that
   * first broadcast it's set to the opponent's current head so earlier purchases
   * are never revealed retroactively. Thereafter only `seq > purchaseFeedSeq`
   * events are sent (each exactly once); the client accumulates them.
   */
  purchaseFeedSeq: number | null
  /**
   * Attack strikes to surface to this player on the next broadcast (oldest
   * first) — a delta, cleared once sent. Holds both this player's own landed
   * strikes (`outgoing`) and strikes against them (`incoming`); unlike the
   * purchase feed there's no intel gating (a theft is directly observable), so a
   * plain drain-on-broadcast buffer suffices.
   */
  attackEvents: AttackEvent[]
  /**
   * What each pact in force is worth to this player, resolved against the
   * opponent once per tick by {@link Match.syncPactBonuses}. Read by
   * the income tick, by a click landing between ticks (at most one tick stale
   * — the tolerance prices accepted before their stamp moved to message
   * receipt, and a rate bonus does not need that move), and by the broadcast,
   * which ships it as `STATE_UPDATE.pactBonuses`. Empty when nothing is in
   * force.
   */
  pactBonuses: PactBonus[]
  /**
   * The automatic clicks per second the opponent's open `partnerAutoClick`
   * windows grant this player, resolved beside {@link pactBonuses} once per
   * tick by {@link Match.syncPactBonuses} — before either clock moves, so both
   * players' gifts are judged on the same instant and a window pays the same
   * number of ticks whichever side signed it. Read by the income tick and the
   * broadcast (`STATE_UPDATE.incomingAutoClicksPerSec`). `0` when none.
   */
  incomingAutoClicksPerSec: number
  /**
   * The resource this player's most recent click credited — "what they click
   * on", where a `partnerAutoClick` pact's automatic clicks land. Unset until
   * the first click; the score resource stands in until then.
   */
  lastClickResource?: string
  /**
   * This player's recent stockpile, oldest first, for the opponent's rewind
   * attacks (`revertResources`) to read when they land. Sampled once per tick
   * by {@link Match.recordResourceHistory} — only while the opponent could reach
   * back at all — and trimmed to the furthest back they can, so it stays a few
   * seconds of ticks long.
   */
  resourceHistory: ResourceSample[]
}

/** A purchase log entry: the wire {@link PurchaseEvent} plus its server-internal seq. */
interface LoggedPurchase extends PurchaseEvent {
  /** Monotonic per-player sequence; stable across log capping (unlike an index). */
  seq: number
}

/**
 * `picking`: players pick perks (only when the match's perk pick is on);
 * `countdown`: the 3-2-1 after `ROUND_START`; then the round; then over.
 */
type MatchPhase = 'picking' | 'countdown' | 'playing' | 'ended'

/** A finished perk pick: the shared offer and each seat's perks, in seat order. */
export interface PerkPickResult {
  offer: string[]
  picks: [string[], string[]]
}

/** What {@link Match.resume} did with a seat token. */
export type ResumeResult =
  /** The socket holds the seat again; `replaced` is the live socket it took the seat from. */
  | { kind: 'resumed'; playerId: string; replaced: WebSocket | null }
  /** The round already ended; the socket got the seat's `ROUND_END`. */
  | { kind: 'ended' }
  /** No seat to take: an unknown token, the bot's seat, or a seat that forfeited. */
  | { kind: 'invalid' }

/** What a match plays with beyond its players, mode and goal. */
export interface MatchOptions {
  /** Drives the second seat; absent = two humans. */
  bot?: BotStrategy
  /** How the match picks perks; absent = no perks. */
  perkPick?: PerkPickSettings
  /** A quick match: each player starts the pick with a random one selected, on a shorter clock. */
  quickPick?: boolean
  /** The last match's pick: a rematch offers it again, each seat's pick preselected. */
  lastPerks?: PerkPickResult | null
}

/** `Omit` over each member of a union, so the discriminant survives. */
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never

/**
 * Target length the purchase log is trimmed back to. The trim drops only events
 * that have already been forwarded to the (sole) opponent viewer, so a burst
 * larger than the cap between two broadcasts can never silently scroll an
 * un-forwarded event off the feed — see {@link Match.capPurchaseLog}. For a
 * viewer that never unlocks the feed nothing is owed, so the log stays here; the
 * monotonic `seq` keeps the per-viewer watermark correct as entries scroll off.
 */
const PURCHASE_LOG_CAP = 25

/**
 * Redact a logged purchase down to the fields the viewer's intel tier permits.
 * The base feed reveals only `t`. `showKind` adds the kind (upgrade vs generator)
 * for every event; `showUpgradeId`/`showGeneratorId` additionally reveal the
 * abstract `id` for that kind (and imply its kind, since knowing *which* item
 * names the kind too). Unrevealed ids stay omitted so the opponent's tree can't
 * be read in devtools.
 */
function redactPurchase(
  p: LoggedPurchase,
  showKind: boolean,
  showUpgradeId: boolean,
  showGeneratorId: boolean,
): PurchaseEvent {
  const revealId = p.kind === 'upgrade' ? showUpgradeId : showGeneratorId
  const event: PurchaseEvent = { t: p.t }
  if (showKind || revealId) event.kind = p.kind
  if (revealId) event.id = p.id
  return event
}

// ─── Match ───────────────────────────────────────────────────────────

export class Match {
  readonly id: string
  readonly mode: GameMode
  readonly goal: Goal
  private readonly modeDef: ModeDefinition
  private readonly availableUpgrades: readonly UpgradeDefinition[]
  private readonly upgradeMap: ReadonlyMap<string, UpgradeDefinition>
  private readonly players: [MatchPlayer, MatchPlayer]
  private readonly bot: BotStrategy | null
  /** How this match picks perks (see `perk-pick.ts`). */
  readonly perkPick: PerkPickSettings
  /** See {@link MatchOptions.quickPick}. */
  readonly quickPick: boolean
  /** See {@link MatchOptions.lastPerks}. */
  private readonly lastPerks: PerkPickResult | null
  /** The perks offered to both players; empty when the match offers none. */
  private perkOffer: string[] = []
  /** Each seat's confirmed perks, `null` until it picks. */
  private readonly perkPicks: [string[] | null, string[] | null] = [null, null]
  /** Each seat's selection so far; topped up at random if it doesn't confirm by the deadline. */
  private perkSelections: [string[], string[]] = [[], []]
  /** Fires at the pick deadline, picking at random for whoever hasn't. */
  private perkTimer: ReturnType<typeof setTimeout> | null = null
  /** When {@link perkTimer} fires (`Date.now()` ms), for a player resuming during the pick. */
  private perkDeadlineAt = 0
  private phase: MatchPhase = 'countdown'
  /** When the countdown ends (`Date.now()` ms), for a player resuming during it. */
  private countdownEndsAt = 0
  /**
   * Each seat's `ROUND_END`, kept once the round is over so a player whose
   * connection was down when it ended still gets it on resume. `null` for a
   * seat that got none (the loser of a forfeit).
   */
  private readonly roundEnds: [RoundEndMessage | null, RoundEndMessage | null] = [null, null]
  private tick = 0
  private timeLeftSec: number
  /** Game seconds the round started with (timed duration or safety cap). */
  private readonly initialSec: number
  /**
   * Monotonic timestamp (ms, from `performance.now()`) at which the current
   * round ends; source of truth for the timer. Uses the monotonic clock rather
   * than `Date.now()` so the countdown can't jump when the system wall clock
   * steps (NTP corrections, VM/host time-sync) — a wall-clock step of a few
   * seconds would otherwise make the timer leap by the same amount.
   */
  private endAtMs = 0

  private tickTimer: ReturnType<typeof setInterval> | null = null
  private broadcastTimer: ReturnType<typeof setInterval> | null = null
  private paused = false
  private onEndCallback: (() => void) | null = null
  /**
   * One secret per seat, sent to that seat's player in `ROUND_START`. A
   * rematch identifies seats by these, since a reconnect changes player ids.
   */
  private readonly seatTokens: [string, string] = [randomUUID(), randomUUID()]
  /** The round as it happens, shipped to both players in `ROUND_END.log`. */
  private readonly recorder: MatchRecorder

  constructor(
    p1: { id: string; ws: WebSocket; name?: string },
    p2: { id: string; ws: WebSocket | null; name?: string },
    mode: GameMode,
    goal?: Goal,
    { bot, perkPick = PERKS_OFF, quickPick = false, lastPerks = null }: MatchOptions = {},
  ) {
    this.id = randomUUID()
    this.mode = mode
    this.goal = goal ?? getDefaultGoal(mode)
    this.modeDef = getModeDefinition(mode)
    this.perkPick = clampPerkPick(this.modeDef, perkPick)
    this.quickPick = quickPick
    this.lastPerks = lastPerks
    this.initialSec = this.goal.type === 'timed' ? this.goal.durationSec : this.goal.safetyCapSec
    this.timeLeftSec = this.initialSec
    this.availableUpgrades = getAvailableUpgrades(this.modeDef, this.goal)
    this.upgradeMap = new Map(this.availableUpgrades.map((u) => [u.id, u]))
    this.bot = bot ?? null
    this.players = [this.initPlayer(p1), this.initPlayer(p2)]
    this.recorder = new MatchRecorder(mode, this.id, this.goal, [false, this.bot !== null])
  }

  /** Register a callback invoked when the match ends. */
  onEnd(cb: () => void): void {
    this.onEndCallback = cb
  }

  /** Get both player IDs. */
  getPlayerIds(): [string, string] {
    return [this.players[0].id, this.players[1].id]
  }

  /** Get both seat tokens, in seat order (player 1 first). */
  getSeatTokens(): readonly [string, string] {
    return this.seatTokens
  }

  /** The offer and both seats' perks, once both are set; `null` if the match had no pick. */
  getPerkPickResult(): PerkPickResult | null {
    const [one, two] = this.perkPicks
    return this.perkOffer.length > 0 && one && two
      ? { offer: this.perkOffer, picks: [one, two] }
      : null
  }

  /**
   * Test-only seam: add to a player's resource balances. Used by tests to set up
   * scenarios that are impractical to reach through passive income alone (e.g.
   * affording the high-cost buy-upgrade trophy). Not used by production paths.
   */
  grantResourcesForTest(playerId: string, resources: Record<string, number>): void {
    const player = this.players.find((p) => p.id === playerId)
    if (!player) return
    for (const [res, amount] of Object.entries(resources)) {
      // Resource-only: unlike production credits this must not touch score, or a
      // test grant of the score resource would silently inflate score.
      player.state.resources[res] = Math.min(
        MAX_RESOURCE,
        (player.state.resources[res] ?? 0) + amount,
      )
    }
  }

  /**
   * Test seam: move every player's game clock forward by `sec`, as if that much
   * of the round had passed — opening time prerequisites without paying income
   * or touching the round timer. Not used by production paths.
   */
  advanceGameClockForTest(sec: number): void {
    for (const player of this.players) advanceGameSec(player.state, sec)
  }

  /**
   * Start the match: the perk pick first when the match offers a choice of
   * perks (one offer for both; the bot picks at once), else straight to the
   * countdown — holding every offered perk when there is nothing to choose.
   */
  start(): void {
    const offered = perkOfferSize(this.modeDef, this.perkPick)
    if (offered === 0) {
      this.beginCountdown()
      return
    }
    this.phase = 'picking'
    const { pick } = this.perkPick
    this.perkOffer = this.lastPerks?.offer ?? drawPerkOffer(this.modeDef, offered)
    const random = (): string[] => completePerkPick(this.perkOffer, pick, [])
    this.perkSelections =
      this.lastPerks?.picks ?? (this.quickPick ? [random(), random()] : [[], []])
    if (pick === offered) {
      this.finishPerkPick()
      return
    }
    const deadlineSec = this.quickPick ? QUICK_PERK_PICK_SEC : PERK_PICK_SEC
    this.perkDeadlineAt = Date.now() + realTimeDelay(deadlineSec * 1000)
    for (const seat of [0, 1] as const) this.sendPerkOffer(seat, deadlineSec)
    this.perkTimer = setTimeout(
      () => {
        this.finishPerkPick()
      },
      realTimeDelay(deadlineSec * 1000),
    )
    if (this.bot) {
      this.acceptPerkPick(1, completePerkPick(this.perkOffer, pick, this.perkSelections[1]))
    }
  }

  /**
   * Send a seat the perk offer: at the start of the pick, and again to a
   * player resuming during it, with what they selected (or confirmed) so far.
   */
  private sendPerkOffer(seat: Seat, deadlineSec: number): void {
    const picked = this.perkPicks[seat]
    this.send(this.players[seat], {
      type: 'PERK_OFFER',
      matchId: this.id,
      seatToken: this.seatTokens[seat],
      mode: this.mode,
      opponentName: this.players[1 - seat].name,
      vsBot: this.bot !== null,
      offer: this.perkOffer,
      pick: this.perkPick.pick,
      preselected: picked ?? this.perkSelections[seat],
      deadlineSec,
      ...(picked ? { confirmed: true } : {}),
    })
  }

  /** A player's `PERK_SELECT`: their selection so far, kept until they confirm. */
  private handlePerkSelect(player: MatchPlayer, perks: unknown): void {
    if (this.phase !== 'picking' || !Array.isArray(perks)) return
    if (!isPerkSelection(this.perkOffer, this.perkPick.pick, perks)) return
    const seat = this.players[0] === player ? 0 : 1
    if (this.perkPicks[seat] === null) this.perkSelections[seat] = perks
  }

  /** A player's `PERK_PICK`: kept if it is their first valid one. */
  private handlePerkPick(player: MatchPlayer, perks: unknown): void {
    if (this.phase !== 'picking' || !Array.isArray(perks)) return
    if (!isValidPerkPick(this.perkOffer, this.perkPick.pick, perks)) return
    this.acceptPerkPick(this.players[0] === player ? 0 : 1, perks)
  }

  /** Record a seat's pick, tell the other seat (never what), and start once both are in. */
  private acceptPerkPick(seat: 0 | 1, perks: string[]): void {
    if (this.perkPicks[seat] !== null) return
    this.perkPicks[seat] = perks
    this.send(this.players[1 - seat], { type: 'PERK_READY' })
    if (this.perkPicks[0] !== null && this.perkPicks[1] !== null) this.finishPerkPick()
  }

  /**
   * End the pick: each seat that didn't confirm keeps its selection, topped up
   * at random; each player's starting state is built with theirs, then the countdown.
   */
  private finishPerkPick(): void {
    if (this.phase !== 'picking') return
    if (this.perkTimer) clearTimeout(this.perkTimer)
    this.perkTimer = null
    for (const seat of [0, 1] as const) {
      const perks =
        this.perkPicks[seat] ??
        completePerkPick(this.perkOffer, this.perkPick.pick, this.perkSelections[seat])
      this.perkPicks[seat] = perks
      this.players[seat].state = createInitialState(this.modeDef, perks)
      this.recorder.perks(seat, perks)
    }
    this.phase = 'countdown'
    this.beginCountdown()
  }

  /** Send ROUND_START to both, then begin the game loop after countdown. */
  private beginCountdown(): void {
    this.countdownEndsAt = Date.now() + COUNTDOWN_SEC * 1000
    for (const seat of [0, 1] as const) {
      this.send(this.players[seat], { type: 'ROUND_START', ...this.roundStartFor(seat) })
    }

    setTimeout(() => {
      if (this.phase === 'ended') return // disconnected during countdown
      this.phase = 'playing'
      this.beginGameLoop()
    }, COUNTDOWN_SEC * 1000)
  }

  /** What `ROUND_START` (and `MATCH_RESUMED`) tells a seat about the round. */
  private roundStartFor(seat: Seat): Omit<RoundStartMessage, 'type'> {
    return {
      matchId: this.id,
      seatToken: this.seatTokens[seat],
      config: { mode: this.mode, goal: this.goal },
      opponentName: this.players[1 - seat].name,
      vsBot: this.bot !== null,
      serverTime: Date.now(),
      perks: this.perkPicks[seat] ?? [],
    }
  }

  /** Route an incoming WebSocket message to the correct handler. */
  handleMessage(playerId: string, raw: string): void {
    const player = this.players.find((p) => p.id === playerId)
    if (!player) return

    let msg: ClientMessage
    try {
      msg = JSON.parse(raw) as ClientMessage
    } catch {
      return // malformed JSON
    }

    if (msg.type === 'QUIT') {
      this.handleQuit(playerId)
      return
    }

    if (msg.type === 'PERK_PICK') {
      this.handlePerkPick(player, msg.perks)
      return
    }

    if (msg.type === 'PERK_SELECT') {
      this.handlePerkSelect(player, msg.perks)
      return
    }

    if (this.phase !== 'playing') return

    if (msg.type === 'PAUSE') {
      if (!this.bot) return // pause is only allowed in bot matches
      this.pause()
      return
    }

    if (msg.type === 'UNPAUSE') {
      if (!this.bot) return // pause is only allowed in bot matches
      this.unpause()
      return
    }

    if (msg.type === 'ACTION_BATCH') {
      if (this.paused) return
      this.processActions(player, msg.actions, msg.seq)
      this.checkTargetScoreReached()
    }
  }

  /** Handle a player voluntarily quitting the match. */
  private handleQuit(playerId: string): void {
    if (this.phase === 'ended') return
    this.phase = 'ended'
    this.clearTimers()

    const durationSec = this.elapsedSec()
    const quitterIdx = this.players[0].id === playerId ? 0 : 1
    const quitter = this.players[quitterIdx]
    const opponent = this.players[1 - quitterIdx]
    const log = this.finishLog('quit', quitterIdx === 0 ? 1 : 0)

    this.sendRoundEnd(quitter, {
      type: 'ROUND_END',
      matchId: this.id,
      winner: 'opponent',
      reason: 'quit',
      finalScores: this.finalScoresFor(quitter.state.score, opponent.state.score),
      durationSec,
      stats: quitter.stats,
      log,
    })

    this.sendRoundEnd(opponent, {
      type: 'ROUND_END',
      matchId: this.id,
      winner: 'player',
      reason: 'quit',
      finalScores: this.finalScoresFor(opponent.state.score, quitter.state.score),
      durationSec,
      stats: opponent.stats,
      log,
    })

    this.onEndCallback?.()
  }

  /**
   * A player's connection closed. Their seat is held for
   * {@link RECONNECT_GRACE_SEC} while the round runs on (their state keeps
   * producing), and the opponent is told; they forfeit if they don't
   * {@link resume} by then. `ws` is the socket that closed: a socket that no
   * longer holds the seat (one a resume replaced) is ignored.
   */
  handleDisconnect(playerId: string, ws: WebSocket): void {
    if (this.phase === 'ended') return
    const player = this.players.find((p) => p.id === playerId)
    if (player?.ws !== ws) return

    player.ws = null
    const graceMs = realTimeDelay(RECONNECT_GRACE_SEC * 1000)
    player.graceEndsAtMs = performance.now() + graceMs
    player.graceTimer = setTimeout(() => {
      player.graceTimer = null
      this.forfeit(playerId)
    }, graceMs)
    this.send(this.opponentOf(player), {
      type: 'OPPONENT_CONNECTION',
      connected: false,
      graceSec: RECONNECT_GRACE_SEC,
    })
  }

  /**
   * Put `ws` in the seat `seatToken` names: a player coming back after their
   * connection dropped, or the same match opened again in another tab (which
   * takes the seat from the live socket, closed here). The player gets
   * everything their screen needs to pick up where the match is — the perk
   * offer, or the round and a fresh `STATE_UPDATE` — and the opponent learns
   * they are back. After the round, the round and the seat's `ROUND_END`
   * instead, so a reloaded page can draw the end screen.
   */
  resume(seatToken: string, ws: WebSocket): ResumeResult {
    const seat = this.seatTokens.indexOf(seatToken)
    if (seat === -1 || (seat === 1 && this.bot !== null)) return { kind: 'invalid' }
    const at = seat as Seat
    if (this.phase === 'ended') {
      const end = this.roundEnds[at]
      if (!end || ws.readyState !== WebSocket.OPEN) return { kind: 'invalid' }
      const resumed: MatchResumedMessage = {
        type: 'MATCH_RESUMED',
        ...this.roundStartFor(at),
        ackSeq: this.players[at].ackSeq,
        countdownSec: 0,
      }
      ws.send(JSON.stringify(resumed))
      ws.send(JSON.stringify(end))
      return { kind: 'ended' }
    }

    const player = this.players[at]
    const opponent = this.players[1 - at]
    const replaced = player.ws
    player.ws = ws
    if (player.graceTimer) clearTimeout(player.graceTimer)
    player.graceTimer = null
    if (replaced) replaced.close(SEAT_REPLACED_CLOSE_CODE, 'seat taken by another connection')
    else this.send(opponent, { type: 'OPPONENT_CONNECTION', connected: true })

    if (this.phase === 'picking') {
      const leftSec = Math.max(0, Math.ceil((this.perkDeadlineAt - Date.now()) / 1000))
      this.sendPerkOffer(at, leftSec)
      if (this.perkPicks[1 - at] !== null) this.send(player, { type: 'PERK_READY' })
    } else {
      this.syncCostFactors()
      this.send(player, {
        type: 'MATCH_RESUMED',
        ...this.roundStartFor(at),
        ackSeq: player.ackSeq,
        countdownSec:
          this.phase === 'countdown'
            ? Math.max(0, Math.ceil((this.countdownEndsAt - Date.now()) / 1000))
            : 0,
      })
      this.send(player, this.stateUpdateFor(player, opponent))
    }
    if (opponent.ws === null && opponent.graceTimer) {
      this.send(player, {
        type: 'OPPONENT_CONNECTION',
        connected: false,
        graceSec: elapsedGameSeconds(opponent.graceEndsAtMs - performance.now()),
      })
    }
    return { kind: 'resumed', playerId: player.id, replaced }
  }

  // ─── Private: setup ────────────────────────────────────────────────

  private initPlayer(p: { id: string; ws: WebSocket | null; name?: string }): MatchPlayer {
    return {
      id: p.id,
      name: p.name ?? '',
      ws: p.ws,
      graceTimer: null,
      graceEndsAtMs: 0,
      state: createInitialState(this.modeDef),
      ackSeq: 0,
      recentClickTimestamps: [],
      stats: { totalClicks: 0, peakCps: 0, upgradesPurchased: [] },
      purchases: [],
      spyReport: null,
      purchaseSeq: 0,
      purchaseFeedSeq: null,
      attackEvents: [],
      pactBonuses: [],
      incomingAutoClicksPerSec: 0,
      resourceHistory: [],
    }
  }

  // ─── Private: game loop ────────────────────────────────────────────

  private beginGameLoop(): void {
    // Anchor the round end to a monotonic timestamp so the displayed timer can
    // never drift away from the authoritative round-end check, and so a system
    // wall-clock step can't make it jump.
    this.endAtMs = performance.now() + realTimeDelay(this.timeLeftSec * 1000)

    // The starting amounts, before any action: what a rewind reaching back
    // further than the round has run lands on.
    this.recordResourceHistory()

    // Tick: compute passive income, run bot, update timer, and end the round when
    // its time expires. Deriving the round end from the same `endAtMs` anchor that
    // drives the displayed timer (rather than a separate one-shot `setTimeout`)
    // keeps them from drifting apart — a separate timeout can fire up to a
    // second after the displayed clock already shows 0:00.
    this.tickTimer = setInterval(() => {
      if (this.paused) return
      this.tick++
      this.timeLeftSec = this.remainingSecFromAnchor()

      if (this.timeLeftSec <= 0) {
        this.endRound(this.timeExpiredReason)
        return
      }

      // Resolve what the pacts in force are worth *before* either player's
      // income moves, off both players' pact-free rates (see `syncPactBonuses`).
      // Sample first: everything that happened at the round time the last tick
      // reached — this tick's strikes, then the actions that arrived after it —
      // is in, and nothing of this tick yet.
      this.recordSamples()
      this.recordResourceHistory()
      this.syncPactBonuses()
      this.recordInbound()
      for (let i = 0; i < this.players.length; i++) {
        this.applyPassiveIncome(this.players[i], this.players[1 - i])
      }

      // Land any active attacks whose preparation has elapsed. Runs after passive
      // income advances `meta.gameSec` (so a strike due this tick fires) and before
      // the win check (so a stolen resource is reflected in the same tick).
      this.resolveDueAttacks()

      // After the strikes, so a report shows what they left behind.
      this.resolveSpies()

      // Bot decision (always player index 1)
      if (this.bot) {
        this.processBotActions()
      }

      this.checkTargetScoreReached()
    }, realTimeDelay(TICK_INTERVAL_MS))

    // Broadcast authoritative state to both clients
    this.broadcastTimer = setInterval(() => {
      this.broadcastState()
    }, realTimeDelay(BROADCAST_INTERVAL_MS))
  }

  /**
   * Reason reported when the round ends because its time expired.
   * Timed goals complete normally; capped goals (target-score / buy-upgrade)
   * hit their safety cap.
   */
  private get timeExpiredReason(): RoundEndReason {
    return this.goal.type === 'target-score' || this.goal.type === 'buy-upgrade'
      ? 'safety-cap'
      : 'complete'
  }

  /** Check if any player reached the target score (target-score goal only). */
  private checkTargetScoreReached(): void {
    if (this.goal.type !== 'target-score') return
    if (this.phase !== 'playing') return

    const target = this.goal.target
    const [p1, p2] = this.players
    const p1Hit = p1.state.score >= target
    const p2Hit = p2.state.score >= target

    if (p1Hit || p2Hit) {
      this.endRound('complete')
    }
  }

  // ─── Private: match log ────────────────────────────────────────────

  /**
   * Log what reaches each player from outside — the opponent's debuffs, cost
   * inflation and purchase locks, and the pacts in force — as this tick's
   * income is about to price it. Called after `syncPactBonuses`, before either
   * player's income moves, so a replay applying these before its own next
   * income tick prices that tick exactly as the server did. Not read-only: it
   * re-stamps the cost factors (`syncCostFactors`) so it logs current ones.
   */
  private recordInbound(): void {
    this.syncCostFactors()
    for (let i = 0; i < this.players.length; i++) {
      const player = this.players[i]
      const opponent = this.players[1 - i]
      const state = player.state
      this.recorder.inbound(i as Seat, readGameSec(state), {
        debuffs: collectEnemyDebuffs(opponent.state, this.modeDef),
        pactBonuses: player.pactBonuses.map((b) => ({ pact: b.pact, modifiers: [...b.modifiers] })),
        incomingCostFactors: state.incomingCostFactors ?? [],
        incomingPurchaseLocks: state.incomingPurchaseLocks ?? [],
        incomingRefundFactor: state.incomingRefundFactor ?? 1,
        pactCostFactors: state.pactCostFactors ?? [],
        autoClicksPerSec: player.incomingAutoClicksPerSec,
      })
    }
  }

  /** Sample both players' score and resources (once per round second). */
  private recordSamples(): void {
    for (let i = 0; i < this.players.length; i++) {
      const state = this.players[i].state
      this.recorder.sample(i as Seat, readGameSec(state), state)
    }
  }

  /**
   * Sample each player's stockpile into their {@link MatchPlayer.resourceHistory},
   * kept as far back as the *opponent's* rewinds reach at their current
   * `power` (see `revertReachSec`). Nothing is kept when they reach nowhere —
   * the mode has no rewind — so a mode without one pays nothing for it.
   *
   * Called at the start of the tick, beside {@link recordSamples}, so a sample
   * at round time `t` holds everything that happened at `t`: that tick's
   * strikes and the actions that arrived after it. A `power` raised mid-round
   * lengthens what is kept from then on; until the history has grown that far,
   * a rewind reads its oldest sample.
   */
  private recordResourceHistory(): void {
    for (let i = 0; i < this.players.length; i++) {
      const player = this.players[i]
      const keepSec = revertReachSec(this.players[1 - i].state, this.modeDef)
      if (keepSec <= 0) continue
      const { state } = player
      recordResourceSample(player.resourceHistory, readGameSec(state), state.resources, keepSec)
    }
  }

  /**
   * The finished match log, for both players' `ROUND_END`. Its length is the
   * round clock's, not the wall-clock `durationSec` the end screen shows: a
   * replay runs exactly the income ticks the round did.
   */
  private finishLog(reason: RoundEndReason, winner: 0 | 1 | 'draw'): MatchLog {
    const [p1, p2] = this.players
    return this.recorder.finish(
      { winner, reason, scores: [p1.state.score, p2.state.score] },
      [p1.state, p2.state],
      readGameSec(p1.state),
    )
  }

  // ─── Private: action processing ────────────────────────────────────

  /**
   * Stamp each player's incoming cost inflation, purchase locks and refund cut
   * from the *other* player's attacks in force (see `collectEnemyCostFactors`,
   * `collectEnemyPurchaseLocks` and `collectEnemyRefundFactor`), and the
   * discounts the pacts in force grant them (see `collectPactCostFactors`).
   *
   * Every price path — server validation, the client's optimistic purchase, the
   * card the player reads — resolves the factors off `PlayerState`, so this is
   * the one place they're computed. Called wherever a price is about to be
   * judged or shown: before an action batch is validated (actions arrive on
   * message receipt, not on the tick, so a tick-only stamp could validate a
   * purchase against factors up to one tick stale), before the bot's actions,
   * and before each broadcast. The lock rides the same stamp for the same
   * reason: a buy must be judged against the windows open *now*. So does the
   * refund cut, so a sell credits what the card quoted. So does the
   * pact discount: it hinges on the partner's level, which can change on any
   * message, and this is the one place that already handles that.
   */
  private syncCostFactors(): void {
    for (let i = 0; i < this.players.length; i++) {
      const player = this.players[i]
      const opponent = this.players[1 - i].state
      const incoming = collectEnemyCostFactors(opponent, this.modeDef)
      // Absent rather than empty when nothing is inflicted: the field is optional
      // on the wire, and the common case should carry no payload.
      if (incoming.length > 0) player.state.incomingCostFactors = incoming
      else delete player.state.incomingCostFactors
      const locks = collectEnemyPurchaseLocks(opponent, this.modeDef)
      if (locks.length > 0) player.state.incomingPurchaseLocks = locks
      else delete player.state.incomingPurchaseLocks
      const refundFactor = collectEnemyRefundFactor(opponent, this.modeDef)
      if (refundFactor < 1) player.state.incomingRefundFactor = refundFactor
      else delete player.state.incomingRefundFactor
      const discounts = collectPactCostFactors(player.state, opponent, this.modeDef)
      if (discounts.length > 0) player.state.pactCostFactors = discounts
      else delete player.state.pactCostFactors
    }
  }

  private processActions(player: MatchPlayer, actions: PlayerAction[], seq: number): void {
    this.syncCostFactors()
    for (const action of actions) {
      if (action.type === 'click') {
        if (!isClickUnlocked(player.state, this.modeDef)) continue
        if (!isValidClick(player.recentClickTimestamps)) {
          continue
        }
        this.applyClick(player, action.resource)
      } else if (action.type === 'buy' && action.upgradeId) {
        // Actions arrive unparsed: anything but a whole index in range fails
        // validation as `unknown`. Absent pays the first option.
        const option = action.costOption ?? 0
        if (!isValidPurchase(player.state, action.upgradeId, this.upgradeMap, this.modeDef, option))
          continue
        this.applyPurchase(player, action.upgradeId, option)
        if (this.checkBuyUpgradeWin(action.upgradeId, player)) break
      } else if (action.type === 'set_highlight' && action.highlight !== undefined) {
        // `null` is a real selection (release the highlight); only `undefined`
        // means the action carries none.
        this.applyHighlight(player, action.highlight)
      } else if (action.type === 'buy_generator' && action.generatorId) {
        if (!isValidGeneratorPurchase(player.state, action.generatorId, this.modeDef)) continue
        this.applyGeneratorPurchase(player, action.generatorId)
      } else if (action.type === 'sell_generator' && action.generatorId) {
        if (!isValidGeneratorSell(player.state, action.generatorId, this.modeDef)) continue
        applyGeneratorSell(player.state, action.generatorId, this.modeDef)
        this.logAction(player, { kind: 'sell_generator', generatorId: action.generatorId })
      } else if (action.type === 'activate_attack' && action.attackId) {
        if (!isValidAttackActivation(player.state, action.attackId, this.modeDef)) continue
        this.applyAttackActivation(player, action.attackId)
      } else if (action.type === 'activate_pact' && action.pactId) {
        if (!isValidPactActivation(player.state, action.pactId, this.modeDef)) continue
        applyPactActivation(player.state, action.pactId, this.modeDef)
        this.logAction(player, { kind: 'activate_pact', pactId: action.pactId })
        // So the clicks after it in this batch are paid at the window's rate, not the last
        // tick's — when the window opens at once. A window still preparing is in force
        // from the first tick that reaches its `opensAtSec`, like every bonus change.
        this.syncPactBonuses()
      } else if (action.type === 'send_spy') {
        if (spyBlockReason(player.state, this.modeDef) !== null) continue
        applySpySend(player.state, this.modeDef)
        this.logAction(player, { kind: 'send_spy' })
        // The first spy reports the purchases made since it left.
        if (hasEnemyDataAccess(player.state, this.modeDef, ENEMY_DATA_PURCHASES_KEY))
          player.purchaseFeedSeq ??= this.opponentOf(player).purchaseSeq
      }
    }
    player.ackSeq = seq
  }

  /** Returns true if this purchase ended the match via trophy — caller should stop processing further actions. */
  private checkBuyUpgradeWin(upgradeId: string, buyer: MatchPlayer): boolean {
    if (this.goal.type !== 'buy-upgrade') return false
    const def = this.upgradeMap.get(upgradeId)
    if (def?.goalType !== 'buy-upgrade') return false
    const winnerIdx = this.players[0] === buyer ? 0 : 1
    this.endRound('complete', winnerIdx)
    return true
  }

  /** Run the bot strategy for player index 1 and apply its actions. */
  private processBotActions(): void {
    this.syncCostFactors()
    const botPlayer = this.players[1]
    const tickSec = TICK_INTERVAL_MS / 1000
    const actions = this.bot!.decide(botPlayer.state, tickSec)

    for (const action of actions) {
      if (action.type === 'click') {
        if (!this.modeDef.clicksEnabled) continue
        // Track timestamp for accurate peakCps stat (bot skips isValidClick rate-limiting)
        const now = Date.now()
        const cutoff = now - realTimeDelay(1000)
        while (
          botPlayer.recentClickTimestamps.length > 0 &&
          botPlayer.recentClickTimestamps[0] < cutoff
        ) {
          botPlayer.recentClickTimestamps.shift()
        }
        botPlayer.recentClickTimestamps.push(now)
        this.applyClick(botPlayer, action.resource)
      } else if (action.type === 'buy') {
        const { upgradeId, costOption } = action
        if (!isValidPurchase(botPlayer.state, upgradeId, this.upgradeMap, this.modeDef, costOption))
          continue
        this.applyPurchase(botPlayer, upgradeId, costOption)
        if (this.checkBuyUpgradeWin(action.upgradeId, botPlayer)) break
      } else if (action.type === 'buy_generator') {
        if (!isValidGeneratorPurchase(botPlayer.state, action.generatorId, this.modeDef)) continue
        this.applyGeneratorPurchase(botPlayer, action.generatorId)
      } else if (action.type === 'activate_attack') {
        // The same gate a human's activation passes — the bot gets no shortcut.
        if (!isValidAttackActivation(botPlayer.state, action.attackId, this.modeDef)) continue
        this.applyAttackActivation(botPlayer, action.attackId)
      } else {
        // set_highlight — same validator as processActions, by construction now.
        this.applyHighlight(botPlayer, action.highlight)
      }
    }
  }

  /**
   * Resolve what the pacts in force are worth to each player this tick (plan
   * 42): assemble both players' snapshots — their state plus their **pact-free**
   * rates (own modifiers and the debuffs on them, nothing else) — then collect
   * each side's bonuses against the other's snapshot, cached on `MatchPlayer`
   * for the income tick, the click path and the broadcast.
   *
   * Pact-free rates are the rule that makes two rate-mirroring pacts a single
   * pass: if each read the other's *final* rate the answer would be a fixed
   * point. Reading "the enemy's own production" is explicit and one pass — see
   * `PartnerSnapshot`. Both snapshots are taken before either player's income
   * moves, so the two sides read the same instant.
   */
  private syncPactBonuses(): void {
    const mode = this.modeDef
    const [a, b] = this.players
    // The common case: nobody has signed anything, so skip both rate snapshots.
    if (
      pactsInForce(a.state, b.state, mode).length === 0 &&
      pactsInForce(b.state, a.state, mode).length === 0
    ) {
      // A player's own open windows are always in force, so no open window
      // anywhere means no gift anywhere either.
      for (const player of this.players) {
        player.pactBonuses = []
        player.incomingAutoClicksPerSec = 0
      }
      return
    }
    // The gift each side is receiving, judged on the giver's clock at the same
    // instant for both — reading it mid-tick, after one clock had advanced,
    // paid the two sides a different number of ticks for identical windows.
    for (let i = 0; i < this.players.length; i++) {
      this.players[i].incomingAutoClicksPerSec = collectPartnerAutoClicks(
        this.players[1 - i].state,
        mode,
      )
    }
    const snapshots = this.players.map((player, i): PartnerSnapshot => {
      const opponent = this.players[1 - i]
      return {
        state: player.state,
        rates: computePassiveRates(
          [
            ...collectModifiers(player.state, mode),
            ...resolveEnemyDebuffs(collectEnemyDebuffs(opponent.state, mode), player.state, mode),
          ],
          mode.resources,
        ),
      }
    })
    for (let i = 0; i < this.players.length; i++) {
      this.players[i].pactBonuses = collectPactBonuses(
        this.players[i].state,
        snapshots[1 - i],
        mode,
      )
    }
  }

  /**
   * The pact bonuses cached for `player`, resolved against them (a
   * highlight-factor bonus lands on whichever resource they hold right now) —
   * the pact half of every income figure, appended after the debuffs so a
   * `clickIncome` bonus scales the finished figure as a debuff does.
   */
  private pactModifiersFor(player: MatchPlayer): Modifier[] {
    if (player.pactBonuses.length === 0) return []
    return resolveEnemyDebuffs(pactModifiers(player.pactBonuses), player.state, this.modeDef)
  }

  private applyPassiveIncome(player: MatchPlayer, opponent: MatchPlayer): void {
    const tickSec = TICK_INTERVAL_MS / 1000
    // Advance the highlight battery first: its charge feeds the modifiers
    // collected below, so this tick's income must be priced off this tick's
    // charge (see `advanceHighlightBattery`).
    advanceHighlightBattery(player.state, this.modeDef, tickSec)
    const modifiers = this.incomeModifiersFor(player, opponent)
    applyPassiveTick(
      player.state,
      this.modeDef.resources,
      this.modeDef.scoreResource,
      modifiers,
      tickSec,
    )
    this.applyAutoClicks(player, modifiers, tickSec)
  }

  /**
   * Everything that prices `player`'s income right now: their own modifiers,
   * plus the offensive debuffs `opponent`'s attacks in force inflict (e.g. a
   * -10% wood-production attack), resolved against `player` — a
   * highlight-factor debuff lands on whichever resource they hold, and a
   * `clickIncome` debuff is tagged incoming so it orders after their own click
   * power — plus what the pacts in force are worth to them. One list for the
   * income tick, a click and an automatic click, so the three can't drift.
   */
  private incomeModifiersFor(player: MatchPlayer, opponent: MatchPlayer): Modifier[] {
    return [
      ...collectModifiers(player.state, this.modeDef),
      ...resolveEnemyDebuffs(
        collectEnemyDebuffs(opponent.state, this.modeDef),
        player.state,
        this.modeDef,
      ),
      ...this.pactModifiersFor(player),
    ]
  }

  /**
   * The automatic clicks per second `player` is receiving from the opponent's
   * pacts (cached by {@link syncPactBonuses}), for the wire — `undefined` when
   * none, or when `player` cannot click (the same gate {@link applyAutoClicks}
   * applies to the credit itself).
   */
  private incomingAutoClicks(player: MatchPlayer): number | undefined {
    if (!isClickUnlocked(player.state, this.modeDef)) return undefined
    const { incomingAutoClicksPerSec } = player
    return incomingAutoClicksPerSec > 0 ? incomingAutoClicksPerSec : undefined
  }

  /**
   * Credit the automatic clicks the opponent's open `partnerAutoClick` pacts
   * grant `player` this tick (the rate cached by {@link syncPactBonuses}):
   * `clicksPerSec × tickSec` clicks, each worth `player`'s own click income,
   * onto what they last clicked on (the score resource before their first
   * click). Nothing while `player` has not unlocked clicking — the gift has no
   * one to click for. Not a real click: `peakCps`, `totalClicks` and the rate
   * limit never see it.
   */
  private applyAutoClicks(
    player: MatchPlayer,
    modifiers: readonly Modifier[],
    tickSec: number,
  ): void {
    const clicksPerSec = player.incomingAutoClicksPerSec
    if (clicksPerSec <= 0 || !isClickUnlocked(player.state, this.modeDef)) return
    const income = computeClickIncome(modifiers) * clicksPerSec * tickSec
    const target = player.lastClickResource ?? this.modeDef.scoreResource
    creditResource(player.state, target, income, this.modeDef.scoreResource)
  }

  /**
   * Land every active attack whose preparation has elapsed this tick. For each
   * player, drain the pending strikes due at their current `meta.gameSec`,
   * resolve them against the opponent (moving the stolen resources / generator
   * copies, rewinding their stockpile from their `resourceHistory`, opening a
   * debuff window), and buffer an `outgoing`/`incoming` event
   * pair per result for the next broadcast.
   *
   * Also sweeps expired debuff windows off `activeDebuffs`. The collectors
   * already ignore an expired window at read time, so the sweep is hygiene —
   * it bounds the array and keeps the wire small — not correctness. Ordering
   * consequence, accepted: `applyPassiveIncome` runs before this in the tick and
   * reads the windows through that same filter, so a window is worth whole
   * ticks at `TICK_INTERVAL_MS` granularity, exactly as `prepareTimeSec` is.
   * Lifted `cooldowns` and closed `activePacts` windows are swept the same
   * way, for the same reason.
   */
  private resolveDueAttacks(): void {
    for (let i = 0; i < this.players.length; i++) {
      const attacker = this.players[i]
      const victim = this.players[1 - i]
      const gameSec = (attacker.state.meta.gameSec as number | undefined) ?? 0

      sweepDebuffWindows(attacker.state, gameSec)
      sweepCooldowns(attacker.state, gameSec)
      sweepPactWindows(attacker.state, gameSec)

      const due = dueAttacks(attacker.state, gameSec)
      if (due.length === 0) continue

      for (const pending of due) {
        const def = this.modeDef.attacks.find((a) => a.id === pending.attack)
        if (!def) continue
        // For the log: what a replay needs to re-size this strike's steals
        // under another balance — the attacker's power, what the victim holds
        // of each target before the strike takes it, and the attacker's room
        // under each limited generator target, which also caps the steal.
        const { power } = collectAttackParams(attacker.state, this.modeDef, def.id)
        const held: LoggedStrike['held'] = { resources: {}, generators: {} }
        const room: Record<string, number> = {}
        for (const steal of attackSteals(def, attacker.state, this.modeDef)) {
          if (steal.kind === 'resourceSteal') {
            held.resources[steal.resource] = victim.state.resources[steal.resource] ?? 0
            continue
          }
          held.generators[steal.generator] = victim.state.generators[steal.generator] ?? 0
          const gen = this.modeDef.generators.find((g) => g.id === steal.generator)
          const left = gen ? generatorRoom(attacker.state, this.modeDef, gen) : Infinity
          if (left !== Infinity) room[steal.generator] = left
        }
        const results = resolveAttackStrike(
          attacker.state,
          victim.state,
          def,
          this.modeDef,
          victim.resourceHistory,
        )
        this.recorder.strike(i as Seat, {
          t: gameSec,
          attack: pending.attack,
          power,
          held,
          ...(Object.keys(room).length > 0 ? { room } : {}),
        })
        // A steal the attacker's cap blocked moved nothing: it only explains a
        // miss to the attacker, so it is not an event of its own.
        const moved = results.filter((r) => r.kind !== 'no-room')
        const noRoom = results.flatMap((r) => (r.kind === 'no-room' ? [r.generator] : []))
        // Every landed active strike counts toward the `meta` prerequisites that
        // unlock defensive nodes, even one that moved nothing — being attacked
        // is what the gate asks about. A passive attack never passes through here.
        victim.state.meta[ATTACKS_SUFFERED_META_KEY] =
          ((victim.state.meta[ATTACKS_SUFFERED_META_KEY] as number | undefined) ?? 0) + 1
        if (moved.length === 0) {
          // The strike landed but moved nothing (the victim owned none of the
          // target, or the attacker had no room for it). Report it to both
          // sides: the attacker gets feedback that the attack fired, and why
          // when it was their cap, and the victim learns an attempt was made
          // even though nothing was lost.
          attacker.attackEvents.push({
            attack: pending.attack,
            direction: 'outgoing',
            kind: 'none',
            ...(noRoom.length > 0 ? { noRoom } : {}),
            t: gameSec,
          })
          victim.attackEvents.push({
            attack: pending.attack,
            direction: 'incoming',
            kind: 'none',
            t: gameSec,
          })
          continue
        }
        for (const result of moved) {
          // The same result, described once per side: `direction` is the only
          // field that differs, except that a highlight shift hides where the
          // victim's highlight landed from the attacker.
          const what =
            result.kind === 'resource'
              ? { kind: result.kind, resource: result.resource, amount: result.amount }
              : result.kind === 'generator'
                ? { kind: result.kind, generator: result.generator, count: result.count }
                : result.kind === 'revert'
                  ? {
                      kind: result.kind,
                      lookbackSec: result.lookbackSec,
                      lost: { ...result.lost },
                      gained: { ...result.gained },
                    }
                  : result.kind === 'highlight'
                    ? { kind: result.kind, to: result.to }
                    : { kind: result.kind, durationSec: result.durationSec }
          attacker.attackEvents.push({
            attack: pending.attack,
            direction: 'outgoing',
            ...(what.kind === 'highlight' ? { kind: what.kind } : what),
            t: gameSec,
          })
          victim.attackEvents.push({
            attack: pending.attack,
            direction: 'incoming',
            ...what,
            t: gameSec,
          })
        }
      }

      // Drop the resolved entries (identity-matched against the drained subset).
      attacker.state.pendingAttacks = attacker.state.pendingAttacks.filter((p) => !due.includes(p))
    }
  }

  private pause(): void {
    if (this.phase !== 'playing' || this.paused) return
    this.paused = true
    // Freeze the remaining time from the monotonic anchor. The tick stops
    // advancing the clock (and ending the round) while paused.
    this.timeLeftSec = this.remainingSecFromAnchor()
    this.broadcastState()
  }

  private unpause(): void {
    if (this.phase !== 'playing' || !this.paused) return
    this.paused = false
    if (this.timeLeftSec <= 0) {
      this.endRound(this.timeExpiredReason)
      return
    }
    // Re-anchor the round end to the remaining time; the tick resumes ending it.
    this.endAtMs = performance.now() + realTimeDelay(this.timeLeftSec * 1000)
    this.broadcastState()
  }

  private applyClick(player: MatchPlayer, resource?: string): void {
    // Update peak CPS first (recentClickTimestamps already pruned/pushed by
    // validation) and mirror it into player state so the modifier pipeline can
    // read it — e.g. a `relativeModifier` with `source: meta:peakCps` adds peak
    // CPS to click income.
    player.stats.peakCps = Math.max(player.stats.peakCps, player.recentClickTimestamps.length)
    player.state.meta.peakCps = player.stats.peakCps

    // The pact bonuses in the list are the ones cached by the last tick.
    const income = computeClickIncome(this.incomeModifiersFor(player, this.opponentOf(player)))

    // Credit the requested resource (defaults to score); only the score resource
    // contributes to score, matching passive income.
    const res =
      resource && this.modeDef.resources.includes(resource) ? resource : this.modeDef.scoreResource
    creditResource(player.state, res, income, this.modeDef.scoreResource)
    player.lastClickResource = res
    player.stats.totalClicks++
    this.recorder.click(this.seatOf(player), readGameSec(player.state), res)
  }

  private applyPurchase(player: MatchPlayer, upgradeId: string, costOption: number): void {
    applyPurchase(player.state, upgradeId, this.modeDef, costOption)
    player.stats.upgradesPurchased.push(upgradeId)
    this.recordPurchase(player, 'upgrade', upgradeId)
    // The first option is the default, so only another one is logged.
    this.logAction(player, { kind: 'buy', upgradeId, ...(costOption > 0 && { costOption }) })
  }

  private applyGeneratorPurchase(player: MatchPlayer, generatorId: string): void {
    applyGeneratorPurchase(player.state, generatorId, this.modeDef)
    this.recordPurchase(player, 'generator', generatorId)
    this.logAction(player, { kind: 'buy_generator', generatorId })
  }

  private applyAttackActivation(player: MatchPlayer, attackId: string): void {
    applyAttackActivation(player.state, attackId, this.modeDef)
    this.logAction(player, { kind: 'activate_attack', attackId })
  }

  /** Apply a highlight selection, logging it only when the game took it. */
  private applyHighlight(player: MatchPlayer, highlight: string | null): void {
    if (applyHighlightSelection(player.state, this.modeDef, highlight)) {
      this.logAction(player, { kind: 'set_highlight', highlight })
    }
  }

  /** Log an accepted action at `player`'s current round time. */
  private logAction(player: MatchPlayer, action: DistributiveOmit<LoggedAction, 't'>): void {
    this.recorder.action(this.seatOf(player), { ...action, t: readGameSec(player.state) })
  }

  private seatOf(player: MatchPlayer): Seat {
    return this.players[0] === player ? 0 : 1
  }

  /**
   * Append a purchase to the player's espionage log, stamped with round-elapsed
   * game seconds (`meta.gameSec`) and a monotonic per-player `seq`. The full
   * event (kind + abstract id) is kept; `opponentViewFor` redacts it per the
   * viewer's intel tier and forwards it once. The log is then trimmed by
   * {@link Match.capPurchaseLog} (which only drops already-forwarded entries); the
   * `seq` is never reset so a viewer's watermark stays correct as entries scroll off.
   */
  private recordPurchase(player: MatchPlayer, kind: 'upgrade' | 'generator', id: string): void {
    const t = (player.state.meta.gameSec as number | undefined) ?? 0
    player.purchases.push({ t, kind, id, seq: player.purchaseSeq++ })
    this.capPurchaseLog(player)
  }

  /**
   * Trim a player's purchase log back toward {@link PURCHASE_LOG_CAP}, but never
   * drop an event the opponent viewer hasn't been shown yet. The opponent is the
   * sole viewer of this log; everything with `seq >= viewer.purchaseFeedSeq` is
   * still owed (un-forwarded), so only forwarded entries below the watermark are
   * eligible to scroll off. A `null` watermark means the viewer never unlocked
   * the feed — on unlock it seeds to the current head, so nothing here is owed
   * and the log trims freely. This lets a burst larger than the cap between two
   * broadcasts grow the log transiently rather than silently lose events; the
   * next broadcast forwards them and the following trim reclaims the slack.
   *
   * With spies nothing bounds the wait for the next report, so there the cap is
   * firm: a report holds the latest {@link PURCHASE_LOG_CAP} purchases, which is
   * also all the viewer's feed keeps.
   */
  private capPurchaseLog(player: MatchPlayer): void {
    const log = player.purchases
    if (log.length <= PURCHASE_LOG_CAP) return
    let dropCount = log.length - PURCHASE_LOG_CAP
    const watermark = this.opponentOf(player).purchaseFeedSeq
    if (watermark !== null && !this.modeDef.spying) {
      // Don't trim into the un-forwarded tail (seq >= watermark).
      const firstUnforwarded = log.findIndex((p) => p.seq >= watermark)
      const droppable = firstUnforwarded === -1 ? log.length : firstUnforwarded
      dropCount = Math.min(dropCount, droppable)
    }
    if (dropCount > 0) log.splice(0, dropCount)
  }

  /** The other player — the sole viewer of `player`'s purchase log. */
  private opponentOf(player: MatchPlayer): MatchPlayer {
    return this.players[0] === player ? this.players[1] : this.players[0]
  }

  // ─── Private: broadcasting ─────────────────────────────────────────

  private broadcastState(): void {
    // Refresh each side's incoming cost inflation so the snapshot carries the
    // prices the client is about to quote and predict against.
    this.syncCostFactors()
    const [p1, p2] = this.players
    // Building an update drains events; an away player's are kept for their resume.
    if (!p1.graceTimer) this.send(p1, this.stateUpdateFor(p1, p2))
    if (!p2.graceTimer) this.send(p2, this.stateUpdateFor(p2, p1))
  }

  /**
   * `player`'s `STATE_UPDATE`, for the broadcast and for a player resuming.
   * Drains their pending attack events into it (a delta, sent once). The
   * caller syncs the cost factors first.
   */
  private stateUpdateFor(player: MatchPlayer, opponent: MatchPlayer): StateUpdateMessage {
    // Offensive debuffs each player's unlocked passive attacks inflict on the
    // other: the opponent's are sent so this player's client can render its
    // true (debuffed) rate — matching the same debuffs `applyPassiveIncome`
    // applies to real income — and this player's own fold into the opponent
    // view. Sent **unresolved** (see `resolveEnemyDebuffs`): the victim's
    // client resolves them against its own state, which both keeps it exact
    // across a mid-tick highlight switch and lets its UI tell a
    // highlight-factor debuff apart from a plain rate debuff in order to report it.
    const ownDebuffs = collectEnemyDebuffs(player.state, this.modeDef)
    const incomingDebuffs = collectEnemyDebuffs(opponent.state, this.modeDef)

    // Absent when empty so a quiet round carries no extra payload.
    const attackEvents = player.attackEvents.length ? player.attackEvents : undefined
    player.attackEvents = []

    return {
      type: 'STATE_UPDATE',
      tick: this.tick,
      ackSeq: player.ackSeq,
      player: player.state,
      opponent: this.opponentViewFor(player, opponent, ownDebuffs),
      debuffs: incomingDebuffs,
      attackEvents,
      // What the pacts in force are worth to this player, as cached by the
      // last tick — resolved here rather than on the client, which never sees
      // the enemy stats they read. Absent when nothing is in force.
      pactBonuses: player.pactBonuses.length ? player.pactBonuses : undefined,
      incomingAutoClicksPerSec: this.incomingAutoClicks(player),
      timeLeft: this.timeLeftSec,
      paused: this.paused,
    }
  }

  /**
   * Build the redacted opponent view for `viewer`: only the intel `viewer` has
   * unlocked via `accessEnemyData` — live, or as their last spy reported it in a
   * mode with spies. The opponent's upgrades/generators/meta are
   * never included, so a client can't read hidden data in devtools. Per-second
   * rates are computed here (the client can't derive them without the
   * opponent's full state) and included only for unlocked keys.
   *
   * Score is public for timed / target-score goals (it's the win condition and
   * shown live), and omitted for `buy-upgrade`, where it isn't shown.
   *
   * `viewerDebuffs` are the offensive modifiers `viewer` inflicts on `opponent`
   * (already computed by the caller for the `debuffs` field); folding them into
   * the spied rate makes it match the opponent's real, debuffed production.
   */
  private opponentViewFor(
    viewer: MatchPlayer,
    opponent: MatchPlayer,
    viewerDebuffs: Modifier[],
  ): OpponentView {
    const mode = this.modeDef
    const view: OpponentView = mode.spying
      ? this.deliverSpyReport(viewer)
      : this.collectIntel(viewer, opponent, viewerDebuffs)

    if (this.goal.type !== 'buy-upgrade') view.score = opponent.state.score

    this.projectIncomingAttacks(viewer, opponent, view)

    // The opponent's pacts that reach the viewer (mutual ones, and windows
    // carrying a gift) already show in the viewer's own income, so naming them
    // — and when an open window closes — reveals nothing new; their one-sided
    // pacts stay hidden.
    const windows = sharedPactWindows(opponent.state, mode)
    const shared = sharedPacts(opponent.state, mode, windows)
    if (shared.length > 0) view.pacts = shared
    if (windows.length > 0) view.pactWindows = windows

    return view
  }

  /**
   * Bring back the spies whose trip is over: each writes its sender's report
   * from the opponent as they stand now, with the data the sender has unlocked
   * by now. Purchases an earlier report could not deliver yet are kept.
   */
  private resolveSpies(): void {
    if (!this.modeDef.spying) return
    for (const player of this.players) {
      if (player.state.spyReturnsAtSec === undefined || isSpyOut(player.state)) continue
      delete player.state.spyReturnsAtSec
      const debuffs = collectEnemyDebuffs(player.state, this.modeDef)
      const intel = this.collectIntel(player, this.opponentOf(player), debuffs)
      const purchases = [...(player.spyReport?.purchases ?? []), ...(intel.purchases ?? [])]
      player.spyReport = {
        ...intel,
        ...(purchases.length > 0 ? { purchases } : {}),
        reportAtSec: readGameSec(player.state),
      }
    }
  }

  /** The viewer's last spy report as the start of their opponent view. */
  private deliverSpyReport(viewer: MatchPlayer): OpponentView {
    const report = viewer.spyReport
    if (!report) return { resources: {}, rates: {} }
    const { purchases: _sent, ...kept } = report
    viewer.spyReport = kept
    return { ...report }
  }

  /**
   * The opponent data `viewer` has unlocked, as it is right now. Consumes the
   * new purchases (see {@link projectPurchaseFeed}), so each call's result must
   * reach the viewer.
   */
  private collectIntel(
    viewer: MatchPlayer,
    opponent: MatchPlayer,
    viewerDebuffs: Modifier[],
  ): OpponentIntel {
    const mode = this.modeDef
    const view: OpponentIntel = { resources: {}, rates: {} }

    let rates: Record<string, number> | null = null
    for (const key of mode.resources) {
      const [amountKey, rateKey] = enemyDataKeysFor(key)
      if (hasEnemyDataAccess(viewer.state, mode, amountKey)) {
        view.resources[key] = opponent.state.resources[key] ?? 0
      }
      if (hasEnemyDataAccess(viewer.state, mode, rateKey)) {
        // Include the debuffs the *viewer* inflicts on the opponent so the spied
        // rate matches the opponent's real production, not an undebuffed figure.
        // Resolved against the opponent — they're the victim here.
        rates ??= computePassiveRates(
          [
            ...collectModifiers(opponent.state, mode),
            ...resolveEnemyDebuffs(viewerDebuffs, opponent.state, mode),
          ],
          mode.resources,
        )
        view.rates[key] = rates[key] ?? 0
      }
    }

    if (hasEnemyDataAccess(viewer.state, mode, ENEMY_DATA_CPS_KEY)) {
      const cps = opponent.state.meta.peakCps
      view.peakCps = typeof cps === 'number' ? cps : 0
    }

    if (hasEnemyDataAccess(viewer.state, mode, ENEMY_DATA_PURCHASES_KEY)) {
      this.projectPurchaseFeed(viewer, opponent, view)
    }

    if (hasEnemyDataAccess(viewer.state, mode, ENEMY_DATA_PERKS_KEY)) {
      view.perks = [...(opponent.state.perks ?? [])]
    }

    return view
  }

  /**
   * Warn `viewer` of the opponent's pending strikes their alert can see: each
   * one due within `perception / stealthPoints` seconds.
   * Unlike the purchase feed this is *state*, not
   * a delta: the full list of strikes in view goes out every broadcast
   * and the client replaces, never accumulates — so no watermark, no per-viewer
   * bookkeeping. `readyAtSec` is on the attacker's clock, which advances in
   * lockstep with the viewer's (one tick loop), so the viewer counts down
   * against its own `meta.gameSec`. The attack id is included only with a
   * reveal grant. Absent when empty, like every other optional view field.
   */
  private projectIncomingAttacks(
    viewer: MatchPlayer,
    opponent: MatchPlayer,
    view: OpponentView,
  ): void {
    const alert = collectAttackAlert(viewer.state, this.modeDef)
    if (alert.perception <= 0) return
    const gameSec = (opponent.state.meta.gameSec as number | undefined) ?? 0
    const soon = incomingAttacksWithin(opponent.state, gameSec, alert)
    if (soon.length === 0) return
    view.incomingAttacks = soon.map((p) =>
      alert.revealAttack
        ? { readyAtSec: p.readyAtSec, attack: p.attack }
        : { readyAtSec: p.readyAtSec },
    )
  }

  /**
   * Forward the opponent's *new* purchases to `viewer`'s espionage feed — each
   * event exactly once. The viewer accumulates the feed client-side, so we send
   * only events past their watermark rather than re-sending the whole log.
   *
   * The first time the feed is accessed (`purchaseFeedSeq === null`), the
   * watermark is seeded to the opponent's current head and nothing is emitted —
   * this is what makes the feed non-retroactive: purchases made before the
   * viewer unlocked are never revealed, with no clock comparison. Thereafter
   * only `seq >= watermark` events are sent, redacted per the viewer's intel tier
   * (see {@link redactPurchase}), and the watermark advances to the head. The
   * delta is attached only when non-empty, so a steady state with no new
   * purchases carries no `purchases` field at all.
   */
  private projectPurchaseFeed(
    viewer: MatchPlayer,
    opponent: MatchPlayer,
    view: OpponentIntel,
  ): void {
    const head = opponent.purchaseSeq // next seq to be assigned == one past the latest
    if (viewer.purchaseFeedSeq === null) {
      viewer.purchaseFeedSeq = head
      return
    }
    const watermark = viewer.purchaseFeedSeq
    if (head === watermark) return
    const mode = this.modeDef
    const showKind = hasEnemyDataAccess(viewer.state, mode, ENEMY_DATA_PURCHASE_KIND_KEY)
    const showUpgradeId = hasEnemyDataAccess(viewer.state, mode, ENEMY_DATA_PURCHASE_UPGRADE_KEY)
    const showGeneratorId = hasEnemyDataAccess(
      viewer.state,
      mode,
      ENEMY_DATA_PURCHASE_GENERATOR_KEY,
    )
    const delta = opponent.purchases
      .filter((p) => p.seq >= watermark)
      .map((p) => redactPurchase(p, showKind, showUpgradeId, showGeneratorId))
    viewer.purchaseFeedSeq = head
    if (delta.length > 0) view.purchases = delta
  }

  /**
   * Final scores for a ROUND_END message addressed to the player whose score is
   * `playerScore`. The opponent's score is omitted for `buy-upgrade` goals, where
   * it's irrelevant to the result and never revealed.
   */
  private finalScoresFor(
    playerScore: number,
    opponentScore: number,
  ): { player: number; opponent?: number } {
    return this.goal.type === 'buy-upgrade'
      ? { player: playerScore }
      : { player: playerScore, opponent: opponentScore }
  }

  // ─── Private: ending ───────────────────────────────────────────────

  private endRound(reason: RoundEndReason = 'complete', winnerPlayerIdx?: 0 | 1): void {
    if (this.phase === 'ended') return
    this.phase = 'ended'
    this.clearTimers()
    const durationSec = this.elapsedSec()

    const [p1, p2] = this.players
    // Discard any attacks still preparing — the round is over, so they never
    // land — and close any open debuff window and cooldown with them.
    p1.state.pendingAttacks = []
    p2.state.pendingAttacks = []
    delete p1.state.activeDebuffs
    delete p2.state.activeDebuffs
    delete p1.state.cooldowns
    delete p2.state.cooldowns
    delete p1.state.activePacts
    delete p2.state.activePacts
    let winnerForP1: MatchWinner
    let winnerForP2: MatchWinner
    let winnerSeat: 0 | 1 | 'draw'
    if (winnerPlayerIdx !== undefined) {
      // Explicit winner override (e.g., buy-upgrade trophy purchase).
      winnerForP1 = winnerPlayerIdx === 0 ? 'player' : 'opponent'
      winnerForP2 = winnerPlayerIdx === 1 ? 'player' : 'opponent'
      winnerSeat = winnerPlayerIdx
    } else {
      // Score-based derivation (timed, target-score, buy-upgrade safety-cap).
      const tie = p1.state.score === p2.state.score
      const p1Wins = p1.state.score > p2.state.score
      winnerForP1 = tie ? 'draw' : p1Wins ? 'player' : 'opponent'
      winnerForP2 = tie ? 'draw' : p1Wins ? 'opponent' : 'player'
      winnerSeat = tie ? 'draw' : p1Wins ? 0 : 1
    }
    const log = this.finishLog(reason, winnerSeat)

    this.sendRoundEnd(p1, {
      type: 'ROUND_END',
      matchId: this.id,
      winner: winnerForP1,
      reason,
      finalScores: this.finalScoresFor(p1.state.score, p2.state.score),
      durationSec,
      stats: p1.stats,
      log,
    })

    this.sendRoundEnd(p2, {
      type: 'ROUND_END',
      matchId: this.id,
      winner: winnerForP2,
      reason,
      finalScores: this.finalScoresFor(p2.state.score, p1.state.score),
      durationSec,
      stats: p2.stats,
      log,
    })

    this.onEndCallback?.()
  }

  private forfeit(playerId: string): void {
    if (this.phase === 'ended') return
    this.phase = 'ended'
    this.clearTimers()

    const durationSec = this.elapsedSec()
    const winnerIdx = this.players[0].id === playerId ? 1 : 0
    const winner = this.players[winnerIdx]
    const loser = this.players[1 - winnerIdx]
    const log = this.finishLog('forfeit', winnerIdx)

    this.sendRoundEnd(winner, {
      type: 'ROUND_END',
      matchId: this.id,
      winner: 'player',
      reason: 'forfeit',
      finalScores: this.finalScoresFor(winner.state.score, loser.state.score),
      durationSec,
      stats: winner.stats,
      log,
    })

    this.onEndCallback?.()
  }

  /**
   * Game seconds the round has run so far (0 until the countdown ends).
   * `timeLeftSec` is only refreshed by the tick (and frozen by `pause()`), so
   * while the clock is running read the monotonic anchor directly — a quit,
   * forfeit or target-score finish between ticks would otherwise be short by
   * up to one tick. The callers flip `phase` to 'ended' before building the
   * ROUND_END, so key off the anchor (set when the countdown ends) rather
   * than the phase. Read once per round end so both players get the same
   * value — two reads would straddle a clock step. Rounded to the
   * millisecond so float noise (5.000000000000004) can't tip the end
   * screen's whole-second readout up by one.
   */
  private elapsedSec(): number {
    const clockRunning = this.endAtMs > 0 && !this.paused
    const left = clockRunning ? this.remainingSecFromAnchor() : this.timeLeftSec
    return Math.max(0, Math.round((this.initialSec - left) * 1000) / 1000)
  }

  /** Game seconds left per the monotonic anchor, clamped at zero. */
  private remainingSecFromAnchor(): number {
    return Math.max(0, elapsedGameSeconds(this.endAtMs - performance.now()))
  }

  private clearTimers(): void {
    if (this.perkTimer) clearTimeout(this.perkTimer)
    this.perkTimer = null
    for (const player of this.players) {
      if (player.graceTimer) clearTimeout(player.graceTimer)
      player.graceTimer = null
    }
    if (this.tickTimer) clearInterval(this.tickTimer)
    if (this.broadcastTimer) clearInterval(this.broadcastTimer)
    this.tickTimer = null
    this.broadcastTimer = null
  }

  // ─── Private: send ─────────────────────────────────────────────────

  /** Send a seat its `ROUND_END`, keeping it for a resume after the round. */
  private sendRoundEnd(player: MatchPlayer, msg: RoundEndMessage): void {
    this.roundEnds[this.seatOf(player)] = msg
    this.send(player, msg)
  }

  private send(player: MatchPlayer, msg: ServerMessage): void {
    if (player.ws?.readyState === WebSocket.OPEN) {
      player.ws.send(JSON.stringify(msg))
    }
  }
}
