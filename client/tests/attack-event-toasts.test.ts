/**
 * The toasts `game.ts` raises for attack events arriving on a STATE_UPDATE —
 * here the `debuff` kind a duration attack's strike produces, and the `revert`
 * kind a rewind's — and for a mutual pact the enemy signs.
 *
 * Node tier: the VFX module is mocked, so the assertion is on *what* the game
 * layer asked to show, not on DOM output (the toast's own rendering is covered
 * by `toast.dom.test.ts`).
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AttackEvent, RoundStartMessage, StateUpdateMessage } from '@game/shared'
import {
  COUNTDOWN_SEC,
  ROUND_DURATION_SEC,
  getAttackIcon,
  getAttackName,
  getGeneratorIcon,
  getGeneratorName,
  getModeDefinition,
  getModeFlavor,
  getPactIcon,
  getPactName,
  getResourceIcon,
  getResourceName,
} from '@game/shared'
import testTreeFile from '@game/shared/test-trees/test.json'

vi.mock('../src/network.js', () => ({
  getSeq: vi.fn(() => 0),
  queueAction: vi.fn(),
  resetSeq: vi.fn(),
  sendQuickMatch: vi.fn(() => true),
  sendRoomCreate: vi.fn(() => true),
  sendRoomJoin: vi.fn(() => true),
  sendRoomUpdate: vi.fn(),
  sendQuit: vi.fn(),
  sendBotRequest: vi.fn(),
}))

// Hoisted so the (also hoisted) mock factory can hand these out directly.
const { spawnToast, shakeScreen } = vi.hoisted(() => ({
  spawnToast: vi.fn<(text: string, tone: string, opts?: { icon?: string }) => void>(),
  shakeScreen: vi.fn<(strength: string) => void>(),
}))
vi.mock('../src/ui/vfx/index.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/ui/vfx/index.js')>()),
  spawnToast,
  shakeScreen,
}))

type GameModule = typeof import('../src/game.js')

async function loadGame(): Promise<GameModule> {
  vi.resetModules()
  const shared = await import('@game/shared')
  shared.loadTree('test', testTreeFile)
  return await import('../src/game.js')
}

const roundStart: RoundStartMessage = {
  type: 'ROUND_START',
  matchId: 'test-match',
  seatToken: 'test-seat',
  config: {
    mode: 'test',
    goal: { type: 'timed', label: '⏱ Timed', durationSec: ROUND_DURATION_SEC },
  },
  opponentName: '',
  vsBot: false,
  serverTime: Date.now(),
  perks: [],
}

function stateUpdate(attackEvents: AttackEvent[]): StateUpdateMessage {
  return {
    type: 'STATE_UPDATE',
    tick: 1,
    ackSeq: 0,
    player: {
      score: 0,
      resources: { r0: 0 },
      upgrades: {},
      generators: {},
      pendingAttacks: [],
      meta: {},
    },
    opponent: { score: 0, resources: { r0: 0 }, rates: {} },
    timeLeft: 55,
    paused: false,
    attackEvents,
  }
}

describe('debuff attack events → toasts', () => {
  let game: GameModule

  beforeEach(async () => {
    vi.useFakeTimers()
    spawnToast.mockClear()
    shakeScreen.mockClear()
    game = await loadGame()
    game.handleServerMessage(roundStart)
    vi.advanceTimersByTime(Math.max(COUNTDOWN_SEC, 1) * 1000)
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('tells the attacker their debuff is in force, with its duration', () => {
    game.handleServerMessage(
      stateUpdate([{ attack: 'a0', direction: 'outgoing', kind: 'debuff', durationSec: 12, t: 5 }]),
    )
    expect(spawnToast).toHaveBeenCalledTimes(1)
    const [text, tone, opts] = spawnToast.mock.calls[0]
    expect(text).toContain('enemy debuffed for 12s')
    expect(tone).toBe('success')
    // The attack's icon sits in the toast's icon column, not in the text.
    const icon = getAttackIcon(getModeFlavor(getModeDefinition('test')), 'a0')
    expect(opts).toEqual({ icon })
    expect(text).not.toContain(icon)
    expect(shakeScreen).not.toHaveBeenCalled()
  })

  it('warns the victim, shakes, and states how long it lasts', () => {
    game.handleServerMessage(
      stateUpdate([
        { attack: 'a0', direction: 'incoming', kind: 'debuff', durationSec: 7.5, t: 5 },
      ]),
    )
    expect(spawnToast).toHaveBeenCalledTimes(1)
    const [text, tone] = spawnToast.mock.calls[0]
    expect(text).toContain('debuffed for 7.5s')
    expect(text).not.toContain('enemy debuffed')
    expect(tone).toBe('danger')
    expect(shakeScreen).toHaveBeenCalledTimes(1)
  })

  it('shows a raid as two toasts — the theft and the window', () => {
    game.handleServerMessage(
      stateUpdate([
        { attack: 'a0', direction: 'incoming', kind: 'resource', resource: 'r0', amount: 50, t: 5 },
        { attack: 'a0', direction: 'incoming', kind: 'debuff', durationSec: 10, t: 5 },
      ]),
    )
    expect(spawnToast).toHaveBeenCalledTimes(2)
    const texts = spawnToast.mock.calls.map(([text]) => text)
    expect(texts[0]).toContain('lost')
    expect(texts[1]).toContain('debuffed for 10s')
  })

  it('tells the attacker a steal found nothing', () => {
    game.handleServerMessage(
      stateUpdate([{ attack: 'a0', direction: 'outgoing', kind: 'none', t: 5 }]),
    )
    expect(spawnToast).toHaveBeenCalledTimes(1)
    expect(spawnToast.mock.calls[0][0]).toContain('nothing to steal')
  })

  it('tells the attacker their limit blocked a steal, naming the generator', () => {
    const flavor = getModeFlavor(getModeDefinition('test'))
    game.handleServerMessage(
      stateUpdate([{ attack: 'a0', direction: 'outgoing', kind: 'none', noRoom: ['g0'], t: 5 }]),
    )
    expect(spawnToast).toHaveBeenCalledTimes(1)
    const [text, tone] = spawnToast.mock.calls[0]
    expect(text).toContain(
      `no room for more ${getGeneratorIcon(flavor, 'g0')} ${getGeneratorName(flavor, 'g0')}`,
    )
    expect(text).not.toContain('nothing to steal')
    expect(tone).toBe('info')
  })

  it('tells the attacker the enemy highlight moved', () => {
    game.handleServerMessage(
      stateUpdate([
        {
          attack: 'misdirection',
          direction: 'outgoing',
          kind: 'highlight',
          t: 5,
        },
      ]),
    )
    expect(spawnToast).toHaveBeenCalledTimes(1)
    const [text, tone] = spawnToast.mock.calls[0]
    expect(text).toContain('enemy highlight moved')
    expect(tone).toBe('success')
    expect(shakeScreen).not.toHaveBeenCalled()
  })

  it('tells the victim their highlight moved, with a light shake', () => {
    const flavor = getModeFlavor(getModeDefinition('test'))
    game.handleServerMessage(
      stateUpdate([
        {
          attack: 'misdirection',
          direction: 'incoming',
          kind: 'highlight',
          to: 'r0',
          t: 5,
        },
      ]),
    )
    expect(spawnToast).toHaveBeenCalledTimes(1)
    const [text, tone] = spawnToast.mock.calls[0]
    expect(text).toContain(
      `your highlight moved to ${getResourceIcon(flavor, 'r0')} ${getResourceName(flavor, 'r0')}`,
    )
    expect(tone).toBe('danger')
    expect(shakeScreen).toHaveBeenCalledWith('light')
  })

  it('tells the attacker a highlight shift had no effect, not that nothing was stolen', () => {
    game.handleServerMessage(
      stateUpdate([{ attack: 'misdirection', direction: 'outgoing', kind: 'none', t: 5 }]),
    )
    expect(spawnToast).toHaveBeenCalledTimes(1)
    expect(spawnToast.mock.calls[0][0]).toContain('no effect')
  })
})

describe('rewind attack events → toasts', () => {
  let game: GameModule
  const flavor = () => getModeFlavor(getModeDefinition('test'))

  beforeEach(async () => {
    vi.useFakeTimers()
    spawnToast.mockClear()
    shakeScreen.mockClear()
    game = await loadGame()
    game.handleServerMessage(roundStart)
    vi.advanceTimersByTime(Math.max(COUNTDOWN_SEC, 1) * 1000)
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  const rewind = (
    direction: 'outgoing' | 'incoming',
    lost: Record<string, number> = { r1: 20, r0: 150 },
    gained: Record<string, number> = {},
  ): AttackEvent => ({
    attack: 'rewind',
    direction,
    kind: 'revert',
    lookbackSec: 10,
    lost,
    gained,
    t: 12,
  })

  it('tells the victim how far they were rewound and what it cost, and shakes', () => {
    game.handleServerMessage(stateUpdate([rewind('incoming')]))
    expect(spawnToast).toHaveBeenCalledTimes(1)
    const [text, tone, opts] = spawnToast.mock.calls[0]
    const f = flavor()
    // Resources in the mode's order, whatever order the event lists them in.
    expect(text).toBe(
      `${getAttackName(f, 'rewind')}: rewound 10s, lost 150 ${getResourceIcon(f, 'r0')}, 20 ${getResourceIcon(f, 'r1')}`,
    )
    expect(tone).toBe('danger')
    expect(opts).toEqual({ icon: getAttackIcon(f, 'rewind') })
    expect(shakeScreen).toHaveBeenCalledTimes(1)
  })

  it('tells the attacker what the enemy lost', () => {
    game.handleServerMessage(stateUpdate([rewind('outgoing')]))
    const [text, tone] = spawnToast.mock.calls[0]
    expect(text).toContain('enemy rewound 10s, lost 150')
    expect(tone).toBe('success')
    expect(shakeScreen).not.toHaveBeenCalled()
  })

  it('names what a rewind took and what it handed back', () => {
    game.handleServerMessage(stateUpdate([rewind('incoming', { r1: 20 }, { r0: 300 })]))
    const f = flavor()
    expect(spawnToast.mock.calls[0][0]).toBe(
      `${getAttackName(f, 'rewind')}: rewound 10s, lost 20 ${getResourceIcon(f, 'r1')}, regained 300 ${getResourceIcon(f, 'r0')}`,
    )
    expect(spawnToast.mock.calls[0][1]).toBe('danger')
  })

  it('does not treat a rewind that only handed back as a blow', () => {
    game.handleServerMessage(stateUpdate([rewind('incoming', {}, { r0: 300 })]))
    const [text, tone] = spawnToast.mock.calls[0]
    expect(text).toBe(
      `${getAttackName(flavor(), 'rewind')}: rewound 10s, regained 300 ${getResourceIcon(flavor(), 'r0')}`,
    )
    expect(tone).toBe('info')
    expect(shakeScreen).not.toHaveBeenCalled()
  })

  it('says a rewind that found nothing had nothing to rewind', () => {
    game.handleServerMessage(
      stateUpdate([{ attack: 'rewind', direction: 'outgoing', kind: 'none', t: 5 }]),
    )
    expect(spawnToast.mock.calls[0][0]).toBe(
      `${getAttackName(flavor(), 'rewind')}: nothing to rewind`,
    )
  })
})

describe('shared pact → toast', () => {
  let game: GameModule

  beforeEach(async () => {
    vi.useFakeTimers()
    spawnToast.mockClear()
    game = await loadGame()
    game.handleServerMessage(roundStart)
    vi.advanceTimersByTime(Math.max(COUNTDOWN_SEC, 1) * 1000)
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  /** A snapshot whose opponent view names the given mutual pacts. */
  function withSharedPacts(pacts: string[] | undefined): StateUpdateMessage {
    const update = stateUpdate([])
    return { ...update, opponent: { ...update.opponent, ...(pacts ? { pacts } : {}) } }
  }

  it('announces a treaty the enemy signed once, by its flavor name', () => {
    const name = getPactName(getModeFlavor(getModeDefinition('test')), 'p3')
    game.handleServerMessage(withSharedPacts(['p3']))
    expect(spawnToast).toHaveBeenCalledTimes(1)
    const [text, tone, opts] = spawnToast.mock.calls[0]
    expect(text).toBe(`${name} signed by the enemy`)
    expect(tone).toBe('info')
    expect(opts).toEqual({ icon: getPactIcon(getModeFlavor(getModeDefinition('test')), 'p3') })

    // Rebroadcast every snapshot: announced only on first appearance.
    game.handleServerMessage(withSharedPacts(['p3']))
    expect(spawnToast).toHaveBeenCalledTimes(1)
  })

  it('stays quiet when the view names no pact', () => {
    game.handleServerMessage(withSharedPacts(undefined))
    expect(spawnToast).not.toHaveBeenCalled()
  })

  /**
   * A funded snapshot with the relations panel open and p3's node
   * (`pact-node-4`) unbought — once the enemy has signed p3, stamped and shared.
   */
  function relations(enemySigned: boolean, ackSeq: number): StateUpdateMessage {
    const update = stateUpdate([])
    return {
      ...update,
      ackSeq,
      player: {
        ...update.player,
        resources: { r0: 1000, r1: 1000 },
        upgrades: { 'ir-unlock': 1 },
        ...(enemySigned ? { partnerSignedPacts: ['p3'] } : {}),
      },
      opponent: { ...update.opponent, ...(enemySigned ? { pacts: ['p3'] } : {}) },
    }
  }

  // Acked or not, the buy is gone from the snapshot — the toast says why.
  it.each([
    ['still pending', 0],
    ['already acked', 1],
  ])('says the enemy signed first when a predicted signature loses the race (%s)', (_, ack) => {
    game.handleServerMessage(relations(false, 0))
    game.doBuy('pact-node-4')
    expect(game.getState().player.upgrades['pact-node-4']).toBe(1)

    game.handleServerMessage(relations(true, ack))
    expect(game.getState().player.upgrades['pact-node-4'] ?? 0).toBe(0)
    expect(game.getState().player.resources.r0).toBe(1000)
    const name = getPactName(getModeFlavor(getModeDefinition('test')), 'p3')
    expect(spawnToast).toHaveBeenCalledTimes(1)
    expect(spawnToast.mock.calls[0][0]).toBe(
      `${name}: the enemy signed it first — it's in force for you, and nothing was spent`,
    )
  })

  it('refuses to predict a signature the enemy already holds', () => {
    game.handleServerMessage(relations(true, 0))
    game.doBuy('pact-node-4')
    expect(game.getState().player.upgrades['pact-node-4'] ?? 0).toBe(0)
  })

  it('does not call an enemy window on an active pact both hold a lost race', () => {
    const update = stateUpdate([])
    const bothHold = (pacts: string[]): StateUpdateMessage => ({
      ...update,
      player: { ...update.player, upgrades: { 'ir-unlock': 1, 'pact-harvest-festival': 1 } },
      opponent: { ...update.opponent, pacts },
    })
    game.handleServerMessage(bothHold([]))
    game.handleServerMessage(bothHold(['harvest-festival']))
    const name = getPactName(getModeFlavor(getModeDefinition('test')), 'harvest-festival')
    expect(spawnToast).toHaveBeenCalledTimes(1)
    expect(spawnToast.mock.calls[0][0]).toBe(`${name} signed by the enemy`)
  })
})
