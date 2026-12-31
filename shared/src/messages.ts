import type { Modifier } from './modifiers/types.js'
import type { MatchLog } from './match-log.js'
import type { PactBonus } from './pacts.js'
import type { PerkPickSettings } from './perk-pick.js'
import type {
  ActivePact,
  GameMode,
  Goal,
  GoalChoice,
  MatchWinner,
  QuickGoal,
  PlayerAction,
  PlayerState,
} from './types.js'

// ─── Client → Server ────────────────────────────────────────────────

/** Batched player actions sent from client to server. */
export interface ActionBatchMessage {
  type: 'ACTION_BATCH'
  /** Monotonically increasing sequence number per client. */
  seq: number
  actions: PlayerAction[]
}

/**
 * Sent by client to enter the quick-match queue. Sent again while queued, it
 * changes the wanted goal (the name and the place in the queue stay).
 */
export interface QuickMatchMessage {
  type: 'QUICK_MATCH'
  /** Player's chosen display name (may be empty). */
  name: string
  /** The goal to pair on; absent or unknown means `random` (any goal). */
  goal?: QuickGoal
  /**
   * A random id the client picks for this stay in the queue. A `QUICK_MATCH`
   * with the ticket of an entry another connection holds replaces that entry:
   * it is the same tab, back on a new connection before the server noticed the
   * old one drop, and must not be paired with itself.
   */
  ticket?: string
}

/** Sent by client to create a new room. */
export interface RoomCreateMessage {
  type: 'ROOM_CREATE'
  /** Player's chosen display name (may be empty). */
  name: string
}

/** Sent by client to join an existing room by code. */
export interface RoomJoinMessage {
  type: 'ROOM_JOIN'
  /** 6-character room code (case-insensitive). */
  code: string
  /** Player's chosen display name (may be empty). */
  name: string
}

/** Sent while the browse screen is open: asks for the public rooms (`ROOM_LIST`). */
export interface RoomBrowseMessage {
  type: 'ROOM_BROWSE'
}

/** Sent by the room creator to change settings. */
export interface RoomUpdateMessage {
  type: 'ROOM_UPDATE'
  mode?: GameMode
  goal?: GoalChoice
  /** Perk pick settings to change; the server ignores bad fields and clamps the rest. */
  perkPick?: Partial<PerkPickSettings>
  /** Whether the room is listed under Browse rooms. */
  visibility?: RoomVisibility
}

/**
 * Sent by a client during the perk pick (after `PERK_OFFER`): the perks it
 * keeps. Exactly `pick` distinct perks from the offer, else ignored; only the
 * first valid pick counts.
 */
export interface PerkPickMessage {
  type: 'PERK_PICK'
  perks: string[]
}

/**
 * Sent by a client on every change to its selection before it confirms: up to
 * `pick` perks from the offer. At the deadline the server keeps it, topped up
 * at random, so what the screen shows is what the player gets.
 */
export interface PerkSelectMessage {
  type: 'PERK_SELECT'
  perks: string[]
}

/** Sent by the room creator to start the match once the second player is in. */
export interface RoomStartMessage {
  type: 'ROOM_START'
}

/** Sent by client to voluntarily quit the current match, room, or queue. */
export interface QuitMessage {
  type: 'QUIT'
}

/** Sent by client to pause the current match. */
export interface PauseMessage {
  type: 'PAUSE'
}

/** Sent by client to resume the current match after a pause. */
export interface UnpauseMessage {
  type: 'UNPAUSE'
}

/** Sent by client while in queue or room to request a bot opponent. */
export interface BotRequestMessage {
  type: 'BOT_REQUEST'
}

/**
 * Sent by client on end screen to request a rematch with the same opponent.
 * Once both ask: a room match reopens its room (`ROOM_CREATED`/`ROOM_JOINED`)
 * for the host to start again; a quick match starts straight away. Either way
 * the settings come from the server's record of the match.
 */
export interface RematchMessage {
  type: 'REMATCH'
  /** Player's display name. */
  name: string
  /** Match ID from the just-finished match (pairs only the same two players). */
  matchId: string
  /**
   * This player's seat token from that match's `ROUND_START`. Survives a
   * reconnect (unlike the player id), so a room's host keeps the host seat.
   */
  seatToken: string
}

/**
 * Sent by a client that lost its connection mid-match (a reload, a dropped
 * network) to take its seat back. Answered with `MATCH_RESUMED` (or, during
 * the perk pick, `PERK_OFFER`; after the round, its `ROUND_END`), else
 * `RESUME_FAILED`.
 */
export interface ResumeMessage {
  type: 'RESUME'
  matchId: string
  /** The seat token from the match's `PERK_OFFER` / `ROUND_START`. */
  seatToken: string
}

/**
 * Sent by a client whose connection dropped while in a room, to take its seat
 * back within the reconnect grace. Answered like the seat was first taken
 * (`ROOM_CREATED` for the host, `ROOM_JOINED` for the guest), else
 * `ROOM_ERROR` `seat_lost`.
 */
export interface RoomResumeMessage {
  type: 'ROOM_RESUME'
  code: string
  /** The seat token from the room's `ROOM_CREATED` / `ROOM_JOINED`. */
  seatToken: string
}

export type ClientMessage =
  | ResumeMessage
  | RoomResumeMessage
  | ActionBatchMessage
  | QuickMatchMessage
  | RoomCreateMessage
  | RoomJoinMessage
  | RoomBrowseMessage
  | RoomUpdateMessage
  | RoomStartMessage
  | QuitMessage
  | PauseMessage
  | UnpauseMessage
  | BotRequestMessage
  | RematchMessage
  | PerkPickMessage
  | PerkSelectMessage

// ─── Server → Client ────────────────────────────────────────────────

/**
 * A single opponent purchase, surfaced in the espionage feed (`accessEnemyData:
 * purchases`). Detail is gated by tier: the base `purchases` grant reveals only
 * that *something* was bought and when (`t`), so `kind`/`id` are omitted to keep
 * the opponent's tree hidden in devtools. Deeper espionage tiers (planned
 * `e-p-u` / `e-p-g`) add `kind` and `id`; the client resolves `id` → name /
 * description from the mode flavor (the server never sends display strings).
 */
export interface PurchaseEvent {
  /** Round-elapsed game seconds when the purchase happened (mirrors `meta.gameSec`). */
  t: number
  /** What was bought — present only for tiers that reveal purchase kind. */
  kind?: 'upgrade' | 'generator'
  /** Abstract upgrade/generator id — present only for tiers that reveal detail. */
  id?: string
}

/**
 * A single attack strike that landed, surfaced to *both* players since a theft
 * is directly observable (the victim sees their stockpile or generator count
 * drop). `direction` is relative to the receiving player: `outgoing` = one of
 * your attacks struck the opponent, `incoming` = the opponent's attack struck
 * you. The client resolves `attack` → name / icon from the mode flavor (the
 * server never sends display strings) and shows a toast; `kind` says what moved
 * so the toast can read "Stole 50 🪵" or "Stole ×2 🪚". A strike that moved
 * nothing (the victim owned none of the target) is reported to *both* sides as a
 * `none` event — `outgoing` to the attacker, `incoming` to the victim — so a
 * fired attack always yields feedback and the target learns of the attempt.
 */
export type AttackEvent =
  | ResourceAttackEvent
  | GeneratorAttackEvent
  | RevertAttackEvent
  | HighlightAttackEvent
  | DebuffAttackEvent
  | MissedAttackEvent

/** Fields every strike event carries, whatever it moved. */
interface AttackEventBase {
  /** Abstract attack id (matches `AttackDefinition.id`) — resolved to flavor client-side. */
  attack: string
  /** Whose strike this was, relative to the receiving player. */
  direction: 'outgoing' | 'incoming'
  /** Round-elapsed game seconds when the strike landed (mirrors `meta.gameSec`). */
  t: number
}

/** A stockpile theft. */
export interface ResourceAttackEvent extends AttackEventBase {
  kind: 'resource'
  /** Abstract resource id that was moved. */
  resource: string
  /** How much of `resource` the strike moved. */
  amount: number
}

/** A generator theft — copies changed owner, along with their production. */
export interface GeneratorAttackEvent extends AttackEventBase {
  kind: 'generator'
  /** Abstract generator id whose copies moved. */
  generator: string
  /** How many copies the strike moved. */
  count: number
}

/**
 * A rewind of the victim's stockpile — every resource went back to exactly what
 * it held `lookbackSec` seconds before the strike, down or up. One event per
 * rewind, however many resources moved; nothing went to the attacker.
 */
export interface RevertAttackEvent extends AttackEventBase {
  kind: 'revert'
  /** How far back the stockpile went, in game seconds. */
  lookbackSec: number
  /** How much of each resource the rewind took (only those that fell). */
  lost: Record<string, number>
  /** How much of each resource the rewind gave back (only those that rose). */
  gained: Record<string, number>
}

/**
 * A strike that moved the victim's highlight (see `shiftHighlight`). The
 * victim's own snapshot already carries the new highlight; this tells both
 * sides that it happened.
 */
export interface HighlightAttackEvent extends AttackEventBase {
  kind: 'highlight'
  /**
   * Incoming only: abstract resource id the victim highlights now. Withheld
   * from the attacker, since it would reveal what the victim highlighted.
   */
  to?: string
}

/**
 * A strike that opened a debuff window — the attack's debuff effects apply to
 * the victim for `durationSec` game seconds from `t`. Emitted once per strike
 * however many debuff effects the attack carries, since they share one window.
 * A window that opens is never a miss, so it never coexists with `kind: 'none'`
 * for the same strike.
 */
export interface DebuffAttackEvent extends AttackEventBase {
  kind: 'debuff'
  /** How long the window stays open, in game seconds. */
  durationSec: number
}

/**
 * A strike that landed but moved nothing — the victim held none of the target
 * resource or generator, or a rewind found them holding just what they held
 * back then. Emitted to *both* sides (`outgoing` to the attacker,
 * `incoming` to the victim) so a fired attack always produces feedback and the
 * target learns an attempt was made against it, even though nothing was lost.
 */
export interface MissedAttackEvent extends AttackEventBase {
  kind: 'none'
  /**
   * Outgoing only: generators the victim had copies of that the strike could
   * not take, because the attacker already holds as many as the generator's
   * limit allows. Absent when nothing was blocked that way, which is the usual
   * "nothing to steal".
   */
  noRoom?: string[]
}

/**
 * An enemy active strike close enough for the receiving player's alert to see:
 * due within `perception / stealthPoints` seconds. Present only while the
 * viewer has perception and at least one pending enemy strike is that close — the *full current list*
 * every broadcast, not a delta: a countdown is re-derived from state, never
 * accumulated, so the client replaces its list from each snapshot.
 */
export interface IncomingAttack {
  /**
   * The attacker's `meta.gameSec` at which the strike lands. Both players' game
   * clocks advance in lockstep (one tick loop, one `tickSec`, one pause), so the
   * viewer counts down against its *own* `meta.gameSec` — exactly as the
   * attacker's own card does. Stable across broadcasts, so it also serves as the
   * entry's identity for toast de-duplication.
   */
  readyAtSec: number
  /**
   * Abstract attack id, resolved to a name / icon client-side — present only
   * when the viewer's alert grants `revealAttack`. Without it the warning says
   * only that *something* is coming.
   */
  attack?: string
}

/**
 * A redacted projection of the opponent's state — only the intel the receiving
 * player has unlocked. Unlike `PlayerState`, the opponent's upgrades, generators,
 * and meta are never sent (so they can't be read in devtools); each broadcast
 * carries only the values the viewer's `accessEnemyData` upgrades grant.
 */
export interface OpponentView {
  /**
   * The opponent's score. Public for timed / target-score goals (the win
   * condition, shown live); omitted for `buy-upgrade`, where score is neither
   * the win condition nor displayed.
   */
  score?: number
  /** Opponent stockpiles, keyed by resource — only keys the viewer has unlocked. */
  resources: Record<string, number>
  /** Opponent per-second production, keyed by resource — only unlocked keys. */
  rates: Record<string, number>
  /** Opponent's peak clicks-per-second; present only if the viewer unlocked CPS intel. */
  peakCps?: number
  /**
   * The perks the opponent took before the round (abstract ids, resolved to a
   * name / icon client-side); present only if the viewer unlocked perk intel
   * (`accessEnemyData: perks`). Empty when the opponent holds none.
   */
  perks?: string[]
  /**
   * Opponent purchases observed since the *previous* update — a delta, not the
   * full log (oldest first). Present only if the viewer unlocked purchase intel
   * (`accessEnemyData: purchases`) and at least one new purchase occurred; each
   * event is sent exactly once and the client accumulates them into its own
   * feed. Purchases made before the unlock are never sent — never retroactive.
   */
  purchases?: PurchaseEvent[]
  /**
   * The opponent's pending strikes close enough for the viewer's alert to see
   * (see {@link IncomingAttack}). Absent when the viewer has no perception or
   * no strike is that close. The one deliberate leak of the
   * opponent's `pendingAttacks`, gated by an upgrade the *victim* buys.
   */
  incomingAttacks?: IncomingAttack[]
  /**
   * The opponent's pacts that reach the viewer — unlocked *mutual* passive
   * pacts, and open active-pact windows that are mutual or carry a gift (e.g.
   * `partnerAutoClick`). Absent when none. Only ids of pacts that already
   * affect the viewer are sent; a one-sided pact the opponent holds is never
   * revealed. The client resolves an id to its flavor and pairs it with the
   * matching `pactBonuses` entry for the relations panel; a new id is the
   * "signed by the enemy" toast.
   */
  pacts?: string[]
  /**
   * Closing times of the active-pact windows among {@link pacts}, on the
   * shared round clock (`meta.gameSec`), so the viewer can count down a treaty
   * they did not sign. Absent when none is open.
   */
  pactWindows?: ActivePact[]
}

/** Periodic authoritative state snapshot. */
export interface StateUpdateMessage {
  type: 'STATE_UPDATE'
  /** Server tick counter (monotonically increasing). */
  tick: number
  /** Highest client ACTION_BATCH seq the server has processed. */
  ackSeq: number
  /** The receiving player's own state. */
  player: PlayerState
  /** A redacted view of the opponent — only the intel the viewer has unlocked. */
  opponent: OpponentView
  /**
   * Offensive modifiers the opponent's unlocked passive attacks currently
   * inflict on the receiving player (e.g. a -10% wood-production debuff). Absent
   * when none are active. The client merges these into its own production-rate
   * computation so the header shows the true (debuffed) rate, matching the
   * server-side income the player actually accrues.
   */
  debuffs?: Modifier[]
  /**
   * Attack strikes that landed since the *previous* update — a delta, not the
   * full log (oldest first). Absent when none landed. Includes both the viewer's
   * own strikes (`outgoing`) and strikes against them (`incoming`); each event
   * is sent exactly once and the client turns it into a transient toast.
   */
  attackEvents?: AttackEvent[]
  /**
   * What each pact in force is worth to the receiving player right now,
   * resolved server-side (the enemy stats it reads are never sent). Absent
   * when none. Merged into the client's rate and click income like `debuffs`
   * (and, like them, still carrying the virtual `highlightFactor` target for
   * `resolveEnemyDebuffs` to translate), and listed per pact by the relations
   * panel. The one deliberate leak: `value / perUnit` recovers the stat — a
   * trade route shows you how much timber crosses it.
   */
  pactBonuses?: PactBonus[]
  /**
   * Automatic clicks per second the opponent's open `partnerAutoClick` pacts
   * are granting the receiving player (see `collectPartnerAutoClicks`). Absent
   * when none, and when the receiver has not unlocked clicking (the gift has
   * no one to click for). The income itself arrives in `player.resources`.
   */
  incomingAutoClicksPerSec?: number
  /** Seconds remaining in the round. */
  timeLeft: number
  /** Whether the server has paused the current match. */
  paused: boolean
}

/** Sent when a match begins (after matchmaking). */
export interface RoundStartMessage {
  type: 'ROUND_START'
  matchId: string
  /** Secret token for this player's seat, echoed back in `REMATCH`. */
  seatToken: string
  /** Game configuration for this round. */
  config: {
    mode: GameMode
    goal: Goal
  }
  /** Opponent's display name (may be empty). */
  opponentName: string
  /** Whether the opponent is a bot (pause is only allowed in bot matches). */
  vsBot: boolean
  /** Server timestamp (ms) for clock synchronization. */
  serverTime: number
  /** This player's perks for the round (the opponent's are never sent here). */
  perks: string[]
}

/**
 * Sent to both players when a match is made with the perk pick on,
 * before `ROUND_START`: one offer for both, how many to keep, and how long they
 * have. A player who hasn't confirmed by then keeps their selection (see
 * `PERK_SELECT`, starting from `preselected`), topped up at random.
 */
export interface PerkOfferMessage {
  type: 'PERK_OFFER'
  matchId: string
  /** This player's seat token, as `ROUND_START` sends it (a quit during the pick can still rematch). */
  seatToken: string
  mode: GameMode
  /** Opponent's display name (may be empty). */
  opponentName: string
  vsBot: boolean
  /** Perk ids offered to both players. */
  offer: string[]
  /** How many of them to keep. */
  pick: number
  /** This player's perks already selected (a quick match); empty when they start from none. */
  preselected: string[]
  /** Seconds to pick in. */
  deadlineSec: number
  /** This player already confirmed `preselected` (a resumed pick); absent otherwise. */
  confirmed?: boolean
}

/** Sent when the opponent has confirmed their perks — never which ones. */
export interface PerkReadyMessage {
  type: 'PERK_READY'
}

/**
 * The answer to a `RESUME` once the round is under way (countdown or play):
 * what `ROUND_START` carries, plus where the round is. A `STATE_UPDATE`
 * follows at once with the player's state — or, when the round ended while
 * they were away, their `ROUND_END`.
 */
export interface MatchResumedMessage extends Omit<RoundStartMessage, 'type'> {
  type: 'MATCH_RESUMED'
  /**
   * The last action batch the server took from this seat. The client numbers
   * its next batches from here, dropping whatever it predicted but never got
   * acknowledged.
   */
  ackSeq: number
  /** Whole seconds of countdown left; 0 once the round is running. */
  countdownSec: number
}

/** The `RESUME` came too late (the seat was forfeited, the match is gone) or named no seat. */
export interface ResumeFailedMessage {
  type: 'RESUME_FAILED'
}

/**
 * The opponent's connection changed mid-match: it dropped, and their seat is
 * held for `graceSec` before they forfeit, or they came back.
 */
export interface OpponentConnectionMessage {
  type: 'OPPONENT_CONNECTION'
  connected: boolean
  /** While disconnected: game seconds left before they forfeit. */
  graceSec?: number
}

/**
 * The close code the server ends a socket with when another connection took
 * its seat (the same match resumed from a duplicated tab). The replaced client
 * must not resume again, or the two would take the seat back and forth.
 */
export const SEAT_REPLACED_CLOSE_CODE = 4000

/** Why the round ended. */
export type RoundEndReason = 'complete' | 'safety-cap' | 'quit' | 'forfeit'

/** Sent when the round ends (timer expired, quit, or forfeit). */
export interface RoundEndMessage {
  type: 'ROUND_END'
  /**
   * The match this verdict belongs to, so a client can drop a late answer
   * for a match it already left. Optional on the wire for an older server.
   */
  matchId?: string
  winner: MatchWinner
  reason: RoundEndReason
  /**
   * Final scores. `opponent` is omitted for `buy-upgrade` goals, where the
   * opponent's score is irrelevant to the result and never revealed.
   */
  finalScores: { player: number; opponent?: number }
  /**
   * How long the round ran, in game seconds. Equals the goal's duration when
   * a timed round ran to completion; 0 when the round ended during countdown.
   * Optional on the wire: the client (static site) and server (web service)
   * deploy separately, so a newer client must tolerate an older server that
   * does not send it yet.
   */
  durationSec?: number
  stats: {
    totalClicks: number
    peakCps: number
    upgradesPurchased: string[]
  }
  /**
   * The whole round as the server recorded it — both players' accepted
   * actions, clicks, strikes and what reached them — for export and replay in
   * the strategy simulator. Both players get the full log, opponent's side
   * included: the round is over. Optional on the wire for an older server.
   */
  log?: MatchLog
}

// ─── Room Messages (Server → Client) ────────────────────────────────

/**
 * Who can find a room: `private` only by its code or invite link, `public` is
 * also listed under Browse rooms while it waits for a second player. Every
 * room starts private.
 */
export type RoomVisibility = 'private' | 'public'

/** Room settings payload. */
export interface RoomSettings {
  mode: GameMode
  goal: GoalChoice
  /** How the match picks perks (see `perk-pick.ts`). */
  perkPick: PerkPickSettings
  visibility: RoomVisibility
}

/** One public room waiting for a second player, as the browse list shows it. */
export interface PublicRoom {
  code: string
  /** The host's display name (may be empty). */
  host: string
  settings: RoomSettings
}

/** Answer to `ROOM_BROWSE`: every public room with a free seat, oldest first. */
export interface RoomListMessage {
  type: 'ROOM_LIST'
  rooms: PublicRoom[]
  /** Every room not yet started, private or public: what `MAX_ROOMS` caps. */
  activeRooms: number
}

/** What a player is told about the room on taking a seat in it. */
interface RoomSeatInfo {
  code: string
  settings: RoomSettings
  /** Display names of players in the room, the host first. */
  players: string[]
  /** This player's seat token, for a `ROOM_RESUME` after a dropped connection. */
  seatToken: string
  /** The other player's connection dropped, and their seat is held for them. */
  opponentAway?: boolean
}

/**
 * Confirms room creation, provides the code and initial player list. Also
 * sent to the host when a rematch reopens a room, then with both players, and
 * when they take their seat back (`ROOM_RESUME`).
 */
export interface RoomCreatedMessage extends RoomSeatInfo {
  type: 'ROOM_CREATED'
}

/**
 * Confirms join, provides current room state. Also sent to the guest when a
 * rematch reopens a room, and when they take their seat back (`ROOM_RESUME`).
 */
export interface RoomJoinedMessage extends RoomSeatInfo {
  type: 'ROOM_JOINED'
}

/** Broadcast updated settings to all room members. */
export interface RoomUpdatedMessage {
  type: 'ROOM_UPDATED'
  settings: RoomSettings
}

/** Notify room members that a player joined. */
export interface RoomPlayerJoinedMessage {
  type: 'ROOM_PLAYER_JOINED'
  name: string
}

/** Notify remaining player that the other left. */
export interface RoomPlayerLeftMessage {
  type: 'ROOM_PLAYER_LEFT'
  /** Display name of the player who left. */
  name: string
  /** True if the remaining player is now the room creator. */
  promoted: boolean
}

/**
 * The other player in the room lost their connection, and their seat is held
 * for the reconnect grace (the host can't start meanwhile), or they took it
 * back. If the grace runs out, `ROOM_PLAYER_LEFT` follows.
 */
export interface RoomPlayerConnectionMessage {
  type: 'ROOM_PLAYER_CONNECTION'
  name: string
  connected: boolean
}

/** Room was destroyed (e.g., TTL expiry). Player is returned to the Rooms screen. */
export interface RoomClosedMessage {
  type: 'ROOM_CLOSED'
  reason: 'expired'
}

/** Error response for room/join/create operations. */
export type RoomErrorReason =
  | 'full'
  | 'not_found'
  | 'already_in_room'
  | 'room_limit'
  /** The match's rematch window (one room TTL after it ended) closed. */
  | 'rematch_expired'
  /** A `ROOM_RESUME` came after the room closed or the seat's grace ran out. */
  | 'seat_lost'

export interface RoomErrorMessage {
  type: 'ROOM_ERROR'
  reason: RoomErrorReason
}

/** Periodic server status, also sent once on connect. */
export interface ServerStatusMessage {
  type: 'SERVER_STATUS'
  activeRooms: number
  /** Open connections: players on the menu, in rooms, queued or playing. */
  onlinePlayers: number
  /** The goals players wait on in the quick-match queue, each once. */
  queuedGoals: QuickGoal[]
}

export type ServerMessage =
  | StateUpdateMessage
  | RoundStartMessage
  | MatchResumedMessage
  | ResumeFailedMessage
  | OpponentConnectionMessage
  | PerkOfferMessage
  | PerkReadyMessage
  | RoundEndMessage
  | RoomCreatedMessage
  | RoomJoinedMessage
  | RoomUpdatedMessage
  | RoomPlayerJoinedMessage
  | RoomPlayerLeftMessage
  | RoomPlayerConnectionMessage
  | RoomClosedMessage
  | RoomErrorMessage
  | RoomListMessage
  | ServerStatusMessage
