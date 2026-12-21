import type { Panel } from '../panels.js'
import type { GameState } from '../../game.js'
import { doClick, cycleHighlight, getClickTarget, nextHighlight } from '../../game.js'
import { formatMultiplier } from '../format-number.js'
import { escapeAttr } from '../helpers.js'
import {
  debuffedHighlightFactor,
  getHighlightMultiplier,
  getModeDefinition,
  getModeFlavor,
  getResourceIcon,
  getResourceName,
  isClickUnlocked,
  isHighlightActive,
  isHighlightBatteryActive,
  readHighlight,
} from '@game/shared'
import type { ModeDefinition } from '@game/shared'
import { BATTERY_BAR_ID, renderBatteryBar, syncBatteryBar } from './battery-bar.js'

// ─── Play Panel ────────────────────────────────────────────────
//
// Two fixed slots, in order: the click cards, then the highlight row (the
// highlight button, its multiplier and the lantern meter), each under a small
// title. Each slot fills when its gate opens and empties when it closes, so
// what unlocks first never changes where anything sits.

const CLICK_SLOT_ID = 'play-click-slot'
const HIGHLIGHT_SLOT_ID = 'play-highlight-slot'
const HIGHLIGHT_ROW_ID = 'highlight-row'

/** Shown on the button while nothing is highlighted, before and after the lantern. */
const RELEASED_ICON = '🔎'
const RELEASED_LANTERN_ICON = '🪔'

function renderClickButtons(state: Readonly<GameState>): string {
  const modeDef = getModeDefinition(state.mode!)
  if (!isClickUnlocked(state.player, modeDef)) return ''
  const flavor = getModeFlavor(modeDef)

  const clickTarget = getClickTarget(modeDef)
  // The Space hotkey clicks one resource at a time; Z cycles which one. Show the
  // Space badge on the active target, and a Z hint only when there's a choice.
  const showCycleHint = modeDef.resources.length > 1

  const cards = modeDef.resources
    .map((key) => {
      const isTarget = key === clickTarget
      return `
      <button class="click-card" id="click-btn-${key}">
        <kbd class="click-card-hotkey" aria-hidden="true"${isTarget ? '' : ' hidden'}>Space</kbd>
        <span class="click-card-emoji" aria-hidden="true">${getResourceIcon(flavor, key)}</span>
        <span class="sr-only">Click for </span><span class="click-card-name">${getResourceName(flavor, key)}</span>
      </button>`
    })
    .join('')

  return `<h3 class="play-slot-title">Clicking</h3><div class="click-cards">${showCycleHint ? '<kbd class="click-cards-hotkey" aria-hidden="true">Z to switch</kbd>' : ''}${cards}</div>`
}

/** What the highlight button and its multiplier show for the current state. */
interface HighlightView {
  /** The highlighted resource's icon, or the released icon. */
  readonly icon: string
  /** Nothing is highlighted. */
  readonly released: boolean
  /** The button's accessible name: what is highlighted, and what a click does. */
  readonly label: string
  /** The multiplier the highlight applies right now (1 while released). */
  readonly multiplier: number
  /** An incoming debuff holds the multiplier below its own worth. */
  readonly debuffed: boolean
}

/**
 * The highlight row's content. The multiplier matches the data panel's: the
 * highlight's factor with the lantern's share, scaled by incoming highlight
 * debuffs while a resource is held, and a neutral ×1 while released. Released,
 * the button shows 🔎, or the lantern 🪔 once the battery is unlocked, since
 * releasing is then what charges it.
 */
function highlightView(state: Readonly<GameState>, modeDef: ModeDefinition): HighlightView {
  const flavor = getModeFlavor(modeDef)
  const current = readHighlight(state.player)
  const next = nextHighlight(modeDef, current)
  const action = next === null ? 'Click to release' : `Click for ${getResourceName(flavor, next)}`
  if (current === null) {
    const lantern = isHighlightBatteryActive(state.player, modeDef)
    return {
      icon: lantern ? RELEASED_LANTERN_ICON : RELEASED_ICON,
      released: true,
      label: `Nothing highlighted. ${action}`,
      multiplier: 1,
      debuffed: false,
    }
  }
  const factor = getHighlightMultiplier(state.player, modeDef)
  const multiplier = debuffedHighlightFactor(factor, state.debuffs)
  return {
    icon: getResourceIcon(flavor, current),
    released: false,
    label: `Highlighting ${getResourceName(flavor, current)}. ${action}`,
    multiplier,
    debuffed: multiplier < factor,
  }
}

/** The highlight row, or '' while the highlight is locked. */
function renderHighlightRow(state: Readonly<GameState>): string {
  const modeDef = getModeDefinition(state.mode!)
  if (!isHighlightActive(state.player, modeDef)) return ''
  const view = highlightView(state, modeDef)
  return `
    <h3 class="play-slot-title">Highlight</h3>
    <div class="highlight-row" id="${HIGHLIGHT_ROW_ID}">
      <button
        type="button"
        class="highlight-btn${view.released ? ' released' : ''}"
        id="highlight-btn"
        aria-label="${escapeAttr(view.label)}"
        title="${escapeAttr(view.label)}"
      >
        <span class="highlight-btn-icon" id="highlight-btn-icon" aria-hidden="true">${view.icon}</span>
        <kbd class="highlight-btn-hotkey" aria-hidden="true">Tab</kbd>
      </button>
      <span class="highlight-mult${view.released ? ' released' : ''}${view.debuffed ? ' debuffed' : ''}" id="highlight-mult">×${formatMultiplier(view.multiplier)}</span>
      ${renderBatteryBar(state)}
    </div>
  `
}

/** Repaint the row in place: icon, label, multiplier, and the meter's presence. */
function syncHighlightRow(state: Readonly<GameState>, modeDef: ModeDefinition): void {
  const row = document.getElementById(HIGHLIGHT_ROW_ID)
  if (!row) return
  const view = highlightView(state, modeDef)

  const btn = document.getElementById('highlight-btn')
  if (btn) {
    btn.classList.toggle('released', view.released)
    if (btn.getAttribute('aria-label') !== view.label) {
      btn.setAttribute('aria-label', view.label)
      btn.title = view.label
    }
  }
  const icon = document.getElementById('highlight-btn-icon')
  if (icon && icon.textContent !== view.icon) icon.textContent = view.icon

  const mult = document.getElementById('highlight-mult')
  if (mult) {
    mult.classList.toggle('released', view.released)
    mult.classList.toggle('debuffed', view.debuffed)
    mult.textContent = `×${formatMultiplier(view.multiplier)}`
  }

  // The lantern meter: present only once the battery is unlocked, at the row's end.
  const batteryUnlocked = isHighlightBatteryActive(state.player, modeDef)
  const bar = document.getElementById(BATTERY_BAR_ID)
  if (batteryUnlocked && !bar) row.insertAdjacentHTML('beforeend', renderBatteryBar(state))
  else if (!batteryUnlocked && bar) bar.remove()
}

function renderPlayContent(state: Readonly<GameState>): string {
  // The slots are the panel's stable anchors: the blocks inside them come and
  // go as their gates flip. No whitespace inside a slot, so an empty one
  // matches `:empty` and takes no room.
  return `
    <div class="play-content" id="play-content">
      <div class="play-slot" id="${CLICK_SLOT_ID}">${renderClickButtons(state)}</div>
      <div class="play-slot" id="${HIGHLIGHT_SLOT_ID}">${renderHighlightRow(state)}</div>
    </div>
  `
}

/** Attach the highlight button's listener, if the row is in the DOM. */
function bindHighlightButton(): void {
  document.getElementById('highlight-btn')?.addEventListener('click', cycleHighlight)
}

/** Attach click listeners to the click cards currently in the DOM. */
function bindClickCards(modeDef: ModeDefinition): void {
  for (const key of modeDef.resources) {
    document.getElementById(`click-btn-${key}`)?.addEventListener('click', () => {
      doClick(key)
    })
  }
}

/** Fill `slot` with `html` when its gate opens, empty it when it closes. Returns whether it just filled. */
function syncSlot(slot: HTMLElement, open: boolean, html: () => string): boolean {
  const filled = slot.firstElementChild !== null
  if (open && !filled) {
    slot.innerHTML = html()
    return true
  }
  if (!open && filled) slot.innerHTML = ''
  return false
}

export const playPanel: Panel = {
  id: 'play',
  label: 'Play',
  icon: '🎮',

  render(container, state) {
    container.innerHTML = renderPlayContent(state)
  },

  bind(state) {
    bindHighlightButton()
    bindClickCards(getModeDefinition(state.mode!))
  },

  update(state) {
    const modeDef = getModeDefinition(state.mode!)
    const clickSlot = document.getElementById(CLICK_SLOT_ID)
    const highlightSlot = document.getElementById(HIGHLIGHT_SLOT_ID)
    if (!clickSlot || !highlightSlot) return

    // Click cards: present only while clicking is unlocked.
    if (
      syncSlot(clickSlot, isClickUnlocked(state.player, modeDef), () => renderClickButtons(state))
    )
      bindClickCards(modeDef)
    if (clickSlot.firstElementChild) {
      // Move the Space badge to the currently-targeted click card (cycled via Z).
      const clickTarget = getClickTarget(modeDef)
      for (const key of modeDef.resources) {
        const badge = document.querySelector<HTMLElement>(`#click-btn-${key} .click-card-hotkey`)
        if (badge) badge.hidden = key !== clickTarget
      }
    }

    // Highlight row: present only while highlighting is unlocked; the meter
    // inside it follows the battery's own gate.
    if (
      syncSlot(highlightSlot, isHighlightActive(state.player, modeDef), () =>
        renderHighlightRow(state),
      )
    )
      bindHighlightButton()
    syncHighlightRow(state, modeDef)
    // Re-anchors the extrapolation from this snapshot and (re)starts its rAF loop.
    syncBatteryBar(state)
  },
}
