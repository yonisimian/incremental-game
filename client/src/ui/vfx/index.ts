/**
 * Visual effects module — all GPU-accelerated via the Web Animations API.
 * No canvas, no libraries; just DOM elements + WAAPI.
 */

import { hasDom, getLayer, prefersReducedMotion } from './shared.js'
import { formatNumber } from '../format-number.js'

// Re-export shared utilities used by external consumers
export { shakeScreen } from './shared.js'

// Re-export the toast overlay
export { spawnToast } from './toast.js'
export type { ToastHandle } from './toast.js'

/**
 * Resolve the click button to anchor an effect to: the one with `anchorId` if
 * present, otherwise the first click card.
 */
function resolveClickButton(anchorId?: string): HTMLElement | null {
  return (
    (anchorId ? document.getElementById(anchorId) : null) ??
    document.querySelector<HTMLElement>('.click-card')
  )
}

// ─── Click Popup (+1, +2, etc.) ──────────────────────────────────────

/** Past this many popups in flight, new ones drift instead, so fast clicking stays readable. */
const MAX_FLYING_POPUPS = 8
let flyingPopups = 0

/**
 * Spawn a floating "+N" text from the click button. With a `targetId` it flies
 * into that element (the header counter) and bumps it on landing, showing where
 * the click's income goes; otherwise it drifts up and fades out.
 */
export function spawnClickPopup(income: number, anchorId?: string, targetId?: string): void {
  spawnPopup(income, anchorId, targetId, false)
}

function spawnPopup(
  income: number,
  anchorId: string | undefined,
  targetId: string | undefined,
  auto: boolean,
): void {
  if (!hasDom()) return
  const btn = resolveClickButton(anchorId)
  if (!btn) return

  const rect = btn.getBoundingClientRect()
  const el = document.createElement('span')
  el.className = 'vfx-popup'
  if (auto) el.classList.add('vfx-popup--auto')
  // Show up to 2 decimals for fractional gains (avoids float noise like
  // 7.260000000000002), but keep whole-number gains clean ("+1", not "+1.00").
  const isWhole = Math.abs(income - Math.round(income)) < 1e-9
  el.textContent = `+${formatNumber(income, isWhole ? 0 : 2)}`

  // Position above the button center with random horizontal jitter
  const jitterX = (Math.random() - 0.5) * 80
  el.style.left = `${rect.left + rect.width / 2 + jitterX}px`
  el.style.top = `${rect.top - 10}px`

  getLayer().appendChild(el)

  const target = targetId ? document.getElementById(targetId) : null
  if (target && flyingPopups < MAX_FLYING_POPUPS && !prefersReducedMotion()) {
    flyPopupTo(el, target)
    return
  }

  el.animate(
    [
      { transform: 'translateY(0) scale(1.2)', opacity: 1 },
      { transform: 'translateY(-60px) scale(1.4)', opacity: 0.9, offset: 0.25 },
      { transform: 'translateY(-120px) scale(0.9)', opacity: 0 },
    ],
    { duration: 800, easing: 'ease-out', fill: 'forwards' },
  ).onfinish = () => {
    el.remove()
  }
}

function flyPopupTo(el: HTMLElement, target: HTMLElement): void {
  const from = el.getBoundingClientRect()
  const to = target.getBoundingClientRect()
  const dx = to.left + to.width / 2 - (from.left + from.width / 2)
  const dy = to.top + to.height / 2 - (from.top + from.height / 2)

  flyingPopups++
  el.animate(
    [
      { transform: 'translate(0, 0) scale(1.2)', opacity: 1, easing: 'ease-out' },
      { transform: 'translate(0, -24px) scale(1.4)', opacity: 1, offset: 0.25, easing: 'ease-in' },
      { transform: `translate(${dx}px, ${dy}px) scale(0.5)`, opacity: 0.5 },
    ],
    { duration: 550, fill: 'forwards' },
  ).onfinish = () => {
    flyingPopups--
    el.remove()
    // The counter span is inline, so scale its block-level wrapper instead.
    const bumped = target.closest<HTMLElement>('.resource-amount') ?? target
    bumped.animate([{ transform: 'scale(1.18)' }, { transform: 'scale(1)' }], {
      duration: 200,
      easing: 'ease-out',
    })
  }
}

// ─── Click Ripple ────────────────────────────────────────────────────

/**
 * Expanding ring ripple from the center of the click button.
 */
export function spawnClickRipple(anchorId?: string): void {
  spawnRipple(anchorId, false)
}

/**
 * The ring spans the card's width from its center, or, given an `origin`
 * (the automatic-click cursor), the card's height from that element's tip
 * (its top-right corner), so the ring comes out of the cursor.
 */
function spawnRipple(anchorId: string | undefined, auto: boolean, origin?: HTMLElement): void {
  if (!hasDom()) return
  const btn = resolveClickButton(anchorId)
  if (!btn) return

  const rect = btn.getBoundingClientRect()
  const el = document.createElement('div')
  el.className = 'vfx-ripple'
  if (auto) el.classList.add('vfx-ripple--auto')

  const tip = origin?.getBoundingClientRect()
  const size = tip ? rect.height : rect.width
  const centerX = tip ? tip.right : rect.left + rect.width / 2
  const centerY = tip ? tip.top : rect.top + rect.height / 2
  el.style.width = `${size}px`
  el.style.height = `${size}px`
  el.style.left = `${centerX - size / 2}px`
  el.style.top = `${centerY - size / 2}px`

  getLayer().appendChild(el)

  el.animate(
    [
      { transform: 'scale(0.4)', opacity: 0.7 },
      { transform: 'scale(1.3)', opacity: 0 },
    ],
    { duration: 500, easing: 'ease-out', fill: 'forwards' },
  ).onfinish = () => {
    el.remove()
  }
}

// ─── Button Pulse ────────────────────────────────────────────────────

/**
 * Punchy scale pulse on the click button — squash on press, bounce on release.
 */
export function pulseClickButton(anchorId?: string): void {
  if (!hasDom()) return
  const btn = resolveClickButton(anchorId)
  if (!btn) return

  // The card's raised lip (from its CSS) stays under the glow, and the press
  // sinks the card onto it, so the depth doesn't vanish while the pulse runs.
  const depth = 'var(--click-card-depth, 0 0 0 transparent)'
  const pressed = 'var(--click-card-depth-pressed, 0 0 0 transparent)'
  btn.animate(
    [
      { transform: 'translateY(0) scale(1)', boxShadow: `${depth}, 0 0 0px var(--accent)` },
      {
        transform: 'translateY(3px) scale(0.88)',
        boxShadow: `${pressed}, 0 0 0px var(--accent)`,
        offset: 0.15,
      },
      {
        transform: 'translateY(0) scale(1.08)',
        boxShadow: `${depth}, 0 0 24px var(--accent)`,
        offset: 0.5,
      },
      { transform: 'translateY(0) scale(1)', boxShadow: `${depth}, 0 0 0px var(--accent)` },
    ],
    { duration: 250, easing: 'ease-out' },
  )
}

// ─── Automatic Click ─────────────────────────────────────────────────

/**
 * One automatic click a partner's pact made for the player: the real click's
 * popup and ripple, smaller and in the pacts' green (dashed ring, no glow),
 * plus a shallow press of the card, so it reads as a click the player did not
 * make. With the card's automatic-click cursor in place
 * ({@link showAutoClickCursor}) the cursor taps and the ring comes out of its
 * tip. The popup still flies into `targetId`, showing where the income lands.
 * Like a real click's effects it needs a click card to anchor to, so it shows
 * only on the Play panel. Under reduced motion only the popup remains (and the
 * cursor, still): these fire on their own, several a second, so the press, tap
 * and ripple would be motion nobody asked for.
 */
export function spawnAutoClick(income: number, anchorId?: string, targetId?: string): void {
  if (!hasDom()) return
  const btn = resolveClickButton(anchorId)
  if (!btn) return

  spawnPopup(income, anchorId, targetId, true)
  if (prefersReducedMotion()) return
  const cursor = liveAutoClickCursor(btn)
  spawnRipple(anchorId, true, cursor ?? undefined)
  btn.animate(
    [
      { transform: 'translateY(0) scale(1)' },
      { transform: 'translateY(1px) scale(0.96)', offset: 0.3 },
      { transform: 'translateY(0) scale(1)' },
    ],
    { duration: 200, easing: 'ease-out' },
  )
  // The cursor pokes toward the card's center; it scales about its tip (CSS).
  cursor?.animate(
    [
      { transform: 'translate(0, 0) scale(1)' },
      { transform: 'translate(3px, -3px) scale(0.85)', offset: 0.3 },
      { transform: 'translate(0, 0) scale(1)' },
    ],
    { duration: 200, easing: 'ease-out' },
  )
}

// ─── Automatic Click Cursor ──────────────────────────────────────────

/**
 * A pointer arrow, mirrored so that from the card's bottom-left corner its tip
 * (top right of the box) points up-right, at the card's center.
 */
const AUTO_CURSOR_SVG =
  '<svg viewBox="0 0 14 21" width="14" height="21" focusable="false">' +
  '<path d="M13 1 L13 17 L9 13 L6 20 L3.5 19 L6.5 12 L1 12 Z"/></svg>'

/**
 * The cursors in place: in `within`, or anywhere. One fading out is marked
 * `data-leaving` and no longer counts.
 */
function liveAutoClickCursors(within: ParentNode = document): HTMLElement[] {
  return [...within.querySelectorAll<HTMLElement>('.auto-click-cursor:not([data-leaving])')]
}

function liveAutoClickCursor(btn: HTMLElement): HTMLElement | null {
  return liveAutoClickCursors(btn)[0] ?? null
}

/**
 * Put the cursor of a partner pact's automatic clicks on the click card
 * `anchorId`, in its bottom-left corner, pointing at its center: the hand that
 * clicks for the player, which {@link spawnAutoClick} makes tap. There is one
 * cursor at a time, so showing it on another card moves it there. A no-op if it
 * is already on that card, and if the card is not in the DOM (beyond clearing
 * one left on another card). Display only: hidden from assistive technology and
 * from the pointer.
 */
export function showAutoClickCursor(anchorId: string): void {
  if (!hasDom()) return
  const btn = document.getElementById(anchorId)
  for (const el of liveAutoClickCursors()) if (el.parentElement !== btn) removeAutoClickCursor(el)
  if (!btn || liveAutoClickCursor(btn)) return

  const el = document.createElement('span')
  el.className = 'auto-click-cursor'
  el.setAttribute('aria-hidden', 'true')
  el.innerHTML = AUTO_CURSOR_SVG
  btn.appendChild(el)
}

/** Take the automatic-click cursor away, fading it out. */
export function hideAutoClickCursor(): void {
  if (!hasDom()) return
  for (const el of liveAutoClickCursors()) removeAutoClickCursor(el)
}

function removeAutoClickCursor(el: HTMLElement): void {
  el.dataset.leaving = ''
  if (prefersReducedMotion()) {
    el.remove()
    return
  }
  el.animate([{ opacity: 1 }, { opacity: 0 }], {
    duration: 200,
    easing: 'ease-out',
    fill: 'forwards',
  }).onfinish = () => {
    el.remove()
  }
}

// ─── Purchase Flash ──────────────────────────────────────────────────

/**
 * Flash + glow on the purchased upgrade button, then a brief screen shake.
 */
export function flashPurchase(upgradeId: string): void {
  if (!hasDom()) return
  const btn = document.querySelector<HTMLButtonElement>(`.upgrade-btn[data-upgrade="${upgradeId}"]`)
  if (!btn) return

  // Bright flash overlay
  btn.animate(
    [
      { boxShadow: '0 0 0px var(--accent)', filter: 'brightness(1)' },
      {
        boxShadow: '0 0 30px var(--accent), 0 0 60px var(--accent)',
        filter: 'brightness(2)',
        offset: 0.2,
      },
      { boxShadow: '0 0 8px var(--accent)', filter: 'brightness(1.2)', offset: 0.6 },
      { boxShadow: '0 0 0px var(--accent)', filter: 'brightness(1)' },
    ],
    { duration: 600, easing: 'ease-out' },
  )

  // Also flash the resource bar briefly
  const currencyBar =
    document.getElementById('resource-bar') ??
    document.getElementById('wood-balance')?.parentElement
  if (currencyBar) {
    currencyBar.animate(
      [{ color: 'var(--gold)' }, { color: 'var(--danger)', offset: 0.3 }, { color: 'var(--gold)' }],
      { duration: 400, easing: 'ease-out' },
    )
  }
}

// ─── Score Bump ──────────────────────────────────────────────────────

/**
 * Quick scale-bump on a score element when it changes.
 */
export function bumpScore(elementId: string): void {
  if (!hasDom()) return
  const el = document.getElementById(elementId)
  if (!el) return

  el.animate(
    [
      { transform: 'scale(1.3)', color: 'var(--gold)' },
      { transform: 'scale(1)', color: '' },
    ],
    { duration: 300, easing: 'ease-out' },
  )
}
