// ─── Pan / Zoom ──────────────────────────────────────────────────────
//
// Vanilla pointer-event pan/zoom on a viewport (overflow:hidden) → canvas
// (CSS transform). Used by the upgrade-tree panel. Supports:
//  - mouse drag-pan, wheel zoom (anchored at cursor)
//  - touch pan + pinch zoom (anchored at midpoint), simultaneous
//  - click-vs-drag suppression so a finishing pan doesn't fire a click
//  - animated flights to a target view, cancelled by any pan or zoom
//
import { prefersReducedMotion } from './vfx/shared.js'

// Coordinates: world coords (x, y) live in canvas/SVG space; screen coords
// use viewport-local pixels (event.clientX - rect.left). Pan/zoom transform:
//   screenX = panX + worldX * zoom
//   panX_new (anchor at C) = Cx - ((Cx - panX) / oldZoom) * newZoom

export interface PanZoomState {
  panX: number
  panY: number
  zoom: number
}

interface PanZoomOptions {
  /** Default 0.5. */
  readonly minZoom?: number
  /** Default 2.5. */
  readonly maxZoom?: number
  /** Per wheel notch. Default 0.1. */
  readonly zoomStep?: number
  /** Initial pan/zoom. Defaults: panX=0, panY=0, zoom=1.0. */
  readonly initialState?: Partial<PanZoomState>
  /**
   * Mouse button that drag-pans (`MouseEvent.button`): 0 = left (default),
   * 2 = right. Right-button panning frees the left button for other gestures
   * (e.g. the editor's double-click-to-create) and suppresses the context menu
   * over the viewport. Touch/pen panning is unaffected.
   */
  readonly mousePanButton?: number
  /**
   * Called after every pan/zoom change, and once on setup with the initial
   * state. For things that follow the view, like labels that keep their
   * on-screen size.
   */
  readonly onChange?: (state: Readonly<PanZoomState>) => void
}

export interface PanZoomHandle {
  /** Tear down all event listeners. Idempotent. */
  cleanup: () => void
  /** Snapshot the current pan/zoom state. */
  getState: () => Readonly<PanZoomState>
  /**
   * Glide to `target` over `durationMs` (zoom clamped to the range). Any pan,
   * pinch or wheel cancels the flight where it is. Reduced motion, or a
   * duration of 0, jumps straight there.
   */
  flyTo: (target: Readonly<PanZoomState>, durationMs?: number) => void
}

/** Default flight length, in ms. */
const FLY_DURATION_MS = 300

/** A world-space box, e.g. the tree's node positions. */
interface WorldBounds {
  readonly minX: number
  readonly maxX: number
  readonly minY: number
  readonly maxY: number
}

/**
 * The pan that puts `bounds`' center in the middle of `viewport` at `zoom`.
 * Measures with client sizes, not the bounding rect: they ignore transforms on
 * ancestors (a dialog's opening scale), and they exclude the border, as the
 * canvas's origin does.
 */
export function centeredPanZoom(
  viewport: HTMLElement,
  bounds: WorldBounds,
  zoom: number,
): PanZoomState {
  return {
    panX: viewport.clientWidth / 2 - ((bounds.minX + bounds.maxX) / 2) * zoom,
    panY: viewport.clientHeight / 2 - ((bounds.minY + bounds.maxY) / 2) * zoom,
    zoom,
  }
}

/** Drag distance threshold in screen pixels — beyond this, suppress the trailing click. */
const DRAG_CLICK_THRESHOLD = 5

/**
 * Wire pan/zoom interaction onto a viewport (overflow:hidden) → canvas
 * (transformed). Returns a cleanup function and a state getter.
 */
export function setupPanZoom(
  viewport: HTMLElement,
  canvas: HTMLElement,
  options: PanZoomOptions = {},
): PanZoomHandle {
  const minZoom = options.minZoom ?? 0.5
  const maxZoom = options.maxZoom ?? 2.5
  const zoomStep = options.zoomStep ?? 0.1
  const mousePanButton = options.mousePanButton ?? 0
  const init = options.initialState ?? {}

  const state: PanZoomState = {
    panX: init.panX ?? 0,
    panY: init.panY ?? 0,
    zoom: clamp(init.zoom ?? 1.0, minZoom, maxZoom),
  }

  // Active pointers, viewport-local
  const pointers = new Map<number, { x: number; y: number }>()

  // Pan tracking (for single-pointer drag)
  let dragStartPanX = 0
  let dragStartPanY = 0
  let dragStartX = 0
  let dragStartY = 0
  let dragMaxDist = 0 // max distance traveled, for click-vs-drag

  // The running flight's animation frame, 0 when none.
  let flight = 0

  // Pinch tracking (for two-pointer zoom + midpoint pan)
  let lastPinchDist = 0
  let lastMidX = 0
  let lastMidY = 0

  applyTransform()

  // ─── Helpers ─────────────────────────────────────────────────────

  function applyTransform(): void {
    canvas.style.transform = `translate(${state.panX}px, ${state.panY}px) scale(${state.zoom})`
    options.onChange?.(state)
  }

  function viewportLocal(e: { clientX: number; clientY: number }): { x: number; y: number } {
    const rect = viewport.getBoundingClientRect()
    return { x: e.clientX - rect.left, y: e.clientY - rect.top }
  }

  function applyZoomAt(newZoom: number, anchorX: number, anchorY: number): void {
    const z0 = state.zoom
    const z1 = clamp(newZoom, minZoom, maxZoom)
    if (z1 === z0) return
    // Keep world coord under (anchorX, anchorY) fixed.
    state.panX = anchorX - ((anchorX - state.panX) / z0) * z1
    state.panY = anchorY - ((anchorY - state.panY) / z0) * z1
    state.zoom = z1
  }

  function cancelFlight(): void {
    if (flight !== 0) cancelAnimationFrame(flight)
    flight = 0
  }

  function flyTo(target: Readonly<PanZoomState>, durationMs = FLY_DURATION_MS): void {
    cancelFlight()
    const zoom = clamp(target.zoom, minZoom, maxZoom)
    if (durationMs <= 0 || prefersReducedMotion()) {
      Object.assign(state, { panX: target.panX, panY: target.panY, zoom })
      applyTransform()
      return
    }
    // Glide the world point at the viewport's center, and the zoom (on a log
    // scale, so zooming in and out feel alike), rather than pan and zoom
    // separately, which would swing the view sideways mid-flight.
    // Client sizes, like centeredPanZoom: a dialog's opening scale mustn't skew them.
    const cx = viewport.clientWidth / 2
    const cy = viewport.clientHeight / 2
    const from = { x: (cx - state.panX) / state.zoom, y: (cy - state.panY) / state.zoom }
    const to = { x: (cx - target.panX) / zoom, y: (cy - target.panY) / zoom }
    const logFrom = Math.log(state.zoom)
    const logTo = Math.log(zoom)
    const start = performance.now()
    const step = (now: number): void => {
      const t = Math.min(1, (now - start) / durationMs)
      if (t >= 1) {
        // Land exactly on the target, not on a rounding error of it.
        Object.assign(state, { panX: target.panX, panY: target.panY, zoom })
      } else {
        const e = 1 - (1 - t) ** 3 // ease-out cubic
        state.zoom = Math.exp(logFrom + (logTo - logFrom) * e)
        state.panX = cx - (from.x + (to.x - from.x) * e) * state.zoom
        state.panY = cy - (from.y + (to.y - from.y) * e) * state.zoom
      }
      applyTransform()
      flight = t < 1 ? requestAnimationFrame(step) : 0
    }
    flight = requestAnimationFrame(step)
  }

  function pinchDistance(): number {
    const pts = [...pointers.values()]
    const dx = pts[0].x - pts[1].x
    const dy = pts[0].y - pts[1].y
    return Math.hypot(dx, dy)
  }

  function pinchMidpoint(): { x: number; y: number } {
    const pts = [...pointers.values()]
    return { x: (pts[0].x + pts[1].x) / 2, y: (pts[0].y + pts[1].y) / 2 }
  }

  function suppressNextClick(): void {
    // Capture-phase: intercept the bubbled click that follows pointerup so a
    // drag finishing on a node doesn't accidentally buy it. We can't rely on
    // `once: true` alone — if no click ever fires (e.g. pointer lifted off
    // any element), the listener leaks and the next *legitimate* click could
    // get swallowed. Auto-remove after a short window to bound the lifetime.
    const swallow = (e: Event): void => {
      e.stopPropagation()
    }
    window.addEventListener('click', swallow, { capture: true, once: true })
    setTimeout(() => {
      window.removeEventListener('click', swallow, { capture: true })
    }, 100)
  }

  // While dragging we listen on document so the drag continues even if the
  // cursor leaves the viewport. We deliberately DO NOT setPointerCapture on
  // the viewport — capture would redirect the synthesized `click` event to
  // the viewport, breaking the delegated click listener that buys upgrades
  // when you tap a node.
  let documentListenersActive = false

  function attachDocumentListeners(): void {
    if (documentListenersActive) return
    documentListenersActive = true
    document.addEventListener('pointermove', onPointerMove)
    document.addEventListener('pointerup', onPointerUp)
    document.addEventListener('pointercancel', onPointerUp)
  }

  function detachDocumentListeners(): void {
    if (!documentListenersActive) return
    documentListenersActive = false
    document.removeEventListener('pointermove', onPointerMove)
    document.removeEventListener('pointerup', onPointerUp)
    document.removeEventListener('pointercancel', onPointerUp)
  }

  // ─── Event handlers ──────────────────────────────────────────────

  function onPointerDown(e: PointerEvent): void {
    // Mouse pans only with the configured button; ignore other buttons so
    // gestures like left double-click aren't swallowed by a pan. Touch/pen
    // (no meaningful `button`) always pans.
    if (e.pointerType === 'mouse' && e.button !== mousePanButton) return
    cancelFlight()
    const local = viewportLocal(e)
    pointers.set(e.pointerId, local)

    if (pointers.size === 1) {
      // Begin pan
      dragStartPanX = state.panX
      dragStartPanY = state.panY
      dragStartX = local.x
      dragStartY = local.y
      dragMaxDist = 0
      viewport.classList.add('panning')
      attachDocumentListeners()
    } else if (pointers.size === 2) {
      // Begin pinch — initialize tracking
      lastPinchDist = pinchDistance()
      const m = pinchMidpoint()
      lastMidX = m.x
      lastMidY = m.y
    }
  }

  function onPointerMove(e: PointerEvent): void {
    if (!pointers.has(e.pointerId)) return
    const local = viewportLocal(e)
    pointers.set(e.pointerId, local)

    if (pointers.size === 1) {
      // Pan
      state.panX = dragStartPanX + (local.x - dragStartX)
      state.panY = dragStartPanY + (local.y - dragStartY)
      const dx = local.x - dragStartX
      const dy = local.y - dragStartY
      const dist = Math.hypot(dx, dy)
      if (dist > dragMaxDist) dragMaxDist = dist
      applyTransform()
    } else if (pointers.size === 2) {
      // Pinch: distance change → zoom; midpoint movement → pan
      const newDist = pinchDistance()
      const mid = pinchMidpoint()
      if (lastPinchDist > 0) {
        const ratio = newDist / lastPinchDist
        applyZoomAt(state.zoom * ratio, mid.x, mid.y)
      }
      // Midpoint pan
      state.panX += mid.x - lastMidX
      state.panY += mid.y - lastMidY
      lastPinchDist = newDist
      lastMidX = mid.x
      lastMidY = mid.y
      applyTransform()
    }
  }

  function onPointerUp(e: PointerEvent): void {
    if (!pointers.has(e.pointerId)) return
    pointers.delete(e.pointerId)

    if (pointers.size === 0) {
      viewport.classList.remove('panning')
      detachDocumentListeners()
      // Suppress the click that browsers fire after a drag, so a long pan
      // ending on a node doesn't accidentally buy it.
      if (dragMaxDist > DRAG_CLICK_THRESHOLD) suppressNextClick()
      dragMaxDist = 0
    } else if (pointers.size === 1) {
      // Falling back from pinch to pan — re-baseline single-pointer drag tracking.
      const remaining = [...pointers.values()][0]
      dragStartPanX = state.panX
      dragStartPanY = state.panY
      dragStartX = remaining.x
      dragStartY = remaining.y
    }
  }

  function onWheel(e: WheelEvent): void {
    e.preventDefault()
    cancelFlight()
    const local = viewportLocal(e)
    const direction = e.deltaY > 0 ? -1 : 1
    applyZoomAt(state.zoom + direction * zoomStep, local.x, local.y)
    applyTransform()
  }

  // ─── Wire up ─────────────────────────────────────────────────────

  // When panning with the right button, swallow the context menu over the
  // viewport so a right-drag pans cleanly instead of popping the menu.
  const onContextMenu = (e: MouseEvent): void => {
    e.preventDefault()
  }

  viewport.addEventListener('pointerdown', onPointerDown)
  viewport.addEventListener('wheel', onWheel, { passive: false })
  if (mousePanButton === 2) viewport.addEventListener('contextmenu', onContextMenu)

  let cleanedUp = false
  return {
    cleanup() {
      if (cleanedUp) return
      cleanedUp = true
      cancelFlight()
      viewport.removeEventListener('pointerdown', onPointerDown)
      viewport.removeEventListener('wheel', onWheel)
      viewport.removeEventListener('contextmenu', onContextMenu)
      detachDocumentListeners()
      viewport.classList.remove('panning')
      pointers.clear()
    },
    getState() {
      return state
    },
    flyTo,
  }
}

interface Size {
  readonly width: number
  readonly height: number
}

/**
 * The zoom that fits a world-space box of size `content` inside `viewport`
 * (both in pixels), clamped to [`min`, `max`]. `min` when the viewport has no
 * size yet (not laid out, or hidden).
 */
export function fitZoom(content: Size, viewport: Size, min: number, max: number): number {
  if (viewport.width <= 0 || viewport.height <= 0) return min
  const zoom = Math.min(viewport.width / content.width, viewport.height / content.height)
  return Math.min(max, Math.max(min, zoom))
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value))
}
