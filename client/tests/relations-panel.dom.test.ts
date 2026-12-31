// @vitest-environment happy-dom
// The relations panel's preparing state, in a real DOM: an activated pact whose
// window has not opened yet counts down to its opening — live, through the
// per-frame painter — and turns into the open window's countdown once the
// clock reaches it. The markup-only states live in `relations-panel.test.ts`.

import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  BROADCAST_INTERVAL_MS,
  COUNTDOWN_SEC,
  ROUND_DURATION_SEC,
  getModeDefinition,
} from '@game/shared'
import type { PlayerState } from '@game/shared'
import type { GameState } from '../src/game.js'
import { paintCounters, syncCounters } from '../src/ui/counters.js'
import { internationalRelationshipPanel } from '../src/ui/panels/international-relationship-panel.js'

vi.mock('../src/game.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/game.js')>()),
  doActivatePact: vi.fn(),
}))

const modeDef = getModeDefinition('test')
const accord = modeDef.pacts.find((p) => p.id === 'drum-accord')!

/** A test-mode player at `gameSec` who has signed Drum Accord, with `patch` on top. */
function signerState(gameSec: number, patch: Partial<PlayerState> = {}): GameState {
  return {
    screen: 'playing',
    mode: 'test',
    goal: { type: 'timed', label: '⏱ Timed', durationSec: ROUND_DURATION_SEC },
    player: {
      score: 0,
      resources: { r0: 1000, r1: 0 },
      upgrades: { 'sc-unlock': 1, 'ir-unlock': 1, 'pact-drum-accord': 1 },
      generators: {},
      pendingAttacks: [],
      meta: { gameSec },
      ...patch,
    },
    opponent: { score: 0, resources: {}, rates: {} },
    opponentPurchaseFeed: [],
    debuffs: [],
    incomingAttacks: [],
    pactBonuses: [],
    opponentPacts: [],
    opponentPactWindows: [],
    incomingAutoClicksPerSec: 0,
    timeLeft: ROUND_DURATION_SEC,
    paused: false,
    vsBot: false,
    matchId: 'relations-dom',
    upgrades: [],
    countdown: COUNTDOWN_SEC,
    endData: null,
    playerName: '',
    opponentName: '',
    roomCode: null,
    roomSettings: null,
    roomPlayers: [],
    isRoomCreator: false,
    serverActiveRooms: 0,
    roomError: null,
  } as unknown as GameState
}

function mount(state: GameState): HTMLElement {
  const container = document.createElement('div')
  document.body.appendChild(container)
  internationalRelationshipPanel.render(container, state)
  internationalRelationshipPanel.bind?.(state)
  return container
}

afterEach(() => {
  document.body.innerHTML = ''
  vi.restoreAllMocks()
  vi.clearAllMocks()
})

describe('relations panel — a preparing active pact', () => {
  // Signed at 10: preparing until `opensAtSec`, then open for its duration.
  const opensAtSec = 10 + accord.prepareTimeSec!
  const window = { pact: accord.id, opensAtSec, expiresAtSec: opensAtSec + accord.durationSec! }

  it('counts down to the window opening on a disabled card, and ignores clicks', async () => {
    let now = 1_000
    vi.spyOn(performance, 'now').mockImplementation(() => now)
    const state = signerState(11, { activePacts: [window] })
    const el = mount(state)
    syncCounters(state, modeDef, {})
    paintCounters()

    const btn = el.querySelector<HTMLButtonElement>(
      '.pact-item[data-pact="drum-accord"] .pact-btn',
    )!
    expect(btn.classList.contains('preparing')).toBe(true)
    expect(btn.disabled).toBe(true)
    const status = btn.querySelector('.pact-status--preparing')!
    expect(status.textContent).toBe(`Starts in ${(opensAtSec - 11).toFixed(1)}s`)
    // Nothing is worth anything yet, and the price is not offered again.
    expect(btn.querySelector('.pact-worth-list')).toBeNull()
    expect(btn.textContent).not.toContain('300')

    // Between snapshots the painter keeps the countdown live as the clock runs.
    now += BROADCAST_INTERVAL_MS
    paintCounters()
    const elapsedSec = BROADCAST_INTERVAL_MS / 1000
    expect(status.textContent).toBe(`Starts in ${(opensAtSec - 11 - elapsedSec).toFixed(1)}s`)

    btn.click()
    const { doActivatePact } = await import('../src/game.js')
    expect(vi.mocked(doActivatePact)).not.toHaveBeenCalled()
  })

  it('turns into the open window’s countdown once preparation ends', () => {
    const el = mount(signerState(11, { activePacts: [window] }))
    internationalRelationshipPanel.update?.(signerState(opensAtSec, { activePacts: [window] }))

    const btn = el.querySelector<HTMLButtonElement>(
      '.pact-item[data-pact="drum-accord"] .pact-btn',
    )!
    expect(btn.classList.contains('preparing')).toBe(false)
    expect(btn.classList.contains('active')).toBe(true)
    expect(btn.querySelector('.pact-status--active')?.textContent).toBe(
      `Active for ${accord.durationSec!.toFixed(1)}s`,
    )
    // Its flat bonus shows at once: the server's list hasn't mentioned it yet.
    expect(btn.querySelector('.pact-worth-list')).not.toBeNull()
  })
})
