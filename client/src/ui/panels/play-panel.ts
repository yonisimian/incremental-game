import type { Panel } from '../panels.js'
import type { GameState } from '../../game.js'
import { doClick, getClickTarget, setHighlight } from '../../game.js'
import { countdownSpan } from '../counters.js'
import { formatDecimal, formatMultiplier } from '../format-number.js'
import {
  activeHighlightSurges,
  activeSellSurges,
  ALL_GENERATORS_FIELD,
  ALL_RESOURCES_FIELD,
  debuffedHighlightFactor,
  getHighlightMultiplier,
  getModeDefinition,
  getModeFlavor,
  getGeneratorIcon,
  getResourceIcon,
  getResourceName,
  getUpgradeName,
  isClickUnlocked,
  isHighlightActive,
  isHighlightBatteryActive,
  readGameSec,
  readHighlight,
} from '@game/shared'
import type { ActiveSellSurge, ModeDefinition, ModeFlavor } from '@game/shared'
import { BATTERY_BAR_ID, renderBatteryBar, syncBatteryBar } from './battery-bar.js'
import { syncAutoClickVfx } from './auto-click-vfx.js'

// ─── Play Panel ────────────────────────────────────────────────
//
// Three fixed slots, in order: the click cards, then the highlight row (a
// segmented switch with the lantern meter under it), each under a small title,
// then the sell-surge line. Each slot fills when its gate opens and empties when
// it closes, so what unlocks first never changes where anything sits.

const CLICK_SLOT_ID = 'play-click-slot'
const HIGHLIGHT_SLOT_ID = 'play-highlight-slot'
const HIGHLIGHT_ROW_ID = 'highlight-row'
const OFF_SEGMENT_ID = 'highlight-seg-off'
const SURGE_ID = 'highlight-surge'
const SELL_SURGE_SLOT_ID = 'play-sell-surge-slot'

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
      <p class="highlight-surge" id="${SURGE_ID}" hidden></p>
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
  row: HTMLElement,
  state: Readonly<GameState>,
  modeDef: ModeDefinition,
  released: boolean,
): void {
  const line = row.querySelector<HTMLElement>(`#${SURGE_ID}`)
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

/** A pipeline field as a short label: `👆` for clicks, an icon for a resource or generator. */
function fieldLabel(flavor: ModeFlavor, modeDef: ModeDefinition, field: string): string {
  if (field === 'clickIncome') return '👆'
  if (field === ALL_RESOURCES_FIELD) return 'all'
  if (field === ALL_GENERATORS_FIELD) return 'all generators'
  if (modeDef.resources.includes(field)) return getResourceIcon(flavor, field)
  const base = /^b(\d+)$/u.exec(field)
  const baseResource = base ? modeDef.resources[Number(base[1])] : undefined
  if (baseResource !== undefined) return getResourceIcon(flavor, baseResource)
  return getGeneratorIcon(flavor, field)
}

/** One surge as `+3 👆` (adding), `+30% 🪵` (increased) or `×1.3 🪵` (multiplying). */
function surgeBonus(flavor: ModeFlavor, modeDef: ModeDefinition, s: ActiveSellSurge): string {
  const amount =
    s.stage === 'additive'
      ? `+${formatMultiplier(s.value)}`
      : s.stage === 'increased'
        ? `+${formatDecimal(s.value * 100, 1)}%`
        : `×${formatMultiplier(s.value)}`
  return `${amount} ${fieldLabel(flavor, modeDef, s.field)}`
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
        { template: `💸 ${surgeBonus(flavor, modeDef, s)} · {}s`, untilSec: s.nextDropSec },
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
      <div class="play-slot" id="${CLICK_SLOT_ID}">${renderClickButtons(state)}</div>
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
    syncHighlightRow(container, state, modeDef)
    const sellSlot = container.querySelector<HTMLElement>(`#${SELL_SURGE_SLOT_ID}`)
    if (sellSlot) syncSellSurge(sellSlot, state, modeDef)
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
    const sellSlot = document.getElementById(SELL_SURGE_SLOT_ID)
    if (sellSlot) syncSellSurge(sellSlot, state, modeDef)
    // Re-anchors the extrapolation from this snapshot and (re)starts its rAF loop.
    syncBatteryBar(state)
    // A partner's auto-click pact plays its clicks on the cards.
    syncAutoClickVfx(state)
  },
}
