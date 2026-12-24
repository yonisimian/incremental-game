import type { Panel } from '../panels.js'
import type { GameState } from '../../game.js'
import { doClick, getClickTarget, setHighlight } from '../../game.js'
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
  isHighlightOnClicks,
  readHighlight,
} from '@game/shared'
import type { ModeDefinition } from '@game/shared'
import { BATTERY_BAR_ID, renderBatteryBar, syncBatteryBar } from './battery-bar.js'

// ─── Play Panel ────────────────────────────────────────────────
//
// Two fixed slots, in order: the click cards, then the highlight row (a
// segmented switch with the lantern meter under it), each under a small title.
// Each slot fills when its gate opens and empties when it closes, so what
// unlocks first never changes where anything sits.

const CLICK_SLOT_ID = 'play-click-slot'
const HIGHLIGHT_SLOT_ID = 'play-highlight-slot'
const HIGHLIGHT_ROW_ID = 'highlight-row'
const OFF_SEGMENT_ID = 'highlight-seg-off'

const segmentId = (key: string): string => `highlight-seg-${key}`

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
        <span class="click-card-mult" hidden></span>
        <span class="click-card-emoji" aria-hidden="true">${getResourceIcon(flavor, key)}</span>
        <span class="sr-only">Click for </span><span class="click-card-name">${getResourceName(flavor, key)}</span>
      </button>`
    })
    .join('')

  return `<h3 class="play-slot-title">Clicking</h3><div class="click-cards">${showCycleHint ? '<kbd class="click-cards-hotkey" aria-hidden="true">Z to switch</kbd>' : ''}${cards}</div>`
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
 * The multiplier the highlight is worth right now (the data panel's figure): its
 * factor with the lantern's share, then scaled by incoming highlight debuffs.
 */
function highlightFactors(
  state: Readonly<GameState>,
  modeDef: ModeDefinition,
): { factor: number; multiplier: number } {
  const factor = getHighlightMultiplier(state.player, modeDef)
  return { factor, multiplier: debuffedHighlightFactor(factor, state.debuffs) }
}

/**
 * Paint the row in place. The held segment shows the multiplier the data panel
 * shows (see {@link highlightFactors}), marked 👆 while the highlight boosts
 * clicks rather than production. Once the lantern is unlocked, releasing is what
 * charges it, so the release segment becomes 🪔 Charge and the meter appears.
 */
function syncHighlightRow(
  root: ParentNode,
  state: Readonly<GameState>,
  modeDef: ModeDefinition,
): void {
  const row = root.querySelector<HTMLElement>(`#${HIGHLIGHT_ROW_ID}`)
  if (!row) return
  const current = readHighlight(state.player)
  const { factor, multiplier } = highlightFactors(state, modeDef)
  const onClicks = isHighlightOnClicks(state.player, modeDef)

  for (const key of modeDef.resources) {
    const segment = row.querySelector(`#${segmentId(key)}`)
    const mult = segment?.querySelector<HTMLElement>('.highlight-mult')
    if (!segment || !mult) continue
    const held = key === current
    segment.setAttribute('aria-pressed', String(held))
    mult.hidden = !held
    if (held) {
      mult.textContent = `×${formatMultiplier(multiplier)}${onClicks ? ' 👆' : ''}`
      mult.title = onClicks ? 'Boosts your clicks on it' : 'Boosts its production'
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
      <div class="play-slot" id="${CLICK_SLOT_ID}">${renderClickButtons(state)}</div>
      <div class="play-slot" id="${HIGHLIGHT_SLOT_ID}">${renderHighlightRow(state)}</div>
    </div>
  `
}

/**
 * Paint the click cards' highlight badge: while the highlight boosts clicks, the
 * highlighted resource's card shows the multiplier its clicks get; every other
 * card (and every card while the highlight boosts production) shows none.
 */
function syncClickCards(
  root: ParentNode,
  state: Readonly<GameState>,
  modeDef: ModeDefinition,
): void {
  const onClicks = isHighlightOnClicks(state.player, modeDef)
  const current = onClicks ? readHighlight(state.player) : null
  const { factor, multiplier } = highlightFactors(state, modeDef)
  for (const key of modeDef.resources) {
    const badge = root.querySelector<HTMLElement>(`#click-btn-${key} .click-card-mult`)
    if (!badge) continue
    badge.hidden = key !== current
    if (key === current) {
      badge.textContent = `×${formatMultiplier(multiplier)}`
      badge.classList.toggle('debuffed', multiplier < factor)
    }
  }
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
    const modeDef = getModeDefinition(state.mode!)
    syncClickCards(container, state, modeDef)
    syncHighlightRow(container, state, modeDef)
  },

  bind(state) {
    const modeDef = getModeDefinition(state.mode!)
    bindHighlightSwitch(modeDef)
    bindClickCards(modeDef)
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
      syncClickCards(clickSlot, state, modeDef)
    }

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
