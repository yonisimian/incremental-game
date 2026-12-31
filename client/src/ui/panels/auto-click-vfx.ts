/**
 * The click effects of automatic clicks — a partner's `partnerAutoClick` pact
 * (Drum Accord) and the player's own `autoClick` effects, summed — on the Play panel's click cards (or its one click button, in that click layout).
 *
 * The server credits those clicks continuously, a fraction of a click each tick,
 * and the client knows only their rate (the gift from
 * `STATE_UPDATE.incomingAutoClicksPerSec` every 500 ms, the player's own from
 * their state). So the effects are paced from the rate rather than from
 * events: while it is above zero, a timer plays one automatic click
 * ({@link spawnAutoClick}) every `1 / rate` seconds on the card of the resource
 * they land on, each showing one click's income. A snapshot at the same rate
 * keeps the running timer, so the cadence stays even across snapshots; a new
 * rate restarts it.
 *
 * While the clicks come, a cursor sits on that card ({@link showAutoClickCursor}),
 * tapping with each click, and moves with the card the clicks land on.
 *
 * Display only: the income itself arrives with the next snapshot, as it always
 * did. A gift's effects follow the server-confirmed rate, so they start and stop
 * up to one snapshot after the pact window opens or closes.
 */

import { collectAutoClicks, getModeDefinition } from '@game/shared'
import { getAutoClickTarget, getState, predictClickIncome } from '../../game.js'
import type { GameState } from '../../game.js'
import { hideAutoClickCursor, showAutoClickCursor, spawnAutoClick } from '../vfx/index.js'
import { clickAnchorId } from '../click-layout.js'

/** Past this rate the effects bundle clicks, so a big gift doesn't flood the card. */
export const MAX_AUTO_CLICK_EFFECTS_PER_SEC = 8

/** The clicks per second the running timer was started at; 0 when stopped. */
let rate = 0
let timer: ReturnType<typeof setInterval> | null = null

/**
 * Start, retime or stop the effects from the latest state, and put the cursor on
 * the card the clicks land on. Called from the Play panel's `update`, so it runs
 * on every `STATE_UPDATE` and every local action (a click moves the target).
 */
export function syncAutoClickVfx(state: Readonly<GameState>): void {
  const modeDef = state.mode ? getModeDefinition(state.mode) : null
  const clicksPerSec =
    state.paused || !modeDef
      ? 0
      : state.incomingAutoClicksPerSec + collectAutoClicks(state.player, modeDef)
  if (clicksPerSec <= 0 || !modeDef) {
    stopAutoClickVfx()
    return
  }
  showAutoClickCursor(clickAnchorId(getAutoClickTarget(modeDef)))
  if (timer !== null && clicksPerSec === rate) return
  // Retime without hiding the cursor, so a new rate doesn't make it blink.
  if (timer !== null) clearInterval(timer)
  rate = clicksPerSec
  timer = setInterval(playAutoClick, 1000 / Math.min(rate, MAX_AUTO_CLICK_EFFECTS_PER_SEC))
}

/** Stop the effects and take the cursor away. */
export function stopAutoClickVfx(): void {
  // The cursor is shown only while the timer runs.
  if (timer === null) return
  clearInterval(timer)
  timer = null
  rate = 0
  hideAutoClickCursor()
}

function playAutoClick(): void {
  // The click cards leaving the DOM (another panel, the round over, clicking
  // gone) is the panel's unmount signal, as for the battery bar: `Panel` has no
  // unmount hook. Coming back to the Play panel runs `update`, which restarts it.
  const state = getState()
  if (!state.mode || !document.querySelector('.click-card')) {
    stopAutoClickVfx()
    return
  }
  const target = getAutoClickTarget(getModeDefinition(state.mode))
  const anchor = clickAnchorId(target)
  const clicksPerEffect = rate / Math.min(rate, MAX_AUTO_CLICK_EFFECTS_PER_SEC)
  // A re-render of the panel drops the cursor; restore it before the next update.
  showAutoClickCursor(anchor)
  spawnAutoClick(predictClickIncome() * clicksPerEffect, anchor, `header-${target}`)
}
