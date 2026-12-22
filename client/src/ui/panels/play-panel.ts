import type { Panel } from '../panels.js'
import type { GameState } from '../../game.js'
import {
  CLICK_BUTTON_ID,
  doClick,
  getClickTarget,
  setClickTarget,
  setHighlight,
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
// button), then the highlight row (a segmented switch with the lantern meter
// under it), each under a small title. Each slot fills when its gate opens and
// empties when it closes, so what unlocks first never changes where anything
// sits.

const CLICK_SLOT_ID = 'play-click-slot'
const CLICK_ROW_ID = 'click-row'
const HIGHLIGHT_SLOT_ID = 'play-highlight-slot'
const HIGHLIGHT_ROW_ID = 'highlight-row'
const OFF_SEGMENT_ID = 'highlight-seg-off'

const segmentId = (key: string): string => `highlight-seg-${key}`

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

/**
 * The highlight row's static markup, or '' while the highlight is locked: one
 * segment per resource, then the release segment. {@link syncHighlightRow}
 * paints which one is held, the multiplier and the lantern.
 */
function renderHighlightRow(state: Readonly<GameState>): string {
  const modeDef = getModeDefinition(state.mode!)
  if (!isHighlightActive(state.player, modeDef)) return ''
  const flavor = getModeFlavor(modeDef)
  const segments = modeDef.resources
    .map(
      (key) => `
        <button type="button" class="highlight-seg" id="${segmentId(key)}" aria-pressed="false">
          <span class="highlight-seg-icon" aria-hidden="true">${getResourceIcon(flavor, key)}</span>
          <span class="highlight-seg-name">${getResourceName(flavor, key)}</span>
          <span class="highlight-mult" hidden></span>
        </button>`,
    )
    .join('')
  return `
    <h3 class="play-slot-title">Highlight</h3>
    <div class="highlight-row" id="${HIGHLIGHT_ROW_ID}">
      <div class="highlight-switch" role="group" aria-label="Highlight">
        <kbd class="highlight-switch-hotkey" aria-hidden="true">Tab</kbd>
        ${segments}
        <button type="button" class="highlight-seg" id="${OFF_SEGMENT_ID}" aria-pressed="false">
          <span class="highlight-seg-icon" aria-hidden="true" hidden>🪔</span>
          <span id="highlight-off-name">Off</span>
        </button>
      </div>
    </div>
  `
}

/**
 * Paint the row in place. The held segment shows the multiplier the data panel
 * shows: the highlight's factor with the lantern's share, scaled by incoming
 * highlight debuffs. Once the lantern is unlocked, releasing is what charges
 * it, so the release segment becomes 🪔 Charge and the meter appears.
 */
function syncHighlightRow(
  root: ParentNode,
  state: Readonly<GameState>,
  modeDef: ModeDefinition,
): void {
  const row = root.querySelector<HTMLElement>(`#${HIGHLIGHT_ROW_ID}`)
  if (!row) return
  const current = readHighlight(state.player)
  const factor = getHighlightMultiplier(state.player, modeDef)
  const multiplier = debuffedHighlightFactor(factor, state.debuffs)

  for (const key of modeDef.resources) {
    const segment = row.querySelector(`#${segmentId(key)}`)
    const mult = segment?.querySelector<HTMLElement>('.highlight-mult')
    if (!segment || !mult) continue
    const held = key === current
    segment.setAttribute('aria-pressed', String(held))
    mult.hidden = !held
    if (held) {
      mult.textContent = `×${formatMultiplier(multiplier)}`
      mult.classList.toggle('debuffed', multiplier < factor)
    }
  }

  const lantern = isHighlightBatteryActive(state.player, modeDef)
  const off = row.querySelector<HTMLElement>(`#${OFF_SEGMENT_ID}`)
  const offIcon = off?.querySelector<HTMLElement>('.highlight-seg-icon')
  const offName = off?.querySelector<HTMLElement>('#highlight-off-name')
  if (off && offIcon && offName) {
    off.setAttribute('aria-pressed', String(current === null))
    off.title = lantern ? 'Highlight nothing to charge the lantern' : 'Highlight nothing'
    offIcon.hidden = !lantern
    offName.textContent = lantern ? 'Charge' : 'Off'
  }

  const bar = row.querySelector(`#${BATTERY_BAR_ID}`)
  if (lantern && !bar) row.insertAdjacentHTML('beforeend', renderBatteryBar(state))
  else if (!lantern && bar) bar.remove()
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

/** Attach the highlight segments' listeners, if the row is in the DOM. */
function bindHighlightSwitch(modeDef: ModeDefinition): void {
  const bindSegment = (id: string, target: string | null): void => {
    document.getElementById(id)?.addEventListener('click', (e) => {
      setHighlight(target)
      // A pointer click drops focus, so a later Space or Enter can't press this segment again.
      if (e.detail > 0) (e.currentTarget as HTMLElement).blur()
    })
  }
  for (const key of modeDef.resources) bindSegment(segmentId(key), key)
  bindSegment(OFF_SEGMENT_ID, null)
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
    syncHighlightRow(container, state, getModeDefinition(state.mode!))
  },

  bind(state) {
    const modeDef = getModeDefinition(state.mode!)
    bindHighlightSwitch(modeDef)
    bindClickRow(modeDef)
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
      bindHighlightSwitch(modeDef)
    syncHighlightRow(highlightSlot, state, modeDef)
    // Re-anchors the extrapolation from this snapshot and (re)starts its rAF loop.
    syncBatteryBar(state)
  },
}
