import {
  doClick,
  cycleHighlight,
  cycleClickTarget,
  getState,
  togglePause,
  cancelQueue,
  leaveBrowse,
  resignMatch,
} from '../game.js'
import { switchToPanel, switchToPanelRelative } from './panels.js'
import { SETTINGS_PANEL_INDEX } from './mode-ui.js'
import { isUpgradeDetailOpen, closeUpgradeDetail } from './upgrade-detail.js'
import { topModal } from './modal.js'
import { isDiagnosticsOn, setDiagnosticsOn } from './perf-overlay.js'
import {
  type ActionId,
  actionFor,
  bindingOf,
  keyLabel,
  keyParts,
  tabAction,
  tabIndexOf,
} from './key-map.js'
import { getModeDefinition, isClickUnlocked } from '@game/shared'

interface HotkeyHelpRow {
  keys: readonly string[]
  does: string
}

/**
 * The play screen's shortcut list (its wide-screen Keys rail), from the
 * player's own key map. Unbound actions are left out.
 */
export function hotkeyHelp(vsBot: boolean): HotkeyHelpRow[] {
  const rows: HotkeyHelpRow[] = []
  const row = (id: ActionId, does: string): void => {
    const key = bindingOf(id)
    if (key) rows.push({ keys: keyParts(key), does })
  }
  row('click', 'Click')
  row('clickTarget', 'Change what you click')
  row('highlight', 'Move the highlight')
  if (tabsOnDigits()) rows.push({ keys: ['1…0'], does: 'Open a tab' })
  else for (let i = 0; i < 10; i++) row(tabAction(i), `Open tab ${i + 1}`)
  const prev = bindingOf('prevTab')
  const next = bindingOf('nextTab')
  if (prev && next) {
    rows.push({ keys: [keyLabel(prev), keyLabel(next)], does: 'Previous / next tab' })
  } else {
    row('prevTab', 'Previous tab')
    row('nextTab', 'Next tab')
  }
  row('zoomOut', 'Zoom out to the whole map')
  if (vsBot) row('pause', 'Pause')
  rows.push({ keys: ['Esc'], does: 'Settings, then Resign' })
  return rows
}

/** Whether the ten tabs sit on 1…0 with no modifiers, so one row says it all. */
function tabsOnDigits(): boolean {
  for (let i = 0; i < 10; i++) {
    const key = bindingOf(tabAction(i))
    if (!key || key.ctrl || key.alt || key.shift || key.code !== `Digit${(i + 1) % 10}`)
      return false
  }
  return true
}

/** Register global keyboard shortcuts. Call once at startup. */
export function initHotkeys(): void {
  // Block Tab from cycling focus on all screens — this is a game, not a form.
  // Must be registered unconditionally (even on touch devices) so Tab never
  // moves focus to arbitrary buttons/links.
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Tab') e.preventDefault()
  })

  if (window.matchMedia('(pointer: coarse)').matches) return

  document.addEventListener('keydown', (e) => {
    const state = getState()

    // Don't intercept keystrokes while typing in an input
    const target = e.target as HTMLElement
    if (isTextEntry(target)) return

    // ── Escape — context-sensitive settings/resign/back (screen-agnostic) ──
    if (e.key === 'Escape') {
      // An open upgrade-detail popup takes priority — close it first, and only
      // it: a dialog it sits in (the tree reader) has its own Escape listener,
      // registered after this one.
      if (isUpgradeDetailOpen()) {
        closeUpgradeDetail()
        e.stopImmediatePropagation()
        return
      }
      if (state.screen === 'playing') {
        // Resign lives in the Settings panel, behind a confirm — Escape only gets you there.
        // Tab is blocked game-wide, so a second Escape (Settings already open) focuses
        // Resign itself: Enter then arms and confirms it without a mouse.
        const resignBtn = document.getElementById('resign-btn')
        if (resignBtn) {
          resignBtn.focus()
        } else {
          switchToPanel(SETTINGS_PANEL_INDEX)
          document.getElementById(`tab-${SETTINGS_PANEL_INDEX}`)?.focus()
        }
      } else if (state.screen === 'countdown') {
        resignMatch()
      } else if (state.screen === 'waiting' || state.screen === 'room') {
        cancelQueue()
      } else if (state.screen === 'browse') {
        leaveBrowse()
      }
      return
    }

    // Everything else is the player's key map. Meta never matches: Cmd belongs
    // to the browser and the OS. A key no action holds is left alone.
    const action = actionFor(e)
    if (!action) return

    // A focused slider keeps the keys that move it.
    if ((target as HTMLInputElement).type === 'range' && SLIDER_KEYS.has(e.code)) return

    // ── Diagnostics overlay — every screen ──
    if (action === 'diagnostics') {
      e.preventDefault()
      if (!e.repeat) setDiagnosticsOn(!isDiagnosticsOn())
      return
    }

    // ── Zoom out — back out to the whole upgrade map, like its ⤢ button ──
    // The map in front: the tree reader's when a dialog is open, else the
    // in-game panel's. Only while the button shows (zoomed in), and not under
    // a popup.
    if (action === 'zoomOut') {
      const scope = topModal() ?? document.getElementById('panel-container')
      const overview = scope?.querySelector<HTMLElement>(
        '.tree-viewport.zoomed-in .tree-overview-btn',
      )
      if (overview && !isUpgradeDetailOpen()) {
        e.preventDefault()
        // A held key would restart the flight every repeat.
        if (!e.repeat) overview.click()
      }
      return
    }

    // Everything below requires the playing screen
    if (state.screen !== 'playing' || !state.mode) return

    // ── Pause / resume — bot matches only ──
    if (action === 'pause') {
      if (!state.vsBot) return
      e.preventDefault()
      if (!e.repeat) togglePause()
      return
    }

    // ── Open a tab: 1…9 → panels 0…8, 0 → panel 9 (Settings) by default ──
    const tab = tabIndexOf(action)
    if (tab !== null) {
      e.preventDefault()
      if (!e.repeat) switchToPanel(tab)
      return
    }

    // The tab grid handles its own keys (Space activates a tab, arrows move
    // focus), so the actions below leave it alone.
    if (target.closest('#tab-grid') !== null) return

    switch (action) {
      case 'prevTab':
      case 'nextTab':
        e.preventDefault()
        switchToPanelRelative(action === 'prevTab' ? -1 : 1)
        return
      case 'click':
        if (!isClickUnlocked(state.player, getModeDefinition(state.mode))) return
        e.preventDefault() // a Space must not scroll the page
        // Require discrete presses — ignore OS key-repeat from holding the key.
        if (!e.repeat) doClick()
        return
      case 'clickTarget':
        // Cycle which resource the click hotkey clicks.
        if (e.repeat || !isClickUnlocked(state.player, getModeDefinition(state.mode))) return
        e.preventDefault()
        cycleClickTarget()
        return
      case 'highlight':
        // The same step as the Play panel's highlight button.
        e.preventDefault()
        cycleHighlight()
        return
    }
  })
}

/** Keys a focused range input uses to move its thumb. */
const SLIDER_KEYS = new Set([
  'ArrowLeft',
  'ArrowRight',
  'ArrowUp',
  'ArrowDown',
  'PageUp',
  'PageDown',
  'Home',
  'End',
])

const NON_TEXT_INPUT_TYPES = new Set(['range', 'checkbox', 'radio', 'button', 'submit', 'reset'])

/**
 * Whether `el` takes typed text, so hotkeys must leave its keystrokes alone.
 * Sliders, checkboxes and the like don't — a focused volume slider must not
 * swallow Space or Escape.
 */
function isTextEntry(el: HTMLElement): boolean {
  if (el.tagName === 'TEXTAREA' || el.isContentEditable) return true
  return el.tagName === 'INPUT' && !NON_TEXT_INPUT_TYPES.has((el as HTMLInputElement).type)
}
