import { getModeDefinition } from '@game/shared'
import type { Panel } from '../panels.js'
import { type GameState, startingPlayer } from '../../game.js'
import { renderUpgradeTree, type UpgradeTreeRender } from '../components.js'
import {
  type TreeVisibility,
  getTreeVisibility,
  unlockedUpgradeIds,
  visibleUpgradeIds,
} from '../tree-visibility.js'
import { openUpgradeDetail, updateUpgradeDetail, resetUpgradeDetail } from '../upgrade-detail.js'
import type { PanZoomHandle, PanZoomState } from '../pan-zoom.js'
import { mountTreeView } from '../tree-view.js'

// ─── Tunables ────────────────────────────────────────────────────────
//
// The zoom range, the fit and the map's navigation live in tree-view.ts.

/** The reveal animation that always runs (reduced motion too); its end clears the pulse. */
const REVEAL_RING_ANIMATION = 'tree-reveal-ring'

// ─── Module-local pan/zoom state ─────────────────────────────────────
//
// Persists pan/zoom across tab switches within a match (good UX), and resets
// on match boundary (avoid stale state leaking into a fresh run).

let panZoomHandle: PanZoomHandle | null = null
let savedView: PanZoomState | null = null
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
      ? {
          upgrades: state.upgrades,
          player: startingPlayer(getModeDefinition(state.mode!), state.player.perks),
        }
      : state
    seenIds = new Set(visibleUpgradeIds(source, mode))
    seenMode = mode
    pulsing.clear()
  }
  // The tree is a map of category islands.
  if (mode === 'full') return renderUpgradeTree(state, { islands: true })

  const unlocked = unlockedUpgradeIds(state)
  trackReveals(visibleUpgradeIds(state, mode, unlocked))
  return renderUpgradeTree(state, {
    // A superset of what's visible now: everything shown this match stays shown.
    visible: seenIds,
    stubs: mode === 'hidden',
    pulsing,
    unlocked,
    islands: true,
  })
}

/** Everything a render draws, to tell whether an update changed anything. */
function treeHtml(tree: UpgradeTreeRender): string {
  return tree.islandsSvg + tree.islandDots + tree.edgesSvg + tree.labels + tree.menu + tree.nodes
}

/** End a node's reveal pulse when its ring animation finishes. */
function endPulse(e: AnimationEvent): void {
  if (e.animationName !== REVEAL_RING_ANIMATION) return
  const node = e.target as HTMLElement
  const id = node.dataset.upgrade
  if (id) pulsing.delete(id)
  node.classList.remove('revealed')
}

// ─── Panel ───────────────────────────────────────────────────────────

export const upgradeTreePanel: Panel = {
  id: 'upgrades',
  label: 'Upgrades',
  icon: '🌳',

  render(container, state) {
    // 1. Save the previous incarnation's pan/zoom BEFORE tearing it down.
    //    (Order matters: must come before the match-boundary reset, otherwise
    //    a fresh match would receive the previous match's pan/zoom.)
    if (panZoomHandle) {
      savedView = { ...panZoomHandle.getState() }
      panZoomHandle.cleanup()
      panZoomHandle = null
    }

    // 2. Match boundary → discard the saved view. Every new game opens on the
    //    whole map, and the reveal tracking re-seeds in renderVisibleTree.
    const newMatch = state.matchId !== lastMatchId
    if (newMatch) {
      lastMatchId = state.matchId
      savedView = null
    }

    // 3. Build fresh DOM and wire pan/zoom, seeded from the saved view, or
    //    fitted to the whole map on a match's first visit. Re-rendering wipes
    //    the container (and any open detail popup mounted inside the viewport),
    //    so clear popup state to match.
    resetUpgradeDetail()
    const tree = renderVisibleTree(state, newMatch)
    prevHtml = treeHtml(tree)
    panZoomHandle = mountTreeView(container, tree, {
      upgrades: state.upgrades,
      savedView,
      // Tree nodes open a detail popup (with Buy/Cancel) instead of buying on click.
      onActivate: openUpgradeDetail,
    }).panZoom
  },

  bind() {
    document.getElementById('tree-canvas')?.addEventListener('animationend', endPulse)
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
    const menu = document.querySelector('.tree-island-menu')
    if (menu) syncButtons(menu, tree.menu, '.tree-island-btn', 'island', null)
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
