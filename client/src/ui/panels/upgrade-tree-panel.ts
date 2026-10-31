import { getCategoryIcon, getCategoryName, getModeDefinition, getModeFlavor } from '@game/shared'
import { type Panel, renderActivePanel } from '../panels.js'
import { type GameState, getState, startingPlayer } from '../../game.js'
import { renderUpgradeTree, type TreeBounds, type UpgradeTreeRender } from '../components.js'
import {
  type TreeVisibility,
  getTreeVisibility,
  unlockedUpgradeIds,
  visibleUpgradeIds,
} from '../tree-visibility.js'
import { fitZoom, getTreeCategories, roundCategories, stepCategory } from '../tree-categories.js'
import { bindUpgradeEvents, escapeAttr } from '../helpers.js'
import { openUpgradeDetail, updateUpgradeDetail, resetUpgradeDetail } from '../upgrade-detail.js'
import { setupPanZoom, type PanZoomHandle, type PanZoomState } from '../pan-zoom.js'

// ─── Tunables ────────────────────────────────────────────────────────
//
// Tweak these to change how far the user can zoom. `MIN_ZOOM` must stay low
// enough to fit the whole map on a phone.

const MIN_ZOOM = 0.15
const MAX_ZOOM = 2.5

// The map, an island, or a category opens zoomed to fit the viewport, but no
// closer than `FIT_MAX_ZOOM`, so a one-node island isn't blown up. `FIT_MARGIN`
// is the world-space room around the nodes' centers: the island tint's reach.
// `LABEL_ROOM` is the screen space kept free above for the island labels.
const FIT_MAX_ZOOM = 1
const FIT_MARGIN = 80
const LABEL_ROOM = 64

/** Past this factor of the whole-map fit, the view counts as zoomed in. */
const ZOOMED_IN = 1.05

/** The reveal animation that always runs (reduced motion too); its end clears the pulse. */
const REVEAL_RING_ANIMATION = 'tree-reveal-ring'

// ─── Module-local pan/zoom state ─────────────────────────────────────
//
// Persists pan/zoom across tab switches within a match (good UX), and resets
// on match boundary (avoid stale state leaking into a fresh run). Each
// category keeps its own view, so returning to one finds it as it was left;
// the whole tree is one more view under `WHOLE_TREE`. `shownView` is the key of
// the view on screen, which the next render saves under.

const WHOLE_TREE = '*'

let panZoomHandle: PanZoomHandle | null = null
const savedViews = new Map<string, PanZoomState>()
let shownView = WHOLE_TREE
/** The drawn tree's bounds, which the overview button fits. */
let shownBounds: TreeBounds = { minX: 0, maxX: 0, minY: 0, maxY: 0 }
let lastMatchId: string | null = null
let prevHtml = ''

// ─── Module-local reveal state ───────────────────────────────────────
//
// Upgrades the player has already seen this match, and the ones whose reveal
// pulse is still playing. Seeded with what the round's starting state shows,
// so round-start nodes never pulse, but a reveal that happened while another
// tab was open still pulses when the tree first renders.
//
// Seen upgrades stay drawn for the rest of the match, so a node never vanishes
// when the server rejects the optimistic purchase that revealed it. It reads as
// locked instead, as in Peek.
//
// A pulse ends on the ring animation's `animationend` (see bind()), so its
// length lives only in the CSS. Until then every render keeps the `revealed`
// class, because `syncButtons` copies attributes from fresh markup.

let seenIds = new Set<string>()
const pulsing = new Set<string>()
/** The visibility mode `seenIds` was seeded under; a mid-match change re-seeds it. */
let seenMode: TreeVisibility | null = null

// ─── Module-local category state ─────────────────────────────────────
//
// The category on screen when the player shows one at a time. Reset to the
// round's first at the match boundary and kept across tab switches, like
// pan/zoom.

let currentCategory: string | null = null

// ─── Helpers ─────────────────────────────────────────────────────────

/** The round's non-empty categories when the player shows one at a time, else `null`. */
function shownCategories(state: Readonly<GameState>): readonly string[] | null {
  if (!getTreeCategories()) return null
  const ids = roundCategories(getModeDefinition(state.mode!), state.upgrades)
  return ids.length > 0 ? ids : null
}

/**
 * The ids of the upgrades in the category on screen, or `undefined` for the
 * whole tree. Falls back to the round's first category when none is picked yet.
 */
function categoryScope(state: Readonly<GameState>): ReadonlySet<string> | undefined {
  const ids = shownCategories(state)
  if (!ids) return undefined
  if (currentCategory === null || !ids.includes(currentCategory)) currentCategory = ids[0]
  return new Set(state.upgrades.filter((u) => u.category === currentCategory).map((u) => u.id))
}

/** Record upgrades that became visible since the last render; each starts a pulse. */
function trackReveals(visible: ReadonlySet<string>): void {
  for (const id of visible) {
    if (seenIds.has(id)) continue
    seenIds.add(id)
    pulsing.add(id)
  }
}

/**
 * Render the tree as the player's visibility setting shows it, plus anything
 * already shown this match. On a new match, what the round started with counts
 * as already seen, so it never pulses. Changing the setting mid-match (from the
 * Settings panel) re-seeds from what the new mode shows right now, so switching
 * Full → Hidden actually hides, and nothing pulses. Full mode can't hide or
 * pulse anything, so it renders the plain tree.
 */
function renderVisibleTree(state: Readonly<GameState>, newMatch = false) {
  const mode = getTreeVisibility()
  if (newMatch || mode !== seenMode) {
    const source = newMatch
      ? { upgrades: state.upgrades, player: startingPlayer(getModeDefinition(state.mode!)) }
      : state
    seenIds = new Set(visibleUpgradeIds(source, mode))
    seenMode = mode
    pulsing.clear()
  }
  const scope = categoryScope(state)
  // The whole tree is a map of category islands; one category needs no tint.
  const islands = scope === undefined
  if (mode === 'full') return renderUpgradeTree(state, { scope, islands })

  // Reveals are tracked over the whole round, not just the category on screen:
  // a node revealed in another category keeps its pulse until that category is
  // drawn, since only a drawn node's animation can end it.
  const unlocked = unlockedUpgradeIds(state)
  trackReveals(visibleUpgradeIds(state, mode, unlocked))
  return renderUpgradeTree(state, {
    // A superset of what's visible now: everything shown this match stays shown.
    visible: seenIds,
    stubs: mode === 'hidden',
    pulsing,
    unlocked,
    scope,
    islands,
  })
}

/** Everything a render draws, to tell whether an update changed anything. */
function treeHtml(tree: UpgradeTreeRender): string {
  return tree.islandsSvg + tree.islandDots + tree.edgesSvg + tree.labels + tree.nodes
}

/** End a node's reveal pulse when its ring animation finishes. */
function endPulse(e: AnimationEvent): void {
  if (e.animationName !== REVEAL_RING_ANIMATION) return
  const node = e.target as HTMLElement
  const id = node.dataset.upgrade
  if (id) pulsing.delete(id)
  node.classList.remove('revealed')
}

/**
 * The bar above the tree when categories are on: the category's name as the
 * title, with an arrow to each neighbour (wrapping around) and that neighbour's
 * name above it. No arrows when the round has one category. Call after
 * `renderVisibleTree`, which settles `currentCategory`.
 */
function renderCategoryBar(state: Readonly<GameState>): string {
  const ids = shownCategories(state)
  const current = currentCategory
  if (!ids || current === null) return ''
  const flavor = getModeFlavor(getModeDefinition(state.mode!))
  const name = (id: string) => escapeAttr(getCategoryName(flavor, id))
  const arrow = (step: 1 | -1) => {
    const target = name(stepCategory(ids, current, step))
    const glyph = step === 1 ? '▶' : '◀'
    return `
      <button class="tree-category-arrow" type="button" data-category-step="${step}"
              aria-label="${step === 1 ? 'Next' : 'Previous'} category: ${target}">
        <span class="tree-category-target">${target}</span>
        <span class="tree-category-glyph" aria-hidden="true">${glyph}</span>
      </button>`
  }
  const arrows = ids.length > 1
  return `
    <div class="tree-category-bar">
      ${arrows ? arrow(-1) : ''}
      <h3 class="tree-category-title">${name(current)}</h3>
      ${arrows ? arrow(1) : ''}
    </div>`
}

/**
 * The ruler under the tree when categories are on: one icon button per round
 * category, in arrow order, the current one marked. Not drawn when the round
 * has one category. Call after `renderVisibleTree`, like the bar.
 */
function renderCategoryRuler(state: Readonly<GameState>): string {
  const ids = shownCategories(state)
  if (!ids || ids.length < 2) return ''
  const flavor = getModeFlavor(getModeDefinition(state.mode!))
  const buttons = ids.map((id) => {
    const name = escapeAttr(getCategoryName(flavor, id))
    const current = id === currentCategory ? ' aria-current="true"' : ''
    return `
      <button class="tree-category-stop" type="button" data-category="${escapeAttr(id)}"
              title="${name}" aria-label="${name}"${current}>
        ${escapeAttr(getCategoryIcon(flavor, id))}
      </button>`
  })
  return `<nav class="tree-category-ruler" aria-label="Upgrade categories">${buttons.join('')}</nav>`
}

/** Show category `id`, if it's one of the round's. */
function showCategory(id: string): void {
  const state = getState()
  if (id === currentCategory || !shownCategories(state)?.includes(id)) return
  currentCategory = id
  renderActivePanel(state)
}

/** Show the neighbouring category the clicked arrow points at. */
function onCategoryArrow(e: Event): void {
  const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-category-step]')
  const ids = shownCategories(getState())
  if (!btn || !ids || currentCategory === null) return
  // Future: hotkeys and swipe (on mobile) could step categories the same way.
  showCategory(stepCategory(ids, currentCategory, btn.dataset.categoryStep === '1' ? 1 : -1))
}

/** Jump to the category whose ruler button was clicked. */
function onCategoryStop(e: Event): void {
  const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-category]')
  if (btn?.dataset.category) showCategory(btn.dataset.category)
}

/**
 * The view that fits `bounds` (plus `FIT_MARGIN`) in the viewport, centered,
 * with `labelRoom` screen px kept free at the top.
 */
function fitView(viewport: HTMLElement, bounds: TreeBounds, labelRoom: number): PanZoomState {
  const vp = viewport.getBoundingClientRect()
  const room = { width: vp.width, height: Math.max(0, vp.height - labelRoom) }
  const content = {
    width: bounds.maxX - bounds.minX + 2 * FIT_MARGIN,
    height: bounds.maxY - bounds.minY + 2 * FIT_MARGIN,
  }
  const zoom = fitZoom(content, room, MIN_ZOOM, FIT_MAX_ZOOM)
  return {
    panX: room.width / 2 - ((bounds.minX + bounds.maxX) / 2) * zoom,
    panY: labelRoom + room.height / 2 - ((bounds.minY + bounds.maxY) / 2) * zoom,
    zoom,
  }
}

/** The bounds of every node of category `id` in the round, hidden ones too. */
function islandBounds(state: Readonly<GameState>, id: string): TreeBounds {
  const ps = state.upgrades.filter((u) => u.category === id && u.position).map((u) => u.position!)
  const xs = ps.map((p) => p.x)
  const ys = ps.map((p) => p.y)
  return {
    minX: Math.min(...xs),
    maxX: Math.max(...xs),
    minY: Math.min(...ys),
    maxY: Math.max(...ys),
  }
}

/** Fly to the whole map (the overview button), or to the island tapped. */
function onMapClick(e: Event): void {
  const target = e.target as Element
  // A node opens its detail popup instead (bindUpgradeEvents).
  if (target.closest('.tree-node')) return
  const viewport = document.getElementById('tree-viewport')
  if (!viewport || !panZoomHandle) return
  if (target.closest('.tree-overview-btn')) {
    panZoomHandle.flyTo(fitView(viewport, shownBounds, LABEL_ROOM))
    return
  }
  const island = target.closest('[data-island]')?.getAttribute('data-island')
  if (island) flyToIsland(island)
}

function flyToIsland(id: string): void {
  const viewport = document.getElementById('tree-viewport')
  if (!viewport || !panZoomHandle) return
  panZoomHandle.flyTo(fitView(viewport, islandBounds(getState(), id), LABEL_ROOM))
}

// ─── Minimap ─────────────────────────────────────────────────────────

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
 * Fly to the island nearest the tapped point. Islands are a few pixels across
 * on the minimap, so a tap needn't hit one: the nearest node decides.
 */
function onMinimapClick(e: MouseEvent): void {
  // Keep the map's own click handler out of it.
  e.stopPropagation()
  const svg = e.currentTarget as SVGSVGElement
  const rect = svg.getBoundingClientRect()
  const [vx, vy, vw, vh] = (svg.getAttribute('viewBox') ?? '').split(' ').map(Number)
  if (rect.width <= 0 || rect.height <= 0) return
  const x = vx + ((e.clientX - rect.left) / rect.width) * vw
  const y = vy + ((e.clientY - rect.top) / rect.height) * vh
  let nearest: string | undefined
  let best = Infinity
  for (const u of getState().upgrades) {
    if (!u.position || !u.category) continue
    const d = Math.hypot(u.position.x - x, u.position.y - y)
    if (d < best) {
      best = d
      nearest = u.category
    }
  }
  if (nearest) flyToIsland(nearest)
}

/** A press on the minimap is a tap, never the start of a pan of the map. */
function stopPan(e: Event): void {
  e.stopPropagation()
}

/** Build the static markup wrapper. Inner edges+nodes are recomputed on update(). */
function renderShell(
  { islandsSvg, islandDots, labels, edgesSvg, nodes, bounds }: UpgradeTreeRender,
  categoryBar: string,
  categoryRuler: string,
): string {
  // The map (islands drawn) gets a button back to the whole of it.
  const overview = islandsSvg
    ? `<button class="tree-overview-btn" type="button" title="Whole map"
               aria-label="Show the whole map">⤢</button>`
    : ''
  const minimap = islandsSvg ? renderMinimap(islandsSvg, islandDots, bounds) : ''
  // Size SVG to encompass all node positions; +200px slack handles bounding-box edges.
  // Shift via CSS left/top if any coords go negative so SVG-local (0,0) aligns with canvas (0,0).
  const svgOffsetX = Math.min(0, bounds.minX)
  const svgOffsetY = Math.min(0, bounds.minY)
  const svgW = bounds.maxX - svgOffsetX + 200
  const svgH = bounds.maxY - svgOffsetY + 200
  return `
    ${categoryBar}
    <div class="tree-viewport" id="tree-viewport">
      <div class="tree-canvas" id="tree-canvas">
        <svg class="tree-edges" width="${svgW}" height="${svgH}" overflow="visible"
             style="left: ${svgOffsetX}px; top: ${svgOffsetY}px">
          ${islandsSvg}${edgesSvg}
        </svg>
        <div class="tree-island-labels">${labels}</div>
        ${nodes}
      </div>
      ${overview}
      ${minimap}
    </div>
    ${categoryRuler}
  `
}

// ─── Panel ───────────────────────────────────────────────────────────

export const upgradeTreePanel: Panel = {
  id: 'upgrades',
  label: 'Upgrades',
  icon: '🌳',

  render(container, state) {
    // 1. Save the previous incarnation's pan/zoom under the view it showed,
    //    BEFORE tearing it down. (Order matters: must come before the
    //    match-boundary reset, otherwise a fresh match would receive the
    //    previous match's pan/zoom.)
    if (panZoomHandle) {
      savedViews.set(shownView, { ...panZoomHandle.getState() })
      panZoomHandle.cleanup()
      panZoomHandle = null
    }

    // 2. Match boundary → discard every saved view. Pan/zoom resets to
    //    centered defaults at the start of every new game, and the reveal
    //    tracking re-seeds in renderVisibleTree.
    const newMatch = state.matchId !== lastMatchId
    if (newMatch) {
      lastMatchId = state.matchId
      currentCategory = null
      savedViews.clear()
    }

    // 3. Build fresh DOM. Re-rendering wipes the container (and any open detail
    //    popup mounted inside the viewport), so clear popup state to match.
    resetUpgradeDetail()
    const tree = renderVisibleTree(state, newMatch)
    const { bounds } = tree
    shownBounds = bounds
    prevHtml = treeHtml(tree)
    container.innerHTML = renderShell(tree, renderCategoryBar(state), renderCategoryRuler(state))

    // 4. Wire pan/zoom on the new DOM, seeded from this view's saved state or
    //    fitted to the screen on its first visit.
    const viewport = document.getElementById('tree-viewport')
    const canvas = document.getElementById('tree-canvas')
    const oneCategory = shownCategories(state) !== null
    shownView = oneCategory && currentCategory !== null ? currentCategory : WHOLE_TREE
    if (viewport && canvas) {
      const fitted = fitView(viewport, bounds, oneCategory ? 0 : LABEL_ROOM)
      // Measured once per render, not on every pan step.
      const { width, height } = viewport.getBoundingClientRect()
      const frame = viewport.querySelector('.tree-minimap-frame')
      panZoomHandle = setupPanZoom(viewport, canvas, {
        initialState: savedViews.get(shownView) ?? fitted,
        minZoom: MIN_ZOOM,
        maxZoom: MAX_ZOOM,
        onChange: (view) => {
          // Island labels divide by it to keep their on-screen size.
          canvas.style.setProperty('--tree-zoom', String(view.zoom))
          // The overview button and the minimap only show once there's more
          // map than the screen.
          viewport.classList.toggle('zoomed-in', view.zoom > fitted.zoom * ZOOMED_IN)
          if (frame) frameMinimap(frame, view, width, height)
        },
      })
    }
  },

  bind() {
    // Tree nodes open a detail popup (with Buy/Cancel) instead of buying on click.
    bindUpgradeEvents('tree-canvas', openUpgradeDetail)
    document.getElementById('tree-canvas')?.addEventListener('animationend', endPulse)
    document.getElementById('tree-viewport')?.addEventListener('click', onMapClick)
    const minimap = document.querySelector<SVGSVGElement>('.tree-minimap')
    minimap?.addEventListener('pointerdown', stopPan)
    minimap?.addEventListener('click', onMinimapClick)
    document.querySelector('.tree-category-bar')?.addEventListener('click', onCategoryArrow)
    document.querySelector('.tree-category-ruler')?.addEventListener('click', onCategoryStop)
  },

  update(state) {
    // Keep the open detail popup's live fields (cost / Buy-enabled) in sync.
    updateUpgradeDetail(state)
    const tree = renderVisibleTree(state)
    const html = treeHtml(tree)
    if (html === prevHtml) return
    prevHtml = html
    const canvas = document.getElementById('tree-canvas')
    if (!canvas) return
    // Refresh the SVG, labels and nodes but keep the canvas element itself
    // (its inline `transform` style is the live pan/zoom and must persist).
    const svg = canvas.querySelector<SVGSVGElement>('.tree-edges')
    if (svg) svg.innerHTML = tree.islandsSvg + tree.edgesSvg
    const minimap = document.querySelector('.tree-minimap-islands')
    if (minimap) minimap.innerHTML = tree.islandsSvg + tree.islandDots
    const labels = canvas.querySelector('.tree-island-labels')
    if (labels) syncButtons(labels, tree.labels, '.tree-island-label', 'island', null)
    syncButtons(canvas, tree.nodes, '.tree-node', 'upgrade', labels)
  },
}

/**
 * Patch the `selector` buttons under `parent` in place from freshly rendered
 * markup, matching them by their `data-<key>`. Replacing them would drop any
 * click whose pointerdown landed on the old button. A button that wasn't there
 * before (a node revealed in the Hidden / Peek modes) goes in at its place in
 * the markup, after `first` (or at the start), so DOM order still matches a
 * full render.
 */
function syncButtons(
  parent: Element,
  html: string,
  selector: string,
  key: string,
  first: Element | null,
): void {
  const template = document.createElement('template')
  template.innerHTML = html
  const keyOf = (el: Element) => el.getAttribute(`data-${key}`) ?? ''
  const current = new Map<string, Element>()
  for (const el of parent.querySelectorAll(selector)) current.set(keyOf(el), el)
  // The element the next new button goes after: `first`, then each button in turn.
  let prev = first
  for (const next of template.content.querySelectorAll(selector)) {
    const id = keyOf(next)
    const el = current.get(id)
    current.delete(id)
    if (!el) {
      if (prev) prev.after(next)
      else parent.prepend(next)
      prev = next
      continue
    }
    prev = el
    for (const { name } of [...el.attributes]) {
      if (!next.hasAttribute(name)) el.removeAttribute(name)
    }
    for (const { name, value } of next.attributes) {
      if (el.getAttribute(name) !== value) el.setAttribute(name, value)
    }
    if (el.innerHTML !== next.innerHTML) el.innerHTML = next.innerHTML
  }
  for (const stale of current.values()) stale.remove()
}
