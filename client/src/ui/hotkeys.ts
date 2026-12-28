import {
  doClick,
  doBuy,
  cycleHighlight,
  cycleClickTarget,
  getState,
  togglePause,
  cancelQueue,
  leaveBrowse,
  resignMatch,
} from '../game.js'
import { canBuy } from './helpers.js'
import { switchToPanel, switchToPanelRelative } from './panels.js'
import { SETTINGS_PANEL_INDEX } from './mode-ui.js'
import { isUpgradeDetailOpen, closeUpgradeDetail } from './upgrade-detail.js'
import { topModal } from './modal.js'
import {
  getModeDefinition,
  getUpgradeCostTotal,
  upgradeCostFactors,
  isClickUnlocked,
} from '@game/shared'

/** The play screen's shortcut list (its wide-screen Keys rail). Keep in step with the handler below. */
export const HOTKEY_HELP: readonly { keys: readonly string[]; does: string; botOnly?: true }[] = [
  { keys: ['Space'], does: 'Click' },
  { keys: ['Z'], does: 'Change what Space clicks' },
  { keys: ['Tab'], does: 'Move the highlight' },
  { keys: ['C'], does: 'Buy every upgrade you can afford' },
  { keys: ['Ctrl', '1…0'], does: 'Open a tab' },
  { keys: ['Ctrl', '← →'], does: 'Previous / next tab' },
  { keys: ['Backspace'], does: 'Zoom out to the whole map' },
  { keys: ['P'], does: 'Pause', botOnly: true },
  { keys: ['Esc'], does: 'Settings, then Resign' },
]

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

    // Pause / resume hotkey (bot matches only).
    if (e.key.toLowerCase() === 'p' && state.screen === 'playing' && state.mode && state.vsBot) {
      e.preventDefault()
      togglePause()
      return
    }

    // Backspace — back out to the whole upgrade map, like its ⤢ button. The map
    // in front: the tree reader's when a dialog is open, else the in-game
    // panel's. Only while the button shows (zoomed in), and not under a popup.
    if (e.key === 'Backspace' && !e.ctrlKey && !e.metaKey && !e.altKey) {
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

    const modeDef = getModeDefinition(state.mode)

    // ── Ctrl + digit/arrow — panel switching ──
    // Only intercept Ctrl (not Cmd/Meta on Mac — let macOS shortcuts pass through)
    if (e.ctrlKey && !e.metaKey) {
      // Ctrl+1…9 → panels 0…8, Ctrl+0 → panel 9
      if (e.key >= '0' && e.key <= '9') {
        e.preventDefault()
        const index = e.key === '0' ? 9 : Number(e.key) - 1
        switchToPanel(index)
        return
      }
      // Ctrl+ArrowLeft/Right → prev/next panel
      if (e.key === 'ArrowLeft') {
        e.preventDefault()
        switchToPanelRelative(-1)
        return
      }
      if (e.key === 'ArrowRight') {
        e.preventDefault()
        switchToPanelRelative(1)
        return
      }
      // Don't intercept other Ctrl shortcuts (Ctrl+R, Ctrl+W, etc.)
      return
    }

    // Don't intercept Meta/Alt combos
    if (e.metaKey || e.altKey) return

    // Let the tab grid handle its own keyboard events (Space activates tab, arrows navigate)
    const inTabGrid = target.closest('#tab-grid') !== null

    // Space — click (clicks-enabled modes), unless focus is inside the tab grid
    if (e.key === ' ' || e.code === 'Space') {
      if (inTabGrid || !isClickUnlocked(state.player, modeDef)) return
      e.preventDefault() // prevent page scroll
      // Require discrete presses — ignore OS key-repeat from holding Space.
      if (e.repeat) return
      doClick()
      return
    }

    // Z — cycle which resource the Space hotkey clicks (clicks-enabled modes)
    if (e.key === 'z' || e.key === 'Z') {
      if (inTabGrid || e.repeat || !isClickUnlocked(state.player, modeDef)) return
      cycleClickTarget()
      return
    }

    // Tab — cycle the highlight (the same step as the Play panel's highlight
    // button), unless focus is inside the tab grid
    if (e.key === 'Tab') {
      if (!inTabGrid) cycleHighlight()
      return
    }

    // C — buy all buyable upgrades (cheapest first); skips locked & one-shot-owned
    if (e.key === 'c' || e.key === 'C') {
      const buyable = state.upgrades
        .filter((u) => canBuy(state, u))
        .sort(
          (a, b) =>
            getUpgradeCostTotal(
              a,
              state.player.upgrades[a.id] ?? 0,
              upgradeCostFactors(state.player, modeDef, a.id),
            ) -
            getUpgradeCostTotal(
              b,
              state.player.upgrades[b.id] ?? 0,
              upgradeCostFactors(state.player, modeDef, b.id),
            ),
        )
      for (const u of buyable) doBuy(u.id)
      return
    }
  })
}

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
