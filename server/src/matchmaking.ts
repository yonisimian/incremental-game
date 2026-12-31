import { randomUUID } from 'node:crypto'
import type WebSocket from 'ws'
import type {
  GameMode,
  GoalChoice,
  PerkPickSettings,
  PublicRoom,
  QuickGoal,
  RoomSettings,
  RoomVisibility,
} from '@game/shared'
import {
  MAX_ROOMS,
  RECONNECT_GRACE_SEC,
  ROOM_TTL_MS,
  DEFAULT_PERK_PICK,
  getDefaultGoal,
  getModeDefinition,
  DEFAULT_MODE,
  isAvailableGoalChoice,
  isAvailableMode,
  clampPerkPick,
  sanitizeGoalChoice,
  updatePerkPick,
} from '@game/shared'
import type { PerkPickResult } from './match.js'
import { realTimeDelay } from './runtime-config.js'

// ─── Types ───────────────────────────────────────────────────────────

interface QueuedPlayer {
  id: string
  ws: WebSocket | null
  name: string
}

/**
 * A player seated in a room. When their connection drops, `ws` goes `null`
 * and the seat is held for {@link RECONNECT_GRACE_SEC}, so the same tab can
 * take it back (`resumeRoomSeat`) with its seat token.
 */
export interface RoomSeat extends QueuedPlayer {
  /** Proves a reconnecting client owns this seat. Sent only to its holder. */
  seatToken: string
  /** Runs while the seat is held for a dropped player; `null` while connected. */
  graceTimer: ReturnType<typeof setTimeout> | null
}

export interface Room {
  code: string
  creatorId: string
  /** The creator first: promotion on a leave keeps it that way. */
  players: RoomSeat[]
  mode: GameMode
  goal: GoalChoice
  /** How the match picks perks, held to what the mode allows. */
  perkPick: PerkPickSettings
  /** The last match's perks, offered again until the mode, the perk pick or a player changes. */
  lastPerks: PerkPickResult | null
  /** Whether Browse rooms lists it while it has a free seat. */
  visibility: RoomVisibility
  createdAt: number
  ttlTimer: ReturnType<typeof setTimeout> | null
  /** Callback invoked when the TTL timer fires. Set at creation time. */
  onExpire: (room: Room) => void
}

// ─── Quick-Match Queue ───────────────────────────────────────────────

interface QuickQueueEntry extends QueuedPlayer {
  goal: QuickGoal
  /** The client's ticket for this stay in the queue (see `QuickMatchMessage`). */
  ticket?: string
}

/** Waiting players, longest wait first. */
const quickQueue: QuickQueueEntry[] = []

let onQuickQueueChange: (queued: readonly QueuedPlayer[]) => void = () => {}

/** Called with the players still waiting after every change to the quick-match queue. */
export function setQuickQueueChangeHandler(
  handler: (queued: readonly QueuedPlayer[]) => void,
): void {
  onQuickQueueChange = handler
}

/** Two quick-match players paired, longest wait first, and the goal they agreed on. */
export interface QuickPair {
  players: [QueuedPlayer, QueuedPlayer]
  /** The shared goal type, or `random` when neither picked one. */
  goal: QuickGoal
}

/** Whether two picks can share a match: equal, or either takes any goal. */
function goalsMatch(a: QuickGoal, b: QuickGoal): boolean {
  return a === 'random' || b === 'random' || a === b
}

/**
 * Queue a player for quick match, wanting `goal`, and pair them with the
 * longest-waiting player whose pick is compatible (see `goalsMatch`). A player
 * already queued only changes their pick and keeps their place. An entry
 * another connection holds under the same `ticket` is dropped first: it is the
 * same client, reconnected before the server noticed. Returns the pair, both
 * out of the queue, or `null` while they wait.
 *
 * Nobody picking `random` ever waits beside anyone else, since they would
 * have paired with them, so `random` simply takes the longest wait.
 */
export function addToQuickQueue(
  player: QueuedPlayer,
  goal: QuickGoal = 'random',
  ticket?: string,
): QuickPair | null {
  const stale =
    ticket === undefined
      ? undefined
      : quickQueue.find((p) => p.ticket === ticket && p.id !== player.id)
  if (stale) dequeue(stale.id)
  let entry = quickQueue.find((p) => p.id === player.id)
  if (entry) entry.goal = goal
  else {
    entry = { ...player, goal, ticket }
    quickQueue.push(entry)
  }
  const self = entry
  const partner = quickQueue.find((p) => p !== self && goalsMatch(p.goal, self.goal))
  if (!partner) {
    onQuickQueueChange(quickQueue)
    return null
  }

  const [first, second] =
    quickQueue.indexOf(partner) < quickQueue.indexOf(self) ? [partner, self] : [self, partner]
  dequeue(first.id)
  dequeue(second.id)
  onQuickQueueChange(quickQueue)
  return {
    players: [toPlayer(first), toPlayer(second)],
    goal: self.goal === 'random' ? partner.goal : self.goal,
  }
}

function toPlayer({ id, ws, name }: QuickQueueEntry): QueuedPlayer {
  return { id, ws, name }
}

/** Remove a player from the quick-match queue. */
export function removeFromQuickQueue(playerId: string): void {
  if (dequeue(playerId)) onQuickQueueChange(quickQueue)
}

function dequeue(playerId: string): boolean {
  const idx = quickQueue.findIndex((p) => p.id === playerId)
  if (idx === -1) return false
  quickQueue.splice(idx, 1)
  return true
}

/** Look up a queued player, with their goal pick, by ID (for bot-request). */
export function getQueuedPlayer(playerId: string): QuickQueueEntry | undefined {
  return quickQueue.find((p) => p.id === playerId)
}

/** The goals players wait on, each once. */
export function getQueuedGoals(): QuickGoal[] {
  return [...new Set(quickQueue.map((p) => p.goal))]
}

// ─── Rooms ───────────────────────────────────────────────────────────

const rooms = new Map<string, Room>()
const playerRooms = new Map<string, string>()

/** Generate a 6-char room code (no I/O/0/1 for readability). */
function generateRoomCode(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
  let code: string
  do {
    code = ''
    for (let i = 0; i < 6; i++) {
      code += chars[Math.floor(Math.random() * chars.length)]
    }
  } while (rooms.has(code))
  return code
}

/** Seat a player in a room, with a fresh seat token. */
function toSeat({ id, ws, name }: QueuedPlayer): RoomSeat {
  return { id, ws, name, seatToken: randomUUID(), graceTimer: null }
}

function clearGraceTimer(seat: RoomSeat): void {
  if (seat.graceTimer) {
    clearTimeout(seat.graceTimer)
    seat.graceTimer = null
  }
}

/** Destroy a room, clearing its TTL timer and any held seat's grace. */
function destroyRoom(code: string): void {
  const room = rooms.get(code)
  if (!room) return
  if (room.ttlTimer) clearTimeout(room.ttlTimer)
  for (const p of room.players) {
    clearGraceTimer(p)
    playerRooms.delete(p.id)
  }
  rooms.delete(code)
  console.info(`[room] destroyed ${code}`)
}

/**
 * Start (or restart) the TTL timer. It runs until the creator starts the match,
 * so a room that fills up but never starts still expires.
 */
function startTtlTimer(room: Room): void {
  if (room.ttlTimer) clearTimeout(room.ttlTimer)
  room.ttlTimer = setTimeout(() => {
    room.onExpire(room)
    destroyRoom(room.code)
  }, realTimeDelay(ROOM_TTL_MS))
}

/** Cancel the TTL timer (the match is starting, or the room is going away). */
function cancelTtlTimer(room: Room): void {
  if (room.ttlTimer) {
    clearTimeout(room.ttlTimer)
    room.ttlTimer = null
  }
}

type CreateRoomResult =
  | { ok: true; room: Room }
  | { ok: false; reason: 'room_limit' | 'already_in_room' }

/** Register a room and seat its players, then start its clock. */
function openRoom(
  fields: Omit<Room, 'createdAt' | 'ttlTimer' | 'players'> & { players: QueuedPlayer[] },
): Room {
  const room: Room = {
    ...fields,
    players: fields.players.map(toSeat),
    createdAt: Date.now(),
    ttlTimer: null,
  }
  rooms.set(room.code, room)
  for (const p of room.players) playerRooms.set(p.id, room.code)
  startTtlTimer(room)
  return room
}

/**
 * Create a new room. The creator becomes the first player.
 * Default settings: the default mode and its default goal, private.
 */
export function createRoom(player: QueuedPlayer, onExpire: (room: Room) => void): CreateRoomResult {
  if (playerRooms.has(player.id)) return { ok: false, reason: 'already_in_room' }
  if (rooms.size >= MAX_ROOMS) return { ok: false, reason: 'room_limit' }

  const room = openRoom({
    code: generateRoomCode(),
    creatorId: player.id,
    players: [player],
    mode: DEFAULT_MODE,
    goal: getDefaultGoal(DEFAULT_MODE),
    perkPick: clampPerkPick(getModeDefinition(DEFAULT_MODE), DEFAULT_PERK_PICK),
    lastPerks: null,
    visibility: 'private',
    onExpire,
  })
  console.info(`[room] created ${room.code} by ${player.id}`)
  return { ok: true, room }
}

/** What a room looked like when its match started — enough to reopen it. */
export interface RoomSnapshot {
  code: string
  mode: GameMode
  goal: GoalChoice
  perkPick: PerkPickSettings
  lastPerks: PerkPickResult | null
  visibility: RoomVisibility
}

/**
 * Seat two players back in their room after a match, with the mode and goal
 * pick the match was started from (a `random` pick comes back as `random`)
 * and its visibility.
 * The old code is reused while it's free, so the first round's invite link
 * keeps working; the creator keeps the host seat. Full but not started, so the
 * TTL runs until the host presses Start.
 */
export function reopenRoom(
  creator: QueuedPlayer,
  joiner: QueuedPlayer,
  snapshot: RoomSnapshot,
  onExpire: (room: Room) => void,
): CreateRoomResult {
  if (playerRooms.has(creator.id) || playerRooms.has(joiner.id)) {
    return { ok: false, reason: 'already_in_room' }
  }
  if (rooms.size >= MAX_ROOMS) return { ok: false, reason: 'room_limit' }

  const room = openRoom({
    code: rooms.has(snapshot.code) ? generateRoomCode() : snapshot.code,
    creatorId: creator.id,
    players: [creator, joiner],
    mode: snapshot.mode,
    goal: snapshot.goal,
    perkPick: snapshot.perkPick,
    lastPerks: snapshot.lastPerks,
    visibility: snapshot.visibility,
    onExpire,
  })
  console.info(`[room] reopened ${room.code} for a rematch`)
  return { ok: true, room }
}

type JoinRoomResult =
  | { ok: true; room: Room }
  | { ok: false; reason: 'full' | 'not_found' | 'already_in_room' }

/**
 * Join an existing room by code. A full room stays in the map, waiting for
 * its creator to start the match (`startRoom`). Any room joins by its code,
 * whatever its visibility.
 */
export function joinRoom(player: QueuedPlayer, code: string): JoinRoomResult {
  if (playerRooms.has(player.id)) return { ok: false, reason: 'already_in_room' }
  const normalized = code.toUpperCase()
  const room = rooms.get(normalized)
  if (!room) return { ok: false, reason: 'not_found' }
  if (room.players.length >= 2) return { ok: false, reason: 'full' }

  room.players.push(toSeat(player))
  playerRooms.set(player.id, normalized)

  // The clock restarts on a join so a full room whose host never presses
  // Start still expires, but only after a full TTL from the join.
  startTtlTimer(room)
  console.info(`[room] ${normalized} now has ${room.players.length} player(s)`)
  return { ok: true, room }
}

type StartRoomResult =
  | { ok: true; room: Room }
  | { ok: false; reason: 'not_in_room' | 'not_creator' | 'not_full' | 'player_away' }

/**
 * Start a full room's match. Only the creator may call this, and not while a
 * seat is held for a dropped player. The room is atomically removed from the
 * map so a late leave or join can't touch a room whose match is already under
 * way.
 */
export function startRoom(playerId: string): StartRoomResult {
  const code = playerRooms.get(playerId)
  const room = code === undefined ? undefined : rooms.get(code)
  if (code === undefined || !room) return { ok: false, reason: 'not_in_room' }
  if (room.creatorId !== playerId) return { ok: false, reason: 'not_creator' }
  if (room.players.length < 2) return { ok: false, reason: 'not_full' }
  if (room.players.some((p) => p.ws === null)) return { ok: false, reason: 'player_away' }

  cancelTtlTimer(room)
  for (const p of room.players) playerRooms.delete(p.id)
  rooms.delete(code)
  console.info(`[room] ${code} started by its creator`)
  return { ok: true, room }
}

type UpdateResult = { ok: true; settings: RoomSettings } | { ok: false }

/**
 * Update room settings. Only the creator may call this.
 * Validates mode/goal/perk pick/visibility. If mode changes and the current goal pick
 * isn't available in the new mode, resets it to the new mode's default; the
 * perk pick is held to what the new mode allows.
 */
export function updateRoomSettings(
  playerId: string,
  update: { mode?: GameMode; goal?: GoalChoice; perkPick?: unknown; visibility?: unknown },
): UpdateResult {
  const code = playerRooms.get(playerId)
  if (!code) return { ok: false }
  const room = rooms.get(code)
  if (!room) return { ok: false }
  if (room.creatorId !== playerId) return { ok: false }
  const { mode, perkPick } = room

  // Validate mode
  if (update.mode !== undefined) {
    if (!isAvailableMode(update.mode)) return { ok: false }
    room.mode = update.mode
    // Check if the current goal pick is still valid for the new mode
    if (!isAvailableGoalChoice(room.mode, room.goal)) {
      room.goal = getDefaultGoal(room.mode)
    }
    room.perkPick = clampPerkPick(getModeDefinition(room.mode), room.perkPick)
  }

  // Validate goal — unknown types (and `random` with nothing to roll) are
  // silently ignored. The label and safety cap always come from our own data.
  if (update.goal !== undefined) {
    const goal = sanitizeGoalChoice(room.mode, update.goal)
    if (goal) room.goal = goal
  }

  // Bad fields are ignored, like an unknown goal; numbers are clamped.
  if (update.perkPick !== undefined) {
    room.perkPick = updatePerkPick(getModeDefinition(room.mode), room.perkPick, update.perkPick)
  }

  if (update.visibility === 'private' || update.visibility === 'public') {
    room.visibility = update.visibility
  }

  const next = room.perkPick
  if (
    room.mode !== mode ||
    next.on !== perkPick.on ||
    next.pick !== perkPick.pick ||
    next.offered !== perkPick.offered
  ) {
    room.lastPerks = null
  }

  return { ok: true, settings: roomSettings(room) }
}

/** What clients are told a room's settings are. */
export function roomSettings(room: Room): RoomSettings {
  return { mode: room.mode, goal: room.goal, perkPick: room.perkPick, visibility: room.visibility }
}

/**
 * The rooms Browse rooms lists: public, with a free seat, oldest first so the
 * longest wait is filled first. A room whose match started is already out of
 * the map (`startRoom`).
 */
export function listPublicRooms(): PublicRoom[] {
  const listed: PublicRoom[] = []
  for (const room of rooms.values()) {
    if (room.visibility !== 'public' || room.players.length !== 1) continue
    listed.push({ code: room.code, host: room.players[0].name, settings: roomSettings(room) })
  }
  return listed
}

export type LeaveRoomResult =
  | { destroyed: true }
  | { destroyed: false; room: Room; promoted: boolean; leaverName: string }
  | null // player wasn't in a room

/**
 * Remove a player from their room.
 * If the room is now empty, destroy it.
 * If another player remains, promote them to creator if needed.
 */
export function leaveRoom(playerId: string): LeaveRoomResult {
  const code = playerRooms.get(playerId)
  if (!code) return null
  const room = rooms.get(code)
  if (!room) {
    playerRooms.delete(playerId)
    return null
  }

  const leaver = room.players.find((p) => p.id === playerId)
  if (leaver) clearGraceTimer(leaver)
  const leaverName = leaver?.name ?? 'Player'
  room.players = room.players.filter((p) => p.id !== playerId)
  playerRooms.delete(playerId)
  room.lastPerks = null

  if (room.players.length === 0) {
    destroyRoom(code)
    return { destroyed: true }
  }

  // Promote remaining player to creator if the leaver was the creator
  const promoted = room.creatorId === playerId
  if (promoted) {
    room.creatorId = room.players[0].id
  }

  // Room is now non-full — restart TTL timer
  startTtlTimer(room)

  return { destroyed: false, room, promoted, leaverName }
}

/**
 * Remove a player from all tracking (queue + rooms): they quit.
 */
export function removeFromAll(playerId: string): LeaveRoomResult {
  removeFromQuickQueue(playerId)
  return leaveRoom(playerId)
}

/** Get the number of active rooms. */
export function getRoomCount(): number {
  return rooms.size
}

/** Look up a room by player ID. */
export function getRoomByPlayerId(playerId: string): Room | undefined {
  const code = playerRooms.get(playerId)
  if (!code) return undefined
  return rooms.get(code)
}

/**
 * A room player's connection dropped: hold their seat for
 * {@link RECONNECT_GRACE_SEC}, keeping the room, its code and their role, so
 * they can take it back (`resumeRoomSeat`). If they don't, they leave the room
 * as if they had quit, and `onGraceEnd` gets the leave. Returns the room and
 * the seat, or `null` when the player was in no room.
 */
export function holdRoomSeat(
  playerId: string,
  onGraceEnd: (result: LeaveRoomResult) => void,
): { room: Room; seat: RoomSeat } | null {
  const room = getRoomByPlayerId(playerId)
  const seat = room?.players.find((p) => p.id === playerId)
  if (!room || !seat) return null
  seat.ws = null
  clearGraceTimer(seat)
  seat.graceTimer = setTimeout(
    () => {
      seat.graceTimer = null
      console.info(`[room] ${room.code} gave up ${playerId}'s seat`)
      onGraceEnd(leaveRoom(playerId))
    },
    realTimeDelay(RECONNECT_GRACE_SEC * 1000),
  )
  console.info(`[room] ${room.code} holds ${playerId}'s seat`)
  return { room, seat }
}

type ResumeRoomSeatResult =
  | {
      ok: true
      room: Room
      seat: RoomSeat
      /** The socket that held the seat until now, if the server still had it open. */
      replaced: WebSocket | null
    }
  | { ok: false }

/**
 * Give a seat back to a reconnecting client that shows its seat token. A seat
 * still held by an open socket (the server hasn't noticed the drop yet, or the
 * room went on in a duplicated tab) moves to the new one, and the caller
 * closes the old.
 */
export function resumeRoomSeat(
  code: string,
  seatToken: string,
  ws: WebSocket,
): ResumeRoomSeatResult {
  const room = rooms.get(code.toUpperCase())
  const seat = room?.players.find((p) => p.seatToken === seatToken)
  if (!room || !seat) return { ok: false }
  clearGraceTimer(seat)
  const replaced = seat.ws
  seat.ws = ws
  console.info(`[room] ${room.code} gave ${seat.id} their seat back`)
  return { ok: true, room, seat, replaced }
}
