/**
 * Diagnostics overlay (F6).
 *
 * Shows metrics in a small fixed badge:
 *  - **FPS** — browser paint rate (via requestAnimationFrame)
 *  - **Renders/s** — how often the UI render() is called per second
 *  - **Render time** — average duration of each render() call (ms)
 *  - **Active rooms** — from periodic SERVER_STATUS messages
 *
 * Turned on and off by a toggle in the settings, or by **F6**: both drive one
 * setting, persisted to localStorage, so the overlay comes back on reload.
 * Available in both dev and production builds.
 */

import { MAX_ROOMS } from '@game/shared'
import { getState } from '../game.js'

// ─── State ───────────────────────────────────────────────────────────

let overlay: HTMLDivElement | null = null
let rafId = 0
let visible = false

const STORAGE_KEY = 'diagnostics-overlay'
const listeners = new Set<() => void>()

// FPS tracking (rAF-based)
let frameCount = 0
let lastFpsTime = performance.now()
let fps = 0

// Render tracking
let renderCount = 0
let renderTimeTotal = 0
let rendersPerSec = 0
let avgRenderMs = 0

// ─── Measurement API ─────────────────────────────────────────────────

/** Call at the START of render(). Returns a function to call at the END. */
export function markRender(): () => void {
  const start = performance.now()
  renderCount++
  return () => {
    renderTimeTotal += performance.now() - start
  }
}

// ─── rAF loop (only runs while overlay is visible) ───────────────────

function tick(now: number): void {
  frameCount++

  const elapsed = now - lastFpsTime
  if (elapsed >= 1000) {
    fps = Math.round((frameCount * 1000) / elapsed)
    rendersPerSec = Math.round((renderCount * 1000) / elapsed)
    avgRenderMs = renderCount > 0 ? renderTimeTotal / renderCount : 0

    frameCount = 0
    renderCount = 0
    renderTimeTotal = 0
    lastFpsTime = now

    updateText()
  }

  rafId = requestAnimationFrame(tick)
}

// ─── DOM ─────────────────────────────────────────────────────────────

function createOverlay(): HTMLDivElement {
  const el = document.createElement('div')
  el.id = 'perf-overlay'
  el.style.cssText = [
    'position:fixed',
    'bottom:8px',
    'left:8px',
    'z-index:99999',
    'padding:6px 10px',
    'background:rgba(0,0,0,0.75)',
    'color:#0f0',
    'font:12px/1.4 monospace',
    'border-radius:4px',
    'pointer-events:none',
    'white-space:pre',
    'user-select:none',
  ].join(';')
  document.body.appendChild(el)
  return el
}

function updateText(): void {
  if (!overlay) return
  const renderMs = avgRenderMs < 0.01 ? '<0.01' : avgRenderMs.toFixed(2)
  const rooms = getState().serverActiveRooms
  const lines = [
    `FPS ${fps}  |  Renders/s ${rendersPerSec}  |  Render ${renderMs}ms`,
    `Active rooms: ${rooms} / ${MAX_ROOMS}`,
  ]
  overlay.textContent = lines.join('\n')
}

// ─── Toggle ──────────────────────────────────────────────────────────

function show(): void {
  if (!overlay?.isConnected) overlay = createOverlay()
  overlay.style.display = ''
  visible = true
  lastFpsTime = performance.now()
  frameCount = 0
  renderCount = 0
  renderTimeTotal = 0
  rafId = requestAnimationFrame(tick)
}

function hide(): void {
  if (overlay) overlay.style.display = 'none'
  visible = false
  cancelAnimationFrame(rafId)
}

/** Whether the diagnostics overlay is on. */
export function isDiagnosticsOn(): boolean {
  return visible
}

/** Turn the overlay on or off, store the choice and tell the listeners. */
export function setDiagnosticsOn(on: boolean): void {
  if (on === visible) return
  if (on) show()
  else hide()
  try {
    localStorage.setItem(STORAGE_KEY, on ? 'on' : 'off')
  } catch {
    /* localStorage unavailable */
  }
  for (const listener of listeners) listener()
}

/** Call `listener` whenever the overlay is turned on or off. Returns the unsubscribe. */
export function onDiagnosticsChange(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

function loadSetting(): boolean {
  try {
    return localStorage.getItem(STORAGE_KEY) === 'on'
  } catch {
    return false
  }
}

// ─── Init ────────────────────────────────────────────────────────────

export function initPerfOverlay(): void {
  if (loadSetting()) show()
  document.addEventListener('keydown', (e) => {
    if (e.key === 'F6') {
      e.preventDefault()
      setDiagnosticsOn(!visible)
    }
  })
}
