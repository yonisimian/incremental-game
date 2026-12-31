// @vitest-environment happy-dom
//
// The tree re-renders on every affordability change. If that replaced the node
// buttons, a click whose pointerdown hit the old button would never reach the
// canvas listener. DOM tier because the failure is element identity in a live tree.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  COUNTDOWN_SEC,
  ROUND_DURATION_SEC,
  createInitialState,
  getAvailableUpgrades,
  getModeDefinition,
} from '@game/shared'
import type { GameState } from '../src/game.js'

let current: GameState

vi.mock('../src/game.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/game.js')>()),
  getState: () => current,
  doBuy: vi.fn(),
}))

const { upgradeTreePanel } = await import('../src/ui/panels/upgrade-tree-panel.js')
const { closeUpgradeDetail } = await import('../src/ui/upgrade-detail.js')
const { setTreeVisibility } = await import('../src/ui/tree-visibility.js')

const mode = getModeDefinition('test')

function makeState(wood: number, owned: Record<string, number> = {}): GameState {
  const player = createInitialState(mode)
  player.resources.r0 = wood
  player.upgrades = { ...player.upgrades, ...owned }
  return {
    screen: 'playing',
    mode: 'test',
    goal: { type: 'timed', label: '⏱ Timed', durationSec: ROUND_DURATION_SEC },
    player,
    opponent: { score: 0, resources: {}, rates: {} },
    opponentPurchaseFeed: [],
    incomingAttacks: [],
    pactBonuses: [],
    opponentPacts: [],
    opponentPactWindows: [],
    incomingAutoClicksPerSec: 0,
    debuffs: [],
    timeLeft: ROUND_DURATION_SEC,
    paused: false,
    resigning: false,
    vsBot: false,
    matchId: 'test-match',
    seatToken: null,
    upgrades: mode.upgrades,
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
  }
}

function mountTree(state: GameState): void {
  current = state
  const container = document.createElement('div')
  document.body.appendChild(container)
  upgradeTreePanel.render(container, state)
  upgradeTreePanel.bind?.(state)
}

const nodeOf = (id: string) => document.querySelector<HTMLButtonElement>(`[data-upgrade="${id}"]`)!

afterEach(() => {
  vi.restoreAllMocks()
  closeUpgradeDetail()
  setTreeVisibility('full')
  document.body.innerHTML = ''
})

describe('upgrade tree panel update', () => {
  it('keeps the node button when its affordability changes', () => {
    mountTree(makeState(0))
    const before = nodeOf('a-unlock')
    expect(before.classList.contains('too-expensive')).toBe(true)

    current = makeState(1000)
    upgradeTreePanel.update!(current)

    expect(nodeOf('a-unlock')).toBe(before)
    expect(before.classList.contains('too-expensive')).toBe(false)
  })

  it('opens the detail from a node rendered before the update', () => {
    mountTree(makeState(0))
    const pressed = nodeOf('a-unlock')

    current = makeState(1000)
    upgradeTreePanel.update!(current)
    pressed.click()

    expect(document.getElementById('upgrade-detail-buy')).not.toBeNull()
  })
})

// g1-g2 is a root; g1-af requires it, and g1-dp requires g1-af.
// The panel remembers what it has shown per match, so each test uses its own match id.
describe('upgrade tree panel visibility modes', () => {
  const stubs = () => document.querySelectorAll('.tree-edges line.stub').length
  const inMatch = (matchId: string, state: GameState): GameState => ({ ...state, matchId })

  it('hidden: shows a child only once its prerequisites are met', () => {
    setTreeVisibility('hidden')
    mountTree(inMatch('hidden', makeState(0)))
    expect(nodeOf('g1-g2')).not.toBeNull()
    expect(document.querySelector('[data-upgrade="g1-af"]')).toBeNull()
    expect(stubs()).toBeGreaterThan(0)

    current = inMatch('hidden', makeState(0, { 'g1-g2': 1 }))
    upgradeTreePanel.update!(current)

    expect(nodeOf('g1-af')).not.toBeNull()
    expect(document.querySelector('[data-upgrade="g1-dp"]')).toBeNull()
  })

  it('hidden: keeps a revealed node when its parent purchase is rolled back', () => {
    setTreeVisibility('hidden')
    mountTree(inMatch('rollback', makeState(0)))
    current = inMatch('rollback', makeState(0, { 'g1-g2': 1 }))
    upgradeTreePanel.update!(current)
    const revealed = nodeOf('g1-af')

    // The server rejected the purchase; reconciliation sets g1-g2 back to 0.
    current = inMatch('rollback', makeState(0))
    upgradeTreePanel.update!(current)

    expect(nodeOf('g1-af')).toBe(revealed)
    expect(revealed.classList.contains('locked')).toBe(true)
  })

  it('peek: shows the children of reachable upgrades, but not grandchildren, with no stubs', () => {
    setTreeVisibility('peek')
    mountTree(inMatch('peek', makeState(0)))
    expect(nodeOf('g1-af').classList.contains('locked')).toBe(true)
    expect(document.querySelector('[data-upgrade="g1-dp"]')).toBeNull()
    expect(stubs()).toBe(0)
  })

  it('re-seeds when the setting changes mid-match, so Full → Hidden actually hides', () => {
    mountTree(inMatch('switch', makeState(0)))
    expect(nodeOf('g1-dp')).not.toBeNull()

    // Changed from the in-match Settings panel; the tree re-renders on tab switch.
    setTreeVisibility('hidden')
    document.body.innerHTML = ''
    mountTree(inMatch('switch', makeState(0)))

    expect(document.querySelector('[data-upgrade="g1-af"]')).toBeNull()
    expect(nodeOf('g1-g2').classList.contains('revealed')).toBe(false)
  })

  it('full: shows every upgrade, as before', () => {
    mountTree(inMatch('full', makeState(0)))
    expect(nodeOf('g1-dp')).not.toBeNull()
    expect(stubs()).toBe(0)
  })
})

// The panel remembers what it has shown per match, so each test starts its own.
describe('upgrade tree panel reveal pulse', () => {
  let match = 0
  const inMatch = (state: GameState): GameState => ({ ...state, matchId: `pulse-${match}` })
  const pulsing = (id: string) => nodeOf(id).classList.contains('revealed')
  // happy-dom runs no CSS animations, so the test fires their end by hand.
  const finish = (id: string, animationName: string) =>
    nodeOf(id).dispatchEvent(new AnimationEvent('animationend', { animationName, bubbles: true }))

  beforeEach(() => {
    match++
    setTreeVisibility('hidden')
  })

  it('does not pulse nodes visible at round start', () => {
    mountTree(inMatch(makeState(0)))
    expect(pulsing('g1-g2')).toBe(false)
  })

  it('pulses a node revealed mid-round until its ring animation ends', () => {
    mountTree(inMatch(makeState(0)))

    current = inMatch(makeState(0, { 'g1-g2': 1 }))
    upgradeTreePanel.update!(current)
    expect(pulsing('g1-af')).toBe(true)

    // Later updates inside the pulse keep the class, or the animation is cut short.
    current = inMatch(makeState(10, { 'g1-g2': 1 }))
    upgradeTreePanel.update!(current)
    expect(pulsing('g1-af')).toBe(true)

    // The pop ending alone doesn't end the pulse; the ring (which always runs) does.
    finish('g1-af', 'tree-reveal-pop')
    expect(pulsing('g1-af')).toBe(true)
    finish('g1-af', 'tree-reveal-ring')
    expect(pulsing('g1-af')).toBe(false)

    current = inMatch(makeState(20, { 'g1-g2': 1 }))
    upgradeTreePanel.update!(current)
    expect(pulsing('g1-af')).toBe(false)
  })

  it('pulses an upgrade revealed before the tree tab first opened', () => {
    // The round started on another tab; g1-g2 was bought before the tree rendered.
    mountTree(inMatch(makeState(0, { 'g1-g2': 1 })))
    expect(pulsing('g1-af')).toBe(true)
    expect(pulsing('g1-g2')).toBe(false)
  })

  it('forgets the previous match when a new one starts', () => {
    mountTree(inMatch(makeState(0)))
    current = inMatch(makeState(0, { 'g1-g2': 1 }))
    upgradeTreePanel.update!(current)
    finish('g1-af', 'tree-reveal-ring')

    document.body.innerHTML = ''
    match++
    mountTree(inMatch(makeState(0)))
    current = inMatch(makeState(0, { 'g1-g2': 1 }))
    upgradeTreePanel.update!(current)
    expect(pulsing('g1-af')).toBe(true)
  })

  it('never pulses in Full mode', () => {
    setTreeVisibility('full')
    mountTree(inMatch(makeState(0)))
    current = inMatch(makeState(0, { 'g1-g2': 1 }))
    upgradeTreePanel.update!(current)
    expect(document.querySelectorAll('.tree-node.revealed')).toHaveLength(0)
  })
})

describe('upgrade tree panel node order', () => {
  it('inserts a revealed node at its tree position, not at the end', () => {
    setTreeVisibility('hidden')
    mountTree({ ...makeState(0), matchId: 'order' })
    current = { ...makeState(0, { 'g1-g2': 1 }), matchId: 'order' }
    upgradeTreePanel.update!(current)

    const domOrder = [...document.querySelectorAll<HTMLElement>('.tree-node')].map(
      (n) => n.dataset.upgrade,
    )
    const treeOrder = current.upgrades.map((u) => u.id).filter((id) => domOrder.includes(id))
    expect(domOrder).toContain('g1-af')
    expect(domOrder).toEqual(treeOrder)
  })
})

describe('upgrade tree panel islands', () => {
  const islands = () =>
    [...document.querySelectorAll<SVGGElement>('.tree-edges .tree-island')].map(
      (g) => g.dataset.island,
    )
  const labels = () =>
    [...document.querySelectorAll<HTMLElement>('.tree-island-label')].map((l) =>
      l.textContent.trim(),
    )

  it('tints and labels every category of the whole tree', () => {
    mountTree(makeState(0))
    expect(islands()).toEqual(['c0', 'c1', 'c2', 'c3', 'c4', 'c5', 'c6', 'c7', 'c8'])
    expect(labels()).toHaveLength(9)
    expect(labels()[6]).toContain('Attack')
  })

  it('leaves out the trophy island in a timed round', () => {
    const timed = getAvailableUpgrades(mode, {
      type: 'timed',
      label: '⏱ Timed',
      durationSec: ROUND_DURATION_SEC,
    })
    mountTree({ ...makeState(0), upgrades: timed })
    expect(islands()).toEqual(['c1', 'c2', 'c3', 'c4', 'c5', 'c6', 'c7', 'c8'])
  })

  /** Each menu button's `row/column`, by island. */
  const cells = (): Record<string, string> =>
    Object.fromEntries(
      [...document.querySelectorAll<HTMLElement>('.tree-island-btn')].map((b): [string, string] => {
        const style = b.getAttribute('style') ?? ''
        const row = /grid-row: (\d+)/.exec(style)?.[1]
        const col = /grid-column: (\d+)/.exec(style)?.[1]
        return [b.dataset.island ?? '', `${row}/${col}`]
      }),
    )

  it("lays the whole map's menu out as the map: each island in its row and column", () => {
    mountTree(makeState(0))
    expect(cells()).toEqual({
      c0: '1/1',
      c1: '1/2',
      c2: '1/3',
      c3: '2/1',
      c4: '2/2',
      c5: '2/3',
      c6: '3/1',
      c7: '3/2',
      c8: '3/3',
    })
  })

  it("leaves the trophy's cell empty in a timed round, so nothing shifts", () => {
    const timed = getAvailableUpgrades(mode, {
      type: 'timed',
      label: '⏱ Timed',
      durationSec: ROUND_DURATION_SEC,
    })
    mountTree({ ...makeState(0), upgrades: timed })
    expect(cells()).not.toHaveProperty('c0')
    expect(cells()).toMatchObject({ c1: '1/2', c3: '2/1' })
  })

  it('keeps the canvas zoom in --tree-zoom, for the labels', () => {
    mountTree(makeState(0))
    const canvas = document.getElementById('tree-canvas')!
    const scale = /scale\((.+)\)/.exec(canvas.style.transform)![1]
    expect(canvas.style.getPropertyValue('--tree-zoom')).toBe(scale)
  })

  describe('flying', () => {
    // A 400×400 viewport (and minimap box), and reduced motion so every
    // flight lands at once.
    beforeEach(() => {
      vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(400)
      vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(400)
      vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue(
        DOMRect.fromRect({ x: 0, y: 0, width: 400, height: 400 }),
      )
      vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('reduce') }))
    })
    afterEach(() => {
      vi.unstubAllGlobals()
    })

    const viewport = () => document.getElementById('tree-viewport')!
    const zoom = () =>
      Number(document.getElementById('tree-canvas')!.style.getPropertyValue('--tree-zoom'))
    const tint = (id: string) =>
      document.querySelector(`.tree-edges .tree-island[data-island="${id}"] circle`)!

    it('opens on the whole map, with no way back to show', () => {
      mountTree({ ...makeState(0), matchId: 'fly-open' })
      expect(zoom()).toBeLessThan(1)
      expect(viewport().classList.contains('zoomed-in')).toBe(false)
    })

    it('marks the viewport as a map, settled, so the stylesheet shows only labels until zoomed in', () => {
      mountTree({ ...makeState(0), matchId: 'fly-map' })
      expect(viewport().classList.contains('tree-map')).toBe(true)
      expect(viewport().classList.contains('settling')).toBe(false)
    })

    it('flies into an island from its label, and back out from ⤢', () => {
      mountTree({ ...makeState(0), matchId: 'fly-label' })
      const whole = zoom()
      document.querySelector<HTMLElement>('.tree-island-label[data-island="c6"]')!.click()
      expect(zoom()).toBeGreaterThan(whole)
      expect(viewport().classList.contains('zoomed-in')).toBe(true)

      document.querySelector<HTMLElement>('.tree-overview-btn')!.click()
      expect(zoom()).toBe(whole)
      expect(viewport().classList.contains('zoomed-in')).toBe(false)
    })

    it('flies into an island from its tint', () => {
      mountTree({ ...makeState(0), matchId: 'fly-tint' })
      const whole = zoom()
      tint('c3').dispatchEvent(new MouseEvent('click', { bubbles: true }))
      expect(zoom()).toBeGreaterThan(whole)
    })

    it('frames what the screen shows on the minimap', () => {
      mountTree({ ...makeState(0), matchId: 'fly-frame' })
      document.querySelector<HTMLElement>('.tree-island-label[data-island="c6"]')!.click()
      const frame = document.querySelector('.tree-minimap-frame')!
      expect(Number(frame.getAttribute('width'))).toBeCloseTo(400 / zoom())
      expect(Number(frame.getAttribute('height'))).toBeCloseTo(400 / zoom())
    })

    it('flies to the island nearest a tap on the minimap', () => {
      mountTree({ ...makeState(0), matchId: 'fly-minimap' })
      const canvas = document.getElementById('tree-canvas')!
      document.querySelector<HTMLElement>('.tree-island-label[data-island="c6"]')!.click()
      const atAttack = canvas.style.transform
      document.querySelector<HTMLElement>('.tree-overview-btn')!.click()

      // Tap a little off Attack's root, mapped through the minimap's viewBox
      // onto its (mocked) 400×400 box.
      const minimap = document.querySelector<SVGSVGElement>('.tree-minimap')!
      const [vx, vy, vw, vh] = minimap.getAttribute('viewBox')!.split(' ').map(Number)
      const root = mode.upgrades.find((u) => u.id === 'a-unlock')!.position!
      minimap.dispatchEvent(
        new MouseEvent('click', {
          bubbles: true,
          clientX: ((root.x + 40 - vx) / vw) * 400,
          clientY: ((root.y + 40 - vy) / vh) * 400,
        }),
      )
      expect(canvas.style.transform).toBe(atAttack)
    })

    it('opens the detail from a node rather than flying', () => {
      mountTree({ ...makeState(0), matchId: 'fly-node' })
      const whole = zoom()
      nodeOf('a-unlock').click()
      expect(zoom()).toBe(whole)
      expect(document.getElementById('upgrade-detail-buy')).not.toBeNull()
    })
  })

  it('updates a count on the label button in place', () => {
    mountTree(makeState(0))
    const attack = document.querySelector<HTMLElement>('.tree-island-label[data-island="c6"]')!
    expect(attack.querySelector('.tree-island-badge')).toBeNull()

    current = makeState(1000)
    upgradeTreePanel.update!(current)
    expect(document.querySelector('.tree-island-label[data-island="c6"]')).toBe(attack)
    expect(attack.querySelector('.tree-island-badge')?.textContent).toBe('1')
    expect(document.querySelectorAll('.tree-minimap .tree-island-dot').length).toBeGreaterThan(0)
  })

  it('keeps the label buttons across an update that changes nothing about them', () => {
    mountTree(makeState(0))
    const before = document.querySelector('.tree-island-label')
    current = makeState(1000)
    upgradeTreePanel.update!(current)
    expect(document.querySelector('.tree-island-label')).toBe(before)
  })
})
