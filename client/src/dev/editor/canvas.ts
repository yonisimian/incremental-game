/**
 * Editor canvas rendering — turns the working tree into positioned node cards
 * plus prerequisite edges. Pure string building; the pan/zoom shell and event
 * wiring live in `index.ts`.
 */

import type { CostEntry, TreeFile } from '@game/shared'
import { walkPositioned, prerequisiteRefs, type PositionedNode } from './model.js'

/**
 * Node footprint, in world coordinates. Square + icon-only to mirror the
 * production tree node; positions are the node *center* (CSS translate -50%).
 */
export const NODE_SIZE = 64

/** World-space grid step that dragged node positions snap to. */
export const GRID = 24

/** Glyph shown for nodes with no flavor icon (e.g. freshly-added nodes). */
const DEFAULT_ICON = '❓'

export interface CanvasBounds {
  minX: number
  minY: number
  maxX: number
  maxY: number
}

export interface CanvasRender {
  readonly edgesSvg: string
  readonly nodes: string
  readonly bounds: CanvasBounds
}

const EMPTY_BOUNDS: CanvasBounds = { minX: 0, minY: 0, maxX: 0, maxY: 0 }

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

/**
 * Short, human-readable summary of an upgrade's cost options, each a cost map
 * (e.g. `r0:400 or r0:100 · r1:100`).
 */
function costSummary(options: readonly Record<string, CostEntry>[]): string {
  return options.map(optionSummary).join(' or ')
}

/** One cost map as `r0:15 · r1:5`, or `free` when it names nothing. */
function optionSummary(cost: Record<string, CostEntry>): string {
  const entries = Object.entries(cost)
  if (entries.length === 0) return 'free'
  return entries.map(([k, v]) => `${k}:${v.baseCost}${scalingSummary(v)}`).join(' · ')
}

/** A cost entry's growth in a few characters: `+5`, `×1.15`, `^2`, `log1`, `→25/60`; flat is empty. */
function scalingSummary(entry: CostEntry): string {
  switch (entry.scaleType) {
    case undefined:
      return ''
    case 'linear':
      return `+${entry.scaleFactor}`
    case 'exponential':
      return `×${entry.scaleFactor}`
    case 'power':
      return `^${entry.scaleFactor}`
    case 'logarithmic':
      return `log${entry.scaleFactor}`
    case 'table':
      return `→${(entry.table ?? []).join('/')}`
  }
}

function computeBounds(positioned: readonly PositionedNode[]): CanvasBounds {
  if (positioned.length === 0) return EMPTY_BOUNDS
  const half = NODE_SIZE / 2
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const { x, y } of positioned) {
    minX = Math.min(minX, x - half)
    minY = Math.min(minY, y - half)
    maxX = Math.max(maxX, x + half)
    maxY = Math.max(maxY, y + half)
  }
  return { minX, minY, maxX, maxY }
}

/** Map of upgrade id → icon glyph, taken from the tree's default flavor. */
function iconMap(tree: TreeFile): Map<string, string> {
  const upgrades = tree.flavors[0]?.upgrades ?? []
  return new Map(upgrades.map((u) => [u.id, u.icon]))
}

function renderNode(
  p: PositionedNode,
  selectedId: string | null,
  icons: Map<string, string>,
): string {
  const { node, x, y } = p
  const selected = node.id === selectedId ? ' selected' : ''
  const icon = icons.get(node.id) ?? DEFAULT_ICON
  const limit = node.purchaseLimit === null ? '∞' : String(node.purchaseLimit)
  // Visible body is icon-only (matches production); id/cost/limit live in the
  // hover title here and in the inspector.
  const title = `${node.id} — ${costSummary(node.cost)} · ×${limit}`
  return `
    <div class="ed-node${selected}" data-node-id="${escapeHtml(node.id)}"
         style="left:${x}px; top:${y}px" title="${escapeHtml(title)}">
      <span class="ed-node-icon" aria-hidden="true">${escapeHtml(icon)}</span>
    </div>`
}

function renderEdges(positioned: readonly PositionedNode[]): string {
  const byId = new Map(positioned.map((p) => [p.node.id, p]))
  const lines: string[] = []
  for (const target of positioned) {
    for (const refId of prerequisiteRefs(target.node)) {
      const source = byId.get(refId)
      if (!source) continue
      // Positions are node centers, so edges connect coords directly. The
      // non-scaling stroke keeps lines a constant width at any zoom (matches
      // the production tree).
      lines.push(
        `<line class="ed-edge" x1="${source.x}" y1="${source.y}" x2="${target.x}" y2="${target.y}" vector-effect="non-scaling-stroke" />`,
      )
    }
  }
  return lines.join('')
}

// Island tints and labels, matching the game's upgrade map: the same radius
// and gap, so what lines up here lines up there.
const ISLAND_RADIUS = 72
const ISLAND_LABEL_GAP = 56

/**
 * Each category as an island, as the game's map draws it: a tint of circles in
 * its color (`svg`) and its name above (`labels`). Both carry `data-island`, so
 * a press on either drags the whole category.
 */
function renderIslands(
  tree: TreeFile,
  positioned: readonly PositionedNode[],
): { svg: string; labels: string } {
  const svg: string[] = []
  const labels: string[] = []
  for (const flavor of tree.flavors[0]?.categories ?? []) {
    const members = positioned.filter((p) => p.category === flavor.id)
    if (members.length === 0) continue
    const circles = members.map((p) => `<circle cx="${p.x}" cy="${p.y}" r="${ISLAND_RADIUS}" />`)
    svg.push(
      `<g class="ed-island" data-island="${escapeHtml(flavor.id)}" fill="${escapeHtml(flavor.color)}">${circles.join('')}</g>`,
    )
    const xs = members.map((p) => p.x)
    const x = (Math.min(...xs) + Math.max(...xs)) / 2
    const y = Math.min(...members.map((p) => p.y)) - ISLAND_LABEL_GAP
    labels.push(`
      <div class="ed-island-label" data-island="${escapeHtml(flavor.id)}"
           style="left:${x}px; top:${y}px; color:${escapeHtml(flavor.color)}"
           title="Drag to move the whole category">
        ${escapeHtml(`${flavor.icon} ${flavor.name}`)}
      </div>`)
  }
  return { svg: svg.join(''), labels: labels.join('') }
}

/**
 * Build the canvas inner content (edges + node cards) and its bounds, for one
 * category or, when `categoryId` is `null`, the whole tree. The whole tree also
 * draws the islands: their tints go under the edges, their labels under the
 * nodes.
 */
export function renderCanvas(
  tree: TreeFile,
  selectedId: string | null,
  categoryId: string | null = null,
): CanvasRender {
  const all = walkPositioned(tree)
  const positioned = categoryId === null ? all : all.filter((p) => p.category === categoryId)
  const icons = iconMap(tree)
  const islands = categoryId === null ? renderIslands(tree, positioned) : { svg: '', labels: '' }
  return {
    edgesSvg: islands.svg + renderEdges(positioned),
    nodes: islands.labels + positioned.map((p) => renderNode(p, selectedId, icons)).join(''),
    bounds: computeBounds(positioned),
  }
}
