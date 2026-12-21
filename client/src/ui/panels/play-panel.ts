import type { Panel } from '../panels.js'
import type { GameState } from '../../game.js'
import {
  CLICK_BUTTON_ID,
  cycleHighlight,
  doClick,
  getClickTarget,
  nextHighlight,
  setClickTarget,
} from '../../game.js'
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
// Two fixed slots, in order: the click row (the resource buttons and the click
// button), then the highlight row (the highlight button, its multiplier and the
// lantern meter), each under a small title. Each slot fills when its gate opens
// and empties when it closes, so what unlocks first never changes where
// anything sits.

const CLICK_SLOT_ID = 'play-click-slot'
const CLICK_ROW_ID = 'click-row'
const HIGHLIGHT_SLOT_ID = 'play-highlight-slot'
const HIGHLIGHT_ROW_ID = 'highlight-row'

/** Shown on the button while nothing is highlighted, before and after the lantern. */
const RELEASED_ICON = '🔎'
const RELEASED_LANTERN_ICON = '🪔'

/**
 * The click row under its title, or '' while clicking is locked: one click button for the
 * chosen resource, and to its left a small button per resource that chooses it.
 * Space clicks and Z cycles the choice; with one resource there is nothing to
 * choose, so the small buttons are left out.
 */
function renderClickRow(state: Readonly<GameState>): string {
  const modeDef = getModeDefinition(state.mode!)
  if (!isClickUnlocked(state.player, modeDef)) return ''
  const flavor = getModeFlavor(modeDef)
  const target = getClickTarget(modeDef)

  const picks = modeDef.resources
    .map((key) => {
      const name = getResourceName(flavor, key)
      const selected = key === target
      return `<button type="button" class="click-pick${selected ? ' selected' : ''}" id="click-pick-${key}" aria-pressed="${selected}" aria-label="${escapeAttr(name)}" title="${escapeAttr(`Click for ${name}`)}">${getResourceIcon(flavor, key)}</button>`
    })
    .join('')
  const picker =
    modeDef.resources.length > 1
      ? `<div class="click-picker" role="group" aria-label="Resource to click">${picks}<kbd class="click-picker-hotkey" aria-hidden="true">Z</kbd></div>`
      : ''

  return `
    <h3 class="play-slot-title">Clicking</h3>
    <div class="click-row" id="${CLICK_ROW_ID}">
      ${picker}
      <button type="button" class="click-card" id="${CLICK_BUTTON_ID}">
        <kbd class="click-card-hotkey" aria-hidden="true">Space</kbd>
        <span class="click-card-emoji" id="click-btn-icon" aria-hidden="true">${getResourceIcon(flavor, target)}</span>
        <span class="sr-only">Click for </span><span class="click-card-name" id="click-btn-name">${getResourceName(flavor, target)}</span>
      </button>
    </div>
  `
}

/** Repaint the click row for the current target: the button's icon and name, and which small button is on. */
function syncClickRow(modeDef: ModeDefinition): void {
  if (!document.getElementById(CLICK_ROW_ID)) return
  const flavor = getModeFlavor(modeDef)
  const target = getClickTarget(modeDef)
  const icon = document.getElementById('click-btn-icon')
  const iconText = getResourceIcon(flavor, target)
  if (icon && icon.textContent !== iconText) icon.textContent = iconText
  const name = document.getElementById('click-btn-name')
  const nameText = getResourceName(flavor, target)
  if (name && name.textContent !== nameText) name.textContent = nameText
  for (const key of modeDef.resources) {
    const pick = document.getElementById(`click-pick-${key}`)
    if (!pick) continue
    pick.classList.toggle('selected', key === target)
    pick.setAttribute('aria-pressed', String(key === target))
  }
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

/** The highlight row under its title, or '' while the highlight is locked. */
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
      <div class="play-slot" id="${CLICK_SLOT_ID}">${renderClickRow(state)}</div>
      <div class="play-slot" id="${HIGHLIGHT_SLOT_ID}">${renderHighlightRow(state)}</div>
    </div>
  `
}

/** Attach the highlight button's listener, if the row is in the DOM. */
function bindHighlightButton(): void {
  document.getElementById('highlight-btn')?.addEventListener('click', cycleHighlight)
}

/** Attach the click row's listeners, if the row is in the DOM. */
function bindClickRow(modeDef: ModeDefinition): void {
  document.getElementById(CLICK_BUTTON_ID)?.addEventListener('click', () => {
    doClick()
  })
  for (const key of modeDef.resources) {
    document.getElementById(`click-pick-${key}`)?.addEventListener('click', () => {
      setClickTarget(key)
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
    bindClickRow(getModeDefinition(state.mode!))
  },

  update(state) {
    const modeDef = getModeDefinition(state.mode!)
    const clickSlot = document.getElementById(CLICK_SLOT_ID)
    const highlightSlot = document.getElementById(HIGHLIGHT_SLOT_ID)
    if (!clickSlot || !highlightSlot) return

    // Click row: present only while clicking is unlocked.
    if (syncSlot(clickSlot, isClickUnlocked(state.player, modeDef), () => renderClickRow(state)))
      bindClickRow(modeDef)
    syncClickRow(modeDef)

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
