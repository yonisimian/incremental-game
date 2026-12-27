import { getModeDefinition, getModeFlavor, getPerkFlavor } from '@game/shared'
import type { GameState, PerkPickState } from '../game.js'
import { confirmPerks, resignMatch, togglePerk } from '../game.js'
import { app, escapeAttr, opponentDisplayName } from './helpers.js'
import { renderResignButton, syncResignButton } from './components.js'

// ─── Perk Pick Screen ────────────────────────────────────────────────

/** How often the deadline readout refreshes while the screen is up. */
const TIMER_REFRESH_MS = 250

let timer: ReturnType<typeof setInterval> | null = null

/**
 * The pick before a round: the offered perks as cards, a Confirm button that
 * needs exactly the pick count selected, the seconds left before the server
 * keeps the selection (topped up at random), and whether the opponent has
 * confirmed (never what).
 */
export function renderPerksScreen(state: Readonly<GameState>): void {
  const pick = state.perkPick
  if (!pick || !state.mode) return
  const flavor = getModeFlavor(getModeDefinition(state.mode))
  const cards = pick.offer
    .map((id) => {
      const perk = getPerkFlavor(flavor, id)
      return `
        <button class="perk-card" data-perk="${escapeAttr(id)}" aria-pressed="false">
          <span class="perk-card-icon">${escapeAttr(perk.icon)}</span>
          <span class="perk-card-name">${escapeAttr(perk.name)}</span>
          <span class="perk-card-desc">${escapeAttr(perk.description)}</span>
        </button>`
    })
    .join('')
  const title = pick.pick === 1 ? 'Choose a perk' : `Choose ${pick.pick} perks`

  app.innerHTML = `
    <div class="screen perks-screen">
      ${renderResignButton(state)}
      <h1>${title}</h1>
      <p class="perks-vs">vs ${opponentDisplayName(state)}</p>
      <div class="perk-timer" id="perk-timer">${secondsLeft(pick)}</div>
      <div class="perk-cards" id="perk-cards">${cards}</div>
      <button class="start-btn" id="perk-confirm-btn" disabled>Confirm</button>
      <p class="status-text" id="perk-status"></p>
    </div>
  `

  document.getElementById('resign-btn')!.addEventListener('click', resignMatch)
  document.querySelectorAll<HTMLButtonElement>('#perk-cards .perk-card').forEach((card) => {
    card.addEventListener('click', () => {
      const id = card.dataset.perk
      if (id) togglePerk(id)
    })
  })
  document.getElementById('perk-confirm-btn')!.addEventListener('click', confirmPerks)

  updatePerksScreen(state)
  startTimer(pick)
}

/** Reflect the selection, the confirmation and the opponent's readiness in place. */
export function updatePerksScreen(state: Readonly<GameState>): void {
  const pick = state.perkPick
  if (!pick) return
  document.querySelectorAll<HTMLButtonElement>('#perk-cards .perk-card').forEach((card) => {
    const selected = pick.selected.includes(card.dataset.perk ?? '')
    card.classList.toggle('selected', selected)
    card.setAttribute('aria-pressed', String(selected))
    card.disabled = pick.confirmed
  })

  const confirm = document.getElementById('perk-confirm-btn') as HTMLButtonElement | null
  if (confirm) {
    confirm.disabled = pick.confirmed || pick.selected.length !== pick.pick
    const label = pick.confirmed
      ? 'Confirmed'
      : pick.pick === 1
        ? 'Confirm'
        : `Confirm (${pick.selected.length}/${pick.pick})`
    // WebKit drops a click whose button text node is replaced mid-press.
    if (confirm.textContent !== label) confirm.textContent = label
  }

  const status = document.getElementById('perk-status')
  if (status) status.textContent = statusText(pick)
  syncResignButton(state)
}

function statusText(pick: PerkPickState): string {
  if (pick.confirmed) return pick.opponentReady ? 'Starting…' : 'Waiting for your opponent…'
  return pick.opponentReady ? 'Your opponent is ready' : ''
}

/** Whole seconds until the server ends the pick, never below zero. */
function secondsLeft(pick: PerkPickState): string {
  return String(Math.max(0, Math.ceil((pick.deadlineAt - Date.now()) / 1000)))
}

/** Tick the deadline readout until the screen is replaced. */
function startTimer(pick: PerkPickState): void {
  if (timer !== null) clearInterval(timer)
  timer = setInterval(() => {
    const el = document.getElementById('perk-timer')
    if (!el) {
      clearInterval(timer!)
      timer = null
      return
    }
    el.textContent = secondsLeft(pick)
  }, TIMER_REFRESH_MS)
}
