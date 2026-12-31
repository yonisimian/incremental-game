import type { Panel } from '../panels.js'
import type { GameState } from '../../game.js'
import { doClick, getClickTarget, setClickTarget, setHighlight } from '../../game.js'
import { CLICK_BUTTON_ID, getClickLayout } from '../click-layout.js'
import { countdownSpan } from '../counters.js'
import { formatMultiplier } from '../format-number.js'
import { escapeAttr } from '../helpers.js'
import { boundKeyLabel } from '../key-map.js'
import { formatModifierValue, modifierTargetLabel } from '../modifier-label.js'
import {
  activeHighlightSurges,
  activeSellSurges,
  debuffedHighlightFactor,
  getHighlightMultiplier,
  getModeDefinition,
  getModeFlavor,
  getResourceIcon,
  getResourceName,
  getUpgradeName,
  isClickUnlocked,
  isHighlightActive,
  isHighlightBatteryActive,
  isHighlightOnClicks,
  readGameSec,
  readHighlight,
} from '@game/shared'
import type { ModeDefinition } from '@game/shared'
import { BATTERY_BAR_ID, renderBatteryBar, syncBatteryBar } from './battery-bar.js'
import { syncAutoClickVfx } from './auto-click-vfx.js'

// ─── Play Panel ────────────────────────────────────────────────
//
// Three fixed slots, in order: the click controls, then the highlight row (a
// segmented switch with the lantern meter under it), each under a small title,
// then the sell-surge line. Each slot fills when its gate opens and empties when
// it closes, so what unlocks first never changes where anything sits.
//
// The click controls follow the player's click layout setting: one card per
// resource, or one click button with the resource buttons on its left.

const CLICK_SLOT_ID = 'play-click-slot'
const CLICK_ROW_ID = 'click-row'
const HIGHLIGHT_SLOT_ID = 'play-highlight-slot'
const HIGHLIGHT_ROW_ID = 'highlight-row'
const HIGHLIGHT_NOTE_ID = 'highlight-on-clicks'
const OFF_SEGMENT_ID = 'highlight-seg-off'
const SURGE_ID = 'highlight-surge'
const SELL_SURGE_SLOT_ID = 'play-sell-surge-slot'

const segmentId = (key: string): string => `highlight-seg-${key}`

/** The click controls under their title in the chosen layout, or '' while clicking is locked. */
function renderClickControls(state: Readonly<GameState>): string {
  const modeDef = getModeDefinition(state.mode!)
  if (!isClickUnlocked(state.player, modeDef)) return ''
  return getClickLayout() === 'button' ? renderClickRow(modeDef) : renderClickCards(modeDef)
}

/** The click key's badge (Space by default), or nothing when it's unbound. */
function clickKeyBadge(hidden = false): string {
  const key = boundKeyLabel('click')
  return key
    ? `<kbd class="click-card-hotkey" aria-hidden="true"${hidden ? ' hidden' : ''}>${escapeAttr(key)}</kbd>`
    : ''
}

/** One card per resource; the click key's badge sits on the one it clicks. */
function renderClickCards(modeDef: ModeDefinition): string {
  const flavor = getModeFlavor(modeDef)

  const clickTarget = getClickTarget(modeDef)
  // The click hotkey clicks one resource at a time; another key cycles which
  // one. Show the click badge on the active target, and the cycle hint only
  // when there's a choice.
  const cycleKey = modeDef.resources.length > 1 ? boundKeyLabel('clickTarget') : null

  const cards = modeDef.resources
    .map((key) => {
      const isTarget = key === clickTarget
      return `
      <button class="click-card" id="click-btn-${key}">
        ${clickKeyBadge(!isTarget)}
        <span class="click-card-emoji" aria-hidden="true">${getResourceIcon(flavor, key)}</span>
        <span class="sr-only">Click for </span><span class="click-card-name">${getResourceName(flavor, key)}</span>
      </button>`
    })
    .join('')

  return `<h3 class="play-slot-title">Clicking</h3><div class="click-cards">${cycleKey ? `<kbd class="click-cards-hotkey" aria-hidden="true">${escapeAttr(cycleKey)} to switch</kbd>` : ''}${cards}</div>`
}

/**
 * One click button for the chosen resource, and to its left a small button per
 * resource that chooses it. The click key clicks and the cycle key cycles the
 * choice; with one resource there is nothing to choose, so the small buttons
 * are left out.
 */
function renderClickRow(modeDef: ModeDefinition): string {
  const flavor = getModeFlavor(modeDef)
  const target = getClickTarget(modeDef)

  const picks = modeDef.resources
    .map((key) => {
      const name = getResourceName(flavor, key)
      const selected = key === target
      return `<button type="button" class="click-pick${selected ? ' selected' : ''}" id="click-pick-${key}" aria-pressed="${selected}" aria-label="${escapeAttr(name)}" title="${escapeAttr(`Choose ${name}`)}">${getResourceIcon(flavor, key)}</button>`
    })
    .join('')
  const cycleKey = boundKeyLabel('clickTarget')
  const cycleBadge = cycleKey
    ? `<kbd class="click-picker-hotkey" aria-hidden="true">${escapeAttr(cycleKey)}</kbd>`
    : ''
  const picker =
    modeDef.resources.length > 1
      ? `<div class="click-picker" role="group" aria-label="Resource to click">${picks}${cycleBadge}</div>`
      : ''

  return `<h3 class="play-slot-title">Clicking</h3><div class="click-row" id="${CLICK_ROW_ID}">${picker}<button type="button" class="click-card" id="${CLICK_BUTTON_ID}">${clickKeyBadge()}<span class="click-card-emoji" id="click-btn-icon" aria-hidden="true">${getResourceIcon(flavor, target)}</span><span class="sr-only">Click for </span><span class="click-card-name" id="click-btn-name">${getResourceName(flavor, target)}</span></button></div>`
}

/**
 * Paint the click controls for the current target: in the cards layout, which
 * card carries the click key's badge; in the button layout, the button's icon and
 * name and which small button is on.
 */
function syncClickControls(modeDef: ModeDefinition): void {
  const target = getClickTarget(modeDef)
  if (!document.getElementById(CLICK_ROW_ID)) {
    for (const key of modeDef.resources) {
      const badge = document.querySelector<HTMLElement>(`#click-btn-${key} .click-card-hotkey`)
      if (badge) badge.hidden = key !== target
    }
    return
  }
  const flavor = getModeFlavor(modeDef)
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
 * paints which one is held, the multiplier and the lantern. While the highlight
 * boosts every click there is nothing to pick, so a note takes the switch's place.
 */
function renderHighlightRow(state: Readonly<GameState>): string {
  const modeDef = getModeDefinition(state.mode!)
  if (!isHighlightActive(state.player, modeDef)) return ''
  if (isHighlightOnClicks(state.player, modeDef)) {
    return `<h3 class="play-slot-title">Highlight</h3><p class="highlight-note" id="${HIGHLIGHT_NOTE_ID}">👆 Boosts every click <span class="highlight-mult"></span></p><p class="highlight-surge" id="${SURGE_ID}" hidden></p>`
  }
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
      <p class="highlight-surge" id="${SURGE_ID}" hidden></p>
    </div>
  `
}

/**
 * Paint the row in place. The held segment (or the note, while the highlight
 * boosts every click) shows the multiplier the data panel shows: the highlight's
 * factor with the lantern's share, scaled by incoming highlight debuffs. Once the
 * lantern is unlocked, releasing is what charges it, so the release segment
 * becomes 🪔 Charge and the meter appears.
 */
function syncHighlightRow(
  root: ParentNode,
  state: Readonly<GameState>,
  modeDef: ModeDefinition,
): void {
  const factor = getHighlightMultiplier(state.player, modeDef)
  const multiplier = debuffedHighlightFactor(factor, state.debuffs)
  const paint = (el: HTMLElement): void => {
    el.textContent = `×${formatMultiplier(multiplier)}`
    el.classList.toggle('debuffed', multiplier < factor)
  }

  const note = root.querySelector<HTMLElement>(`#${HIGHLIGHT_NOTE_ID} .highlight-mult`)
  if (note) {
    paint(note)
    syncSurge(root, state, modeDef, false)
    return
  }

  const row = root.querySelector<HTMLElement>(`#${HIGHLIGHT_ROW_ID}`)
  if (!row) return
  const current = readHighlight(state.player)

  for (const key of modeDef.resources) {
    const segment = row.querySelector(`#${segmentId(key)}`)
    const mult = segment?.querySelector<HTMLElement>('.highlight-mult')
    if (!segment || !mult) continue
    const held = key === current
    segment.setAttribute('aria-pressed', String(held))
    mult.hidden = !held
    if (held) paint(mult)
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

  // The meter sits right under the switch it drains with, above the surge line.
  const bar = row.querySelector(`#${BATTERY_BAR_ID}`)
  const switchEl = row.querySelector('.highlight-switch')
  if (lantern && !bar) switchEl?.insertAdjacentHTML('afterend', renderBatteryBar(state))
  else if (!lantern && bar) bar.remove()

  syncSurge(row, state, modeDef, current === null)
}

/**
 * The surge line under the switch: each open surge window (a bought Flare)
 * with its factor and a countdown the counters painter ticks every frame. It
 * stays while the highlight is released — the window runs out regardless —
 * but dims, since the factor lands nowhere until a resource is held. Rewritten
 * only when the set of windows changes, so the painter's text is not reset.
 */
function syncSurge(
  root: ParentNode,
  state: Readonly<GameState>,
  modeDef: ModeDefinition,
  released: boolean,
): void {
  const line = root.querySelector<HTMLElement>(`#${SURGE_ID}`)
  if (!line) return
  const surges = activeHighlightSurges(state.player, modeDef)
  line.hidden = surges.length === 0
  line.classList.toggle('idle', released)
  line.title = released ? 'Highlight a resource to use it: the timer keeps running' : ''
  const key = surges.map((s) => `${s.clock}:${s.factor}:${s.endsAtSec}`).join('|')
  if (line.dataset.surges === key) return
  line.dataset.surges = key
  const flavor = getModeFlavor(modeDef)
  const gameSec = readGameSec(state.player)
  line.innerHTML = surges
    .map((s) =>
      countdownSpan(
        {
          template: `${getUpgradeName(flavor, s.clock)} ×${formatMultiplier(s.factor)} · {}s`,
          untilSec: s.endsAtSec,
        },
        gameSec,
      ),
    )
    .join('')
}

/**
 * The sell-surge line: each held surge with a window open, its bonus at the
 * current stacks, and a countdown to the next stack dropping. Rewritten only
 * when a surge's stacks or next drop change, so the painter's text is not reset.
 */
function syncSellSurge(
  slot: HTMLElement,
  state: Readonly<GameState>,
  modeDef: ModeDefinition,
): void {
  const surges = activeSellSurges(state.player, modeDef)
  const key = surges.map((s) => `${s.field}:${s.stacks}:${s.nextDropSec}`).join('|')
  if (slot.dataset.surges === key) return
  slot.dataset.surges = key
  if (surges.length === 0) {
    slot.innerHTML = ''
    return
  }
  const flavor = getModeFlavor(modeDef)
  const gameSec = readGameSec(state.player)
  const spans = surges
    .map((s) =>
      countdownSpan(
        {
          template: `💸 ${modifierTargetLabel(s.field, modeDef, flavor)} ${formatModifierValue(s)} · {}s`,
          untilSec: s.nextDropSec,
        },
        gameSec,
      ),
    )
    .join('')
  slot.innerHTML = `<p class="highlight-surge" title="Each generator sold adds a step for a while">${spans}</p>`
}

function renderPlayContent(state: Readonly<GameState>): string {
  // The slots are the panel's stable anchors: the blocks inside them come and
  // go as their gates flip. No whitespace inside a slot, so an empty one
  // matches `:empty` and takes no room.
  return `
    <div class="play-content" id="play-content">
      <div class="play-slot" id="${CLICK_SLOT_ID}">${renderClickControls(state)}</div>
      <div class="play-slot" id="${HIGHLIGHT_SLOT_ID}">${renderHighlightRow(state)}</div>
      <div class="play-slot" id="${SELL_SURGE_SLOT_ID}"></div>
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

/** Attach the click controls' listeners, for whichever layout is in the DOM. */
function bindClickControls(modeDef: ModeDefinition): void {
  document.getElementById(CLICK_BUTTON_ID)?.addEventListener('click', () => {
    doClick()
  })
  for (const key of modeDef.resources) {
    document.getElementById(`click-btn-${key}`)?.addEventListener('click', () => {
      doClick(key)
    })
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
    const modeDef = getModeDefinition(state.mode!)
    syncHighlightRow(container, state, modeDef)
    const sellSlot = container.querySelector<HTMLElement>(`#${SELL_SURGE_SLOT_ID}`)
    if (sellSlot) syncSellSurge(sellSlot, state, modeDef)
  },

  bind(state) {
    const modeDef = getModeDefinition(state.mode!)
    bindHighlightSwitch(modeDef)
    bindClickControls(modeDef)
  },

  update(state) {
    const modeDef = getModeDefinition(state.mode!)
    const clickSlot = document.getElementById(CLICK_SLOT_ID)
    const highlightSlot = document.getElementById(HIGHLIGHT_SLOT_ID)
    if (!clickSlot || !highlightSlot) return

    // Click controls: present only while clicking is unlocked, in the chosen
    // layout. Changing the layout mid-match (from the Settings panel) empties
    // the slot so it refills in the new one.
    const isRow = clickSlot.querySelector(`#${CLICK_ROW_ID}`) !== null
    if (clickSlot.firstElementChild && isRow !== (getClickLayout() === 'button'))
      clickSlot.innerHTML = ''
    if (
      syncSlot(clickSlot, isClickUnlocked(state.player, modeDef), () => renderClickControls(state))
    )
      bindClickControls(modeDef)
    syncClickControls(modeDef)

    // Highlight row: present only while highlighting is unlocked; the meter
    // inside it follows the battery's own gate. Guiding Hand swaps the switch
    // for the note, and back if the server refuses the predicted purchase.
    const hasNote = highlightSlot.querySelector(`#${HIGHLIGHT_NOTE_ID}`) !== null
    if (highlightSlot.firstElementChild && hasNote !== isHighlightOnClicks(state.player, modeDef))
      highlightSlot.innerHTML = ''
    if (
      syncSlot(highlightSlot, isHighlightActive(state.player, modeDef), () =>
        renderHighlightRow(state),
      )
    )
      bindHighlightSwitch(modeDef)
    syncHighlightRow(highlightSlot, state, modeDef)
    const sellSlot = document.getElementById(SELL_SURGE_SLOT_ID)
    if (sellSlot) syncSellSurge(sellSlot, state, modeDef)
    // Re-anchors the extrapolation from this snapshot and (re)starts its rAF loop.
    syncBatteryBar(state)
    // A partner's auto-click pact plays its clicks on the cards.
    syncAutoClickVfx(state)
  },
}
