import { createServer } from 'node:http'
import { randomUUID } from 'node:crypto'
import WebSocket, { WebSocketServer } from 'ws'
import {
  HEARTBEAT_INTERVAL_MS,
  RECONNECT_GRACE_SEC,
  SEAT_REPLACED_CLOSE_CODE,
  SERVER_STATUS_INTERVAL_MS,
  getAvailableUpgrades,
  getModeDefinition,
  isAvailableMode,
  resolveGoal,
  resolveQuickGoal,
  sanitizeQuickGoal,
  QUICK_PERK_PICK,
} from '@game/shared'
import type {
  ClientMessage,
  GameMode,
  Goal,
  GoalChoice,
  PerkPickSettings,
  QuickGoal,
  ServerMessage,
  ServerStatusMessage,
} from '@game/shared'
import {
  addToQuickQueue,
  getQueuedGoals,
  removeFromQuickQueue,
  setQuickQueueChangeHandler,
  getQueuedPlayer,
  createRoom,
  joinRoom,
  leaveRoom,
  updateRoomSettings,
  startRoom,
  reopenRoom,
  removeFromAll,
  holdRoomSeat,
  resumeRoomSeat,
  getRoomCount,
  getRoomByPlayerId,
  roomSettings,
  listPublicRooms,
} from './matchmaking.js'
import type { LeaveRoomResult, Room, RoomSeat, RoomSnapshot } from './matchmaking.js'
import { Match, type MatchOptions } from './match.js'
import {
  getPendingRematch,
  recordFinishedMatch,
  removeFromRematchQueue,
  requestRematch,
} from './rematch.js'
import type { FinishedMatch, RematchEntry } from './rematch.js'
import { createBot } from './bot.js'
import { loadTreeFiles } from './trees.js'
import { GAME_TIME_SCALE, realTimeDelay } from './runtime-config.js'

const PORT = Number(process.env.PORT) || 10000
const HOST = process.env.HOST

// ─── Mode trees (server-authoritative) ───────────────────────────────
//
// The canonical tree files are the single source of truth, owned by the shared
// package and edited via the dev-page tree editor. Every file in its `trees/`
// folder is a mode (see `trees.ts`): the server validates + registers each one
// and caches the raw bytes to serve verbatim. Clients fetch the mode list from
// `/trees.json` and each tree from `/trees/:mode.json`, so both ends agree on
// the exact trees (multiplayer integrity).
const rawTrees = loadTreeFiles()
const modeList = JSON.stringify([...rawTrees.keys()])

// ─── HTTP Server (health check + tree files) ────────────────────────

const httpServer = createServer((req, res) => {
  // Serve the mode list and the canonical tree files (server-authoritative).
  if (req.url === '/trees.json') {
    res.writeHead(200, {
      'Content-Type': 'application/json',
      'Access-Control-Allow-Origin': '*',
      'Cache-Control': 'no-cache',
    })
    res.end(modeList)
    return
  }
  const treeMatch = /^\/trees\/([a-z0-9-]+)\.json$/u.exec(req.url ?? '/')
  if (treeMatch) {
    const raw = rawTrees.get(treeMatch[1])
    if (raw === undefined) {
      res.writeHead(404, { 'Access-Control-Allow-Origin': '*' })
      res.end('not found')
      return
    }
    res.writeHead(200, {
      'Content-Type': 'application/json',
      'Access-Control-Allow-Origin': '*',
      'Cache-Control': 'no-cache',
    })
    res.end(raw)
    return
  }

  // Health check (cold-start probe).
  res.writeHead(200, {
    'Content-Type': 'text/plain',
    'Access-Control-Allow-Origin': '*',
  })
  res.end('ok')
})

// ─── WebSocket Server ────────────────────────────────────────────────

// Compress only large messages: in practice the end-of-round match log.
// The payload cap bounds what a small compressed client message can inflate to.
const wss = new WebSocketServer({
  server: httpServer,
  path: '/ws',
  perMessageDeflate: { threshold: 16 * 1024 },
  maxPayload: 64 * 1024,
})

/** Per-connection metadata. */
interface PlayerData {
  id: string
  isAlive: boolean
}

const wsData = new Map<WebSocket, PlayerData>()
const playerMatches = new Map<string, Match>()
/**
 * Matches by id, for a `RESUME`: every running match, and each ended one for a
 * reconnect grace after it ends, so a player who dropped near the end still
 * gets their result.
 */
const matchesById = new Map<string, Match>()

/** Sanitize a display name from untrusted input. */
function sanitizeName(raw: unknown): string {
  return typeof raw === 'string'
    ? raw
        .trim()
        .replace(/\p{Cc}/gu, '')
        .slice(0, 16)
    : ''
}

// ─── Rematch ─────────────────────────────────────────────────────────

/** Both players asked for a rematch of a room match: seat them back in it. */
function reopenRoomForRematch(
  [creator, joiner]: [RematchEntry, RematchEntry],
  snapshot: RoomSnapshot,
): void {
  const result = reopenRoom(
    { id: creator.id, ws: creator.ws, name: creator.name },
    { id: joiner.id, ws: joiner.ws, name: joiner.name },
    snapshot,
    onRoomExpire,
  )
  if (!result.ok) {
    broadcast([creator, joiner], { type: 'ROOM_ERROR', reason: result.reason })
    return
  }
  for (const seat of result.room.players) sendSeat(seat, result.room)
}

/**
 * Tell a seated player the room's state: `ROOM_CREATED` to the host,
 * `ROOM_JOINED` to the guest.
 */
function sendSeat(seat: RoomSeat, room: Room): void {
  send(seat.ws, {
    type: seat.id === room.creatorId ? 'ROOM_CREATED' : 'ROOM_JOINED',
    code: room.code,
    settings: roomSettings(room),
    players: room.players.map((p) => p.name),
    seatToken: seat.seatToken,
    opponentAway: room.players.some((p) => p !== seat && p.ws === null),
  })
}

/** Settings for a quick match: a mode and goal for the pair's pick, and the quick perk pick. */
function rollQuickSettings(pick: QuickGoal): {
  mode: GameMode
  goal: Goal
  perkPick: PerkPickSettings
} {
  return { ...resolveQuickGoal(pick), perkPick: QUICK_PERK_PICK }
}

/** Callback when a room's TTL expires — notify remaining players. */
function onRoomExpire(room: Room): void {
  broadcast(room.players, { type: 'ROOM_CLOSED', reason: 'expired' })
}

wss.on('connection', (ws: WebSocket) => {
  const playerId = randomUUID()
  const data: PlayerData = { id: playerId, isAlive: true }
  wsData.set(ws, data)
  send(ws, serverStatus())

  console.info(`[connect] ${playerId}`)

  // Heartbeat pong
  ws.on('pong', () => {
    data.isAlive = true
  })

  // Route messages
  ws.on('message', (raw: Buffer) => {
    const text = raw.toString('utf8')
    const m = playerMatches.get(data.id)
    if (m) {
      // Already in a match — forward to match handler
      m.handleMessage(data.id, text)
      return
    }

    let msg: ClientMessage
    try {
      msg = JSON.parse(text) as ClientMessage
    } catch {
      return
    }

    // ── RESUME ───────────────────────────────────────────────────
    if (msg.type === 'RESUME') {
      if (getQueuedPlayer(data.id)) return // already in queue
      if (getRoomByPlayerId(data.id)) return // already in a room
      const match = typeof msg.matchId === 'string' ? matchesById.get(msg.matchId) : undefined
      const result =
        match && typeof msg.seatToken === 'string'
          ? match.resume(msg.seatToken, ws)
          : { kind: 'invalid' as const }
      if (result.kind === 'invalid') send(ws, { type: 'RESUME_FAILED' })
      if (result.kind !== 'resumed') return
      // This connection takes over the seat's player id, so its messages and
      // its close reach the match. A socket it replaced gets an id of its own,
      // so its own close (or a late message) can't touch the seat.
      removeFromRematchQueue(data.id)
      if (result.replaced) {
        const old = wsData.get(result.replaced)
        if (old) old.id = randomUUID()
      }
      console.info(`[resume] ${data.id} -> ${result.playerId}`)
      data.id = result.playerId
      return
    }

    // ── ROOM_RESUME ──────────────────────────────────────────────
    if (msg.type === 'ROOM_RESUME') {
      if (getQueuedPlayer(data.id)) return // already in queue
      if (getRoomByPlayerId(data.id)) return // already in a room
      const result =
        typeof msg.code === 'string' && typeof msg.seatToken === 'string'
          ? resumeRoomSeat(msg.code, msg.seatToken, ws)
          : { ok: false as const }
      if (!result.ok) {
        send(ws, { type: 'ROOM_ERROR', reason: 'seat_lost' })
        return
      }
      // As with a match resume: this connection takes the seat's player id,
      // and a socket it replaced gets an id of its own before it is closed.
      const { room, seat, replaced } = result
      removeFromRematchQueue(data.id)
      if (replaced) {
        const old = wsData.get(replaced)
        if (old) old.id = randomUUID()
        replaced.close(SEAT_REPLACED_CLOSE_CODE, 'seat taken by another connection')
      }
      console.info(`[room resume] ${data.id} -> ${seat.id}`)
      data.id = seat.id
      sendSeat(seat, room)
      if (!replaced) {
        broadcast(
          room.players.filter((p) => p !== seat),
          { type: 'ROOM_PLAYER_CONNECTION', name: seat.name, connected: true },
        )
      }
      return
    }

    // ── QUIT ─────────────────────────────────────────────────────
    if (msg.type === 'QUIT') {
      removeFromRematchQueue(data.id)
      notifyPlayerLeft(removeFromAll(data.id))
      return
    }

    // ── QUICK_MATCH ──────────────────────────────────────────────
    if (msg.type === 'QUICK_MATCH') {
      if (getRoomByPlayerId(data.id)) return // already in a room

      // Sent again while queued, it only changes the pick (e.g. "switch to random").
      const queued = getQueuedPlayer(data.id)
      if (!queued) removeFromRematchQueue(data.id) // starting something else gives up a rematch
      const name = queued?.name ?? sanitizeName(msg.name)
      const ticket =
        typeof msg.ticket === 'string' && msg.ticket.length <= 64 ? msg.ticket : undefined
      const pair = addToQuickQueue({ id: data.id, ws, name }, sanitizeQuickGoal(msg.goal), ticket)
      if (pair) {
        const [p1, p2] = pair.players
        const { mode, goal, perkPick } = rollQuickSettings(pair.goal)
        const match = new Match(
          { id: p1.id, ws: p1.ws!, name: p1.name },
          { id: p2.id, ws: p2.ws!, name: p2.name },
          mode,
          goal,
          { perkPick, quickPick: true },
        )
        startMatch(match)
      }
      return
    }

    // ── REMATCH ──────────────────────────────────────────────────
    if (msg.type === 'REMATCH') {
      if (getQueuedPlayer(data.id)) return // already in queue
      if (getRoomByPlayerId(data.id)) return // already in a room
      if (!msg.matchId || typeof msg.matchId !== 'string') return
      if (typeof msg.seatToken !== 'string') return

      const result = requestRematch(msg.matchId, {
        id: data.id,
        ws,
        name: sanitizeName(msg.name),
        seatToken: msg.seatToken,
      })
      if (result.kind === 'expired') send(ws, { type: 'ROOM_ERROR', reason: 'rematch_expired' })
      if (result.kind !== 'paired') return
      const { pair, finished } = result
      // A room match goes back to its room for the host to start again; a
      // quick match replays its settings straight away.
      if (finished.room !== null) {
        const { mode, goal, perkPick, lastPerks } = finished
        reopenRoomForRematch(pair, { ...finished.room, mode, goal, perkPick, lastPerks })
        return
      }
      startMatch(
        new Match(
          { id: pair[0].id, ws: pair[0].ws, name: pair[0].name },
          { id: pair[1].id, ws: pair[1].ws, name: pair[1].name },
          finished.mode,
          resolveGoal(finished.mode, finished.goal),
          {
            perkPick: finished.perkPick,
            quickPick: finished.quickPick,
            lastPerks: finished.lastPerks,
          },
        ),
      )
      return
    }

    // ── ROOM_CREATE ──────────────────────────────────────────────
    if (msg.type === 'ROOM_CREATE') {
      if (getQueuedPlayer(data.id)) return // already in queue
      if (getRoomByPlayerId(data.id)) return // already in a room

      removeFromRematchQueue(data.id) // starting something else gives up a rematch
      const name = sanitizeName(msg.name)
      const result = createRoom({ id: data.id, ws, name }, onRoomExpire)
      if (!result.ok) {
        send(ws, { type: 'ROOM_ERROR', reason: result.reason })
        return
      }
      sendSeat(result.room.players[0], result.room)
      return
    }

    // ── ROOM_JOIN ────────────────────────────────────────────────
    if (msg.type === 'ROOM_JOIN') {
      if (getQueuedPlayer(data.id)) return // already in queue
      if (getRoomByPlayerId(data.id)) return // already in a room

      const name = sanitizeName(msg.name)
      const code = typeof msg.code === 'string' ? msg.code.toUpperCase().trim() : ''
      if (!code) return
      removeFromRematchQueue(data.id) // starting something else gives up a rematch

      const result = joinRoom({ id: data.id, ws, name }, code)
      if (!result.ok) {
        send(ws, { type: 'ROOM_ERROR', reason: result.reason })
        return
      }

      // Confirm join to the joiner; the creator starts the match from here.
      sendSeat(result.room.players.at(-1)!, result.room)
      broadcast(
        result.room.players.filter((p) => p.id !== data.id),
        { type: 'ROOM_PLAYER_JOINED', name },
      )
      return
    }

    // ── ROOM_BROWSE ──────────────────────────────────────────────
    if (msg.type === 'ROOM_BROWSE') {
      send(ws, { type: 'ROOM_LIST', rooms: listPublicRooms(), activeRooms: getRoomCount() })
      return
    }

    // ── ROOM_START ───────────────────────────────────────────────
    if (msg.type === 'ROOM_START') {
      const result = startRoom(data.id)
      if (!result.ok) return
      const { room } = result
      // Creator = player 1, whoever joined = player 2.
      const creator = room.players.find((p) => p.id === room.creatorId)!
      const joiner = room.players.find((p) => p.id !== creator.id)!
      startMatch(
        new Match(
          { id: creator.id, ws: creator.ws!, name: creator.name },
          { id: joiner.id, ws: joiner.ws!, name: joiner.name },
          room.mode,
          resolveGoal(room.mode, room.goal),
          { perkPick: room.perkPick, lastPerks: room.lastPerks },
        ),
        room,
      )
      return
    }

    // ── ROOM_UPDATE ──────────────────────────────────────────────
    if (msg.type === 'ROOM_UPDATE') {
      const result = updateRoomSettings(data.id, {
        mode: isAvailableMode(msg.mode) ? msg.mode : undefined,
        goal: msg.goal,
        perkPick: msg.perkPick,
        visibility: msg.visibility,
      })
      if (!result.ok) return

      const room = getRoomByPlayerId(data.id)
      if (room) broadcast(room.players, { type: 'ROOM_UPDATED', settings: result.settings })
      return
    }

    // ── BOT_REQUEST ──────────────────────────────────────────────
    if (msg.type === 'BOT_REQUEST') {
      // Try quick-match queue first
      const queueEntry = getQueuedPlayer(data.id)
      if (queueEntry) {
        removeFromQuickQueue(data.id)
        const { mode, goal, perkPick } = rollQuickSettings(queueEntry.goal)
        startBotMatch({ id: data.id, ws, name: queueEntry.name }, mode, goal, {
          perkPick,
          quickPick: true,
        })
        return
      }

      // Try rematch queue (player clicked "play against a bot" after a rematch)
      const pending = getPendingRematch(data.id)
      if (pending) {
        removeFromRematchQueue(data.id)
        const { mode, goal, perkPick, quickPick, lastPerks, seatTokens } = pending.finished
        // The human sits first against the bot, so their old seat's pick goes first.
        const seat = seatTokens.indexOf(pending.entry.seatToken)
        startBotMatch({ id: data.id, ws, name: pending.entry.name }, mode, goal, {
          perkPick,
          quickPick,
          lastPerks: lastPerks && {
            offer: lastPerks.offer,
            picks: [lastPerks.picks[seat], lastPerks.picks[1 - seat]],
          },
        })
        return
      }

      // Try room (only if creator and alone)
      const room = getRoomByPlayerId(data.id)
      if (room?.creatorId === data.id && room.players.length === 1) {
        const { mode, goal, perkPick } = room
        const name = room.players[0].name
        leaveRoom(data.id) // destroys the now-empty room
        startBotMatch({ id: data.id, ws, name }, mode, goal, { perkPick })
      }
    }
  })

  // A protocol error (e.g. a message over `maxPayload`): ws closes the socket and
  // 'close' cleans up, but an unhandled 'error' would crash the process.
  ws.on('error', (err) => {
    console.warn(`[ws error] ${data.id}: ${err.message}`)
  })

  // Handle disconnect
  ws.on('close', () => {
    console.info(`[disconnect] ${data.id}`)
    wsData.delete(ws) // first, so a status pushed by the cleanup no longer counts it
    removeFromRematchQueue(data.id)
    const m = playerMatches.get(data.id)
    if (m) {
      m.handleDisconnect(data.id, ws)
      return
    }
    removeFromQuickQueue(data.id)
    // A room keeps the seat for a while, so a dropped connection can come back to it.
    const held = holdRoomSeat(data.id, notifyPlayerLeft)
    if (held) {
      broadcast(
        held.room.players.filter((p) => p !== held.seat),
        { type: 'ROOM_PLAYER_CONNECTION', name: held.seat.name, connected: false },
      )
    }
  })
})

// ─── Helpers ─────────────────────────────────────────────────────────

function send(ws: WebSocket | null, msg: ServerMessage): void {
  if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg))
}

function broadcast(players: readonly { ws: WebSocket | null }[], msg: ServerMessage): void {
  for (const p of players) send(p.ws, msg)
}

/** Tell whoever is left in a room that a player left it. */
function notifyPlayerLeft(result: LeaveRoomResult): void {
  if (!result || result.destroyed) return
  broadcast(result.room.players, {
    type: 'ROOM_PLAYER_LEFT',
    name: result.leaverName,
    promoted: result.promoted,
  })
}

function startBotMatch(
  human: { id: string; ws: WebSocket; name: string },
  mode: GameMode,
  goal: GoalChoice,
  options: Omit<MatchOptions, 'bot'> = {},
): void {
  const modeDef = getModeDefinition(mode)
  const played = resolveGoal(mode, goal)
  const bot = createBot(mode, modeDef, getAvailableUpgrades(modeDef, played))
  const botPlayer = { id: `bot-${randomUUID()}`, ws: null, name: 'Bot' }
  startMatch(new Match(human, botPlayer, mode, played, { ...options, bot }))
}

/**
 * Register a match, wire up cleanup, and start it. `fromRoom` is the room a
 * room match was started from, so a rematch can reopen it.
 */
function startMatch(match: Match, fromRoom?: Pick<Room, 'code' | 'goal' | 'visibility'>): void {
  // Plain data only, so neither the room nor the match outlives its rematch window.
  const finished: Omit<FinishedMatch, 'lastPerks'> = {
    mode: match.mode,
    goal: fromRoom?.goal ?? match.goal,
    perkPick: match.perkPick,
    quickPick: match.quickPick,
    room: fromRoom ? { code: fromRoom.code, visibility: fromRoom.visibility } : null,
    seatTokens: match.getSeatTokens(),
  }
  for (const pid of match.getPlayerIds()) {
    playerMatches.set(pid, match)
  }
  matchesById.set(match.id, match)
  match.onEnd(() => {
    for (const pid of match.getPlayerIds()) {
      playerMatches.delete(pid)
    }
    setTimeout(
      () => {
        matchesById.delete(match.id)
      },
      realTimeDelay(RECONNECT_GRACE_SEC * 1000),
    ).unref()
    const lastPerks = match.getPerkPickResult()
    recordFinishedMatch(match.id, { ...finished, lastPerks }, (waiting) => {
      send(waiting.ws, { type: 'ROOM_ERROR', reason: 'rematch_expired' })
    })
  })
  match.start()
}

// ─── Heartbeat ───────────────────────────────────────────────────────

const heartbeat = setInterval(() => {
  for (const [ws, pdata] of [...wsData]) {
    if (!pdata.isAlive) {
      ws.terminate()
      continue
    }
    pdata.isAlive = false
    ws.ping()
  }
}, realTimeDelay(HEARTBEAT_INTERVAL_MS))

// ─── Server Status Broadcast ─────────────────────────────────────────

function serverStatus(): ServerStatusMessage {
  return {
    type: 'SERVER_STATUS',
    activeRooms: getRoomCount(),
    onlinePlayers: wsData.size,
    queuedGoals: getQueuedGoals(),
  }
}

const statusBroadcast = setInterval(() => {
  const payload = JSON.stringify(serverStatus())
  for (const [client] of wsData) {
    if (client.readyState === WebSocket.OPEN) {
      client.send(payload)
    }
  }
}, realTimeDelay(SERVER_STATUS_INTERVAL_MS))

// Waiting players learn about queue changes at once, not on the next broadcast.
setQuickQueueChangeHandler((queued) => {
  broadcast(queued, serverStatus())
})

wss.on('close', () => {
  clearInterval(heartbeat)
  clearInterval(statusBroadcast)
})

// ─── Start ───────────────────────────────────────────────────────────

httpServer.listen(PORT, HOST, () => {
  console.info(
    `incremenTal server listening on ${HOST ?? 'all interfaces'}:${PORT}${
      GAME_TIME_SCALE === 1 ? '' : ` (game time ×${GAME_TIME_SCALE})`
    }`,
  )
})
