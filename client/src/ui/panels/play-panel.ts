import type { Panel } from '../panels.js'
import type { GameState } from '../../game.js'
import {
  CLICK_CARD_ID,
  clickFaceId,
  doClick,
  getClickTarget,
  setClickTarget,
  setHighlight,
} from '../../game.js'
import { formatMultiplier } from '../format-number.js'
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
// Two fixed slots, in order: the click key (a face per resource), then the
// highlight row (a segmented switch with the lantern meter under it), each
// under a small title. Each slot fills when its gate opens and empties when it
// closes, so what unlocks first never changes where anything sits.

const CLICK_SLOT_ID = 'play-click-slot'
const CLICK_ROW_ID = 'click-row'
const HIGHLIGHT_SLOT_ID = 'play-highlight-slot'
const HIGHLIGHT_ROW_ID = 'highlight-row'
const OFF_SEGMENT_ID = 'highlight-seg-off'

const segmentId = (key: string): string => `highlight-seg-${key}`

/**
 * The click key under its title, or '' while clicking is locked: one raised key
 * with a face per resource. A face clicks its resource and becomes the Space
 * target; {@link syncClickKey} lights the target face. Z cycles the target, so
 * its hint shows only when there is more than one face.
 */
function renderClickKey(state: Readonly<GameState>): string {
  const modeDef = getModeDefinition(state.mode!)
  if (!isClickUnlocked(state.player, modeDef)) return ''
  const flavor = getModeFlavor(modeDef)

  const faces = modeDef.resources
    .map(
      (key) => `
        <button type="button" class="click-face" id="${clickFaceId(key)}">
          <kbd class="click-face-hotkey" aria-hidden="true">Space</kbd>
          <span class="click-face-emoji" aria-hidden="true">${getResourceIcon(flavor, key)}</span>
          <span class="sr-only">Click for </span><span class="click-face-name">${getResourceName(flavor, key)}</span>
        </button>`,
    )
    .join('')
  const cycleHint =
    modeDef.resources.length > 1 ? '<kbd class="click-card-hotkey" aria-hidden="true">Z</kbd>' : ''

  return `
    <h3 class="play-slot-title">Clicking</h3>
    <div class="click-row" id="${CLICK_ROW_ID}">
      <div class="click-card" id="${CLICK_CARD_ID}" role="group" aria-label="Click">
        ${cycleHint}${faces}
      </div>
    </div>
  `
}

/** Light the face that Space clicks. */
function syncClickKey(modeDef: ModeDefinition): void {
  const target = getClickTarget(modeDef)
  for (const key of modeDef.resources) {
    const face = document.getElementById(clickFaceId(key))
    if (!face) continue
    face.classList.toggle('target', key === target)
    if (key === target) face.setAttribute('aria-keyshortcuts', 'Space')
    else face.removeAttribute('aria-keyshortcuts')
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
      <div class="play-slot" id="${CLICK_SLOT_ID}">${renderClickKey(state)}</div>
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

/** Attach the click key's listeners, if the key is in the DOM. */
function bindClickKey(modeDef: ModeDefinition): void {
  for (const key of modeDef.resources) {
    document.getElementById(clickFaceId(key))?.addEventListener('click', () => {
      setClickTarget(key)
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
    const modeDef = getModeDefinition(state.mode!)
    syncClickKey(modeDef)
    syncHighlightRow(container, state, modeDef)
  },

  bind(state) {
    const modeDef = getModeDefinition(state.mode!)
    bindHighlightSwitch(modeDef)
    bindClickKey(modeDef)
  },

  update(state) {
    const modeDef = getModeDefinition(state.mode!)
    const clickSlot = document.getElementById(CLICK_SLOT_ID)
    const highlightSlot = document.getElementById(HIGHLIGHT_SLOT_ID)
    if (!clickSlot || !highlightSlot) return

    // Click key: present only while clicking is unlocked.
    if (syncSlot(clickSlot, isClickUnlocked(state.player, modeDef), () => renderClickKey(state)))
      bindClickKey(modeDef)
    syncClickKey(modeDef)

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
