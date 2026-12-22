import type { GameState } from '../game.js'
import { upgradeBlockReason, upgradeLevelLimit } from '../game.js'
import {
  canBuy,
  escapeAttr,
  formatUpgradeCost,
  isUnlocked,
  treeGateReason,
  formatTime,
  formatScore,
  playerDisplayName,
  opponentDisplayName,
} from './helpers.js'
import { TIME_LEFT_ATTR, counterAttr, scoreFillAttr } from './counters.js'
import { formatDecimal } from './format-number.js'
import {
  getCategoryColor,
  getCategoryIcon,
  getCategoryName,
  getModeDefinition,
  getModeFlavor,
  getPrerequisiteUpgradeIds,
  getUpgradeName,
  getUpgradeIcon,
  type PurchaseBlockReason,
  type UpgradeDefinition,
} from '@game/shared'

// ─── Slot budgets ───────────────────────────────────────────────────

/**
 * The `held / limit` badge for a kind's section heading — `Active 2 / 3` in
 * the attack panel, `Passive 2 / 3` in the relations panel — or nothing when
 * the mode never caps that kind (`limit` is `Infinity`). Reads as a loadout
 * rather than an inventory: the player can see how many commitments remain.
 * `className` is the panel's own badge class, so each keeps its styling.
 */
export function renderSlotsBadge(held: number, limit: number, className: string): string {
  if (!Number.isFinite(limit)) return ''
  return ` <span class="${className}">${held} / ${limit}</span>`
}

/**
 * `◼ N` beside an attack's or pact's name when it takes other than one slot
 * of a capped kind's budget — why one unlock ate several slots. Nothing for
 * the common weight of 1, or for a kind the mode never caps.
 */
export function renderSlotCostBadge(cost: number, kind: string, capped: boolean): string {
  if (cost === 1 || !capped) return ''
  return ` <span class="slot-cost" title="Takes ${cost} ${kind} slots">◼ ${cost}</span>`
}

// ─── Timing chips ───────────────────────────────────────────────────

/** Which of an attack's or active pact's timings a chip quotes. */
type TimingKind = 'prepare' | 'duration' | 'cooldown'

/** One timing to quote: its resolved seconds, and the authored ones when an upgrade moved it. */
export interface TimingChip {
  readonly kind: TimingKind
  readonly sec: number
  /** The authored seconds, when they differ from `sec`; the chip is then marked as changed. */
  readonly baseSec?: number
}

/** Icon and name per timing, in the order the chips read. */
const TIMING_FACE: Readonly<Record<TimingKind, { icon: string; name: string }>> = {
  prepare: { icon: '⏳', name: 'Prepare time' },
  duration: { icon: '⏱️', name: 'Duration' },
  cooldown: { icon: '❄️', name: 'Cooldown' },
}

/** `12s`, `2.5s` — a timing at one decimal, trailing zeros trimmed. */
function formatTimingSec(sec: number): string {
  return `${formatDecimal(sec, 1)}s`
}

/**
 * A row of small `icon value` chips quoting the static timings of an attack or
 * active pact card — prepare time, duration, cooldown — so a player can weigh
 * one before activating it. Only the timings passed in show; nothing at all for
 * an empty list. A chip whose value an upgrade moved carries `--changed` and
 * names the authored value in its tooltip.
 */
export function renderTimingChips(chips: readonly TimingChip[]): string {
  if (chips.length === 0) return ''
  const items = chips.map(({ kind, sec, baseSec }) => {
    const { icon, name } = TIMING_FACE[kind]
    const changed = baseSec !== undefined && baseSec !== sec
    const label = changed
      ? `${name} ${formatTimingSec(sec)}, ${formatTimingSec(baseSec)} before upgrades`
      : `${name} ${formatTimingSec(sec)}`
    const cls = changed ? 'timing-chip timing-chip--changed' : 'timing-chip'
    return `<span class="${cls}" data-timing="${kind}" title="${label}" aria-label="${label}">${icon} ${formatTimingSec(sec)}</span>`
  })
  return `<span class="timing-chips">${items.join('')}</span>`
}

// ─── Goal Header Components ─────────────────────────────────────────

/** The Resign button; frozen with a pending label once a QUIT is in flight. */
export function renderResignButton(state: Readonly<GameState>): string {
  return `<button class="quit-btn" id="resign-btn"${state.resigning ? ' disabled' : ''}>${resignLabel(state)}</button>`
}

/** Keep the rendered Resign button in step with `state.resigning`. */
export function syncResignButton(state: Readonly<GameState>): void {
  const btn = document.getElementById('resign-btn') as HTMLButtonElement | null
  if (btn && btn.disabled !== state.resigning) {
    btn.disabled = state.resigning
    btn.textContent = resignLabel(state)
  }
}

function resignLabel(state: Readonly<GameState>): string {
  return state.resigning ? 'Resigning…' : 'Resign'
}

/**
 * Pause/resume control, bot matches only (the server refuses a pause
 * otherwise). The icon doubles as a play triangle while paused so the same
 * control resumes. Frozen with the Resign button once a QUIT is in flight.
 */
export function renderPauseButton(state: Readonly<GameState>): string {
  if (!state.vsBot) return ''
  const { label, icon } = pauseFace(state)
  return `<button class="pause-btn" id="pause-btn" aria-label="${label}" title="${label}"${state.resigning ? ' disabled' : ''}>${icon}</button>`
}

/** Keep the rendered pause button's icon, label and frozen state current. */
export function syncPauseButton(state: Readonly<GameState>): void {
  const btn = document.getElementById('pause-btn') as HTMLButtonElement | null
  if (!btn) return
  const { label, icon } = pauseFace(state)
  if (btn.textContent !== icon) {
    btn.textContent = icon
    btn.setAttribute('aria-label', label)
    btn.setAttribute('title', label)
  }
  if (btn.disabled !== state.resigning) btn.disabled = state.resigning
}

function pauseFace(state: Readonly<GameState>): { label: string; icon: string } {
  return state.paused ? { label: 'Resume match', icon: '▶' } : { label: 'Pause match', icon: '⏸' }
}

/** The timer element — styled as a safety-cap timer for non-timed goals. */
export function renderTimer(state: Readonly<GameState>): string {
  const isSafetyCap = state.goal?.type === 'target-score' || state.goal?.type === 'buy-upgrade'
  const cls = isSafetyCap ? 'timer safety-timer' : 'timer'
  return `<div class="${cls}" id="timer"${TIME_LEFT_ATTR}>${formatTime(state.timeLeft)}</div>`
}

/**
 * Full-width progress bars with embedded score labels for target-score mode.
 * Returns empty string for timed goals (no bars needed).
 */
export function renderProgressBars(state: Readonly<GameState>): string {
  if (state.goal?.type !== 'target-score') return ''
  const target = state.goal.target
  const playerPct = Math.min(100, (state.player.score / target) * 100)
  const opponentPct = Math.min(100, ((state.opponent.score ?? 0) / target) * 100)
  return `
    <div class="target-progress">
      <div class="progress-row you">
        <div class="progress-bar bar-you">
          <div class="progress-fill you" id="player-progress"${scoreFillAttr('own')} style="width:${playerPct}%"></div>
          <span class="bar-label">${playerDisplayName(state)}: <span id="player-bar-score"${counterAttr('own')}>${formatScore(state.player.score, state)}</span></span>
        </div>
      </div>
      <div class="progress-row opponent">
        <div class="progress-bar bar-opponent">
          <div class="progress-fill opponent" id="opponent-progress"${scoreFillAttr('theirs')} style="width:${opponentPct}%"></div>
          <span class="bar-label">${opponentDisplayName(state)}: <span id="opponent-bar-score"${counterAttr('theirs')}>${formatScore(state.opponent.score ?? 0, state)}</span></span>
        </div>
      </div>
    </div>
  `
}

// ─── Upgrade Tree ────────────────────────────────────────────────────

/** Bounding box of all tree-node positions. Used to size the SVG and seed initial pan. */
export interface TreeBounds {
  readonly minX: number
  readonly maxX: number
  readonly minY: number
  readonly maxY: number
}

/**
 * Output of `renderUpgradeTree` — separate island, edge, label and node layers
 * + bounds. `islandsSvg`, `islandDots`, `labels` and `menu` are empty unless
 * `islands` was asked for. `islandDots` marks each island with something to
 * buy, for the minimap. `menu` is the whole map's compact grid of islands.
 */
export interface UpgradeTreeRender {
  readonly islandsSvg: string
  readonly islandDots: string
  readonly labels: string
  readonly menu: string
  readonly edgesSvg: string
  readonly nodes: string
  readonly bounds: TreeBounds
}

/**
 * Which part of the tree to draw, from the panel. Every field is optional, so a
 * bare call renders the full tree.
 *
 * - `visible` — ids to render (see `visibleUpgradeIds`); absent = every upgrade.
 * - `stubs` — draw a short dashed stub from each visible parent toward each
 *   hidden child, hinting that something is behind it.
 * - `pulsing` — ids that just became visible; they get the `revealed` class.
 * - `unlocked` — ids whose prerequisites are met, when the caller already
 *   computed them (`unlockedUpgradeIds`); absent = checked per upgrade here.
 * - `islands` — tint each category's drawn nodes in its color and label it,
 *   so the whole tree reads as a map of islands. Labels count what the player
 *   can buy now, except with `plain`.
 * - `plain` — style nodes by `treeGateReason` instead of a player's purchase
 *   state (the pre-game reader has no player to judge against). Only
 *   coming-soon reads as locked: prerequisites already show as edges, and
 *   dimming every gated node would make the tree hard to read.
 */
export interface UpgradeTreeOptions {
  readonly visible?: ReadonlySet<string>
  readonly stubs?: boolean
  readonly pulsing?: ReadonlySet<string>
  readonly unlocked?: ReadonlySet<string>
  readonly islands?: boolean
  readonly plain?: boolean
}

/**
 * Tree-node class per purchase block reason. Every permanent block reads as
 * `locked` — no amount of income opens it, so `too-expensive` would promise the
 * wrong fix. An enemy purchase lock gets its own class: it lifts by itself in a
 * few seconds, and should read that way at a glance.
 */
const NODE_STATE_CLASS: Record<PurchaseBlockReason, string> = {
  unknown: 'locked',
  'coming-soon': 'locked',
  maxed: 'owned',
  prerequisite: 'locked',
  'choice-group': 'locked',
  'attack-slots': 'locked',
  'pact-slots': 'locked',
  'locked-by-attack': 'locked-by-attack',
  unaffordable: 'too-expensive',
}

/**
 * Render the tree-category upgrades as a graph: SVG `<line>` edges between
 * each prereq → upgrade pair, plus absolutely-positioned `.upgrade-btn.tree-node`
 * buttons. Returns each layer as a string and a bounding box.
 *
 * Nodes are **icon-only**: the upgrade's glyph is the entire button body, with
 * the name exposed via `aria-label`/`title` (plus the cost). Clicking a node
 * opens the detail popup (see `upgrade-detail.ts`) rather than buying directly,
 * so nodes are **never** `disabled` — even locked ones open the popup, which
 * explains why they can't be bought yet. Each node's class comes from
 * {@link NODE_STATE_CLASS}.
 *
 * `options` hides part of the tree. Bounds still cover every upgrade, so a
 * hidden node appears in its final spot and the canvas never re-centers.
 */
export function renderUpgradeTree(
  state: Readonly<GameState>,
  options: UpgradeTreeOptions = {},
): UpgradeTreeRender {
  const modeDef = getModeDefinition(state.mode!)
  const flavor = getModeFlavor(modeDef)
  const tree = state.upgrades

  // Bounds — initialize with sentinels so the first node defines the box (not
  // 0,0). Otherwise a tree whose nodes all sit far from origin gets bogus
  // bounds anchored at (0,0), and the panel's centering math drifts off.
  let minX = Infinity
  let maxX = -Infinity
  let minY = Infinity
  let maxY = -Infinity
  for (const u of tree) {
    const p = u.position
    if (!p) continue
    if (p.x < minX) minX = p.x
    if (p.x > maxX) maxX = p.x
    if (p.y < minY) minY = p.y
    if (p.y > maxY) maxY = p.y
  }
  // Empty-tree fallback (no positioned nodes) — collapse to (0,0,0,0).
  if (minX === Infinity) {
    minX = 0
    maxX = 0
    minY = 0
    maxY = 0
  }
  const bounds: TreeBounds = { minX, maxX, minY, maxY }

  // Edges — one `<line>` per prereq → upgrade pair.
  const positionById = new Map<string, { x: number; y: number }>()
  for (const u of tree) {
    if (u.position) positionById.set(u.id, u.position)
  }
  // Pad each line endpoint by this many pixels so lines stop short of node
  // centers and never visually pass "behind" a node body (even when locked
  // styling reduces background opacity).
  const NODE_CLEARANCE = 40
  // How far a stub reaches toward its hidden child — enough to read as "there's
  // more this way" without showing where it ends.
  const STUB_LENGTH = 50
  const isVisible = (id: string) => !options.visible || options.visible.has(id)
  const edgeLines: string[] = []
  for (const u of tree) {
    if (!u.position) continue
    const childVisible = isVisible(u.id)
    const childUnlocked =
      (options.unlocked ? options.unlocked.has(u.id) : isUnlocked(state, u)) && !u.comingSoon
    const cls = childUnlocked ? 'unlocked' : ''
    for (const pid of getPrerequisiteUpgradeIds(u.prerequisites)) {
      const parent = positionById.get(pid)
      if (!parent) continue
      const parentVisible = isVisible(pid)
      const stub = !childVisible && parentVisible && options.stubs === true
      if (!(childVisible && parentVisible) && !stub) continue
      const dx = u.position.x - parent.x
      const dy = u.position.y - parent.y
      const len = Math.hypot(dx, dy)
      if (len < 2 * NODE_CLEARANCE) continue // too short — skip rather than render a degenerate stub
      const ux = dx / len
      const uy = dy / len
      const x1 = parent.x + ux * NODE_CLEARANCE
      const y1 = parent.y + uy * NODE_CLEARANCE
      if (stub) {
        const reach = Math.min(STUB_LENGTH, len - 2 * NODE_CLEARANCE)
        edgeLines.push(
          `<line class="stub" x1="${x1}" y1="${y1}" x2="${x1 + ux * reach}" y2="${y1 + uy * reach}" vector-effect="non-scaling-stroke" />`,
        )
        continue
      }
      const x2 = u.position.x - ux * NODE_CLEARANCE
      const y2 = u.position.y - uy * NODE_CLEARANCE
      edgeLines.push(
        `<line class="${cls}" x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" vector-effect="non-scaling-stroke" />`,
      )
    }
  }
  const edgesSvg = edgeLines.join('')

  // Nodes — fixed-size, icon-only buttons. Name/cost/description live in the
  // detail popup opened on click; here we only surface the icon plus an
  // accessible label and a hover title (name + cost). No `disabled`: locked
  // nodes are still clickable so the popup can explain why they're locked.
  const nodes = tree
    .map((u) => {
      if (!u.position || !isVisible(u.id)) return ''
      const maxed = (state.player.upgrades[u.id] ?? 0) >= upgradeLevelLimit(state, u)
      const reason = options.plain ? treeGateReason(u) : upgradeBlockReason(state, u.id)
      const dimmed = reason !== null && !(options.plain && reason === 'prerequisite')
      const stateClass = dimmed ? NODE_STATE_CLASS[reason] : ''
      // Just became visible — pulses once (see the panel's reveal tracking).
      const cls = options.pulsing?.has(u.id) ? ' revealed' : ''

      const costLabel = formatUpgradeCost(state, u, flavor)
      const name = getUpgradeName(flavor, u.id)
      const icon = getUpgradeIcon(flavor, u.id)
      // Accessible label / hover title: name + current cost (or Maxed).
      const title = `${name} — ${costLabel}`
      const ownedBadge = maxed ? '<span class="tree-node-badge" aria-hidden="true">✓</span>' : ''

      return `
        <button
          class="upgrade-btn tree-node ${stateClass}${cls}"
          data-upgrade="${u.id}"${u.category ? ` data-category="${u.category}"` : ''}
          style="left: ${u.position.x}px; top: ${u.position.y}px"
          aria-label="${escapeAttr(title)}"
          title="${escapeAttr(title)}"
        >
          <span class="tree-node-icon" aria-hidden="true">${icon}</span>
          ${ownedBadge}
        </button>
      `
    })
    .join('')

  const { islandsSvg, islandDots, labels, menu } = options.islands
    ? renderIslands(state, tree, isVisible, !options.plain)
    : { islandsSvg: '', islandDots: '', labels: '', menu: '' }

  return { islandsSvg, islandDots, labels, menu, edgesSvg, nodes, bounds }
}

/** Radius of the tint around each node; neighbours (96px apart) overlap into one blob. */
const ISLAND_RADIUS = 72

/** World px from an island's topmost node center up to its label's bottom edge. */
const ISLAND_LABEL_GAP = 56

/** Radius of the minimap's "something to buy" dot, in world px (a few screen px there). */
const ISLAND_DOT_RADIUS = 64

/**
 * Islands whose centers (across) or tops (down) lie within this many world px
 * share a column or row of the menu: two node pitches, well under a gutter.
 */
const ISLAND_GRID_SNAP = 192

/**
 * 1-based indexes of `values` grouped into runs, where a value more than
 * `snap` past the previous one starts the next run.
 */
function snapToGrid(values: readonly number[], snap: number): number[] {
  const sorted = [...new Set(values)].sort((a, b) => a - b)
  const index = new Map<number, number>()
  let run = 0
  sorted.forEach((v, i) => {
    if (i === 0 || v - sorted[i - 1] > snap) run++
    index.set(v, run)
  })
  return values.map((v) => index.get(v)!)
}

/**
 * Each category's cell in the menu: its island's row and column on the map.
 * Taken from the whole mode, not the round, so an island left out of a round
 * (the trophy) leaves its cell empty instead of shifting the others.
 */
function islandCells(
  upgrades: readonly UpgradeDefinition[],
  categories: readonly { readonly id: string }[],
): Map<string, { row: number; col: number }> {
  const placed = categories.flatMap(({ id }) => {
    const ps = upgrades.filter((u) => u.category === id && u.position).map((u) => u.position!)
    if (ps.length === 0) return []
    const xs = ps.map((p) => p.x)
    return [{ id, x: (Math.min(...xs) + Math.max(...xs)) / 2, y: Math.min(...ps.map((p) => p.y)) }]
  })
  const rows = snapToGrid(
    placed.map((p) => p.y),
    ISLAND_GRID_SNAP,
  )
  const cols = snapToGrid(
    placed.map((p) => p.x),
    ISLAND_GRID_SNAP,
  )
  return new Map(placed.map((p, i) => [p.id, { row: rows[i], col: cols[i] }]))
}

/**
 * Each category as an island: a `<g>` of circles, one per drawn node, filled
 * with the category's color (the group's opacity, set in CSS, merges the
 * circles into one blob), and a label centered above it. The label counts the
 * island's upgrades the player can buy now (when `counts`; the pre-game reader
 * has no player), and the minimap gets a dot where the label is. The menu has
 * the same buttons in a grid, each in its island's row and column.
 *
 * The tint and the count cover only drawn nodes, so Hidden / Peek never give a
 * hidden node away. The label sits over every node in the round, hidden or
 * not, so it never moves as nodes appear.
 */
function renderIslands(
  state: Readonly<GameState>,
  tree: readonly UpgradeDefinition[],
  isVisible: (id: string) => boolean,
  counts: boolean,
): { islandsSvg: string; islandDots: string; labels: string; menu: string } {
  const modeDef = getModeDefinition(state.mode!)
  const flavor = getModeFlavor(modeDef)
  const cells = islandCells(modeDef.upgrades, modeDef.categories ?? [])
  const groups: string[] = []
  const dots: string[] = []
  const labels: string[] = []
  const menu: string[] = []
  for (const { id } of modeDef.categories ?? []) {
    const members = tree.filter((u) => u.category === id && u.position)
    if (members.length === 0) continue
    const color = getCategoryColor(flavor, id)
    const drawn = members.filter((u) => isVisible(u.id))
    const circles = drawn.map(
      (u) => `<circle cx="${u.position!.x}" cy="${u.position!.y}" r="${ISLAND_RADIUS}" />`,
    )
    groups.push(
      `<g class="tree-island" data-island="${id}" fill="${color}">${circles.join('')}</g>`,
    )

    const xs = members.map((u) => u.position!.x)
    const top = Math.min(...members.map((u) => u.position!.y))
    const x = (Math.min(...xs) + Math.max(...xs)) / 2
    const y = top - ISLAND_LABEL_GAP
    const name = escapeAttr(getCategoryName(flavor, id))
    const buyable = counts ? drawn.filter((u) => canBuy(state, u)).length : 0
    const badge = buyable > 0 ? `<span class="tree-island-badge">${buyable}</span>` : ''
    const title = buyable > 0 ? `${name} — ${buyable} to buy now` : name
    const content = `
        <span class="tree-island-icon" aria-hidden="true">${escapeAttr(getCategoryIcon(flavor, id))}</span>
        <span aria-hidden="true">${name}</span>
        ${badge}`
    labels.push(`
      <button class="tree-island-label" type="button" data-island="${id}"
              style="left: ${x}px; top: ${y}px; --island-color: ${color}"
              aria-label="${title}" title="${title}">${content}
      </button>`)
    const cell = cells.get(id)
    const place = cell ? `grid-row: ${cell.row}; grid-column: ${cell.col}; ` : ''
    menu.push(`
      <button class="tree-island-btn" type="button" data-island="${id}"
              style="${place}--island-color: ${color}"
              aria-label="${title}" title="${title}">${content}
      </button>`)
    if (buyable > 0) {
      dots.push(`<circle class="tree-island-dot" cx="${x}" cy="${y}" r="${ISLAND_DOT_RADIUS}" />`)
    }
  }
  return {
    islandsSvg: groups.join(''),
    islandDots: dots.join(''),
    labels: labels.join(''),
    menu: menu.join(''),
  }
}
