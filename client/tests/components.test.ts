import { describe, expect, it } from 'vitest'
import {
  COUNTDOWN_SEC,
  ROUND_DURATION_SEC,
  getAttackPrepareCost,
  NEUTRAL_ATTACK_PARAMS,
  getAvailableUpgrades,
  getModeDefinition,
} from '@game/shared'
import type { GameState } from '../src/game.js'
import { renderUpgradeTree } from '../src/ui/components.js'
import { attackPanel } from '../src/ui/panels/attack-panel.js'
import { formatNumber } from '../src/ui/format-number.js'
import { stubMode, stubUpgrades } from './_stub-mode.js'

// ─── Test fixture helpers ───────────────────────────────────

function makeIdlerState(playerOverrides: Partial<GameState['player']> = {}): GameState {
  const goal = { type: 'timed' as const, label: '⏱ Timed', durationSec: ROUND_DURATION_SEC }
  const upgrades = getAvailableUpgrades(stubMode, goal)
  return {
    screen: 'playing',
    mode: 'idler',
    goal,
    player: {
      score: 0,
      resources: { r0: 0, r1: 0 },
      upgrades: Object.fromEntries(upgrades.map((u) => [u.id, 0])),
      generators: {},
      pendingAttacks: [],
      meta: { highlight: 'r0' },
      ...playerOverrides,
    },
    opponent: {
      score: 0,
      resources: {},
      rates: {},
    },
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
    upgrades: [...upgrades],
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
  }
}

// ─── renderUpgradeTree ───────────────────────────────────────────────

describe('renderUpgradeTree', () => {
  it('returns bounds enclosing all tree-node positions', () => {
    const { bounds } = renderUpgradeTree(makeIdlerState())
    // Timed goal excludes the trophy u5: uh(0,0), uh2(0,150), u1(200,0).
    expect(bounds.minX).toBe(0)
    expect(bounds.maxX).toBe(200)
    expect(bounds.minY).toBe(0)
    expect(bounds.maxY).toBe(150)
  })

  it('anchors bounds on actual node positions, not on origin (0,0)', () => {
    // Regression guard for the Infinity-sentinel fix: when no node sits at the
    // origin, bounds must enclose the actual nodes rather than stretching from
    // (0,0) to the nearest extreme.
    const state: GameState = {
      ...makeIdlerState(),
      upgrades: [
        {
          id: 'far-node',
          cost: { r0: { baseCost: 0 } },
          purchaseLimit: 1,
          position: { x: 500, y: 500 },
        },
      ],
    }
    state.player.upgrades = { 'far-node': 0 }
    const { bounds } = renderUpgradeTree(state)
    expect(bounds).toEqual({ minX: 500, maxX: 500, minY: 500, maxY: 500 })
  })

  it('falls back to (0,0,0,0) bounds when there are no tree nodes', () => {
    const state: GameState = { ...makeIdlerState(), upgrades: [] }
    state.player.upgrades = {}
    const { bounds } = renderUpgradeTree(state)
    expect(bounds).toEqual({ minX: 0, maxX: 0, minY: 0, maxY: 0 })
  })

  it('emits one <line> edge per prerequisite link', () => {
    const { edgesSvg } = renderUpgradeTree(makeIdlerState())
    // Idler stub has a single prerequisite: uh2 requires uh → one edge.
    const lineCount = (edgesSvg.match(/<line\b/g) ?? []).length
    expect(lineCount).toBe(1)
  })

  it('marks one-shot owned upgrades with `.owned` class (no `disabled`)', () => {
    const state = makeIdlerState({
      resources: { r0: 9999, r1: 9999 },
      upgrades: {
        ...Object.fromEntries(stubUpgrades.map((u) => [u.id, 0])),
        u1: 1, // one-shot, owned
      },
    })
    const { nodes } = renderUpgradeTree(state)
    expect(nodes).toMatch(/class="upgrade-btn tree-node owned"[^>]*data-upgrade="u1"/)
    expect(nodes).not.toContain('disabled')
  })

  it('marks unlocked-but-broke nodes with `.too-expensive`, not `.locked`', () => {
    const state = makeIdlerState({
      resources: { r0: 0, r1: 0 }, // no money for any unlocked root
      // both roots have no prereqs → unlocked
    })
    const { nodes } = renderUpgradeTree(state)
    expect(nodes).toMatch(/class="upgrade-btn tree-node too-expensive"[^>]*data-upgrade="u1"/)
    // Same node should NOT carry `.locked` (priority ordering)
    expect(nodes).not.toMatch(/class="upgrade-btn tree-node locked"[^>]*data-upgrade="u1"/)
  })

  it('renders each tree node as an icon-only button with an accessible label', () => {
    const { nodes } = renderUpgradeTree(makeIdlerState())
    // Every node carries an icon span and an aria-label (the name).
    expect(nodes).toContain('class="tree-node-icon"')
    expect(nodes).toMatch(/data-upgrade="u1"[^>]*aria-label="[^"]+"/)
    // No textual name/cost/description spans on tree nodes anymore.
    expect(nodes).not.toContain('upgrade-name')
    expect(nodes).not.toContain('upgrade-cost')
    expect(nodes).not.toContain('upgrade-desc')
  })

  it('shows a ✓ badge on fully-owned tree nodes', () => {
    const state = makeIdlerState({
      resources: { r0: 9999, r1: 9999 },
      upgrades: {
        ...Object.fromEntries(stubUpgrades.map((u) => [u.id, 0])),
        u1: 1, // one-shot, owned → maxed
      },
    })
    const { nodes } = renderUpgradeTree(state)
    expect(nodes).toContain('class="tree-node-badge"')
  })

  it('does not emit any `.upgrade-hotkey` span on tree nodes', () => {
    // Regression guard: tree-panel hotkey labels were removed in favour of
    // future generic hotkeys (buy-cheapest / buy-all). See TODO.md.
    const { nodes } = renderUpgradeTree(makeIdlerState())
    expect(nodes).not.toContain('upgrade-hotkey')
  })

  it('renders a coming-soon node locked, with an unlit edge from its owned parent', () => {
    const state: GameState = {
      ...makeIdlerState(),
      upgrades: [
        { id: 'parent', cost: {}, purchaseLimit: 1, position: { x: 0, y: 0 } },
        {
          id: 'soon',
          cost: {},
          purchaseLimit: 1,
          comingSoon: true,
          position: { x: 0, y: 200 },
          prerequisites: { type: 'upgrade', id: 'parent' },
        },
      ],
    }
    state.player.upgrades = { parent: 1 }
    const { nodes, edgesSvg } = renderUpgradeTree(state)
    expect(nodes).toMatch(/class="upgrade-btn tree-node locked"[^>]*data-upgrade="soon"/)
    expect(edgesSvg).toMatch(/^<line class="" /)
  })

  it('skips degenerate edges where source and dest centers are too close', () => {
    // Build a synthetic state with two tree upgrades whose positions are
    // closer than 2 * NODE_CLEARANCE (60). Dest's prereq edge must be
    // skipped rather than rendered as a backwards stub.
    const synthetic: GameState = {
      ...makeIdlerState(),
      upgrades: [
        {
          id: 'src',
          cost: { r0: { baseCost: 0 } },
          purchaseLimit: 1,
          position: { x: 0, y: 0 },
        },
        {
          id: 'dst',
          cost: { r0: { baseCost: 0 } },
          purchaseLimit: 1,
          position: { x: 50, y: 0 }, // length 50 < 2 * 60 = 120
          prerequisites: { type: 'all', items: [{ type: 'upgrade', id: 'src' }] },
        },
      ],
    }
    synthetic.player.upgrades = { src: 0, dst: 0 }
    const { edgesSvg } = renderUpgradeTree(synthetic)
    expect(edgesSvg).toBe('') // no <line> emitted
  })
})

// ─── renderUpgradeTree — visibility options ─────────────────────────

describe('renderUpgradeTree with visibility options', () => {
  // uh2 (0,150) requires uh (0,0); hide uh2, keep its parent.
  const visible = new Set(['uh', 'u1'])

  it('keeps the full tree bounds when nodes are hidden', () => {
    const state = makeIdlerState()
    expect(renderUpgradeTree(state, { visible }).bounds).toEqual(renderUpgradeTree(state).bounds)
  })

  it('renders no button and no edge for a hidden node', () => {
    const { nodes, edgesSvg } = renderUpgradeTree(makeIdlerState(), { visible })
    expect(nodes).not.toContain('data-upgrade="uh2"')
    expect(nodes).toContain('data-upgrade="uh"')
    expect(edgesSvg).toBe('')
  })

  it('draws a short dashed stub from a visible parent toward a hidden child', () => {
    const { edgesSvg } = renderUpgradeTree(makeIdlerState(), { visible, stubs: true })
    expect(edgesSvg.match(/<line\b/g)).toHaveLength(1)
    // Starts 40px (node clearance) below uh and reaches 50px toward uh2.
    expect(edgesSvg).toMatch(/class="stub" x1="0" y1="40" x2="0" y2="90"/)
  })

  it('draws no stub between two hidden nodes', () => {
    const { edgesSvg } = renderUpgradeTree(makeIdlerState(), {
      visible: new Set(['u1']),
      stubs: true,
    })
    expect(edgesSvg).toBe('')
  })

  it('lights edges from a precomputed unlocked set when one is passed', () => {
    // uh2 requires uh, which nobody owns, so per-upgrade checking leaves its edge unlit.
    expect(renderUpgradeTree(makeIdlerState()).edgesSvg).toContain('<line class=""')
    const { edgesSvg } = renderUpgradeTree(makeIdlerState(), { unlocked: new Set(['uh2']) })
    expect(edgesSvg).toContain('<line class="unlocked"')
  })

  it('draws only the scoped category, with bounds to match', () => {
    // u1 (200,0) alone: uh and uh2 (and their edge) fall outside the scope.
    const { nodes, edgesSvg, bounds } = renderUpgradeTree(makeIdlerState(), {
      scope: new Set(['u1']),
    })
    expect(nodes).toContain('data-upgrade="u1"')
    expect(nodes).not.toContain('data-upgrade="uh"')
    expect(edgesSvg).toBe('')
    expect(bounds).toEqual({ minX: 200, maxX: 200, minY: 0, maxY: 0 })
  })

  it('keeps edges inside the scope', () => {
    const { edgesSvg } = renderUpgradeTree(makeIdlerState(), { scope: new Set(['uh', 'uh2']) })
    expect(edgesSvg.match(/<line\b/g)).toHaveLength(1)
  })

  it('marks pulsing nodes with the `revealed` class', () => {
    const { nodes } = renderUpgradeTree(makeIdlerState(), { pulsing: new Set(['u1']) })
    expect(nodes).toMatch(/class="upgrade-btn tree-node [^"]*revealed"[^>]*data-upgrade="u1"/)
    expect(nodes).not.toMatch(/revealed"[^>]*data-upgrade="uh"/)
  })
})

describe('renderUpgradeTree islands', () => {
  // The stub tree split into categories: uh + uh2 in Highlight (c5), u1 in
  // Base Production (c1). u5 has none, so it belongs to no island.
  function islandState(): GameState {
    const state = makeIdlerState()
    const category: Record<string, string> = { uh: 'c5', uh2: 'c5', u1: 'c1' }
    state.upgrades = state.upgrades.map((u) => ({ ...u, category: category[u.id] }))
    return state
  }
  const circles = (svg: string, id: string) =>
    new RegExp(`data-island="${id}"[^>]*>(.*?)</g>`).exec(svg)?.[1].match(/<circle\b/g) ?? []

  it('draws no islands unless asked', () => {
    const { islandsSvg, labels } = renderUpgradeTree(islandState())
    expect(islandsSvg).toBe('')
    expect(labels).toBe('')
  })

  it('tints each category in its color, one circle per node, in category order', () => {
    const { islandsSvg } = renderUpgradeTree(islandState(), { islands: true })
    expect([...islandsSvg.matchAll(/data-island="(c\d)"/g)].map((m) => m[1])).toEqual(['c1', 'c5'])
    expect(islandsSvg).toContain('data-island="c5" fill="#c084fc"')
    expect(circles(islandsSvg, 'c5')).toHaveLength(2)
    expect(circles(islandsSvg, 'c1')).toHaveLength(1)
  })

  it('labels each island above its top node, centered', () => {
    const { labels } = renderUpgradeTree(islandState(), { islands: true })
    // uh (0,0) and uh2 (0,150): centered on x 0, above y 0.
    expect(labels).toMatch(/data-island="c5"\s+style="left: 0px; top: -56px/)
    expect(labels).toContain('Highlight')
  })

  it('counts what the player can buy now on the label, with a minimap dot', () => {
    // 10 wood buys uh (5) but not u1 (25); uh2 still needs uh.
    const state = islandState()
    state.player.resources.r0 = 10
    const { labels, islandDots } = renderUpgradeTree(state, { islands: true })
    expect(labels).toMatch(/data-island="c5"[^>]*aria-label="Highlight — 1 to buy now"/)
    expect(labels).toContain('<span class="tree-island-badge">1</span>')
    expect(labels).toMatch(/data-island="c1"[^>]*aria-label="Base Production"/)
    expect(islandDots.match(/<circle\b/g)).toHaveLength(1)
    expect(islandDots).toContain('cx="0" cy="-56"')
  })

  it("doesn't count a hidden node, even one the player could buy", () => {
    const state = islandState()
    state.player.resources.r0 = 10
    const { labels, islandDots } = renderUpgradeTree(state, {
      islands: true,
      visible: new Set(['uh2', 'u1']),
    })
    expect(labels).not.toContain('tree-island-badge')
    expect(islandDots).toBe('')
  })

  it('leaves a hidden node out of the tint but keeps the label where it was', () => {
    const shown = renderUpgradeTree(islandState(), { islands: true })
    const hidden = renderUpgradeTree(islandState(), {
      islands: true,
      visible: new Set(['uh', 'u1']),
    })
    expect(circles(hidden.islandsSvg, 'c5')).toHaveLength(1)
    expect(hidden.labels).toBe(shown.labels)
  })
})

// ─── attackPanel ─────────────────────────────────────────────────────

describe('attackPanel', () => {
  const idlerDef = getModeDefinition('idler')
  const panelUpgrade = idlerDef.upgrades.find((u) =>
    u.effects?.some(
      (e) => e.type === 'panelUnlock' && (e as { panel?: string }).panel === 'attack',
    ),
  )!
  const a0Upgrade = idlerDef.upgrades.find((u) =>
    u.effects?.some((e) => e.type === 'unlockAttack' && (e as { attack?: string }).attack === 'a0'),
  )!

  /** a0's authored Wood prepare cost, so tuning the tree can't break these. */
  const a0WoodCost = getAttackPrepareCost(
    idlerDef.attacks.find((a) => a.id === 'a0')!,
    NEUTRAL_ATTACK_PARAMS,
  ).r0

  /** An idler state with the attack panel + a0 unlocked, plus `wood` Wood held. */
  function withA0Unlocked(wood: number, extra: Partial<GameState['player']> = {}): GameState {
    return makeIdlerState({
      resources: { r0: wood, r1: 0 },
      upgrades: { [panelUpgrade.id]: 1, [a0Upgrade.id]: 1 },
      ...extra,
    })
  }

  function renderHtml(state: GameState): string {
    // This suite runs in the node environment (no DOM). The panel's `render`
    // only assigns `innerHTML`, so a minimal stub container suffices.
    const container = { innerHTML: '' } as HTMLElement
    attackPanel.render(container, state)
    return container.innerHTML
  }

  it('shows the locked placeholder when no attack is unlocked', () => {
    const html = renderHtml(makeIdlerState())
    expect(html).toContain('panel-placeholder')
    expect(html).not.toContain('data-attack="a0"')
  })

  it('renders an affordable active attack as an enabled button with its cost', () => {
    const html = renderHtml(withA0Unlocked(a0WoodCost * 2))
    expect(html).toContain('data-attack="a0"')
    expect(html).toContain('attack-cost')
    // Enabled: no `disabled` attribute and no blocked/preparing status.
    expect(html).not.toContain('disabled')
    expect(html).not.toContain('attack-status--blocked')
  })

  it('disables an unaffordable active attack and quotes held/needed', () => {
    const held = Math.max(0, a0WoodCost - 1)
    const html = renderHtml(withA0Unlocked(held))
    expect(html).toContain('data-attack="a0"')
    expect(html).toContain('disabled')
    expect(html).toContain('attack-status--blocked')
    expect(html).toContain(
      `<span class="attack-cost-part">${formatNumber(held)}/${formatNumber(a0WoodCost)} `,
    )
  })

  it('marks only the currencies already covered when several are needed', () => {
    const a1 = idlerDef.attacks.find((a) => a.id === 'a1')!
    const a1Upgrade = idlerDef.upgrades.find((u) =>
      u.effects?.some(
        (e) => e.type === 'unlockAttack' && (e as { attack?: string }).attack === 'a1',
      ),
    )!
    const cost = getAttackPrepareCost(a1, NEUTRAL_ATTACK_PARAMS)
    const html = renderHtml(
      makeIdlerState({
        resources: { r0: cost.r0, r1: cost.r1 - 1 },
        upgrades: { [panelUpgrade.id]: 1, [a1Upgrade.id]: 1 },
      }),
    )
    const met = `${formatNumber(cost.r0)}/${formatNumber(cost.r0)} `
    const short = `${formatNumber(cost.r1 - 1)}/${formatNumber(cost.r1)} `
    expect(html).toContain(`<span class="attack-cost-part attack-cost-part--met">${met}`)
    expect(html).toContain(`<span class="attack-cost-part">${short}`)
  })

  it('shows a countdown while an activation is preparing', () => {
    const html = renderHtml(
      withA0Unlocked(1000, {
        pendingAttacks: [{ attack: 'a0', readyAtSec: 12 }],
        meta: { highlight: 'r0', gameSec: 10 },
      }),
    )
    expect(html).toContain('attack-status--preparing')
    expect(html).toContain('Striking in 2.0s')
    expect(html).toContain('disabled')
  })
})
