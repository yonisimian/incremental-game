// ─── Tree View ───────────────────────────────────────────────────────
//
// The pan/zoom upgrade map, mounted the same way by the in-game panel and the
// pre-game tree reader: shell markup, zoom limits, the whole-map fit, node
// clicks, and the map's navigation (fly to a tapped island, ⤢ back to the whole
// map, and the minimap).

import type { UpgradeDefinition } from '@game/shared'
import type { TreeBounds, UpgradeTreeRender } from './components.js'
import { fitZoom, setupPanZoom, type PanZoomHandle, type PanZoomState } from './pan-zoom.js'

// ─── Tunables ────────────────────────────────────────────────────────
//
// `MIN_ZOOM` must stay low enough to fit the whole map on a phone.

const MIN_ZOOM = 0.15
const MAX_ZOOM = 2.5

// The map, or an island, opens zoomed to fit the viewport, but no closer than
// `FIT_MAX_ZOOM`, so a one-node island isn't blown up. `FIT_MARGIN` is the
// world-space room around the nodes' centers: the island tint's reach.
// `LABEL_ROOM` is the screen space kept free above for the island labels.
const FIT_MAX_ZOOM = 1
const FIT_MARGIN = 80
const LABEL_ROOM = 64

/** Past this factor of the whole-map fit, the view counts as zoomed in. */
const ZOOMED_IN = 1.05

// ─── Mount ───────────────────────────────────────────────────────────

export interface TreeViewOptions {
  /** The round's upgrades: where each island is, for flying to it. */
  readonly upgrades: readonly UpgradeDefinition[]
  /** A view to restore; absent, the map opens fitted to the viewport. */
  readonly savedView?: PanZoomState | null
  /** A node was clicked. */
  readonly onActivate: (upgradeId: string) => void
}

export interface TreeView {
  /** Overlays the canvas; the detail popup mounts here. */
  readonly viewport: HTMLElement
  /** The transformed layer holding edges and nodes. */
  readonly canvas: HTMLElement
  readonly panZoom: PanZoomHandle
}

/**
 * The view that fits `bounds` (plus `FIT_MARGIN`) in the viewport, centered,
 * with `LABEL_ROOM` screen px kept free at the top. Measures with client
 * sizes, like `centeredPanZoom`, so a dialog's opening scale can't skew it.
 */
function fitView(viewport: HTMLElement, bounds: TreeBounds): PanZoomState {
  const room = {
    width: viewport.clientWidth,
    height: Math.max(0, viewport.clientHeight - LABEL_ROOM),
  }
  const content = {
    width: bounds.maxX - bounds.minX + 2 * FIT_MARGIN,
    height: bounds.maxY - bounds.minY + 2 * FIT_MARGIN,
  }
  const zoom = fitZoom(content, room, MIN_ZOOM, FIT_MAX_ZOOM)
  return {
    panX: room.width / 2 - ((bounds.minX + bounds.maxX) / 2) * zoom,
    panY: LABEL_ROOM + room.height / 2 - ((bounds.minY + bounds.maxY) / 2) * zoom,
    zoom,
  }
}

/** The bounds of every node of category `id`, hidden ones too. */
function islandBounds(upgrades: readonly UpgradeDefinition[], id: string): TreeBounds {
  const ps = upgrades.filter((u) => u.category === id && u.position).map((u) => u.position!)
  const xs = ps.map((p) => p.x)
  const ys = ps.map((p) => p.y)
  return {
    minX: Math.min(...xs),
    maxX: Math.max(...xs),
    minY: Math.min(...ys),
    maxY: Math.max(...ys),
  }
}

/** The category of the node nearest the world point (`x`, `y`). */
function nearestIsland(
  upgrades: readonly UpgradeDefinition[],
  x: number,
  y: number,
): string | undefined {
  let nearest: string | undefined
  let best = Infinity
  for (const u of upgrades) {
    if (!u.position || !u.category) continue
    const d = Math.hypot(u.position.x - x, u.position.y - y)
    if (d < best) {
      best = d
      nearest = u.category
    }
  }
  return nearest
}

// ─── Shell ───────────────────────────────────────────────────────────

/**
 * The whole map in the viewport's corner: the island tints (the same markup as
 * the map's), and a frame for what's on screen, which `frameMinimap` moves.
 * Hidden from assistive tech: the island labels are the accessible way in.
 */
function renderMinimap(islandsSvg: string, islandDots: string, bounds: TreeBounds): string {
  const x = bounds.minX - FIT_MARGIN
  const y = bounds.minY - FIT_MARGIN
  const w = bounds.maxX - bounds.minX + 2 * FIT_MARGIN
  const h = bounds.maxY - bounds.minY + 2 * FIT_MARGIN
  return `
    <svg class="tree-minimap" viewBox="${x} ${y} ${w} ${h}" style="aspect-ratio: ${w} / ${h}"
         aria-hidden="true">
      <g class="tree-minimap-islands">${islandsSvg}${islandDots}</g>
      <rect class="tree-minimap-frame" vector-effect="non-scaling-stroke" />
    </svg>`
}

/** Move the minimap's frame over the world area a `width`×`height` viewport shows. */
function frameMinimap(frame: Element, view: Readonly<PanZoomState>, width: number, height: number) {
  frame.setAttribute('x', String(-view.panX / view.zoom))
  frame.setAttribute('y', String(-view.panY / view.zoom))
  frame.setAttribute('width', String(width / view.zoom))
  frame.setAttribute('height', String(height / view.zoom))
}

/**
 * Size the SVG to every node position; +200px slack covers the nodes' own
 * size. Shift it via left/top when coords go negative, so SVG-local (0,0)
 * stays on canvas (0,0). A map (a mode with categories) also gets a button back
 * to the whole of it, the minimap, and the menu of islands; its `tree-map`
 * class shows only that menu until zoomed in (style.css).
 */
function renderShell({
  islandsSvg,
  islandDots,
  labels,
  menu,
  edgesSvg,
  nodes,
  bounds,
}: UpgradeTreeRender): string {
  const overview = islandsSvg
    ? `<button class="tree-overview-btn" type="button" title="Whole map (Backspace)"
               aria-label="Show the whole map" aria-keyshortcuts="Backspace">⤢</button>`
    : ''
  const minimap = islandsSvg ? renderMinimap(islandsSvg, islandDots, bounds) : ''
  const islandMenu = islandsSvg ? `<div class="tree-island-menu">${menu}</div>` : ''
  const svgOffsetX = Math.min(0, bounds.minX)
  const svgOffsetY = Math.min(0, bounds.minY)
  const svgW = bounds.maxX - svgOffsetX + 200
  const svgH = bounds.maxY - svgOffsetY + 200
  return `
    <div class="tree-viewport${islandsSvg ? ' tree-map settling' : ''}" id="tree-viewport">
      <div class="tree-canvas" id="tree-canvas">
        <svg class="tree-edges" width="${svgW}" height="${svgH}" overflow="visible"
             style="left: ${svgOffsetX}px; top: ${svgOffsetY}px">
          ${islandsSvg}${edgesSvg}
        </svg>
        <div class="tree-island-labels">${labels}</div>
        ${nodes}
      </div>
      ${islandMenu}
      ${overview}
      ${minimap}
    </div>
  `
}

/**
 * Replace `container`'s content with the tree, and wire pan/zoom, node clicks
 * (delegated on the canvas, so nodes patched in place keep working), and the
 * map's navigation.
 */
export function mountTreeView(
  container: HTMLElement,
  tree: UpgradeTreeRender,
  options: TreeViewOptions,
): TreeView {
  container.innerHTML = renderShell(tree)
  const viewport = container.querySelector<HTMLElement>('.tree-viewport')!
  const canvas = container.querySelector<HTMLElement>('.tree-canvas')!
  const fitted = fitView(viewport, tree.bounds)
  // Measured once per mount, not on every pan step.
  const width = viewport.clientWidth
  const height = viewport.clientHeight
  const frame = viewport.querySelector('.tree-minimap-frame')
  const panZoom = setupPanZoom(viewport, canvas, {
    initialState: options.savedView ?? fitted,
    minZoom: MIN_ZOOM,
    maxZoom: MAX_ZOOM,
    onChange: (view) => {
      // Island labels divide by it to keep their on-screen size.
      canvas.style.setProperty('--tree-zoom', String(view.zoom))
      // The overview button and the minimap only show once there's more map
      // than the screen.
      viewport.classList.toggle('zoomed-in', view.zoom > fitted.zoom * ZOOMED_IN)
      if (frame) frameMinimap(frame, view, width, height)
    },
  })
  // The opening view is in place: lay it out without transitions (measuring
  // forces the layout), then let later zooms fade the trees in and out.
  viewport.getBoundingClientRect()
  viewport.classList.remove('settling')
  const flyToIsland = (id: string): void => {
    panZoom.flyTo(fitView(viewport, islandBounds(options.upgrades, id)))
  }

  canvas.addEventListener('click', (e) => {
    const id = (e.target as HTMLElement).closest<HTMLElement>('.tree-node')?.dataset.upgrade
    if (id) options.onActivate(id)
  })

  // Fly to the whole map (the overview button), or to the island tapped.
  viewport.addEventListener('click', (e) => {
    const target = e.target as Element
    if (target.closest('.tree-node')) return
    if (target.closest('.tree-overview-btn')) {
      panZoom.flyTo(fitView(viewport, tree.bounds))
      return
    }
    const island = target.closest('[data-island]')?.getAttribute('data-island')
    if (island) flyToIsland(island)
  })

  // Islands are a few pixels across on the minimap, so a tap needn't hit one:
  // the nearest node decides. A press there is a tap, never a pan of the map.
  const minimap = viewport.querySelector<SVGSVGElement>('.tree-minimap')
  minimap?.addEventListener('pointerdown', (e) => {
    e.stopPropagation()
  })
  minimap?.addEventListener('click', (e) => {
    // Keep the map's own click handler out of it.
    e.stopPropagation()
    const rect = minimap.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) return
    const [vx, vy, vw, vh] = (minimap.getAttribute('viewBox') ?? '').split(' ').map(Number)
    const x = vx + ((e.clientX - rect.left) / rect.width) * vw
    const y = vy + ((e.clientY - rect.top) / rect.height) * vh
    const island = nearestIsland(options.upgrades, x, y)
    if (island) flyToIsland(island)
  })

  return { viewport, canvas, panZoom }
}
