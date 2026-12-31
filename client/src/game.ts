import {
  type GameMode,
  type Goal,
  type GoalChoice,
  type IncomingAttack,
  type ModeDefinition,
  type Modifier,
  type OpponentView,
  type ActivePact,
  type PactBonus,
  type PlayerState,
  type PurchaseEvent,
  type PurchaseBlockReason,
  type AttackEvent,
  type PublicRoom,
  type QuickGoal,
  type RoomSettings,
  type RoomErrorReason,
  type RoomCreatedMessage,
  type RoomJoinedMessage,
  type RoomVisibility,
  type RoundEndMessage,
  type MatchResumedMessage,
  type OpponentConnectionMessage,
  type PerkOfferMessage,
  type PerkPickSettings,
  type RoundStartMessage,
  type ServerMessage,
  type StateUpdateMessage,
  type UpgradeDefinition,
  COUNTDOWN_SEC,
  createInitialState,
  getDefaultGoal,
  clampPerkPick,
  updatePerkPick,
  isAvailableGoalChoice,
  getModeDefinition,
  getAvailableUpgrades,
  collectModifiers,
  resolveEnemyDebuffs,
  pactModifiers,
  computeClickIncome as pipelineClickIncome,
  creditResource,
  getMaxAffordableGeneratorCount,
  applyGeneratorPurchase,
  applyGeneratorSell,
  canSellGenerator,
  generatorBlockReason,
  generatorRoom,
  resolveGeneratorDef,
  getUpgradeNextCost,
  upgradeCostFactors,
  applyPurchase,
  purchaseBlockReason,
  upgradeLimit,
  grantUpgradeLevel,
  isClickUnlocked,
  isHighlightActive,
  readHighlight,
  readGameSec,
  applyHighlightSelection,
  isValidAttackActivation,
  applyAttackActivation,
  attackSteals,
  applyPactActivation,
  getPactPrepareTimeSec,
  isValidPactActivation,
  getModeFlavor,
  getAttackName,
  getAttackIcon,
  getPactIcon,
  getPactName,
  getResourceIcon,
  getResourceName,
  getGeneratorIcon,
  getGeneratorName,
} from '@game/shared'
import {
  getSeq,
  queueAction,
  resetSeq,
  sendQuickMatch,
  sendRematch,
  sendRoomBrowse,
  sendRoomCreate,
  sendRoomJoin,
  sendRoomResume,
  sendRoomStart,
  sendRoomUpdate,
  sendPerkPick,
  sendPerkSelect,
  flushBatch,
  sendQuit,
  sendPause,
  sendUnpause,
  sendBotRequest,
  sendResume,
} from './network.js'
import { clearResumeToken, loadResumeToken, saveResumeToken } from './resume-token.js'
import {
  spawnClickPopup,
  spawnClickRipple,
  pulseClickButton,
  flashPurchase,
  shakeScreen,
  spawnToast,
} from './ui/vfx/index.js'
import type { ToastHandle } from './ui/vfx/index.js'
import { recorderRoundStart, recorderTick, recorderRoundEnd } from './dev-recorder.js'
import { roundStats } from './stats/round-stats.js'
import { formatCountdown, formatDecimal, formatNumber } from './ui/format-number.js'
import { clickAnchorId } from './ui/click-layout.js'

// ─── Types ───────────────────────────────────────────────────────────

export type Screen =
  | 'lobby' // connected, choosing game mode
  | 'browse' // listing the public rooms to join one
  | 'room' // in a room, waiting for opponent / adjusting settings
  | 'waiting' // in quick-match queue, looking for opponent
  | 'resuming' // reconnected mid-match, asking the server for the seat back
  | 'perks' // matched, picking perks before the round
  | 'countdown' // matched, counting down 3-2-1
  | 'playing' // active round
  | 'ended' // round finished, showing results

export interface GameState {
  screen: Screen
  /** Selected game mode. */
  mode: GameMode | null
  /** Selected win condition for this round. */
  goal: Goal | null
  /** Local player state (optimistic). */
  player: PlayerState
  /** Redacted opponent view (from server) — only the intel the viewer unlocked. */
  opponent: OpponentView
  /**
   * Accumulated espionage purchase feed (oldest first, capped). Each
   * `STATE_UPDATE` carries only *new* opponent purchases as a delta; the client
   * appends them here so the feed persists across updates (the server never
   * re-sends an event). Reset at the start of each match.
   */
  opponentPurchaseFeed: PurchaseEvent[]
  /**
   * Offensive modifiers the opponent's unlocked passive attacks currently
   * inflict on this player (from each `STATE_UPDATE`, empty when none). Merged
   * into the header's passive-rate computation so the displayed rate matches the
   * debuffed income the server actually applies. Reset at the start of each match.
   */
  debuffs: Modifier[]
  /**
   * Enemy strikes due to land on this player within their `attackAlert` lead
   * *Replaced* from each `STATE_UPDATE` (it is state, not a delta —
   * empty when the snapshot carries none), so an entry vanishes the broadcast
   * after its strike lands. The header badge and the espionage panel count
   * down against `player.meta.gameSec`. Reset at the start of each match.
   */
  incomingAttacks: IncomingAttack[]
  /**
   * What each pact in force is worth to this player right now, resolved by the
   * server. *Replaced* from each `STATE_UPDATE` (empty when the
   * snapshot carries none), merged into the header's passive rate and the
   * predicted click income like `debuffs`, and listed per pact by the
   * relations panel. Reset at the start of each match.
   */
  pactBonuses: PactBonus[]
  /**
   * The opponent's pacts that reach this player — mutual ones, and open
   * active-pact windows that carry a gift. Replaced from each `STATE_UPDATE`'s
   * opponent view (empty when none); the relations panel lists them as shared
   * treaties, and a toast announces one each time it appears. Reset at the
   * start of each match.
   */
  opponentPacts: string[]
  /**
   * Closing times of the opponent's open windows among {@link opponentPacts},
   * for the shared-treaty countdown. Replaced like it; reset like it.
   */
  opponentPactWindows: ActivePact[]
  /**
   * Automatic clicks per second the opponent's pacts are granting this player
   * right now (0 when none). Replaced from each `STATE_UPDATE`; reset per match.
   */
  incomingAutoClicksPerSec: number
  /** Seconds remaining this round. */
  timeLeft: number
  /** Whether the server has paused the current match. */
  paused: boolean
  /**
   * A QUIT has been sent and we're waiting for the server's ROUND_END. Input
   * is ignored meanwhile so optimistic score can't climb past what the server
   * will report, and a second Resign is a no-op.
   */
  resigning: boolean
  /** Whether the current match is against a bot. */
  vsBot: boolean
  /** Current match ID. */
  matchId: string | null
  /** This player's seat token for the current match, echoed in a rematch. */
  seatToken: string | null
  /** Upgrade definitions for this round. */
  upgrades: readonly UpgradeDefinition[]
  /** Countdown value (3, 2, 1, GO). */
  countdown: number
  /** End-of-round data. */
  endData: RoundEndMessage | null
  /** Local player's display name. */
  playerName: string
  /** The lobby's quick-match goal pick; `random` (any goal) until changed. */
  quickGoal: QuickGoal
  /** The goal this player waits on in the quick-match queue; `null` when not in it. */
  queuedGoal: QuickGoal | null
  /** Opponent's display name. */
  opponentName: string
  /** Room code (when in a room). */
  roomCode: string | null
  /** Room settings (when in a room). */
  roomSettings: RoomSettings | null
  /** Display names of players in the room. */
  roomPlayers: string[]
  /** Whether the local player is the room creator. */
  isRoomCreator: boolean
  /** This player's room seat token, to take the seat back after a dropped connection. */
  roomSeatToken: string | null
  /** The other player in the room lost their connection; their seat is held for them. */
  roomOpponentAway: boolean
  /** Latest server-reported active room count. */
  serverActiveRooms: number
  /** Latest server-reported count of connected players; 0 until the first status. */
  onlinePlayers: number
  /** Latest server-reported goals players wait on in the quick-match queue. */
  queuedGoals: QuickGoal[]
  /** Last room error reason (shown as toast, cleared on next action). */
  roomError: RoomErrorReason | null
  /** The public rooms (the `'browse'` screen); `null` until the first list arrives. */
  publicRooms: PublicRoom[] | null
  /** The perk pick in progress (the `'perks'` screen); absent or `null` otherwise. */
  perkPick?: PerkPickState | null
}

/** The perk pick before a round (from `PERK_OFFER`). */
export interface PerkPickState {
  /** Perk ids offered (the same to both players). */
  readonly offer: readonly string[]
  /** How many to keep. */
  readonly pick: number
  /** When the server keeps the selection, topped up at random (`Date.now()` ms). */
  readonly deadlineAt: number
  /** The perks selected so far, in selection order. */
  selected: string[]
  /** Sent to the server; the selection is final. */
  confirmed: boolean
  /** The opponent has confirmed theirs. */
  opponentReady: boolean
}

export type StateChangeHandler = (state: Readonly<GameState>) => void

// ─── Pending optimistic actions ─────────────────────────────────────────

type PredictedAction =
  | { kind: 'click'; resource: string }
  | { kind: 'buy'; upgradeId: string; costOption: number }
  | { kind: 'buy_generator'; generatorId: string }
  | { kind: 'sell_generator'; generatorId: string }
  | { kind: 'set_highlight'; highlight: string | null }
  | { kind: 'activate_attack'; attackId: string }
  | { kind: 'activate_pact'; pactId: string }

/** Pending actions whose seq > ackSeq (for optimistic reconciliation). */
interface PendingBatch {
  seq: number
  actions: PredictedAction[]
}

// ─── State ───────────────────────────────────────────────────────────

const EMPTY_PLAYER_STATE: PlayerState = {
  score: 0,
  resources: {},
  upgrades: {},
  generators: {},
  pendingAttacks: [],
  meta: {},
}

/** A fresh, empty opponent view (no intel unlocked yet). */
function emptyOpponentView(): OpponentView {
  return { score: 0, resources: {}, rates: {} }
}

/**
 * Max espionage purchase events retained client-side. The server forwards each
 * event once, so the client owns the log length; older events scroll off.
 */
const OPPONENT_PURCHASE_FEED_CAP = 25

const state: GameState = {
  screen: 'lobby',
  mode: null,
  goal: null,
  player: clonePlayerState(EMPTY_PLAYER_STATE),
  opponent: emptyOpponentView(),
  opponentPurchaseFeed: [],
  debuffs: [],
  incomingAttacks: [],
  pactBonuses: [],
  opponentPacts: [],
  opponentPactWindows: [],
  incomingAutoClicksPerSec: 0,
  timeLeft: 0,
  paused: false,
  resigning: false,
  vsBot: false,
  matchId: null,
  seatToken: null,
  upgrades: [],
  countdown: COUNTDOWN_SEC,
  endData: null,
  playerName: '',
  quickGoal: 'random',
  queuedGoal: null,
  opponentName: '',
  roomCode: null,
  roomSettings: null,
  roomPlayers: [],
  isRoomCreator: false,
  roomSeatToken: null,
  roomOpponentAway: false,
  serverActiveRooms: 0,
  onlinePlayers: 0,
  queuedGoals: [],
  roomError: null,
  publicRooms: null,
  perkPick: null,
}

const pendingBatches: PendingBatch[] = []
/**
 * How long to wait for the server's ROUND_END after sending QUIT before giving
 * up and returning to the lobby locally. The server answers immediately, so
 * this only fires when the answer can't arrive: the socket was replaced after
 * a drop (the new connection has no match, so the server has nothing to end)
 * or the message was lost in flight.
 */
export const RESIGN_TIMEOUT_MS = 3000
let resignTimer: ReturnType<typeof setTimeout> | null = null
/** The match whose round this page has set up, so a resume into it keeps what the page built. */
let roundOnPage: string | null = null
let onChange: StateChangeHandler = () => {}
let onServerStatus: StateChangeHandler = () => {}
let onRoomJoinResolved: (() => void) | null = null
let countdownTimer: ReturnType<typeof setInterval> | null = null
/** How often the browse screen asks for the public rooms again. */
export const BROWSE_POLL_MS = 3000
let browseTimer: ReturnType<typeof setInterval> | null = null
/** This stay in the quick-match queue, sent with every `QUICK_MATCH` (see `QuickMatchMessage.ticket`). */
let queueTicket: string | undefined

/**
 * Client-only: which resource the Space hotkey (and, in the single-button click
 * layout, the click button) clicks. `null` falls back to the mode's score
 * resource. Cycled with the `z` hotkey, or chosen with the single-button
 * layout's resource buttons; not synced to the server
 * (each click action already carries its own resource).
 */
let clickTarget: string | null = null
/**
 * Client-only mirror of the server's `lastClickResource`: the resource the
 * player last clicked, where a `partnerAutoClick` pact's automatic clicks land.
 * `null` (the score resource) until the first click of the match.
 */
let lastClickResource: string | null = null
/** The highlight as of the last `STATE_UPDATE`, before unacked actions are replayed. */
let confirmedHighlight: string | null = null

/** The server-confirmed highlight (see {@link confirmedHighlight}). */
export function getConfirmedHighlight(): string | null {
  return confirmedHighlight
}

/** Bumped on every `STATE_UPDATE`, so display code can tell a snapshot from a local action. */
let snapshotCount = 0
/** `performance.now()` when the last `STATE_UPDATE` arrived: the predicted game clock's anchor. */
let snapshotAtMs = 0

/**
 * How long before a pact window closes a click stops being predicted at its
 * rate. A click reaches the server up to a batch plus a round trip after it is
 * predicted, so without a margin the last ones are paid less than shown.
 */
const PACT_CLOSE_MARGIN_SEC = 0.5

export function getSnapshotCount(): number {
  return snapshotCount
}

// ─── Public API ──────────────────────────────────────────────────────

/** Subscribe to state changes. */
export function setStateChangeHandler(handler: StateChangeHandler): void {
  onChange = handler
}

/** Called on each `SERVER_STATUS`, which skips the full render so it can't reset the lobby's inputs. */
export function setServerStatusHandler(handler: StateChangeHandler): void {
  onServerStatus = handler
}

/**
 * Register a callback fired once a join attempt resolves, by any path: a
 * `ROOM_JOINED`, a room error, or the `ROUND_START` of a direct quick match
 * that never emits a room message. Used by main.ts to clear the ?room= URL
 * param after the server responds.
 */
export function setRoomJoinResolvedCallback(cb: () => void): void {
  onRoomJoinResolved = cb
}

/** Get the current game state (read-only snapshot). */
export function getState(): Readonly<GameState> {
  return state
}

const STORAGE_KEY_NAME = 'player-name'

/** Set the player's display name (persisted to localStorage). */
export function setPlayerName(name: string): void {
  state.playerName = name
  try {
    localStorage.setItem(STORAGE_KEY_NAME, name)
  } catch {
    /* localStorage unavailable — ignore */
  }
}

// Restore name from localStorage on load
try {
  state.playerName = localStorage.getItem(STORAGE_KEY_NAME) ?? ''
} catch {
  /* localStorage unavailable */
}

/** Handle an incoming server message. Called by network.ts. */
export function handleServerMessage(msg: ServerMessage): void {
  switch (msg.type) {
    case 'PERK_OFFER':
      onRoomJoinResolved?.()
      handlePerkOffer(msg)
      break
    case 'PERK_READY':
      if (state.perkPick) {
        state.perkPick.opponentReady = true
        notify()
      }
      break
    case 'ROUND_START':
      onRoomJoinResolved?.()
      handleRoundStart(msg)
      break
    case 'MATCH_RESUMED':
      handleMatchResumed(msg)
      break
    case 'RESUME_FAILED':
      clearResumeToken()
      if (state.screen === 'resuming') {
        resetForMatch()
        spawnToast('That match is over', 'info')
      }
      break
    case 'OPPONENT_CONNECTION':
      handleOpponentConnection(msg)
      break
    case 'STATE_UPDATE':
      handleStateUpdate(msg)
      break
    case 'ROUND_END':
      handleRoundEnd(msg)
      break
    case 'ROOM_CREATED':
      enterRoom(msg, true)
      notify()
      break
    case 'ROOM_JOINED':
      enterRoom(msg, false)
      onRoomJoinResolved?.()
      notify()
      break
    case 'ROOM_UPDATED':
      state.roomSettings = msg.settings
      notify()
      break
    case 'ROOM_PLAYER_JOINED':
      state.roomPlayers.push(msg.name)
      notify()
      break
    case 'ROOM_PLAYER_LEFT': {
      // Remove the player who left by name (correct for any room size).
      const idx = state.roomPlayers.indexOf(msg.name)
      if (idx !== -1) state.roomPlayers.splice(idx, 1)
      if (msg.promoted) {
        state.isRoomCreator = true
      }
      state.roomOpponentAway = false
      notify()
      break
    }
    case 'ROOM_PLAYER_CONNECTION':
      if (state.screen !== 'room') break
      state.roomOpponentAway = !msg.connected
      notify()
      break
    case 'ROOM_CLOSED':
      resetRoom()
      openBrowse()
      break
    case 'ROOM_ERROR':
      if (msg.reason === 'seat_lost') {
        // The room closed, or let the seat go, before this tab came back.
        if (state.screen !== 'room') break
        resetRoom()
        openBrowse()
        state.roomError = msg.reason
        notify()
        break
      }
      state.roomError = msg.reason
      if (state.screen === 'browse') {
        // A room picked from the list filled or closed: show why, drop it from the list.
        sendRoomBrowse()
      } else if (state.screen !== 'room') {
        // If the player was trying to join/create, stay on lobby
        state.screen = 'lobby'
      }
      onRoomJoinResolved?.()
      notify()
      break
    case 'ROOM_LIST':
      if (state.screen !== 'browse') break // a late answer after leaving the screen
      state.publicRooms = msg.rooms
      state.serverActiveRooms = msg.activeRooms
      notify()
      break
    case 'SERVER_STATUS':
      state.serverActiveRooms = msg.activeRooms
      state.onlinePlayers = msg.onlinePlayers
      state.queuedGoals = msg.queuedGoals
      onServerStatus(state)
      break
  }
}

/** Take a seat in a room: created, joined, reopened for a rematch, or taken back. */
function enterRoom(msg: RoomCreatedMessage | RoomJoinedMessage, isCreator: boolean): void {
  state.screen = 'room'
  state.roomCode = msg.code
  state.roomSettings = msg.settings
  state.roomPlayers = msg.players
  state.isRoomCreator = isCreator
  state.roomSeatToken = msg.seatToken
  state.roomOpponentAway = msg.opponentAway === true
  state.roomError = null
  state.publicRooms = null
}

/** Set the lobby's quick-match goal pick. */
export function setQuickGoal(goal: QuickGoal): void {
  state.quickGoal = goal
}

/** A random queue ticket. `getRandomValues`, unlike `randomUUID`, works off HTTPS too. */
function newQueueTicket(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
}

/** Enter the quick-match queue, waiting on the lobby's goal pick. */
export function quickMatch(): void {
  if (state.screen !== 'lobby') return
  queueTicket = newQueueTicket()
  if (!sendQuickMatch(state.playerName, state.quickGoal, queueTicket)) return // not connected
  state.roomError = null
  state.queuedGoal = state.quickGoal
  state.screen = 'waiting'
  notify()
}

/**
 * While waiting in the quick-match queue on one goal, take any goal instead:
 * pairs with whoever waits longest. The lobby's pick stays as it was.
 */
export function queueForAnyGoal(): void {
  if (state.screen !== 'waiting' || state.queuedGoal === null) return
  if (state.queuedGoal === 'random') return
  if (!sendQuickMatch(state.playerName, 'random', queueTicket)) return // not connected
  state.queuedGoal = 'random'
  notify()
}

/** Request a rematch with the same opponent from the end screen. */
export function rematch(): void {
  if (state.screen !== 'ended') return
  const { matchId, seatToken } = state
  if (!matchId || !seatToken) return
  if (!sendRematch(state.playerName, matchId, seatToken)) return // not connected
  resetForMatch()
  state.queuedGoal = null
  state.screen = 'waiting'
  notify()
}

/** Create a room from the Rooms screen. Returns whether the request went out. */
export function createRoom(): boolean {
  if (state.screen !== 'browse') return false
  if (!sendRoomCreate(state.playerName)) return false // not connected
  state.roomError = null
  // Screen will change to 'room' when ROOM_CREATED arrives
  return true
}

/** Join a room by code, typed or picked from the list. Returns whether the request went out. */
export function joinRoom(code: string): boolean {
  if (state.screen !== 'browse') return false
  if (!sendRoomJoin(code, state.playerName)) return false // not connected
  state.roomError = null
  // Screen will change to 'room' when ROOM_JOINED arrives, or stay with an error.
  return true
}

/** Open the Rooms screen from the lobby. */
export function browseRooms(): void {
  if (state.screen !== 'lobby') return
  openBrowse()
}

/**
 * Show the Rooms screen: ask for the public rooms now and every
 * `BROWSE_POLL_MS` while it stays open. Polling, not a server push: one
 * request/response and no subscriber state on the server, and the list is at
 * most `MAX_ROOMS` long. A stale entry is caught by the join's `ROOM_ERROR`.
 */
function openBrowse(): void {
  state.roomError = null
  state.publicRooms = null
  state.screen = 'browse'
  stopBrowsePoll()
  sendRoomBrowse()
  browseTimer = setInterval(() => {
    if (state.screen === 'browse') sendRoomBrowse()
    else stopBrowsePoll()
  }, BROWSE_POLL_MS)
  notify()
}

/** Back from the browse screen to the lobby. */
export function leaveBrowse(): void {
  if (state.screen !== 'browse') return
  stopBrowsePoll()
  state.screen = 'lobby'
  state.publicRooms = null
  state.roomError = null
  notify()
}

function stopBrowsePoll(): void {
  if (browseTimer) {
    clearInterval(browseTimer)
    browseTimer = null
  }
}

/** Update room settings (creator only). Optimistically updates local state. */
export function updateRoomSettings(update: {
  mode?: GameMode
  goal?: GoalChoice
  perkPick?: Partial<PerkPickSettings>
  visibility?: RoomVisibility
}): void {
  if (state.screen !== 'room') return
  if (!state.isRoomCreator) return
  if (!state.roomSettings) return
  sendRoomUpdate(update)

  // Optimistic local update — mirrors server-side updateRoomSettings logic
  if (update.mode !== undefined) {
    state.roomSettings = { ...state.roomSettings, mode: update.mode }
    // If the current goal pick is no longer valid for the new mode, reset it
    if (!isAvailableGoalChoice(update.mode, state.roomSettings.goal)) {
      state.roomSettings.goal = getDefaultGoal(update.mode)
    }
    state.roomSettings.perkPick = clampPerkPick(
      getModeDefinition(update.mode),
      state.roomSettings.perkPick,
    )
  }
  if (update.goal !== undefined) {
    state.roomSettings = { ...state.roomSettings, goal: update.goal }
  }
  if (update.perkPick !== undefined) {
    const { mode, perkPick } = state.roomSettings
    state.roomSettings = {
      ...state.roomSettings,
      perkPick: updatePerkPick(getModeDefinition(mode), perkPick, update.perkPick),
    }
  }
  if (update.visibility !== undefined) {
    state.roomSettings = { ...state.roomSettings, visibility: update.visibility }
  }
  notify()
}

/** Start the room's match (creator only, once the second player is in). */
export function startRoomMatch(): void {
  if (state.screen !== 'room' || !state.isRoomCreator) return
  if (state.roomPlayers.length < 2) return
  sendRoomStart()
  // The screen changes when ROUND_START arrives.
}

/**
 * Whether the player may act on the match right now: the round is live, not
 * paused, and no resignation is in flight. Every optimistic action starts
 * with this so a new freeze condition is added in one place.
 */
function canAct(): boolean {
  return state.screen === 'playing' && !state.paused && !state.resigning
}

/** Record a click action (optimistic). Only active when the mode enables clicks. */
export function doClick(target?: string): void {
  if (!canAct()) return
  if (!state.mode) return
  const modeDef = getModeDefinition(state.mode)
  if (!isClickUnlocked(state.player, modeDef)) return

  // Resolve which resource the click credits: an explicit target (a click card)
  // wins; otherwise (the single click button, the Space hotkey) use the chosen
  // click target.
  const resource = target && modeDef.resources.includes(target) ? target : getClickTarget(modeDef)

  // Optimistic local update
  const income = computeClickIncome(state.player)
  creditResource(state.player, resource, income, modeDef.scoreResource)
  lastClickResource = resource

  // Local click telemetry (data panel) — counted once per real click, never in
  // reconciliation, so optimistic re-application can't double-count.
  roundStats.recordClick(resource, income)

  // Visual effects (anchored to the button that clicks this resource)
  const anchorId = clickAnchorId(resource)
  spawnClickPopup(income, anchorId, `header-${resource}`)
  spawnClickRipple(anchorId)
  pulseClickButton(anchorId)

  // Queue for server
  queueAction({ type: 'click', timestamp: Date.now(), resource })
  trackPredicted({ kind: 'click', resource })
  notify()
}

/**
 * The resource the Space hotkey currently clicks. Falls back to the score
 * resource when nothing has been cycled or the stored target isn't valid for
 * this mode (e.g. left over from a previous match).
 */
export function getClickTarget(modeDef: ModeDefinition): string {
  return clickTarget && modeDef.resources.includes(clickTarget)
    ? clickTarget
    : modeDef.scoreResource
}

/**
 * Where the automatic clicks a partner's pact grants land: the resource the
 * player last clicked, the score resource before their first click — the same
 * rule the server credits them by (`Match.applyAutoClicks`).
 */
export function getAutoClickTarget(modeDef: ModeDefinition): string {
  return lastClickResource && modeDef.resources.includes(lastClickResource)
    ? lastClickResource
    : modeDef.scoreResource
}

/** What one click pays the player right now, as a real click would be predicted. */
export function predictClickIncome(): number {
  return computeClickIncome(state.player)
}

/** Choose which resource the click button (and Space) clicks. */
export function setClickTarget(target: string): void {
  if (!canAct() || !state.mode) return
  const modeDef = getModeDefinition(state.mode)
  if (!isClickUnlocked(state.player, modeDef)) return
  if (!modeDef.resources.includes(target) || getClickTarget(modeDef) === target) return
  clickTarget = target
  notify()
}

/** Cycle the click target to the next clickable resource (the Z hotkey). */
export function cycleClickTarget(): void {
  if (!state.mode) return
  const modeDef = getModeDefinition(state.mode)
  const { resources } = modeDef
  const idx = resources.indexOf(getClickTarget(modeDef))
  setClickTarget(resources[(idx + 1) % resources.length])
}

/**
 * Set the highlighted currency, or release the highlight with `null` (idler
 * mode, optimistic).
 */
export function setHighlight(target: string | null): void {
  if (!canAct()) return
  if (!state.mode) return
  const modeDef = getModeDefinition(state.mode)
  if (readHighlight(state.player) === target) return
  if (!applyHighlightSelection(state.player, modeDef, target)) return

  queueAction({ type: 'set_highlight', timestamp: Date.now(), highlight: target })
  trackPredicted({ kind: 'set_highlight', highlight: target })
  notify()
}

/**
 * Step the highlight to its next mode (the Tab key): each resource in order,
 * then released, then round again. An unrecognized current value steps to the
 * first resource. No-op while the highlight is locked or boosts every click.
 */
export function cycleHighlight(): void {
  if (!state.mode) return
  const modeDef = getModeDefinition(state.mode)
  if (!isHighlightActive(state.player, modeDef)) return
  const cycle: (string | null)[] = [...modeDef.resources, null]
  setHighlight(cycle[(cycle.indexOf(readHighlight(state.player)) + 1) % cycle.length])
}

const upgradeMaps = new WeakMap<
  readonly UpgradeDefinition[],
  ReadonlyMap<string, UpgradeDefinition>
>()

/**
 * Why `player` can't buy `upgradeId` right now — the server's `purchaseBlockReason`
 * over this round's upgrades — or `null` if it can. `option` names the cost
 * option to pay; absent, any affordable option will do.
 */
export function upgradeBlockReason(
  s: Readonly<GameState>,
  upgradeId: string,
  player: PlayerState = s.player,
  option?: number,
): PurchaseBlockReason | null {
  if (!s.mode) return 'unknown'
  let map = upgradeMaps.get(s.upgrades)
  if (!map) {
    map = new Map(s.upgrades.map((u) => [u.id, u]))
    upgradeMaps.set(s.upgrades, map)
  }
  return purchaseBlockReason(player, upgradeId, map, getModeDefinition(s.mode), option)
}

/**
 * How many levels of `u` the player may hold right now: its authored limit plus
 * the raises they own (`upgradeLimit`). Outside a round there is no mode to read
 * raises from, so the authored limit stands.
 */
export function upgradeLevelLimit(s: Readonly<GameState>, u: UpgradeDefinition): number {
  return s.mode ? upgradeLimit(s.player, getModeDefinition(s.mode), u) : u.purchaseLimit
}

/** Attempt to purchase an upgrade (optimistic), paying cost option `costOption`. */
export function doBuy(upgradeId: string, costOption = 0): void {
  if (!canAct()) return
  if (!state.mode) return
  // The server's own rule, so a predicted buy it would drop never happens here.
  if (upgradeBlockReason(state, upgradeId, state.player, costOption) !== null) return
  const mode = getModeDefinition(state.mode)

  applyPurchase(state.player, upgradeId, mode, costOption)

  // Visual effects
  flashPurchase(upgradeId)

  // Queue for server. The first option is the default, so only another is sent.
  queueAction({
    type: 'buy',
    timestamp: Date.now(),
    upgradeId,
    ...(costOption > 0 && { costOption }),
  })
  trackPredicted({ kind: 'buy', upgradeId, costOption })
  notify()
}

/** Attempt to purchase a generator (optimistic). */
export function doBuyGenerator(generatorId: string): void {
  if (!canAct() || !state.mode) return
  const modeDef = getModeDefinition(state.mode)
  // The server's own rule, so a predicted buy it would drop never happens here.
  if (generatorBlockReason(state.player, generatorId, modeDef) !== null) return
  applyGeneratorPurchase(state.player, generatorId, modeDef)
  queueAction({ type: 'buy_generator', timestamp: Date.now(), generatorId })
  trackPredicted({ kind: 'buy_generator', generatorId })
  notify()
}

/** Attempt to purchase the maximum affordable copies of a generator. */
export function doBuyGeneratorMax(generatorId: string): void {
  if (!canAct() || !state.mode) return
  const modeDef = getModeDefinition(state.mode)
  const def = modeDef.generators.find((g) => g.id === generatorId)
  if (!def) return
  if (generatorBlockReason(state.player, generatorId, modeDef) !== null) return
  const effectiveDef = resolveGeneratorDef(def, state.player, modeDef, 'buy')

  const quantity = getMaxAffordableGeneratorCount(
    state.player,
    effectiveDef,
    generatorRoom(state.player, modeDef, def),
  )
  if (quantity <= 0) return

  for (let i = 0; i < quantity; i += 1) {
    // Each copy checked by the server's rule, which also re-reads the room.
    if (generatorBlockReason(state.player, generatorId, modeDef) !== null) break
    applyGeneratorPurchase(state.player, generatorId, modeDef)
    queueAction({ type: 'buy_generator', timestamp: Date.now(), generatorId })
    trackPredicted({ kind: 'buy_generator', generatorId })
  }

  notify()
}

/** Attempt to sell one copy of a generator (optimistic). */
export function doSellGenerator(generatorId: string): void {
  if (!canAct() || !state.mode) return
  const modeDef = getModeDefinition(state.mode)
  const def = modeDef.generators.find((g) => g.id === generatorId)
  if (!def) return
  if (!canSellGenerator(state.player, def)) return
  applyGeneratorSell(state.player, generatorId, modeDef)
  queueAction({ type: 'sell_generator', timestamp: Date.now(), generatorId })
  trackPredicted({ kind: 'sell_generator', generatorId })
  notify()
}

/** Activate an active attack (optimistic) — pays the prepare cost and queues the strike. */
export function doActivateAttack(attackId: string): void {
  if (!canAct() || !state.mode) return
  const modeDef = getModeDefinition(state.mode)
  if (!isValidAttackActivation(state.player, attackId, modeDef)) return
  applyAttackActivation(state.player, attackId, modeDef)
  shakeScreen('light')
  queueAction({ type: 'activate_attack', timestamp: Date.now(), attackId })
  trackPredicted({ kind: 'activate_attack', attackId })
  notify()
}

/**
 * Activate an active pact (optimistic) — pays the activation cost and stamps
 * its window: opening after the pact's preparation, closing `durationSec`
 * later. Unlike an attack there is no strike to resolve against the opponent,
 * so the window (and the cooldown behind it) is predicted exactly as the
 * server will apply it.
 */
export function doActivatePact(pactId: string): void {
  if (!canAct() || !state.mode) return
  const modeDef = getModeDefinition(state.mode)
  if (!isValidPactActivation(state.player, pactId, modeDef)) return
  applyPactActivation(state.player, pactId, modeDef)
  const def = modeDef.pacts.find((p) => p.id === pactId)
  const flavor = getModeFlavor(modeDef)
  const prepareSec = def ? getPactPrepareTimeSec(def) : 0
  const timing = `${prepareSec > 0 ? `starts in ${prepareSec}s, lasts ` : ''}${def?.durationSec ?? 0}s`
  spawnToast(`${getPactName(flavor, pactId)} signed — ${timing}`, 'success', {
    icon: getPactIcon(flavor, pactId),
  })
  queueAction({ type: 'activate_pact', timestamp: Date.now(), pactId })
  trackPredicted({ kind: 'activate_pact', pactId })
  notify()
}

/**
 * On a fresh connection: if this tab was in a match (a reload, or the old
 * connection dropped), ask the server for the seat back and wait on the
 * resuming screen. Returns whether it asked. Whatever was queued for the dead
 * connection is dropped — the server's snapshot is the truth now.
 */
export function resumeMatch(): boolean {
  const token = loadResumeToken()
  if (!token) return false
  if (!sendResume(token.matchId, token.seatToken)) return false
  resetSeq()
  state.matchId = token.matchId
  state.seatToken = token.seatToken
  state.screen = 'resuming'
  clearResign()
  notify()
  return true
}

/**
 * After the connection came back, pick up where a room or the quick-match
 * queue left off: the server let go of this player when the socket closed.
 * A room seat is held for the reconnect grace, so ask for it back; the queue
 * is joined again, at its end, under the same ticket so an entry the server
 * still holds for the old connection can't pair with this one. A wait for a
 * rematch can't be picked up again, so it goes back to the menu. Returns
 * whether there was anything to resume.
 */
export function resumeLobby(): boolean {
  if (state.screen === 'room' && state.roomCode !== null && state.roomSeatToken !== null) {
    return sendRoomResume(state.roomCode, state.roomSeatToken)
  }
  if (state.screen !== 'waiting') return false
  if (state.queuedGoal !== null) {
    return sendQuickMatch(state.playerName, state.queuedGoal, queueTicket)
  }
  resetForMatch()
  spawnToast('The connection dropped, so the rematch was called off', 'warning')
  return false
}

/**
 * The server closed this connection because the match or room seat was taken
 * back elsewhere (a duplicated tab). Give it up here, so this tab doesn't take
 * the seat back when it reconnects.
 */
export function seatReplaced(): void {
  if (state.screen === 'room') {
    resetRoom()
    openBrowse()
    spawnToast('This room continued in another tab', 'warning')
    return
  }
  clearResumeToken()
  if (state.matchId === null) return
  resetForMatch()
  spawnToast('This match continued in another tab', 'warning')
}

/** Leave the matchmaking queue (back to the lobby) or the room (back to the Rooms screen). */
export function cancelQueue(): void {
  if (state.screen !== 'waiting' && state.screen !== 'room') return
  const fromRoom = state.screen === 'room'
  sendQuit()
  clearMatch()
  if (fromRoom) openBrowse()
  else notify()
}

/** Request a bot opponent while waiting in queue or in a room. */
export function requestBot(): void {
  if (state.screen !== 'waiting' && state.screen !== 'room') return
  sendBotRequest()
}

/**
 * Resign the current match. The server answers with a ROUND_END (reason
 * 'quit', winner 'opponent'), which moves us to the end screen so the
 * player sees their stats and can ask for a rematch. Until it arrives the
 * match is frozen (`state.resigning`). If the socket is down, or no answer
 * comes within `RESIGN_TIMEOUT_MS`, fall back to the lobby so the player is
 * never stuck on a dead match.
 */
export function resignMatch(): void {
  if (state.screen !== 'playing' && state.screen !== 'countdown' && state.screen !== 'perks') return
  if (state.resigning) return
  // Ship the clicks already queued so the server's final score includes them.
  flushBatch()
  if (sendQuit()) {
    state.resigning = true
    resignTimer = setTimeout(leaveMatchLocally, RESIGN_TIMEOUT_MS)
    notify()
    return
  }
  leaveMatchLocally()
}

/** Leave the match without a server verdict: record the round and go to lobby. */
function leaveMatchLocally(): void {
  recorderRoundEnd(state.player.score)
  resetForMatch()
}

function clearResign(): void {
  if (resignTimer) {
    clearTimeout(resignTimer)
    resignTimer = null
  }
  state.resigning = false
}

/** Toggle the paused state for the current match. */
export function togglePause(): void {
  if (state.screen !== 'playing' || state.resigning) return
  if (!state.vsBot) return // pause is only allowed in bot matches
  if (state.paused) {
    sendUnpause()
  } else {
    sendPause()
  }
}

/** Reset for a fresh match (e.g., rematch). */
export function resetForMatch(): void {
  clearMatch()
  notify()
}

/** Clear match and room state back to the lobby screen, without rendering. */
function clearMatch(): void {
  clickTarget = null
  lastClickResource = null
  state.screen = 'lobby'
  state.queuedGoal = null
  state.mode = null
  state.goal = null
  state.player = clonePlayerState(EMPTY_PLAYER_STATE)
  state.opponent = emptyOpponentView()
  state.opponentPurchaseFeed = []
  state.debuffs = []
  state.incomingAttacks = []
  state.pactBonuses = []
  state.opponentPacts = []
  state.opponentPactWindows = []
  state.incomingAutoClicksPerSec = 0
  clearIncomingAttackToasts()
  state.timeLeft = 0
  state.matchId = null
  state.seatToken = null
  state.upgrades = []
  state.countdown = COUNTDOWN_SEC
  state.endData = null
  state.opponentName = ''
  state.perkPick = null
  roundOnPage = null
  clearOpponentAway()
  clearResumeToken()
  clearResign()
  roundStats.reset()
  resetRoom()
  pendingBatches.length = 0
  resetSeq()
  stopCountdown()
}

/** Clear room-related state. */
function resetRoom(): void {
  stopBrowsePoll()
  state.publicRooms = null
  state.roomCode = null
  state.roomSettings = null
  state.roomPlayers = []
  state.isRoomCreator = false
  state.roomSeatToken = null
  state.roomOpponentAway = false
  state.roomError = null
}

/**
 * The player state a round starts from. One definition for the round-start
 * handler and for the upgrade tree, which needs to know what was visible at
 * round start without having rendered then.
 */
export function startingPlayer(
  modeDef: ModeDefinition,
  perks: readonly string[] = [],
): PlayerState {
  return createInitialState(modeDef, perks)
}

/**
 * Select or deselect an offered perk. Selecting past the pick count drops the
 * oldest selection, so a one-perk pick just switches. No-op once confirmed.
 */
export function togglePerk(id: string): void {
  const pick = state.perkPick
  if (state.screen !== 'perks' || !pick || pick.confirmed) return
  if (!pick.offer.includes(id)) return
  if (pick.selected.includes(id)) {
    pick.selected = pick.selected.filter((p) => p !== id)
  } else {
    pick.selected = [...pick.selected, id].slice(-pick.pick)
  }
  sendPerkSelect(pick.selected)
  notify()
}

/** Send the selected perks, once exactly the pick count is selected. */
export function confirmPerks(): void {
  const pick = state.perkPick
  if (state.screen !== 'perks' || !pick || pick.confirmed) return
  if (pick.selected.length !== pick.pick) return
  if (!sendPerkPick(pick.selected)) return // not connected
  pick.confirmed = true
  notify()
}

// ─── Private: message handlers ───────────────────────────────────────

function handlePerkOffer(msg: PerkOfferMessage): void {
  state.screen = 'perks'
  state.matchId = msg.matchId
  state.seatToken = msg.seatToken
  saveResumeToken({ matchId: msg.matchId, seatToken: msg.seatToken })
  state.mode = msg.mode
  state.opponentName = msg.opponentName
  state.vsBot = msg.vsBot
  state.endData = null
  state.perkPick = {
    offer: msg.offer,
    pick: msg.pick,
    deadlineAt: Date.now() + msg.deadlineSec * 1000,
    selected: [...msg.preselected],
    confirmed: msg.confirmed === true,
    opponentReady: false,
  }
  clearOpponentAway() // resumed pick: the server says again if they are still away
  clearResign()
  notify()
}

function handleRoundStart(msg: RoundStartMessage): void {
  enterRound(msg)
  state.screen = 'countdown'
  state.countdown = COUNTDOWN_SEC
  notify()

  recorderRoundStart(msg.config.mode, state.timeLeft)
  startCountdown()
}

/**
 * Pick a match back up after reconnecting. A page that was already showing
 * this match (the connection dropped, the tab stayed) keeps what it built up —
 * the espionage feed, the round stats, its toasts; a reloaded one starts the
 * round's state afresh. Either way the server's snapshot follows, the
 * unacknowledged predictions are dropped, and batches number on from the
 * server's last ack.
 */
function handleMatchResumed(msg: MatchResumedMessage): void {
  if (state.screen !== 'resuming') return
  if (roundOnPage !== msg.matchId) {
    enterRound(msg)
    recorderRoundStart(msg.config.mode, state.timeLeft)
  }
  // The server says again if the opponent is still away; a return missed while
  // this connection was down must not leave the notice up.
  clearOpponentAway()
  pendingBatches.length = 0
  resetSeq(msg.ackSeq)
  stopCountdown()
  if (msg.countdownSec > 0) {
    state.screen = 'countdown'
    state.countdown = msg.countdownSec
    startCountdown()
  } else {
    state.screen = 'playing'
  }
  notify()
}

/**
 * Show that the opponent's connection dropped — a sticky warning, counting
 * down the grace on the round clock while the round runs — or that they came back.
 */
function handleOpponentConnection(msg: OpponentConnectionMessage): void {
  clearOpponentAway()
  if (msg.connected) {
    spawnToast(`${opponentLabel()} reconnected`, 'success', { icon: '🔌' })
  } else {
    opponentAwayUntilMs = Date.now() + (msg.graceSec ?? 0) * 1000
    showOpponentAway()
  }
  notify()
}

function opponentLabel(): string {
  return state.opponentName.trim() || 'Your opponent'
}

/** When the away opponent forfeits (`Date.now()` ms); `null` while they are connected. */
let opponentAwayUntilMs: number | null = null
/** The sticky "opponent disconnected" toast, while it is up. */
let opponentAwayToast: ToastHandle | null = null

/**
 * (Re)draw the sticky "opponent disconnected" toast. Its forfeit countdown
 * runs on the round clock, so before play starts it only says they are away.
 */
function showOpponentAway(): void {
  if (opponentAwayUntilMs === null) return
  opponentAwayToast?.dismiss()
  const name = opponentLabel()
  const nowSec = readGameSec(state.player)
  const countdown =
    state.screen === 'playing'
      ? {
          template: `${name} disconnected — forfeits in {}s`,
          untilSec: nowSec + Math.max(0, opponentAwayUntilMs - Date.now()) / 1000,
        }
      : undefined
  const text = countdown
    ? formatCountdown(countdown, nowSec)
    : `${name} disconnected — waiting for them to come back`
  opponentAwayToast = spawnToast(text, 'warning', { icon: '🔌', sticky: true, countdown })
}

/** Forget the opponent's disconnect and take its toast down. */
function clearOpponentAway(): void {
  opponentAwayUntilMs = null
  opponentAwayToast?.dismiss()
  opponentAwayToast = null
}

/**
 * Set up the state a round starts from, for `ROUND_START` and for a reloaded
 * page resuming the round: the match, its mode and goal, a fresh player and
 * opponent, and nothing carried over from an earlier round.
 */
function enterRound(msg: RoundStartMessage | MatchResumedMessage): void {
  state.perkPick = null
  state.matchId = msg.matchId
  roundOnPage = msg.matchId
  state.seatToken = msg.seatToken
  saveResumeToken({ matchId: msg.matchId, seatToken: msg.seatToken })
  state.mode = msg.config.mode
  state.goal = msg.config.goal
  const modeDef = getModeDefinition(msg.config.mode)
  state.upgrades = getAvailableUpgrades(modeDef, msg.config.goal)
  state.opponentName = msg.opponentName
  state.player = startingPlayer(modeDef, msg.perks)
  state.opponent = emptyOpponentView()
  state.opponentPurchaseFeed = []
  state.debuffs = []
  state.incomingAttacks = []
  state.pactBonuses = []
  state.opponentPacts = []
  state.opponentPactWindows = []
  state.incomingAutoClicksPerSec = 0
  clearIncomingAttackToasts()
  state.timeLeft =
    msg.config.goal.type === 'timed' ? msg.config.goal.durationSec : msg.config.goal.safetyCapSec
  state.paused = false
  clearResign()
  state.vsBot = msg.vsBot
  state.endData = null
  roundStats.reset()
  pendingBatches.length = 0
  clickTarget = null
  lastClickResource = null
  resetSeq()
}

function handleStateUpdate(msg: StateUpdateMessage): void {
  // Server state is authoritative — reconcile with pending optimistic actions
  state.opponent = msg.opponent
  // `opponent.purchases` is a delta (new events only, sent once) — accumulate
  // it into the persistent feed rather than replacing, then cap.
  if (msg.opponent.purchases && msg.opponent.purchases.length > 0) {
    state.opponentPurchaseFeed.push(...msg.opponent.purchases)
    if (state.opponentPurchaseFeed.length > OPPONENT_PURCHASE_FEED_CAP) {
      state.opponentPurchaseFeed.splice(
        0,
        state.opponentPurchaseFeed.length - OPPONENT_PURCHASE_FEED_CAP,
      )
    }
  }
  state.timeLeft = msg.timeLeft
  state.paused = msg.paused
  snapshotAtMs = performance.now()
  state.debuffs = msg.debuffs ?? []
  // The alert list is state, not a delta: replace it, and keep one toast per
  // strike in view — counting down, gone once the strike lands.
  const incoming = msg.opponent.incomingAttacks ?? []
  const modeDefForAlerts = state.mode ? getModeDefinition(state.mode) : undefined
  syncIncomingAttackToasts(incoming, msg.player, modeDefForAlerts)
  state.incomingAttacks = incoming
  // Pact worth is state too — the server re-resolves it every tick — as is the
  // list of the opponent's shared treaties, announced on first appearance.
  state.pactBonuses = msg.pactBonuses ?? []
  const shared = msg.opponent.pacts ?? []
  showSharedPactsSigned(state.opponentPacts, shared, modeDefForAlerts)
  state.opponentPacts = shared
  roundStats.recordSharedPacts(shared)
  state.opponentPactWindows = msg.opponent.pactWindows ?? []
  state.incomingAutoClicksPerSec = msg.incomingAutoClicksPerSec ?? 0

  // Prune acknowledged batches
  while (pendingBatches.length > 0 && pendingBatches[0].seq <= msg.ackSeq) {
    pendingBatches.shift()
  }

  // Start from server state, then re-apply pending optimistic actions
  confirmedHighlight = readHighlight(msg.player)
  const reconciled = clonePlayerState(msg.player)
  const modeDef = state.mode ? getModeDefinition(state.mode) : undefined
  for (const batch of pendingBatches) {
    for (const action of batch.actions) {
      switch (action.kind) {
        case 'click': {
          if (!modeDef) break
          const income = computeClickIncome(reconciled)
          const target = modeDef.resources.includes(action.resource) ? action.resource : undefined
          if (!target) break
          creditResource(reconciled, target, income, modeDef.scoreResource)
          break
        }
        case 'buy': {
          if (!modeDef) break
          // Replayed against the *server's* state, so a buy the server will
          // refuse is dropped here rather than flickering back until the next
          // snapshot.
          const { upgradeId, costOption } = action
          if (upgradeBlockReason(state, upgradeId, reconciled, costOption) !== null) break
          const def = state.upgrades.find((u) => u.id === upgradeId)!
          const owned = reconciled.upgrades[upgradeId] ?? 0
          const cost = getUpgradeNextCost(
            def,
            owned,
            upgradeCostFactors(reconciled, modeDef, upgradeId),
            costOption,
          )
          for (const [currency, amount] of Object.entries(cost)) {
            reconciled.resources[currency] = (reconciled.resources[currency] ?? 0) - amount
          }
          grantUpgradeLevel(reconciled, action.upgradeId, modeDef)
          break
        }
        case 'sell_generator': {
          if (!modeDef) break
          const gdef = modeDef.generators.find((g) => g.id === action.generatorId)
          if (!gdef) break
          if (!canSellGenerator(reconciled, gdef)) break
          applyGeneratorSell(reconciled, action.generatorId, modeDef)
          break
        }
        case 'set_highlight': {
          if (!modeDef) break
          applyHighlightSelection(reconciled, modeDef, action.highlight)
          break
        }
        case 'buy_generator': {
          if (!modeDef) break
          // The server's own rule, the limit included, so a replayed buy it
          // would refuse is never re-applied on top of its snapshot.
          if (generatorBlockReason(reconciled, action.generatorId, modeDef) !== null) break
          applyGeneratorPurchase(reconciled, action.generatorId, modeDef)
          break
        }
        case 'activate_attack': {
          if (!modeDef) break
          if (!isValidAttackActivation(reconciled, action.attackId, modeDef)) break
          applyAttackActivation(reconciled, action.attackId, modeDef)
          break
        }
        case 'activate_pact': {
          if (!modeDef) break
          if (!isValidPactActivation(reconciled, action.pactId, modeDef)) break
          applyPactActivation(reconciled, action.pactId, modeDef)
          break
        }
      }
    }
  }

  state.player = reconciled
  snapshotCount++
  if (msg.attackEvents) {
    showAttackEvents(msg.attackEvents, modeDef)
    roundStats.recordAttackEvents(msg.attackEvents)
  }
  if (modeDef) {
    roundStats.recordTick(reconciled, modeDef)
    // The server's windows, not `reconciled`'s: see `recordPactWindows`.
    roundStats.recordPactWindows(msg.player)
  }
  recorderTick(reconciled, state.timeLeft)
  notify()
}

function handleRoundEnd(msg: RoundEndMessage): void {
  // A resign fallback may already have left the match (or a new one may be
  // underway); a late answer for that old match has nothing to end.
  if (
    state.screen !== 'playing' &&
    state.screen !== 'countdown' &&
    state.screen !== 'perks' &&
    state.screen !== 'resuming'
  )
    return
  if (msg.matchId !== undefined && msg.matchId !== state.matchId) return
  state.perkPick = null
  clearResign()
  clearOpponentAway()
  clearResumeToken()
  state.screen = 'ended'
  state.endData = msg
  state.paused = false
  state.incomingAttacks = []
  clearIncomingAttackToasts()
  state.player.score = msg.finalScores.player
  // Omitted for buy-upgrade (opponent score is never revealed in race-to-buy).
  if (msg.finalScores.opponent !== undefined) state.opponent.score = msg.finalScores.opponent
  pendingBatches.length = 0
  stopCountdown()
  recorderRoundEnd(msg.finalScores.player, msg.log)
  notify()
}

// ─── Private: optimistic tracking ────────────────────────────────────

function getOrCreateBatch(): PendingBatch {
  const targetSeq = getSeq() + 1
  let batch = pendingBatches.find((b) => b.seq === targetSeq)
  if (!batch) {
    batch = { seq: targetSeq, actions: [] }
    pendingBatches.push(batch)
  }
  return batch
}

function trackPredicted(action: PredictedAction): void {
  getOrCreateBatch().actions.push(action)
}

// ─── Private: countdown ──────────────────────────────────────────────

function startCountdown(): void {
  stopCountdown()
  countdownTimer = setInterval(() => {
    state.countdown--
    if (state.countdown <= 0) {
      state.screen = 'playing'
      stopCountdown()
      showOpponentAway()
    }
    notify()
  }, 1000)
}

function stopCountdown(): void {
  if (countdownTimer) {
    clearInterval(countdownTimer)
    countdownTimer = null
  }
}

// ─── Private: helpers ────────────────────────────────────────────────

/**
 * Surface landed attack strikes as transient toasts. `outgoing` = one of our
 * attacks hit the opponent; `incoming` = we were hit (also shakes the screen).
 * Display strings are resolved from the mode flavor here — the server sends only
 * abstract ids.
 */
function showAttackEvents(
  events: readonly AttackEvent[],
  modeDef: ModeDefinition | undefined,
): void {
  if (!modeDef) return
  const flavor = getModeFlavor(modeDef)
  for (const ev of events) {
    const name = getAttackName(flavor, ev.attack)
    const icon = getAttackIcon(flavor, ev.attack)
    if (ev.kind === 'none') {
      // A strike that moved nothing. Outgoing: your attack found nothing to
      // take (info). Incoming: the opponent tried to raid you but you had
      // nothing — valuable intel about their intentions (warning), no shake
      // since you lost nothing.
      if (ev.direction === 'outgoing') {
        // The victim had copies, but this player already holds as many as the
        // generator's limit allows: say so, or "nothing to steal" misleads.
        const full = (ev.noRoom ?? []).map(
          (g) => `${getGeneratorIcon(flavor, g)} ${getGeneratorName(flavor, g)}`,
        )
        // An attack that steals nothing (a highlight shift) missed because
        // there was nothing to act on, not nothing to take.
        const def = modeDef.attacks.find((a) => a.id === ev.attack)
        const steals = def ? attackSteals(def, state.player, modeDef).length > 0 : true
        const rewinds = def?.effects?.some((ref) => ref.type === 'revertResources') ?? false
        spawnToast(
          full.length > 0
            ? `${name}: no room for more ${full.join(', ')}`
            : rewinds
              ? `${name}: nothing to rewind`
              : steals
                ? `${name}: nothing to steal`
                : `${name}: no effect`,
          'info',
          { icon },
        )
      } else {
        spawnToast(`${name}: attack repelled`, 'warning', { icon })
      }
      continue
    }
    if (ev.kind === 'debuff') {
      // A window opened. Outgoing: your debuff is in force (success). Incoming:
      // your numbers are worse for a while (danger, with the shake) — the
      // duration is stated here because the victim's debuff rows show *what*
      // is hitting them but not for how much longer.
      const span = `${formatDecimal(ev.durationSec, 1)}s`
      if (ev.direction === 'outgoing') {
        spawnToast(`${name}: enemy debuffed for ${span}`, 'success', { icon })
      } else {
        spawnToast(`${name}: debuffed for ${span}`, 'danger', { icon })
        shakeScreen('medium')
      }
      continue
    }
    if (ev.kind === 'revert') {
      // A rewind took the stockpile back: say how far, what it cost the victim
      // and what it handed back ("lost 50 🪵, regained 20 🍺"), in the mode's
      // resource order. One that only handed back is no blow to the victim.
      const amounts = (by: Readonly<Record<string, number>>): string =>
        modeDef.resources
          .filter((r) => (by[r] ?? 0) > 0)
          .map((r) => `${formatNumber(by[r])} ${getResourceIcon(flavor, r)}`)
          .join(', ')
      const lost = amounts(ev.lost)
      const gained = amounts(ev.gained)
      const what = [lost && `lost ${lost}`, gained && `regained ${gained}`]
        .filter(Boolean)
        .join(', ')
      const span = `${formatDecimal(ev.lookbackSec, 1)}s`
      if (ev.direction === 'outgoing') {
        spawnToast(`${name}: enemy rewound ${span}, ${what}`, lost ? 'success' : 'info', { icon })
      } else {
        spawnToast(`${name}: rewound ${span}, ${what}`, lost ? 'danger' : 'info', { icon })
        if (lost) shakeScreen('medium')
      }
      continue
    }
    if (ev.kind === 'highlight') {
      // The snapshot already shows where the highlight went; the toast says
      // why. The attacker is not told where it landed.
      if (ev.direction === 'outgoing') {
        spawnToast(`${name}: enemy highlight moved`, 'success', { icon })
      } else {
        const to =
          ev.to === undefined
            ? ''
            : ` to ${getResourceIcon(flavor, ev.to)} ${getResourceName(flavor, ev.to)}`
        spawnToast(`${name}: your highlight moved${to}`, 'danger', { icon })
        shakeScreen('light')
      }
      continue
    }
    // A resource theft reads as a quantity ("50 🪵"); a generator theft as a
    // count of copies ("×2 🪚 Sawmill"), since the loss is production, not stock.
    const what =
      ev.kind === 'resource'
        ? `${formatNumber(ev.amount)} ${getResourceIcon(flavor, ev.resource)}`
        : `×${ev.count} ${getGeneratorIcon(flavor, ev.generator)} ${getGeneratorName(flavor, ev.generator)}`
    if (ev.direction === 'outgoing') {
      spawnToast(`${name}: stole ${what}`, 'success', { icon })
    } else {
      spawnToast(`${name}: lost ${what}`, 'danger', { icon })
      shakeScreen('medium')
    }
  }
}

/** A warning's identity across broadcasts: the strike's landing time plus what it names. */
function incomingAttackKey(a: IncomingAttack): string {
  return `${a.readyAtSec}:${a.attack ?? ''}`
}

/** The live warning toast for each strike in view, by {@link incomingAttackKey}. */
const incomingAttackToasts = new Map<string, ToastHandle>()

/**
 * Keep one sticky `warning` toast per enemy strike in view: spawned when the
 * strike first appears (its countdown then ticked by the counters painter), and
 * dismissed once the strike leaves the list (it landed) — so the warning never
 * vanishes before the attack does, however long the lead. Named when the
 * viewer's alert reveals the attack, otherwise a generic "Enemy attack" — the
 * espionage panel's wording.
 */
function syncIncomingAttackToasts(
  next: readonly IncomingAttack[],
  player: Readonly<PlayerState>,
  modeDef: ModeDefinition | undefined,
): void {
  const inView = new Set<string>()
  if (modeDef) {
    const flavor = getModeFlavor(modeDef)
    for (const a of next) {
      const key = incomingAttackKey(a)
      inView.add(key)
      // The key includes `readyAtSec`, so a toast's countdown never changes.
      if (incomingAttackToasts.has(key)) continue
      const countdown = {
        template: `${a.attack ? getAttackName(flavor, a.attack) : 'Enemy attack'} lands in {}s`,
        untilSec: a.readyAtSec,
      }
      const icon = a.attack ? getAttackIcon(flavor, a.attack) : '⚠️'
      const text = formatCountdown(countdown, readGameSec(player))
      incomingAttackToasts.set(key, spawnToast(text, 'warning', { icon, sticky: true, countdown }))
    }
  }
  for (const [key, toast] of incomingAttackToasts) {
    if (inView.has(key)) continue
    toast.dismiss()
    incomingAttackToasts.delete(key)
  }
}

/** Dismiss every warning toast — the round is starting, over, or left. */
function clearIncomingAttackToasts(): void {
  for (const toast of incomingAttackToasts.values()) toast.dismiss()
  incomingAttackToasts.clear()
}

/**
 * Announce a mutual pact the opponent has just signed — present in `next` but
 * not in `prev` — once, the way an incoming strike is announced: the treaty
 * pays this player from now on, and nothing else on the screen says so until
 * they open the relations panel.
 */
function showSharedPactsSigned(
  prev: readonly string[],
  next: readonly string[],
  modeDef: ModeDefinition | undefined,
): void {
  if (!modeDef || next.length === 0) return
  const seen = new Set(prev)
  const flavor = getModeFlavor(modeDef)
  for (const id of next) {
    if (seen.has(id)) continue
    spawnToast(`${getPactName(flavor, id)} signed by the enemy`, 'info', {
      icon: getPactIcon(flavor, id),
    })
  }
}

/**
 * The modifiers the server has resolved for this player beyond their own:
 * the opponent's debuffs and the pacts' bonuses, both arriving unresolved and
 * translated against `player` here (a highlight-factor entry lands on what
 * they hold right now). Appended after `collectModifiers` on every client
 * income path, so the header, the data panel and a predicted click agree with
 * the income the server actually credits.
 */
export function externalModifiers(
  player: Readonly<PlayerState>,
  modeDef: ModeDefinition,
): Modifier[] {
  const bonuses = state.pactBonuses.filter((b) => !isPactWindowClosing(b.pact, player))
  return resolveEnemyDebuffs([...state.debuffs, ...pactModifiers(bonuses)], player, modeDef)
}

/**
 * Whether every open window of pact `pactId` (the player's own, or the
 * opponent's that reaches them) closes before a click predicted now would reach
 * the server. `false` for a pact with no window — a passive one.
 */
function isPactWindowClosing(pactId: string, player: Readonly<PlayerState>): boolean {
  const windows = [...(player.activePacts ?? []), ...state.opponentPactWindows].filter(
    (w) => w.pact === pactId,
  )
  if (windows.length === 0) return false
  const leadSec = state.paused ? 0 : Math.max(0, performance.now() - snapshotAtMs) / 1000
  const cutoffSec = readGameSec(player) + leadSec + PACT_CLOSE_MARGIN_SEC
  return windows.every((w) => w.expiresAtSec <= cutoffSec || w.opensAtSec > cutoffSec)
}

function computeClickIncome(player: PlayerState): number {
  const mode = state.mode
  if (!mode) return 1
  const modeDef = getModeDefinition(mode)
  // Merge in the debuffs the opponent's passive attacks inflict and the pact
  // bonuses in force (both sent by the server) so a predicted click pays what
  // the server will credit — the same reason the header folds them into the
  // passive rate. Resolved against the clicking player, since they arrive
  // unresolved.
  const modifiers = [...collectModifiers(player, modeDef), ...externalModifiers(player, modeDef)]
  return pipelineClickIncome(modifiers)
}

function clonePlayerState(s: Readonly<PlayerState>): PlayerState {
  return {
    score: s.score,
    resources: { ...s.resources },
    upgrades: { ...s.upgrades },
    generators: { ...s.generators },
    // A replayed generator buy must be priced from the server's anchored curve.
    ...(s.generatorCostBases ? { generatorCostBases: { ...s.generatorCostBases } } : {}),
    // A replayed sell adds to the server's tally.
    ...(s.generatorSales ? { generatorSales: { ...s.generatorSales } } : {}),
    pendingAttacks: [...s.pendingAttacks],
    // Carried through reconciliation: a re-applied optimistic purchase must be
    // priced with the same inflation the server charged (entries are readonly,
    // so the shallow copy is enough).
    ...(s.incomingCostFactors ? { incomingCostFactors: [...s.incomingCostFactors] } : {}),
    // Same reasoning: a replayed buy must be refused under the same lock the
    // server refused it under.
    ...(s.incomingPurchaseLocks ? { incomingPurchaseLocks: [...s.incomingPurchaseLocks] } : {}),
    // And a replayed sell must be refunded with the cut the server applied.
    ...(s.incomingRefundFactor !== undefined
      ? { incomingRefundFactor: s.incomingRefundFactor }
      : {}),
    // And priced with the same pact discount the server granted.
    ...(s.pactCostFactors ? { pactCostFactors: [...s.pactCostFactors] } : {}),
    // Never predicted, only carried: the strike that opens a window lands
    // server-side, so this arrives like any other reconciled field.
    ...(s.activeDebuffs ? { activeDebuffs: [...s.activeDebuffs] } : {}),
    // Same for cooldowns, which the strike stamps — and a replayed activation
    // must be refused under the cooldown the server refused it under.
    ...(s.cooldowns ? { cooldowns: [...s.cooldowns] } : {}),
    // Predicted (the activation opens the window) and replayed, so it must be
    // copied for the replay to push onto its own list.
    ...(s.activePacts ? { activePacts: [...s.activePacts] } : {}),
    // Fixed for the round, and every held effect reads them: without them a
    // prediction would price and produce as if the player had no perks.
    ...(s.perks ? { perks: [...s.perks] } : {}),
    meta: structuredClone(s.meta),
  }
}

function notify(): void {
  onChange(state)
}
