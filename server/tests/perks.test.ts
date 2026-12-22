// The perk pick before the round: one offer for both players, a deadline that
// keeps each unconfirmed selection topped up at random (a quick match starts
// from a random one), the bot's instant pick, and the starting state each
// player gets. Runs on the idler mode patched with four perks (this file's
// registry is its own, so nothing leaks into others).

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type WebSocket from 'ws'
import type { ModeDefinition, PerkDefinition, PerkPickSettings } from '@game/shared'
import {
  BROADCAST_INTERVAL_MS,
  COUNTDOWN_SEC,
  PERK_PICK_SEC,
  QUICK_PERK_PICK,
  QUICK_PERK_PICK_SEC,
  getModeDefinition,
  registerMode,
  validateModeDefinition,
} from '@game/shared'
import { Match } from '../src/match.js'
import { createMockWs, latestUpdate, sentOfType } from './_helpers.js'

const PERKS: PerkDefinition[] = [
  { id: 'p-rich', start: { resources: { r0: 1000 } } },
  { id: 'p-ale', start: { resources: { r1: 500 } } },
  {
    id: 'p-click',
    effects: [{ type: 'baseModifier', stage: 'multiplicative', field: 'clickIncome', value: 2 }],
  },
  {
    id: 'p-base',
    effects: [{ type: 'baseModifier', stage: 'multiplicative', field: 'b0', value: 2 }],
  },
]
const PERK_IDS = PERKS.map((p) => p.id)

beforeAll(() => {
  const base = getModeDefinition('idler')
  const patched: ModeDefinition = {
    ...base,
    perks: PERKS,
    flavors: base.flavors.map((f) => ({
      ...f,
      perks: PERKS.map((p) => ({ id: p.id, name: p.id, icon: '✨', description: '' })),
    })),
  }
  validateModeDefinition('idler', patched)
  registerMode('idler', patched)
})

const TWO_OF_THREE: PerkPickSettings = { on: true, pick: 2, offered: 3 }
const ONE_OF_ALL: PerkPickSettings = { on: true, pick: 1, offered: 4 }

const TIMED = { type: 'timed', label: 'Timed', durationSec: 30 } as const

describe('perk pick', () => {
  let ws1: WebSocket
  let ws2: WebSocket

  beforeEach(() => {
    vi.useFakeTimers()
    ws1 = createMockWs()
    ws2 = createMockWs()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  function startMatch(perkPick: PerkPickSettings = TWO_OF_THREE, quickPick = false): Match {
    const m = new Match(
      { id: 'p1', ws: ws1, name: 'One' },
      { id: 'p2', ws: ws2, name: 'Two' },
      'idler',
      TIMED,
      { perkPick, quickPick },
    )
    m.start()
    return m
  }

  const pickMsg = (perks: unknown) => JSON.stringify({ type: 'PERK_PICK', perks })
  const selectMsg = (perks: unknown) => JSON.stringify({ type: 'PERK_SELECT', perks })
  const offerOf = (ws: WebSocket) => sentOfType(ws, 'PERK_OFFER')[0]
  const roundStart = (ws: WebSocket) => sentOfType(ws, 'ROUND_START')[0]

  it('offers both players the same perks, and waits', () => {
    startMatch()
    const offer = offerOf(ws1)
    expect(offer).toMatchObject({ mode: 'idler', pick: 2, opponentName: 'Two', vsBot: false })
    expect(offer.deadlineSec).toBe(PERK_PICK_SEC)
    expect(offer.preselected).toEqual([])
    expect(offer.offer).toHaveLength(3)
    for (const id of offer.offer) expect(PERK_IDS).toContain(id)
    expect(offerOf(ws2).offer).toEqual(offer.offer)
    expect(roundStart(ws1)).toBeUndefined()
  })

  it('hands a player resuming during the pick the offer, their selection and the clock', () => {
    const m = startMatch()
    const [a, b, c] = offerOf(ws1).offer
    m.handleMessage('p1', selectMsg([b]))
    m.handleMessage('p2', pickMsg([c, a]))
    m.handleDisconnect('p1', ws1)
    expect(sentOfType(ws2, 'OPPONENT_CONNECTION')[0].connected).toBe(false)
    vi.advanceTimersByTime(5000)

    const ws3 = createMockWs()
    expect(m.resume(offerOf(ws1).seatToken, ws3).kind).toBe('resumed')
    const again = offerOf(ws3)
    expect(again.offer).toEqual(offerOf(ws1).offer)
    expect(again.preselected).toEqual([b])
    expect(again.confirmed).toBeUndefined()
    expect(again.deadlineSec).toBe(PERK_PICK_SEC - 5)
    expect(sentOfType(ws3, 'PERK_READY')).toHaveLength(1)

    // The other seat, already confirmed, gets its pick back as confirmed.
    m.handleDisconnect('p2', ws2)
    const ws4 = createMockWs()
    m.resume(offerOf(ws2).seatToken, ws4)
    expect(offerOf(ws4)).toMatchObject({ preselected: [c, a], confirmed: true })
    expect(sentOfType(ws4, 'PERK_READY')).toHaveLength(0)

    m.handleMessage('p1', pickMsg([b, c]))
    expect(roundStart(ws3).perks).toEqual([b, c])
    expect(roundStart(ws4).perks).toEqual([c, a])
  })

  it('starts the countdown once both have picked, each with their own perks', () => {
    const m = startMatch()
    const [a, b, c] = offerOf(ws1).offer
    m.handleMessage('p1', pickMsg([a, b]))
    expect(sentOfType(ws2, 'PERK_READY')).toHaveLength(1)
    expect(sentOfType(ws1, 'PERK_READY')).toHaveLength(0)
    expect(roundStart(ws1)).toBeUndefined()

    m.handleMessage('p2', pickMsg([c, a]))
    expect(roundStart(ws1).perks).toEqual([a, b])
    expect(roundStart(ws2).perks).toEqual([c, a])
    // The offer already carries the seat, so a resign during the pick names it.
    expect(offerOf(ws1).seatToken).toBe(roundStart(ws1).seatToken)
    expect(offerOf(ws2).seatToken).toBe(roundStart(ws2).seatToken)
    expect(offerOf(ws1).seatToken).not.toBe(offerOf(ws2).seatToken)

    vi.advanceTimersByTime(COUNTDOWN_SEC * 1000 + BROADCAST_INTERVAL_MS)
    expect(latestUpdate(ws1).player.perks).toEqual([a, b])
    expect(latestUpdate(ws2).player.perks).toEqual([c, a])
  })

  it('never tells a player what the opponent picked', () => {
    const m = startMatch()
    const [a, b, c] = offerOf(ws1).offer
    m.handleMessage('p1', pickMsg([a, b]))
    m.handleMessage('p2', pickMsg([b, c]))
    vi.advanceTimersByTime(COUNTDOWN_SEC * 1000 + BROADCAST_INTERVAL_MS)
    const raw = (ws1.send as ReturnType<typeof vi.fn>).mock.calls.map(([m]: string[]) => m)
    expect(sentOfType(ws2, 'PERK_READY')).toEqual([{ type: 'PERK_READY' }])
    expect(raw.some((m) => m.includes(c) && !m.includes(a))).toBe(false)
    expect(JSON.stringify(latestUpdate(ws1).opponent)).not.toContain(c)
  })

  it('ignores a pick outside the offer, of the wrong size, or with repeats', () => {
    const m = startMatch()
    const offer = offerOf(ws1).offer
    const outside = PERK_IDS.find((id) => !offer.includes(id))!
    m.handleMessage('p1', pickMsg([offer[0], outside]))
    m.handleMessage('p1', pickMsg([offer[0]]))
    m.handleMessage('p1', pickMsg([offer[0], offer[0]]))
    m.handleMessage('p1', pickMsg('nope'))
    expect(sentOfType(ws2, 'PERK_READY')).toHaveLength(0)
  })

  it('keeps only the first valid pick', () => {
    const m = startMatch()
    const [a, b, c] = offerOf(ws1).offer
    m.handleMessage('p1', pickMsg([a, b]))
    m.handleMessage('p1', pickMsg([b, c]))
    m.handleMessage('p2', pickMsg([a, b]))
    expect(roundStart(ws1).perks).toEqual([a, b])
  })

  it('picks at random for whoever has not chosen by the deadline', () => {
    const m = startMatch()
    const offer = offerOf(ws1).offer
    m.handleMessage('p1', pickMsg([offer[0], offer[1]]))
    vi.advanceTimersByTime(PERK_PICK_SEC * 1000 - 1)
    expect(roundStart(ws2)).toBeUndefined()
    vi.advanceTimersByTime(1)
    const picked = roundStart(ws2).perks
    expect(picked).toHaveLength(2)
    for (const id of picked) expect(offer).toContain(id)
  })

  it('preselects a random pick in a quick match, kept when time runs out', () => {
    const m = startMatch(QUICK_PERK_PICK, true)
    const one = offerOf(ws1)
    const two = offerOf(ws2)
    expect(one.deadlineSec).toBe(QUICK_PERK_PICK_SEC)
    expect(one.preselected).toHaveLength(1)
    expect(one.offer).toContain(one.preselected[0])
    expect(two.offer).toContain(two.preselected[0])
    const other = one.offer.find((id) => id !== one.preselected[0])!
    m.handleMessage('p1', pickMsg([other]))
    vi.advanceTimersByTime(QUICK_PERK_PICK_SEC * 1000)
    expect(roundStart(ws1).perks).toEqual([other])
    expect(roundStart(ws2).perks).toEqual(two.preselected)
  })

  it('keeps an unconfirmed selection at the deadline, not the preselection', () => {
    const m = startMatch(QUICK_PERK_PICK, true)
    const one = offerOf(ws1)
    const other = one.offer.find((id) => id !== one.preselected[0])!
    m.handleMessage('p1', selectMsg([other]))
    vi.advanceTimersByTime(QUICK_PERK_PICK_SEC * 1000)
    expect(roundStart(ws1).perks).toEqual([other])
  })

  it('tops a partial selection up at random, and ignores a bad one', () => {
    const m = startMatch()
    const [a, b, c] = offerOf(ws1).offer
    m.handleMessage('p1', selectMsg([b]))
    m.handleMessage('p1', selectMsg([a, b, c]))
    m.handleMessage('p1', selectMsg([b, b]))
    m.handleMessage('p2', selectMsg([c, a]))
    m.handleMessage('p2', pickMsg([a, b]))
    m.handleMessage('p2', selectMsg([b, c]))
    vi.advanceTimersByTime(PERK_PICK_SEC * 1000)
    const picked = roundStart(ws1).perks
    expect(picked).toHaveLength(2)
    expect(picked[0]).toBe(b)
    expect([a, c]).toContain(picked[1])
    // A selection after confirming changes nothing.
    expect(roundStart(ws2).perks).toEqual([a, b])
  })

  it('hands a rematch the same offer, each seat’s last pick preselected and kept', () => {
    const first = startMatch()
    const [a, b, c] = offerOf(ws1).offer
    expect(first.getPerkPickResult()).toBeNull()
    first.handleMessage('p1', pickMsg([a, b]))
    first.handleMessage('p2', pickMsg([c, a]))
    const last = first.getPerkPickResult()!
    expect(last).toEqual({
      offer: [a, b, c],
      picks: [
        [a, b],
        [c, a],
      ],
    })

    ws1 = createMockWs()
    ws2 = createMockWs()
    const rematch = new Match({ id: 'p1', ws: ws1 }, { id: 'p2', ws: ws2 }, 'idler', TIMED, {
      perkPick: TWO_OF_THREE,
      lastPerks: last,
    })
    rematch.start()
    expect(offerOf(ws1)).toMatchObject({ offer: [a, b, c], preselected: [a, b] })
    expect(offerOf(ws2)).toMatchObject({ offer: [a, b, c], preselected: [c, a] })
    rematch.handleMessage('p1', pickMsg([b, c]))
    vi.advanceTimersByTime(PERK_PICK_SEC * 1000)
    expect(roundStart(ws1).perks).toEqual([b, c])
    expect(roundStart(ws2).perks).toEqual([c, a])
  })

  it('starts each player with their perks’ grants', () => {
    const m = startMatch(ONE_OF_ALL)
    m.handleMessage('p1', pickMsg(['p-rich']))
    m.handleMessage('p2', pickMsg(['p-ale']))
    vi.advanceTimersByTime(COUNTDOWN_SEC * 1000 + BROADCAST_INTERVAL_MS)
    const { r0, r1 } = getModeDefinition('idler').initialResources
    const p1 = latestUpdate(ws1).player.resources
    const p2 = latestUpdate(ws2).player.resources
    // Income since the start only adds, so the grant shows as a floor.
    expect(p1.r0).toBeGreaterThanOrEqual(r0 + 1000)
    expect(p2.r0).toBeLessThan(r0 + 1000)
    expect(p2.r1).toBeGreaterThanOrEqual(r1 + 500)
    expect(p1.r1).toBeLessThan(r1 + 500)
  })

  it('skips the pick when perks are off', () => {
    startMatch({ ...TWO_OF_THREE, on: false })
    expect(offerOf(ws1)).toBeUndefined()
    expect(roundStart(ws1).perks).toEqual([])
  })

  it('plays without perks when the match is given no perk pick', () => {
    new Match({ id: 'p1', ws: ws1 }, { id: 'p2', ws: ws2 }, 'idler', TIMED).start()
    expect(offerOf(ws1)).toBeUndefined()
    expect(roundStart(ws1).perks).toEqual([])
  })

  it('skips the pick screen when every offered perk is kept', () => {
    startMatch({ on: true, pick: 3, offered: 3 })
    expect(offerOf(ws1)).toBeUndefined()
    const perks = roundStart(ws1).perks
    expect(perks).toHaveLength(3)
    for (const id of perks) expect(PERK_IDS).toContain(id)
    expect([...roundStart(ws2).perks].sort()).toEqual([...perks].sort())
  })

  it('holds an offer larger than the mode’s to every perk, so there is nothing to choose', () => {
    startMatch({ on: true, pick: 9, offered: 9 })
    expect(offerOf(ws1)).toBeUndefined()
    expect([...roundStart(ws1).perks].sort()).toEqual([...PERK_IDS].sort())
  })

  it('lets the bot pick at once, so the round starts on the human’s pick', () => {
    const m = new Match({ id: 'p1', ws: ws1 }, { id: 'bot', ws: null }, 'idler', TIMED, {
      bot: { decide: () => [] },
      perkPick: TWO_OF_THREE,
    })
    m.start()
    expect(sentOfType(ws1, 'PERK_READY')).toHaveLength(1)
    const [a, b] = offerOf(ws1).offer
    m.handleMessage('p1', pickMsg([a, b]))
    expect(roundStart(ws1).perks).toEqual([a, b])
  })

  it('records both players’ perks in the match log', () => {
    const m = startMatch()
    const [a, b, c] = offerOf(ws1).offer
    m.handleMessage('p1', pickMsg([a, b]))
    m.handleMessage('p2', pickMsg([b, c]))
    m.handleMessage('p1', JSON.stringify({ type: 'QUIT' }))
    const log = sentOfType(ws1, 'ROUND_END')[0].log!
    expect(log.players[0].perks).toEqual([a, b])
    expect(log.players[1].perks).toEqual([b, c])
  })

  it('ends the match if a player quits during the pick, with no round started', () => {
    const m = startMatch()
    m.handleMessage('p1', JSON.stringify({ type: 'QUIT' }))
    expect(sentOfType(ws2, 'ROUND_END')[0]).toMatchObject({ winner: 'player', reason: 'quit' })
    vi.advanceTimersByTime(PERK_PICK_SEC * 1000 + COUNTDOWN_SEC * 1000)
    expect(roundStart(ws1)).toBeUndefined()
  })

  it('reveals the opponent’s perks only to a viewer with the Dossier', () => {
    const m = startMatch()
    const [a, b, c] = offerOf(ws1).offer
    m.handleMessage('p1', pickMsg([a, b]))
    m.handleMessage('p2', pickMsg([b, c]))
    vi.advanceTimersByTime(COUNTDOWN_SEC * 1000)

    // e-se-mr opens Espionage; e-se-pk (the Dossier) grants `accessEnemyData: perks`.
    m.grantResourcesForTest('p1', { r0: 10_000 })
    m.handleMessage('p1', buyMsg('e-se-mr', 1))
    vi.advanceTimersByTime(BROADCAST_INTERVAL_MS)
    expect(latestUpdate(ws1).opponent.perks).toBeUndefined()

    m.handleMessage('p1', buyMsg('e-se-pk', 2))
    vi.advanceTimersByTime(BROADCAST_INTERVAL_MS)
    expect(latestUpdate(ws1).opponent.perks).toEqual([b, c])
    expect(latestUpdate(ws2).opponent.perks).toBeUndefined()
  })
})

function buyMsg(upgradeId: string, seq: number): string {
  return JSON.stringify({
    type: 'ACTION_BATCH',
    seq,
    actions: [{ type: 'buy', timestamp: Date.now(), upgradeId }],
  })
}
