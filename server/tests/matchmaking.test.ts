import { beforeEach, describe, expect, it, vi } from 'vitest'
import type WebSocket from 'ws'
import { MAX_ROOMS, MAX_TARGET_SCORE, RANDOM_GOAL, RECONNECT_GRACE_SEC } from '@game/shared'
import testTreeFile from '@game/shared/test-trees/test.json' with { type: 'json' }

function mockWs(): WebSocket {
  return { readyState: 1, send: vi.fn() } as unknown as WebSocket
}

function player(id: string) {
  return { id, ws: mockWs(), name: `Player ${id}` }
}

const noop = () => {}

describe('quick-match queue', () => {
  let addToQuickQueue: (typeof import('../src/matchmaking.js'))['addToQuickQueue']
  let removeFromQuickQueue: (typeof import('../src/matchmaking.js'))['removeFromQuickQueue']
  let getQueuedPlayer: (typeof import('../src/matchmaking.js'))['getQueuedPlayer']
  let getQueuedGoals: (typeof import('../src/matchmaking.js'))['getQueuedGoals']
  let setQuickQueueChangeHandler: (typeof import('../src/matchmaking.js'))['setQuickQueueChangeHandler']

  beforeEach(async () => {
    vi.resetModules()
    const mod = await import('../src/matchmaking.js')
    addToQuickQueue = mod.addToQuickQueue
    removeFromQuickQueue = mod.removeFromQuickQueue
    getQueuedPlayer = mod.getQueuedPlayer
    getQueuedGoals = mod.getQueuedGoals
    setQuickQueueChangeHandler = mod.setQuickQueueChangeHandler
  })

  it('returns null when only one player is queued', () => {
    expect(addToQuickQueue(player('p1'))).toBeNull()
  })

  it('returns a pair when two players are queued', () => {
    addToQuickQueue(player('p1'))
    const pair = addToQuickQueue(player('p2'))
    expect(pair).not.toBeNull()
    expect(pair!.players.map((p) => p.id)).toEqual(['p1', 'p2'])
    expect(pair!.goal).toBe('random')
  })

  describe('goal picks', () => {
    const ids = (pair: ReturnType<typeof addToQuickQueue>) => pair?.players.map((p) => p.id)

    it('pairs two players on the same goal', () => {
      addToQuickQueue(player('p1'), 'timed')
      const pair = addToQuickQueue(player('p2'), 'timed')
      expect(ids(pair)).toEqual(['p1', 'p2'])
      expect(pair!.goal).toBe('timed')
    })

    it('keeps players on different goals apart', () => {
      expect(addToQuickQueue(player('p1'), 'timed')).toBeNull()
      expect(addToQuickQueue(player('p2'), 'target-score')).toBeNull()
      expect(getQueuedPlayer('p1')?.goal).toBe('timed')
      expect(getQueuedPlayer('p2')?.goal).toBe('target-score')
    })

    it('pairs random with the longest wait, playing that goal', () => {
      addToQuickQueue(player('p1'), 'timed')
      addToQuickQueue(player('p2'), 'target-score')
      const pair = addToQuickQueue(player('p3'))
      expect(ids(pair)).toEqual(['p1', 'p3'])
      expect(pair!.goal).toBe('timed')
      expect(getQueuedPlayer('p2')).toBeDefined()
    })

    it('pairs a goal with a waiting random player, playing that goal', () => {
      addToQuickQueue(player('p1'))
      const pair = addToQuickQueue(player('p2'), 'buy-upgrade')
      expect(ids(pair)).toEqual(['p1', 'p2'])
      expect(pair!.goal).toBe('buy-upgrade')
    })

    it('re-queuing changes the pick and keeps the place in line', () => {
      addToQuickQueue(player('p1'), 'timed')
      addToQuickQueue(player('p2'), 'target-score')
      expect(addToQuickQueue(player('p3'), 'buy-upgrade')).toBeNull()
      // p3 switches to random: pairs with the longest wait, p1, and stays second.
      const pair = addToQuickQueue(player('p3'), 'random')
      expect(ids(pair)).toEqual(['p1', 'p3'])
      expect(pair!.goal).toBe('timed')
    })

    it('a waiting player switching to random pairs with someone queued after them', () => {
      addToQuickQueue(player('p1'), 'timed')
      addToQuickQueue(player('p2'), 'target-score')
      const pair = addToQuickQueue(player('p1'), 'random')
      expect(ids(pair)).toEqual(['p1', 'p2'])
      expect(pair!.goal).toBe('target-score')
    })

    it('reports each waited-on goal once', () => {
      expect(getQueuedGoals()).toEqual([])
      addToQuickQueue(player('p1'), 'timed')
      addToQuickQueue(player('p2'), 'target-score')
      addToQuickQueue(player('p2'), 'target-score')
      expect(getQueuedGoals()).toEqual(['timed', 'target-score'])
    })

    it('reports each change once, with the players still waiting', () => {
      const waiting: string[][] = []
      setQuickQueueChangeHandler((queued) => waiting.push(queued.map((p) => p.id)))
      addToQuickQueue(player('p1'), 'timed')
      addToQuickQueue(player('p2'), 'target-score')
      addToQuickQueue(player('p3'), 'timed') // pairs with p1
      removeFromQuickQueue('ghost')
      removeFromQuickQueue('p2')
      expect(waiting).toEqual([['p1'], ['p1', 'p2'], ['p2'], []])
    })
  })

  it('empties the queue after a match', () => {
    addToQuickQueue(player('p1'))
    addToQuickQueue(player('p2'))
    expect(addToQuickQueue(player('p3'))).toBeNull()
  })

  it('removes a queued player before matching', () => {
    addToQuickQueue(player('p1'))
    removeFromQuickQueue('p1')
    expect(addToQuickQueue(player('p2'))).toBeNull()
  })

  it('replaces the entry a reconnected client left under its ticket, never pairing it with itself', () => {
    addToQuickQueue(player('old-socket'), 'random', 'tab-ticket')
    expect(addToQuickQueue(player('new-socket'), 'random', 'tab-ticket')).toBeNull()
    expect(getQueuedPlayer('old-socket')).toBeUndefined()
    const pair = addToQuickQueue(player('p2'), 'random', 'other-ticket')
    expect(pair?.players.map((p) => p.id)).toEqual(['new-socket', 'p2'])
  })

  it('tolerates removing an unknown player ID', () => {
    expect(() => {
      removeFromQuickQueue('ghost')
    }).not.toThrow()
  })

  it('finds a queued player by ID', () => {
    addToQuickQueue(player('p1'))
    expect(getQueuedPlayer('p1')).toBeDefined()
    expect(getQueuedPlayer('p1')!.id).toBe('p1')
  })

  it('returns undefined for a non-queued player', () => {
    expect(getQueuedPlayer('ghost')).toBeUndefined()
  })
})

describe('rooms', () => {
  let createRoom: (typeof import('../src/matchmaking.js'))['createRoom']
  let joinRoom: (typeof import('../src/matchmaking.js'))['joinRoom']
  let startRoom: (typeof import('../src/matchmaking.js'))['startRoom']
  let leaveRoom: (typeof import('../src/matchmaking.js'))['leaveRoom']
  let updateRoomSettings: (typeof import('../src/matchmaking.js'))['updateRoomSettings']
  let getRoomCount: (typeof import('../src/matchmaking.js'))['getRoomCount']
  let getRoomByPlayerId: (typeof import('../src/matchmaking.js'))['getRoomByPlayerId']
  let removeFromAll: (typeof import('../src/matchmaking.js'))['removeFromAll']
  let reopenRoom: (typeof import('../src/matchmaking.js'))['reopenRoom']
  let listPublicRooms: (typeof import('../src/matchmaking.js'))['listPublicRooms']
  let holdRoomSeat: (typeof import('../src/matchmaking.js'))['holdRoomSeat']
  let resumeRoomSeat: (typeof import('../src/matchmaking.js'))['resumeRoomSeat']

  beforeEach(async () => {
    vi.resetModules()
    vi.useFakeTimers()
    // resetModules wipes the runtime mode registry too — re-register the trees
    // on the fresh module instance before the re-imported code uses them.
    const { loadTreeFiles } = await import('../src/trees.js')
    loadTreeFiles()
    const { loadTree } = await import('@game/shared')
    loadTree('test', testTreeFile)
    const mod = await import('../src/matchmaking.js')
    createRoom = mod.createRoom
    joinRoom = mod.joinRoom
    startRoom = mod.startRoom
    leaveRoom = mod.leaveRoom
    updateRoomSettings = mod.updateRoomSettings
    getRoomCount = mod.getRoomCount
    getRoomByPlayerId = mod.getRoomByPlayerId
    removeFromAll = mod.removeFromAll
    reopenRoom = mod.reopenRoom
    listPublicRooms = mod.listPublicRooms
    holdRoomSeat = mod.holdRoomSeat
    resumeRoomSeat = mod.resumeRoomSeat
  })

  describe('reopenRoom', () => {
    const snapshot = {
      code: 'ABCDEF',
      mode: 'test' as const,
      goal: RANDOM_GOAL,
      perkPick: { on: false, pick: 1, offered: 1 },
      lastPerks: null,
      visibility: 'private' as const,
    }

    it('seats both players back in a room with the old code, host seat and settings', () => {
      const res = reopenRoom(player('p1'), player('p2'), snapshot, noop)
      expect(res.ok).toBe(true)
      if (!res.ok) return
      expect(res.room.code).toBe('ABCDEF')
      expect(res.room.creatorId).toBe('p1')
      expect(res.room.players.map((p) => p.id)).toEqual(['p1', 'p2'])
      expect(res.room.mode).toBe('test')
      expect(res.room.goal).toEqual(RANDOM_GOAL)
      expect(getRoomByPlayerId('p1')).toBe(res.room)
      expect(getRoomByPlayerId('p2')).toBe(res.room)
      expect(getRoomCount()).toBe(1)
    })

    it('keeps a public room public, listed again once a seat frees', () => {
      const res = reopenRoom(
        player('p1'),
        player('p2'),
        { ...snapshot, visibility: 'public' },
        noop,
      )
      if (!res.ok) throw new Error('reopen failed')
      expect(res.room.visibility).toBe('public')
      expect(listPublicRooms()).toEqual([]) // full
      leaveRoom('p2')
      expect(listPublicRooms().map((r) => r.code)).toEqual(['ABCDEF'])
    })

    it('picks a fresh code when the old one is taken', () => {
      const first = reopenRoom(player('a'), player('b'), snapshot, noop)
      const second = reopenRoom(player('p1'), player('p2'), snapshot, noop)
      expect(first.ok && second.ok).toBe(true)
      if (!first.ok || !second.ok) return
      expect(second.room.code).not.toBe('ABCDEF')
      expect(second.room.code).toMatch(/^[A-HJ-NP-Z2-9]{6}$/u)
      expect(getRoomCount()).toBe(2)
    })

    it('refuses when either player is already in a room', () => {
      createRoom(player('p2'), noop)
      const res = reopenRoom(player('p1'), player('p2'), snapshot, noop)
      expect(res).toEqual({ ok: false, reason: 'already_in_room' })
      expect(getRoomByPlayerId('p1')).toBeUndefined()
    })

    it('is full and startable by the host, and expires if never started', () => {
      const onExpire = vi.fn()
      reopenRoom(player('p1'), player('p2'), snapshot, onExpire)
      expect(startRoom('p2')).toEqual({ ok: false, reason: 'not_creator' })
      vi.advanceTimersByTime(10 * 60 * 1000)
      expect(onExpire).toHaveBeenCalledTimes(1)
      expect(getRoomCount()).toBe(0)
    })

    it('can be started by the host right away', () => {
      reopenRoom(player('p1'), player('p2'), snapshot, noop)
      const res = startRoom('p1')
      expect(res.ok).toBe(true)
      expect(getRoomCount()).toBe(0)
    })

    describe('the last match’s perks', () => {
      const perks = { offer: ['a', 'b', 'c'], picks: [['a'], ['c']] as [string[], string[]] }
      const withPerks = {
        ...snapshot,
        perkPick: { on: true, pick: 1, offered: 3 },
        lastPerks: perks,
      }

      it('are kept for the next start, and through a settings no-op', () => {
        reopenRoom(player('p1'), player('p2'), withPerks, noop)
        updateRoomSettings('p1', { mode: 'test', perkPick: { pick: 1 } })
        const res = startRoom('p1')
        expect(res.ok && res.room.lastPerks).toEqual(perks)
      })

      it('are dropped when the perk pick changes', () => {
        reopenRoom(player('p1'), player('p2'), withPerks, noop)
        updateRoomSettings('p1', { perkPick: { offered: 4 } })
        expect(getRoomByPlayerId('p1')!.lastPerks).toBeNull()
      })

      it('are dropped when a player leaves', () => {
        reopenRoom(player('p1'), player('p2'), withPerks, noop)
        leaveRoom('p2')
        expect(getRoomByPlayerId('p1')!.lastPerks).toBeNull()
      })
    })
  })

  it('creates a room successfully', () => {
    const res = createRoom(player('p1'), noop)
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.room.code).toHaveLength(6)
    expect(res.room.creatorId).toBe('p1')
    expect(res.room.players).toHaveLength(1)
    expect(getRoomCount()).toBe(1)
  })

  it('prevents creating a room when already in one', () => {
    createRoom(player('p1'), noop)
    const res = createRoom(player('p1'), noop)
    expect(res.ok).toBe(false)
    if (res.ok) return
    expect(res.reason).toBe('already_in_room')
  })

  it('refuses a room past the cap', () => {
    for (let i = 0; i < MAX_ROOMS; i += 1) createRoom(player(`p${i}`), noop)
    expect(createRoom(player('extra'), noop)).toEqual({ ok: false, reason: 'room_limit' })
    expect(getRoomCount()).toBe(MAX_ROOMS)
  })

  it('joins a room by code and keeps the full room waiting for its host', () => {
    const create = createRoom(player('p1'), noop)
    if (!create.ok) throw new Error('create failed')
    const join = joinRoom(player('p2'), create.room.code)
    expect(join.ok).toBe(true)
    if (!join.ok) return
    expect(join.room.players).toHaveLength(2)
    expect(getRoomCount()).toBe(1)
    expect(getRoomByPlayerId('p2')?.code).toBe(create.room.code)
  })

  it('lets the creator start a full room, removing it from the map', () => {
    const create = createRoom(player('p1'), noop)
    if (!create.ok) throw new Error('create failed')
    joinRoom(player('p2'), create.room.code)
    const res = startRoom('p1')
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.room.players.map((p) => p.id)).toEqual(['p1', 'p2'])
    expect(getRoomCount()).toBe(0)
    expect(getRoomByPlayerId('p1')).toBeUndefined()
    expect(getRoomByPlayerId('p2')).toBeUndefined()
  })

  it('refuses to start a room that is not full', () => {
    createRoom(player('p1'), noop)
    expect(startRoom('p1')).toEqual({ ok: false, reason: 'not_full' })
    expect(getRoomCount()).toBe(1)
  })

  it('refuses a start from the joiner or an outsider', () => {
    const create = createRoom(player('p1'), noop)
    if (!create.ok) throw new Error('create failed')
    joinRoom(player('p2'), create.room.code)
    expect(startRoom('p2')).toEqual({ ok: false, reason: 'not_creator' })
    expect(startRoom('ghost')).toEqual({ ok: false, reason: 'not_in_room' })
    expect(getRoomCount()).toBe(1)
  })

  it('lets a promoted joiner start once a new second player arrives', () => {
    const create = createRoom(player('p1'), noop)
    if (!create.ok) throw new Error('create failed')
    joinRoom(player('p2'), create.room.code)
    leaveRoom('p1')
    expect(startRoom('p2')).toEqual({ ok: false, reason: 'not_full' })
    joinRoom(player('p3'), create.room.code)
    const res = startRoom('p2')
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.room.creatorId).toBe('p2')
  })

  it('rejects join with invalid code', () => {
    const join = joinRoom(player('p1'), 'ZZZZZZ')
    expect(join.ok).toBe(false)
    if (join.ok) return
    expect(join.reason).toBe('not_found')
  })

  it('rejects join when already in a room', () => {
    createRoom(player('p1'), noop)
    createRoom(player('p2'), noop)
    const p1Room = getRoomByPlayerId('p1')!
    const join = joinRoom(player('p2'), p1Room.code)
    expect(join.ok).toBe(false)
    if (join.ok) return
    expect(join.reason).toBe('already_in_room')
  })

  it('leaves a room and destroys it if empty', () => {
    createRoom(player('p1'), noop)
    const res = leaveRoom('p1')
    expect(res).not.toBeNull()
    expect(res!.destroyed).toBe(true)
    expect(getRoomCount()).toBe(0)
  })

  it('promotes the other player to creator when creator leaves', () => {
    const create = createRoom(player('p1'), noop)
    if (!create.ok) throw new Error('create failed')
    joinRoom(player('p2'), create.room.code)
    const res = leaveRoom('p1')
    expect(res).toMatchObject({ destroyed: false, promoted: true, leaverName: 'Player p1' })
    expect(getRoomByPlayerId('p2')!.creatorId).toBe('p2')
  })

  it('allows the creator to update room settings', () => {
    createRoom(player('p1'), noop)
    const res = updateRoomSettings('p1', { mode: 'test' })
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.settings.mode).toBe('test')
  })

  it('lets the creator switch the room to another tree', async () => {
    // Register the test tree under a second id (from the same module instance
    // the reset matchmaking module sees).
    const { getModeDefinition, registerMode } = await import('@game/shared')
    registerMode('test-copy', getModeDefinition('test'))
    createRoom(player('p1'), noop)
    const res = updateRoomSettings('p1', { mode: 'test-copy' })
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.settings.mode).toBe('test-copy')
    expect(getRoomByPlayerId('p1')!.mode).toBe('test-copy')
  })

  it('starts a room on pick 1 of 3 and lets the creator change each field', () => {
    createRoom(player('p1'), noop)
    expect(getRoomByPlayerId('p1')!.perkPick).toEqual({ on: true, pick: 1, offered: 3 })
    // Rooms open on the shipped tree; the limits below come from the test tree's perks.
    updateRoomSettings('p1', { mode: 'test' })
    const off = updateRoomSettings('p1', { perkPick: { on: false } })
    expect(off.ok && off.settings.perkPick).toEqual({ on: false, pick: 1, offered: 3 })
    const wide = updateRoomSettings('p1', { perkPick: { on: true, offered: 5, pick: 2 } })
    expect(wide.ok && wide.settings.perkPick).toEqual({ on: true, pick: 2, offered: 5 })
    // Keeping every offered perk is allowed.
    const all = updateRoomSettings('p1', { perkPick: { pick: 5 } })
    expect(all.ok && all.settings.perkPick).toEqual({ on: true, pick: 5, offered: 5 })
    expect(getRoomByPlayerId('p1')!.perkPick).toEqual({ on: true, pick: 5, offered: 5 })
  })

  it('clamps the perk pick and ignores bad fields', async () => {
    const { getModeDefinition } = await import('@game/shared')
    const perks = getModeDefinition('test').perks?.length ?? 0
    createRoom(player('p1'), noop)
    updateRoomSettings('p1', { mode: 'test' })
    // More than the mode has, and a pick above the offer, are pulled down.
    const big = updateRoomSettings('p1', { perkPick: { offered: 99, pick: 99 } })
    expect(big.ok && big.settings.perkPick).toEqual({ on: true, pick: perks, offered: perks })
    // Lowering the offer below the pick pulls the pick down with it.
    const less = updateRoomSettings('p1', { perkPick: { offered: 2 } })
    expect(less.ok && less.settings.perkPick).toEqual({ on: true, pick: 2, offered: 2 })
    // Wrong types are ignored.
    const bogus = updateRoomSettings('p1', { perkPick: { on: 'no', pick: '1', offered: null } })
    expect(bogus.ok && bogus.settings.perkPick).toEqual({ on: true, pick: 2, offered: 2 })
    expect(updateRoomSettings('p1', { perkPick: 'wide' }).ok).toBe(true)
    expect(getRoomByPlayerId('p1')!.perkPick).toEqual({ on: true, pick: 2, offered: 2 })
  })

  it('holds the perk pick to a new mode with fewer perks', async () => {
    const { getModeDefinition, registerMode } = await import('@game/shared')
    const test = getModeDefinition('test')
    registerMode('two-perks', { ...test, perks: test.perks?.slice(0, 2) })
    createRoom(player('p1'), noop)
    const res = updateRoomSettings('p1', { mode: 'two-perks' })
    expect(res.ok && res.settings.perkPick).toEqual({ on: true, pick: 1, offered: 2 })
  })

  it('rejects settings update from non-creator', () => {
    const res = updateRoomSettings('ghost', { mode: 'test' })
    expect(res.ok).toBe(false)
  })

  it('accepts a custom target score for the target-score goal', () => {
    createRoom(player('p1'), noop)
    const res = updateRoomSettings('p1', {
      goal: { type: 'target-score', label: '🎯 Race to Score', target: 500, safetyCapSec: 300 },
    })
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.settings.goal.type).toBe('target-score')
    if (res.settings.goal.type !== 'target-score') return
    expect(res.settings.goal.target).toBe(500)
  })

  it('clamps an out-of-range custom target score', () => {
    createRoom(player('p1'), noop)
    const res = updateRoomSettings('p1', {
      goal: { type: 'target-score', label: 'x', target: MAX_TARGET_SCORE * 10, safetyCapSec: 1 },
    })
    expect(res.ok).toBe(true)
    if (!res.ok) return
    if (res.settings.goal.type !== 'target-score') return
    expect(res.settings.goal.target).toBe(MAX_TARGET_SCORE)
    // Non-tunable fields come from the predefined goal, not the client payload.
    expect(res.settings.goal.safetyCapSec).toBe(300)
  })

  it('accepts a custom duration for the timed goal', () => {
    createRoom(player('p1'), noop)
    const res = updateRoomSettings('p1', {
      goal: { type: 'timed', label: '⏱ Timed', durationSec: 120 },
    })
    expect(res.ok).toBe(true)
    if (!res.ok) return
    if (res.settings.goal.type !== 'timed') return
    expect(res.settings.goal.durationSec).toBe(120)
  })

  it('accepts the random goal pick, with its own label', () => {
    createRoom(player('p1'), noop)
    const res = updateRoomSettings('p1', { goal: { type: 'random', label: 'whatever' } })
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.settings.goal).toEqual(RANDOM_GOAL)
    expect(getRoomByPlayerId('p1')!.goal.type).toBe('random')
  })

  it('keeps the random pick across a mode change', async () => {
    const { getModeDefinition, registerMode } = await import('@game/shared')
    registerMode('test-copy', getModeDefinition('test'))
    createRoom(player('p1'), noop)
    updateRoomSettings('p1', { goal: RANDOM_GOAL })
    const res = updateRoomSettings('p1', { mode: 'test-copy' })
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.settings.goal.type).toBe('random')
  })

  it('resets goal when mode changes and goal is incompatible', () => {
    createRoom(player('p1'), noop)
    // The goal should auto-reset if the current goal is not valid for the new mode.
    const res = updateRoomSettings('p1', { mode: 'test' })
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.settings.mode).toBe('test')
    expect(res.settings.goal).toBeDefined()
  })

  it('removeFromAll cleans up queue and rooms', () => {
    createRoom(player('p1'), noop)
    const res = removeFromAll('p1')
    expect(res).not.toBeNull()
    expect(res!.destroyed).toBe(true)
    expect(getRoomCount()).toBe(0)
  })

  it('getRoomByPlayerId returns the room for a player', () => {
    createRoom(player('p1'), noop)
    const room = getRoomByPlayerId('p1')
    expect(room).toBeDefined()
    expect(room!.creatorId).toBe('p1')
  })

  it('getRoomByPlayerId returns undefined for non-room player', () => {
    expect(getRoomByPlayerId('ghost')).toBeUndefined()
  })

  it('calls onExpire when TTL expires', () => {
    const onExpire = vi.fn()
    createRoom(player('p1'), onExpire)
    vi.advanceTimersByTime(10 * 60 * 1000 + 1)
    expect(onExpire).toHaveBeenCalledOnce()
    expect(getRoomCount()).toBe(0)
  })

  describe('a dropped connection', () => {
    const graceMs = RECONNECT_GRACE_SEC * 1000

    /** A room p1 hosts, with p2 in it when `full`. */
    function room(full = false) {
      const res = createRoom(player('p1'), noop)
      if (!res.ok) throw new Error('create failed')
      if (full) joinRoom(player('p2'), res.room.code)
      return res.room
    }

    it('keeps the alone host’s room and code for the grace', () => {
      const { code } = room()
      const held = holdRoomSeat('p1', noop)
      expect(held?.seat).toMatchObject({ id: 'p1', ws: null })
      vi.advanceTimersByTime(graceMs - 1)
      expect(getRoomByPlayerId('p1')?.code).toBe(code)
      expect(getRoomCount()).toBe(1)
    })

    it('gives the seat back, with the host role, to its token', () => {
      const r = room(true)
      const token = r.players[0].seatToken
      holdRoomSeat('p1', noop)
      const ws = mockWs()
      const res = resumeRoomSeat(r.code.toLowerCase(), token, ws)
      expect(res).toMatchObject({ ok: true, replaced: null, seat: { id: 'p1', ws } })
      // The grace no longer runs out.
      vi.advanceTimersByTime(graceMs * 2)
      expect(getRoomByPlayerId('p1')?.creatorId).toBe('p1')
    })

    it('moves a seat whose socket is still open, naming the old one', () => {
      const r = room()
      const old = r.players[0].ws
      const res = resumeRoomSeat(r.code, r.players[0].seatToken, mockWs())
      expect(res).toMatchObject({ ok: true, replaced: old })
    })

    it('refuses another seat’s token, an unknown code or a closed room', () => {
      const r = room(true)
      const token = r.players[0].seatToken
      expect(resumeRoomSeat(r.code, 'wrong', mockWs()).ok).toBe(false)
      expect(resumeRoomSeat('ZZZZZZ', token, mockWs()).ok).toBe(false)
      leaveRoom('p1')
      leaveRoom('p2')
      expect(resumeRoomSeat(r.code, token, mockWs()).ok).toBe(false)
    })

    it('gives each seat its own token', () => {
      const r = room(true)
      expect(r.players[0].seatToken).not.toBe(r.players[1].seatToken)
    })

    it('lets the seat go when the grace runs out, closing an empty room', () => {
      const r = room()
      const token = r.players[0].seatToken
      const onGraceEnd = vi.fn()
      holdRoomSeat('p1', onGraceEnd)
      vi.advanceTimersByTime(graceMs)
      expect(onGraceEnd).toHaveBeenCalledWith({ destroyed: true })
      expect(getRoomCount()).toBe(0)
      expect(resumeRoomSeat(r.code, token, mockWs()).ok).toBe(false)
    })

    it('promotes the guest when the host’s grace runs out', () => {
      room(true)
      const onGraceEnd = vi.fn()
      holdRoomSeat('p1', onGraceEnd)
      vi.advanceTimersByTime(graceMs)
      expect(onGraceEnd).toHaveBeenCalledWith(
        expect.objectContaining({ destroyed: false, promoted: true }),
      )
      expect(getRoomByPlayerId('p2')?.creatorId).toBe('p2')
    })

    it('won’t start while the guest is away', () => {
      const r = room(true)
      holdRoomSeat('p2', noop)
      expect(startRoom('p1')).toEqual({ ok: false, reason: 'player_away' })
      resumeRoomSeat(r.code, r.players[1].seatToken, mockWs())
      expect(startRoom('p1').ok).toBe(true)
    })

    it('stops the grace when the held player quits or the room expires', () => {
      room()
      const onGraceEnd = vi.fn()
      holdRoomSeat('p1', onGraceEnd)
      leaveRoom('p1')
      vi.advanceTimersByTime(graceMs)
      expect(onGraceEnd).not.toHaveBeenCalled()

      // The room's TTL runs out a second into the grace.
      const onExpire = vi.fn()
      createRoom(player('p3'), onExpire)
      vi.advanceTimersByTime(10 * 60 * 1000 - 1000)
      holdRoomSeat('p3', onGraceEnd)
      vi.advanceTimersByTime(1000)
      expect(onExpire).toHaveBeenCalledOnce()
      vi.advanceTimersByTime(graceMs)
      expect(onGraceEnd).not.toHaveBeenCalled()
    })

    it('holds nothing for a player in no room', () => {
      expect(holdRoomSeat('ghost', noop)).toBeNull()
    })
  })

  describe('visibility and the browse list', () => {
    /** A room by `host`, made public. */
    function publicRoom(host: string): string {
      const res = createRoom(player(host), noop)
      if (!res.ok) throw new Error('create failed')
      updateRoomSettings(host, { visibility: 'public' })
      return res.room.code
    }

    it('starts every room private and unlisted', () => {
      const res = createRoom(player('p1'), noop)
      if (!res.ok) throw new Error('create failed')
      expect(res.room.visibility).toBe('private')
      expect(listPublicRooms()).toEqual([])
    })

    it('lets the host switch a room public and back', () => {
      createRoom(player('p1'), noop)
      const open = updateRoomSettings('p1', { visibility: 'public' })
      expect(open).toMatchObject({ ok: true, settings: { visibility: 'public' } })
      expect(listPublicRooms()).toHaveLength(1)
      const closed = updateRoomSettings('p1', { visibility: 'private' })
      expect(closed).toMatchObject({ ok: true, settings: { visibility: 'private' } })
      expect(listPublicRooms()).toEqual([])
    })

    it('ignores a visibility change from the guest, and a bad value', () => {
      const code = publicRoom('p1')
      joinRoom(player('p2'), code)
      expect(updateRoomSettings('p2', { visibility: 'private' })).toEqual({ ok: false })
      updateRoomSettings('p1', { visibility: 'hidden' })
      expect(getRoomByPlayerId('p1')!.visibility).toBe('public')
    })

    it('lists public rooms with their host and settings, oldest first', () => {
      const first = publicRoom('p1')
      createRoom(player('p2'), noop) // private
      const second = publicRoom('p3')
      updateRoomSettings('p3', { goal: { type: 'timed', durationSec: 90, label: '' } })
      const listed = listPublicRooms()
      expect(listed.map((r) => r.code)).toEqual([first, second])
      expect(listed[0]).toMatchObject({ host: 'Player p1', settings: { visibility: 'public' } })
      expect(listed[1].settings.goal).toMatchObject({ type: 'timed', durationSec: 90 })
    })

    it('drops a room once it is full, and lists it again when a seat frees', () => {
      const code = publicRoom('p1')
      joinRoom(player('p2'), code)
      expect(listPublicRooms()).toEqual([])
      leaveRoom('p2')
      expect(listPublicRooms().map((r) => r.code)).toEqual([code])
    })

    it('never lists a room whose match started', () => {
      const code = publicRoom('p1')
      joinRoom(player('p2'), code)
      startRoom('p1')
      leaveRoom('p2')
      expect(listPublicRooms()).toEqual([])
    })

    it('lists the promoted guest as host when the host leaves', () => {
      const code = publicRoom('p1')
      joinRoom(player('p2'), code)
      leaveRoom('p1')
      expect(listPublicRooms()).toMatchObject([{ code, host: 'Player p2' }])
    })

    it('joins a private room by its code', () => {
      const res = createRoom(player('p1'), noop)
      if (!res.ok) throw new Error('create failed')
      expect(joinRoom(player('p2'), res.room.code).ok).toBe(true)
    })

    it('answers full to a join that lost the race for the seat', () => {
      const code = publicRoom('p1')
      joinRoom(player('p2'), code)
      expect(joinRoom(player('p3'), code)).toEqual({
        ok: false,
        reason: 'full',
      })
    })
  })
})
