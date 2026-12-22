/**
 * The click effects of a partner's `partnerAutoClick` pact (Drum Accord), on the
 * Play panel's click cards.
 *
 * The server credits those clicks continuously, a fraction of a click each tick,
 * and tells the client only their rate (`STATE_UPDATE.incomingAutoClicksPerSec`,
 * every 500 ms). So the effects are paced from the rate rather than from
 * events: while it is above zero, a timer plays one automatic click
 * ({@link spawnAutoClick}) every `1 / rate` seconds on the card of the resource
 * they land on, each showing one click's income. A snapshot at the same rate
 * keeps the running timer, so the cadence stays even across snapshots; a new
 * rate restarts it.
 *
 * Display only: the income itself arrives with the next snapshot, as it always
 * did. The effects follow the server-confirmed rate, so they start and stop up
 * to one snapshot after the pact window opens or closes.
 */

import { getModeDefinition } from '@game/shared'
import { getAutoClickTarget, getState, predictClickIncome } from '../../game.js'
import type { GameState } from '../../game.js'
import { spawnAutoClick } from '../vfx/index.js'

/** Past this rate the effects bundle clicks, so a big gift doesn't flood the card. */
export const MAX_AUTO_CLICK_EFFECTS_PER_SEC = 8

/** The clicks per second the running timer was started at; 0 when stopped. */
let rate = 0
let timer: ReturnType<typeof setInterval> | null = null

/**
 * Start, retime or stop the effects from the latest state. Called from the Play
 * panel's `update`, so it runs on every `STATE_UPDATE` and every local action.
 */
export function syncAutoClickVfx(state: Readonly<GameState>): void {
  const clicksPerSec = state.paused ? 0 : state.incomingAutoClicksPerSec
  if (clicksPerSec <= 0) {
    stopAutoClickVfx()
    return
  }
  if (timer !== null && clicksPerSec === rate) return
  stopAutoClickVfx()
  rate = clicksPerSec
  timer = setInterval(playAutoClick, 1000 / Math.min(rate, MAX_AUTO_CLICK_EFFECTS_PER_SEC))
}

/** Stop the effects. */
export function stopAutoClickVfx(): void {
  if (timer !== null) clearInterval(timer)
  timer = null
  rate = 0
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
  const clicksPerEffect = rate / Math.min(rate, MAX_AUTO_CLICK_EFFECTS_PER_SEC)
  spawnAutoClick(predictClickIncome() * clicksPerEffect, `click-btn-${target}`, `header-${target}`)
}
