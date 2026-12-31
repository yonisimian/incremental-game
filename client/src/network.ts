import type {
  ActionBatchMessage,
  GameMode,
  GoalChoice,
  QuickGoal,
  QuickMatchMessage,
  PauseMessage,
  RematchMessage,
  ResumeMessage,
  RoomBrowseMessage,
  RoomCreateMessage,
  RoomJoinMessage,
  RoomResumeMessage,
  RoomStartMessage,
  PerkPickMessage,
  PerkPickSettings,
  PerkSelectMessage,
  RoomUpdateMessage,
  RoomVisibility,
  UnpauseMessage,
  PlayerAction,
  ServerMessage,
} from '@game/shared'
import { loadTree, SEAT_REPLACED_CLOSE_CODE } from '@game/shared'

// ─── Types ───────────────────────────────────────────────────────────

type ServerMessageHandler = (msg: ServerMessage) => void
type ConnectionStateHandler = (state: ConnectionState) => void
export type ConnectionState =
  | 'waking' // HTTP health check in progress (cold-start)
  | 'loading' // fetching/parsing the mode tree from the server
  | 'load-error' // tree fetch/validation failed — needs a manual retry
  | 'connecting' // WebSocket handshake in progress
  | 'connected' // WebSocket open
  | 'disconnected' // closed / failed

// ─── Constants ───────────────────────────────────────────────────────

const BATCH_INTERVAL_MS = 100
const INITIAL_BACKOFF_MS = 1000
const MAX_BACKOFF_MS = 60_000
const HEALTH_COLD_START_MS = 2000

// ─── State ───────────────────────────────────────────────────────────

let ws: WebSocket | null = null
let seq = 0
let pendingActions: PlayerAction[] = []
let batchTimer: ReturnType<typeof setInterval> | null = null
let backoff = INITIAL_BACKOFF_MS
let intentionalClose = false
let treeLoaded = false

let onMessage: ServerMessageHandler = () => {}
let onConnectionState: ConnectionStateHandler = () => {}
let onSeatReplaced: () => void = () => {}

// ─── Public API ──────────────────────────────────────────────────────

/** Set the handler for incoming server messages. */
export function setMessageHandler(handler: ServerMessageHandler): void {
  onMessage = handler
}

/** Set the handler for connection state changes. */
export function setConnectionStateHandler(handler: ConnectionStateHandler): void {
  onConnectionState = handler
}

/**
 * Set the handler for the server closing the socket because another connection
 * took this player's seat (the match resumed in another tab).
 */
export function setSeatReplacedHandler(handler: () => void): void {
  onSeatReplaced = handler
}

/**
 * Connect to the game server.
 * Performs a health check first to detect cold-start,
 * then opens a WebSocket.
 */
export async function connect(): Promise<void> {
  intentionalClose = false
  // The E2E harness may inject a per-worker server URL at runtime; otherwise use
  // the value baked in at build time. When neither is set (local dev), talk to a
  // server on the same host the page came from, so a phone on the LAN reaches the
  // dev server instead of itself.
  const wsUrl =
    (globalThis as { __E2E_WS_URL__?: string }).__E2E_WS_URL__ ??
    (import.meta.env.VITE_WS_URL as string | undefined) ??
    `ws://${location.hostname}:10000/ws`
  const httpUrl = wsUrl.replace(/^ws:/, 'http:').replace(/^wss:/, 'https:').replace(/\/ws$/, '/')

  // Health check — detect cold start
  onConnectionState('waking')
  try {
    const controller = new AbortController()
    const timeout = setTimeout(() => {
      controller.abort()
    }, HEALTH_COLD_START_MS)
    const res = await fetch(httpUrl, { signal: controller.signal })
    // Drain the body: Chromium counts an unread fetch as in flight, so a reload aborts it.
    await res.text()
    clearTimeout(timeout)
    if (!res.ok) throw new Error('unhealthy')
  } catch {
    // Server is waking — retry after backoff
    scheduleReconnect()
    return
  }

  // Load every mode tree once, server-authoritative: the tree data is not
  // bundled, it is fetched from the server so both ends agree on the exact tree.
  // The server's mode list comes first; all trees then load up front, in that
  // order — the lobby's mode picker reads each one.
  if (!treeLoaded) {
    onConnectionState('loading')
    try {
      const modes = await fetchJson(`${httpUrl}trees.json`)
      if (!Array.isArray(modes) || !modes.every((m) => typeof m === 'string')) {
        throw new Error('mode list is not an array of strings')
      }
      const trees = await Promise.all(
        modes.map((mode) => fetchJson(`${httpUrl}trees/${mode}.json`)),
      )
      modes.forEach((mode, i) => {
        loadTree(mode, trees[i])
      })
      treeLoaded = true
    } catch {
      // A bad/unreachable tree is fatal for play — surface a retryable error
      // rather than silently looping the cold-start backoff.
      onConnectionState('load-error')
      return
    }
  }

  openWebSocket(wsUrl)
}

/** GET a JSON document, throwing on a non-2xx response. */
async function fetchJson(url: string): Promise<unknown> {
  const res = await fetch(url)
  if (!res.ok) throw new Error(`fetch ${url} failed: ${res.status}`)
  return (await res.json()) as unknown
}

/** Queue a player action to be sent in the next batch. */
export function queueAction(action: PlayerAction): void {
  pendingActions.push(action)
}

/**
 * Enter the quick-match queue wanting `goal`, or, while queued, change the
 * wanted goal. Returns false if not connected.
 */
export function sendQuickMatch(name: string, goal: QuickGoal, ticket?: string): boolean {
  if (ws?.readyState !== WebSocket.OPEN) return false
  const msg: QuickMatchMessage = { type: 'QUICK_MATCH', name, goal, ticket }
  ws.send(JSON.stringify(msg))
  return true
}

/** Create a new room. Returns false if not connected. */
export function sendRoomCreate(name: string): boolean {
  if (ws?.readyState !== WebSocket.OPEN) return false
  const msg: RoomCreateMessage = { type: 'ROOM_CREATE', name }
  ws.send(JSON.stringify(msg))
  return true
}

/** Join an existing room by code. Returns false if not connected. */
export function sendRoomJoin(code: string, name: string): boolean {
  if (ws?.readyState !== WebSocket.OPEN) return false
  const msg: RoomJoinMessage = { type: 'ROOM_JOIN', code, name }
  ws.send(JSON.stringify(msg))
  return true
}

/** Ask for this player's room seat back, after the connection dropped. */
export function sendRoomResume(code: string, seatToken: string): boolean {
  if (ws?.readyState !== WebSocket.OPEN) return false
  const msg: RoomResumeMessage = { type: 'ROOM_RESUME', code, seatToken }
  ws.send(JSON.stringify(msg))
  return true
}

/** Ask for the public rooms (answered by `ROOM_LIST`). Returns false if not connected. */
export function sendRoomBrowse(): boolean {
  if (ws?.readyState !== WebSocket.OPEN) return false
  const msg: RoomBrowseMessage = { type: 'ROOM_BROWSE' }
  ws.send(JSON.stringify(msg))
  return true
}

/** Send a room settings update (creator only). */
export function sendRoomUpdate(update: {
  mode?: GameMode
  goal?: GoalChoice
  perkPick?: Partial<PerkPickSettings>
  visibility?: RoomVisibility
}): void {
  if (ws?.readyState !== WebSocket.OPEN) return
  const msg: RoomUpdateMessage = { type: 'ROOM_UPDATE', ...update }
  ws.send(JSON.stringify(msg))
}

/** Send the perks kept during the pick. Returns false when not connected. */
export function sendPerkPick(perks: readonly string[]): boolean {
  if (ws?.readyState !== WebSocket.OPEN) return false
  const msg: PerkPickMessage = { type: 'PERK_PICK', perks: [...perks] }
  ws.send(JSON.stringify(msg))
  return true
}

/** Send the perks selected so far, before confirming. */
export function sendPerkSelect(perks: readonly string[]): void {
  if (ws?.readyState !== WebSocket.OPEN) return
  const msg: PerkSelectMessage = { type: 'PERK_SELECT', perks: [...perks] }
  ws.send(JSON.stringify(msg))
}

/** Ask the server to start the room's match (creator only, once the room is full). */
export function sendRoomStart(): void {
  if (ws?.readyState !== WebSocket.OPEN) return
  const msg: RoomStartMessage = { type: 'ROOM_START' }
  ws.send(JSON.stringify(msg))
}

/** Send a quit message to voluntarily leave the current match. Returns false if not connected. */
export function sendQuit(): boolean {
  if (ws?.readyState !== WebSocket.OPEN) return false
  ws.send(JSON.stringify({ type: 'QUIT' }))
  return true
}

/** Send a pause request for the current match. */
export function sendPause(): void {
  if (ws?.readyState !== WebSocket.OPEN) return
  const msg: PauseMessage = { type: 'PAUSE' }
  ws.send(JSON.stringify(msg))
}

/** Send an unpause request for the current match. */
export function sendUnpause(): void {
  if (ws?.readyState !== WebSocket.OPEN) return
  const msg: UnpauseMessage = { type: 'UNPAUSE' }
  ws.send(JSON.stringify(msg))
}

/** Send a bot request message (while in queue). */
export function sendBotRequest(): void {
  if (ws?.readyState !== WebSocket.OPEN) return
  ws.send(JSON.stringify({ type: 'BOT_REQUEST' }))
}

/** Request a rematch with the same opponent. Returns false if not connected. */
export function sendRematch(name: string, matchId: string, seatToken: string): boolean {
  if (ws?.readyState !== WebSocket.OPEN) return false
  const msg: RematchMessage = { type: 'REMATCH', name, matchId, seatToken }
  ws.send(JSON.stringify(msg))
  return true
}

/** Ask for this player's seat in a match back, after the connection dropped. */
export function sendResume(matchId: string, seatToken: string): boolean {
  if (ws?.readyState !== WebSocket.OPEN) return false
  const msg: ResumeMessage = { type: 'RESUME', matchId, seatToken }
  ws.send(JSON.stringify(msg))
  return true
}

/** Get the current sequence number (for optimistic reconciliation). */
export function getSeq(): number {
  return seq
}

/**
 * Reset the sequence counter and drop unsent actions: to 0 when starting a new
 * match, or to the server's last acknowledged batch when resuming one.
 */
export function resetSeq(to = 0): void {
  seq = to
  pendingActions = []
}

// ─── Private ─────────────────────────────────────────────────────────

function openWebSocket(url: string): void {
  onConnectionState('connecting')
  ws = new WebSocket(url)

  ws.addEventListener('open', () => {
    backoff = INITIAL_BACKOFF_MS
    onConnectionState('connected')
    startBatching()
  })

  ws.addEventListener('message', (event) => {
    try {
      const msg = JSON.parse(event.data as string) as ServerMessage
      onMessage(msg)
    } catch {
      // malformed message — ignore
    }
  })

  ws.addEventListener('close', (event) => {
    ws = null
    stopBatching()
    if (event.code === SEAT_REPLACED_CLOSE_CODE) onSeatReplaced()
    onConnectionState('disconnected')
    if (!intentionalClose) scheduleReconnect()
  })

  ws.addEventListener('error', () => {
    // 'close' will fire after 'error' — reconnect handled there
  })
}

function scheduleReconnect(): void {
  const delay = backoff + Math.random() * 500
  backoff = Math.min(backoff * 2, MAX_BACKOFF_MS)
  setTimeout(() => {
    if (!intentionalClose) void connect()
  }, delay)
}

function startBatching(): void {
  if (batchTimer) return
  batchTimer = setInterval(flushBatch, BATCH_INTERVAL_MS)
}

function stopBatching(): void {
  if (batchTimer) {
    clearInterval(batchTimer)
    batchTimer = null
  }
}

/**
 * Send any actions queued since the last batch right now instead of waiting
 * for the batch timer. Used before QUIT so the server scores the clicks the
 * player already saw counted.
 */
export function flushBatch(): void {
  if (pendingActions.length === 0) return
  if (ws?.readyState !== WebSocket.OPEN) return

  seq++
  const msg: ActionBatchMessage = {
    type: 'ACTION_BATCH',
    seq,
    actions: pendingActions.splice(0),
  }
  ws.send(JSON.stringify(msg))
}
