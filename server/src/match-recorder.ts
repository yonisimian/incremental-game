import type {
  ClickBucket,
  GameMode,
  Goal,
  InboundChange,
  LoggedAction,
  LoggedStrike,
  MatchLog,
  MilestoneRaces,
  PlayerLog,
  PlayerState,
} from '@game/shared'

/** A seat index: player 1 is `0`, player 2 is `1`. */
export type Seat = 0 | 1

/** Everything an {@link InboundChange} can carry but race results (see `races`), all fields present. */
export type InboundState = Required<Omit<InboundChange, 't' | 'races'>>

const INBOUND_FIELDS = [
  'debuffs',
  'pactBonuses',
  'incomingCostFactors',
  'incomingPurchaseLocks',
  'incomingRefundFactor',
  'pactCostFactors',
  'autoClicksPerSec',
] as const satisfies readonly (keyof InboundState)[]

/** What reaches a player before anything has: no debuffs, gifts or factors. */
const NOTHING_INBOUND: InboundState = {
  debuffs: [],
  pactBonuses: [],
  incomingCostFactors: [],
  incomingPurchaseLocks: [],
  incomingRefundFactor: 1,
  pactCostFactors: [],
  autoClicksPerSec: 0,
}

/**
 * Records one match for its {@link MatchLog}: both players' accepted actions
 * and clicks, the strikes each launched, what reached each from outside, and
 * a score sample per round second. It only observes — `Match` calls it after
 * deciding what happens, and nothing reads it back until the round ends.
 */
export class MatchRecorder {
  private readonly players: [PlayerLog, PlayerLog]
  /** Each field's last recorded value per seat, serialized, to log changes only. */
  private readonly lastInbound: [Map<string, string>, Map<string, string>]
  /** The last whole round second sampled per seat (`-1` before the first). */
  private readonly lastSampleSec: [number, number] = [-1, -1]

  constructor(
    private readonly mode: GameMode,
    private readonly matchId: string,
    private readonly goal: Goal,
    bots: readonly [boolean, boolean],
  ) {
    this.players = [emptyPlayerLog(bots[0]), emptyPlayerLog(bots[1])]
    const nothing = new Map(INBOUND_FIELDS.map((f) => [f, JSON.stringify(NOTHING_INBOUND[f])]))
    this.lastInbound = [new Map(nothing), new Map(nothing)]
  }

  /** The perks a player starts the round with; none leaves the field out. */
  perks(seat: Seat, perks: readonly string[]): void {
    if (perks.length > 0) this.players[seat].perks = [...perks]
  }

  /** An action the server accepted and applied. */
  action(seat: Seat, action: LoggedAction): void {
    this.players[seat].actions.push(action)
  }

  /** One accepted click, applied at round time `t`. */
  click(seat: Seat, t: number, resource: string): void {
    const clicks = this.players[seat].clicks
    // Fold into this tick's bucket for the resource. Buckets for one tick are
    // contiguous (time only moves forward), so scan back only while `t` holds.
    for (let i = clicks.length - 1; i >= 0 && clicks[i].t === t; i--) {
      if (clicks[i].resource === resource) {
        clicks[i].count++
        return
      }
    }
    const bucket: ClickBucket = { t, resource, count: 1 }
    clicks.push(bucket)
  }

  /** A strike `seat` launched, as it resolved. */
  strike(seat: Seat, strike: LoggedStrike): void {
    this.players[seat].strikes.push(strike)
  }

  /**
   * What reaches `seat` from outside at round time `t`. Records only the
   * fields that changed since the last call, so a quiet round logs nothing.
   */
  inbound(seat: Seat, t: number, now: InboundState): void {
    const last = this.lastInbound[seat]
    const change: InboundChange = { t }
    let changed = false
    for (const field of INBOUND_FIELDS) {
      const serialized = JSON.stringify(now[field])
      if (last.get(field) === serialized) continue
      last.set(field, serialized)
      // A copy, so later mutation of the match state can't reach the log.
      Object.assign(change, { [field]: JSON.parse(serialized) as unknown })
      changed = true
    }
    if (changed) this.players[seat].inbound.push(change)
  }

  /**
   * `seat`'s settled race milestones at round time `t`, logged whole each time
   * they change: a replay has no opponent to race against.
   */
  races(seat: Seat, t: number, races: MilestoneRaces): void {
    this.players[seat].inbound.push({ t, races: { won: [...races.won], lost: [...races.lost] } })
  }

  /** Sample `seat`'s score once per whole round second. */
  sample(seat: Seat, t: number, state: Readonly<PlayerState>): void {
    const sec = Math.floor(t)
    if (sec <= this.lastSampleSec[seat]) return
    this.lastSampleSec[seat] = sec
    // Only a reference to compare a replay against; full float precision is wasted bytes.
    this.players[seat].samples.push({ t, score: Number(state.score.toPrecision(6)) })
  }

  /**
   * The finished log, `finalSec` long on the round clock. Ends each player's
   * samples with their final state, unrounded, so the last point is exactly
   * the score the round was decided on.
   */
  finish(
    result: MatchLog['result'],
    finalStates: readonly [Readonly<PlayerState>, Readonly<PlayerState>],
    finalSec: number,
  ): MatchLog {
    for (const seat of [0, 1] as const) {
      // Replace a sample taken earlier in the same instant: clicks and buys can
      // land after the tick that sampled it.
      const samples = this.players[seat].samples
      if (samples.at(-1)?.t === finalSec) samples.pop()
      samples.push({ t: finalSec, score: finalStates[seat].score })
    }
    return {
      version: 1,
      mode: this.mode,
      matchId: this.matchId,
      goal: this.goal,
      durationSec: finalSec,
      result,
      players: this.players,
    }
  }
}

function emptyPlayerLog(bot: boolean): PlayerLog {
  return { bot, actions: [], clicks: [], strikes: [], inbound: [], samples: [] }
}
