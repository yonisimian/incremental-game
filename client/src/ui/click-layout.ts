// ─── Click Layout ────────────────────────────────────────────────────
//
// How the Play panel lays out clicking: one card per resource, or one click
// button with a small button per resource on its left to choose what it
// clicks. A player setting, persisted to localStorage and read synchronously.
// Display-only — either way a click action carries its resource, so the server
// never sees it.

// ─── Types ───────────────────────────────────────────────────────────

/**
 * - `cards` — one click card per resource; Space clicks the chosen one.
 * - `button` — one click button for the chosen resource, with a small button
 *   per resource on its left that chooses it.
 */
export type ClickLayout = 'cards' | 'button'

/** The single click button's id, in the `button` layout. */
export const CLICK_BUTTON_ID = 'click-btn'

/** The id of the button that clicks `resource` under the current layout: what the click effects anchor to. */
export function clickAnchorId(resource: string): string {
  return current === 'button' ? CLICK_BUTTON_ID : `click-btn-${resource}`
}

// ─── Setting ─────────────────────────────────────────────────────────

const STORAGE_KEY = 'click-layout'
const DEFAULT: ClickLayout = 'cards'

let current: ClickLayout = loadSetting()

function loadSetting(): ClickLayout {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    return isClickLayout(raw) ? raw : DEFAULT
  } catch {
    return DEFAULT
  }
}

function isClickLayout(v: unknown): v is ClickLayout {
  return v === 'cards' || v === 'button'
}

export function getClickLayout(): ClickLayout {
  return current
}

export function setClickLayout(layout: ClickLayout): void {
  current = layout
  try {
    localStorage.setItem(STORAGE_KEY, layout)
  } catch {
    /* localStorage unavailable */
  }
}
