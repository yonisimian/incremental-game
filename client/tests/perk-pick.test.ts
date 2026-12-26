// The client side of the perk pick: the offer opens the `'perks'` screen, a
// selection never exceeds the pick count, Confirm sends exactly that many, and
// the round starts from the perks the server echoes back. Runs on the idler
// mode patched with three perks (no perks ship in the tree file itself).

import { beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  ModeDefinition,
  PerkDefinition,
  PerkOfferMessage,
  RoundStartMessage,
} from '@game/shared'
import idlerTreeFile from '@game/shared/trees/idler.json'

vi.mock('../src/network.js', () => ({
  getSeq: vi.fn(() => 0),
  queueAction: vi.fn(),
  resetSeq: vi.fn(),
  sendQuickMatch: vi.fn(() => true),
  sendRoomCreate: vi.fn(() => true),
  sendRoomJoin: vi.fn(() => true),
  sendRoomStart: vi.fn(),
  sendRoomUpdate: vi.fn(),
  sendPerkPick: vi.fn(() => true),
  sendPerkSelect: vi.fn(),
  sendQuit: vi.fn(() => true),
  flushBatch: vi.fn(),
  sendPause: vi.fn(),
  sendUnpause: vi.fn(),
  sendBotRequest: vi.fn(),
  sendRematch: vi.fn(() => true),
}))

const PERKS: PerkDefinition[] = [
  { id: 'p-rich', start: { resources: { r0: 1000 } } },
  { id: 'p-ale', start: { resources: { r1: 500 } } },
  {
    id: 'p-click',
    effects: [{ type: 'baseModifier', stage: 'multiplicative', field: 'clickIncome', value: 2 }],
  },
]

type GameModule = typeof import('../src/game.js')
type NetworkModule = typeof import('../src/network.js')

let game: GameModule
let network: NetworkModule

beforeEach(async () => {
  vi.resetModules()
  // resetModules wipes the mode registry: load the tree again, then patch it.
  const shared = await import('@game/shared')
  shared.loadTree('idler', idlerTreeFile)
  const base = shared.getModeDefinition('idler')
  const patched: ModeDefinition = {
    ...base,
    perks: PERKS,
    flavors: base.flavors.map((f) => ({
      ...f,
      perks: PERKS.map((p) => ({ id: p.id, name: p.id, icon: '✨', description: '' })),
    })),
  }
  shared.registerMode('idler', patched)
  game = await import('../src/game.js')
  network = await import('../src/network.js')
})

function offer(overrides: Partial<PerkOfferMessage> = {}): PerkOfferMessage {
  return {
    type: 'PERK_OFFER',
    matchId: 'm-1',
    seatToken: 'seat-1',
    mode: 'idler',
    opponentName: 'Rival',
    vsBot: false,
    offer: ['p-rich', 'p-ale', 'p-click'],
    pick: 2,
    preselected: [],
    deadlineSec: 20,
    ...overrides,
  }
}

function roundStart(perks: string[]): RoundStartMessage {
  return {
    type: 'ROUND_START',
    matchId: 'm-1',
    seatToken: 'seat-1',
    config: { mode: 'idler', goal: { type: 'timed', label: 'Timed', durationSec: 60 } },
    opponentName: 'Rival',
    vsBot: false,
    serverTime: Date.now(),
    perks,
  }
}

describe('perk pick (client)', () => {
  it('opens the pick screen with the offer, the pick count and a deadline', () => {
    const before = Date.now()
    game.handleServerMessage(offer())
    const s = game.getState()
    expect(s.screen).toBe('perks')
    expect(s.matchId).toBe('m-1')
    expect(s.seatToken).toBe('seat-1')
    expect(s.opponentName).toBe('Rival')
    expect(s.perkPick).toMatchObject({
      offer: ['p-rich', 'p-ale', 'p-click'],
      pick: 2,
      selected: [],
      confirmed: false,
      opponentReady: false,
    })
    expect(s.perkPick!.deadlineAt).toBeGreaterThanOrEqual(before + 20_000)
  })

  it('keeps at most the pick count selected, dropping the oldest', () => {
    game.handleServerMessage(offer())
    game.togglePerk('p-rich')
    game.togglePerk('p-ale')
    game.togglePerk('p-click')
    expect(game.getState().perkPick!.selected).toEqual(['p-ale', 'p-click'])
    game.togglePerk('p-ale')
    expect(game.getState().perkPick!.selected).toEqual(['p-click'])
  })

  it('ignores a perk that was not offered', () => {
    game.handleServerMessage(offer({ offer: ['p-rich', 'p-ale'] }))
    game.togglePerk('p-click')
    expect(game.getState().perkPick!.selected).toEqual([])
    expect(network.sendPerkSelect).not.toHaveBeenCalled()
  })

  it('tells the server every change to the selection, so the deadline keeps what is shown', () => {
    game.handleServerMessage(offer({ pick: 1, preselected: ['p-ale'] }))
    game.togglePerk('p-click')
    expect(network.sendPerkSelect).toHaveBeenLastCalledWith(['p-click'])
    game.togglePerk('p-click')
    expect(network.sendPerkSelect).toHaveBeenLastCalledWith([])
  })

  it('confirms only with exactly the pick count, then locks the selection', () => {
    game.handleServerMessage(offer())
    game.togglePerk('p-rich')
    game.confirmPerks()
    expect(network.sendPerkPick).not.toHaveBeenCalled()

    game.togglePerk('p-click')
    game.confirmPerks()
    expect(network.sendPerkPick).toHaveBeenCalledExactlyOnceWith(['p-rich', 'p-click'])
    expect(game.getState().perkPick!.confirmed).toBe(true)

    game.togglePerk('p-ale')
    expect(game.getState().perkPick!.selected).toEqual(['p-rich', 'p-click'])
  })

  it('starts from a quick match’s preselected pick, ready to confirm or change', () => {
    game.handleServerMessage(offer({ pick: 1, preselected: ['p-ale'] }))
    expect(game.getState().perkPick!.selected).toEqual(['p-ale'])
    game.togglePerk('p-click')
    game.confirmPerks()
    expect(network.sendPerkPick).toHaveBeenCalledExactlyOnceWith(['p-click'])
  })

  it('stays unconfirmed when the pick cannot be sent', () => {
    vi.mocked(network.sendPerkPick).mockReturnValueOnce(false)
    game.handleServerMessage(offer({ pick: 1 }))
    game.togglePerk('p-ale')
    game.confirmPerks()
    expect(game.getState().perkPick!.confirmed).toBe(false)
  })

  it('marks the opponent ready without saying what they took', () => {
    game.handleServerMessage(offer())
    game.handleServerMessage({ type: 'PERK_READY' })
    expect(game.getState().perkPick!.opponentReady).toBe(true)
  })

  it('starts the round from the perks the server echoes, grants included', async () => {
    const shared = await import('@game/shared')
    game.handleServerMessage(offer())
    game.handleServerMessage(roundStart(['p-rich', 'p-click']))
    const s = game.getState()
    expect(s.screen).toBe('countdown')
    expect(s.perkPick).toBeNull()
    expect(s.player.perks).toEqual(['p-rich', 'p-click'])
    const base = game.startingPlayer(shared.getModeDefinition('idler'))
    expect(s.player.resources.r0).toBe(base.resources.r0 + 1000)
  })

  it('keeps the perks through reconciliation with a server snapshot', async () => {
    const shared = await import('@game/shared')
    game.handleServerMessage(roundStart(['p-click']))
    const player = shared.createInitialState(shared.getModeDefinition('idler'), ['p-click'])
    game.handleServerMessage({
      type: 'STATE_UPDATE',
      tick: 1,
      ackSeq: 0,
      player,
      opponent: { resources: {}, rates: {} },
      timeLeft: 59,
      paused: false,
    })
    expect(game.getState().player.perks).toEqual(['p-click'])
  })

  it('lets a player resign during the pick', () => {
    game.handleServerMessage(offer())
    game.resignMatch()
    expect(network.sendQuit).toHaveBeenCalledOnce()
    expect(game.getState().resigning).toBe(true)
  })

  it('sends a perk pick change from the room and applies it at once, clamped', async () => {
    const shared = await import('@game/shared')
    game.handleServerMessage({
      type: 'ROOM_CREATED',
      code: 'ABCDEF',
      settings: {
        mode: 'idler',
        goal: shared.getDefaultGoal('idler'),
        perkPick: { on: false, pick: 1, offered: 3 },
        visibility: 'private',
      },
      players: ['Me'],
    })
    game.updateRoomSettings({ perkPick: { on: true } })
    expect(network.sendRoomUpdate).toHaveBeenCalledWith({ perkPick: { on: true } })
    expect(game.getState().roomSettings!.perkPick).toEqual({ on: true, pick: 1, offered: 3 })
    // The mode has three perks: a pick of 9 keeps all three.
    game.updateRoomSettings({ perkPick: { pick: 9 } })
    expect(game.getState().roomSettings!.perkPick).toEqual({ on: true, pick: 3, offered: 3 })
  })
})
