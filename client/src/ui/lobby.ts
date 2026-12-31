import { RANDOM_GOAL, getQuickGoals, sanitizeQuickGoal } from '@game/shared'
import { quickMatch, browseRooms, getState, setPlayerName, setQuickGoal } from '../game.js'
import { app, escapeAttr } from './helpers.js'
import { openAbout } from './about-modal.js'
import { openHowToPlay } from './how-to-play/index.js'
import { openSettings } from './settings-modal.js'
import { onlineCountHtml } from './online-count.js'

export function renderLobbyScreen(): void {
  const { playerName, roomError, quickGoal } = getState()
  const goals = getQuickGoals()
  const pickGoal = goals.length > 1

  const errorHtml = roomError
    ? `<p class="lobby-error" id="lobby-error">${errorMessage(roomError)}</p>`
    : ''

  app.innerHTML = `
    <div class="screen lobby-screen">
      <button class="about-btn" id="about-btn" aria-label="About" title="About">i</button>
      <button class="settings-gear" id="settings-btn" aria-label="Settings">
        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <circle cx="12" cy="12" r="3"/>
          <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09a1.65 1.65 0 0 0-1.08-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09a1.65 1.65 0 0 0 1.51-1.08 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1.08 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1.08z"/>
        </svg>
      </button>
      <h1>incremen<span class="brand-t">T</span>al</h1>
      <input
        class="name-input"
        id="name-input"
        type="text"
        placeholder="Enter your name"
        maxlength="16"
        autocomplete="off"
        value="${escapeAttr(playerName)}"
      />
      ${errorHtml}
      <div class="lobby-actions">
        <div class="quick-match">
          <button class="lobby-btn primary" id="quick-match-btn">
            <span class="btn-icon">⚡</span>
            <span class="btn-label">Quick Match</span>
            <span class="btn-desc">${pickGoal ? 'Instant pairing — any goal, or pick one below' : 'Instant pairing'}</span>
          </button>
          ${pickGoal ? quickGoalPickerHtml() : ''}
        </div>
        <button class="lobby-btn" id="rooms-btn">
          <span class="btn-icon">🏠</span>
          <span class="btn-label">Rooms</span>
          <span class="btn-desc">Create a room, join by code, or find a public one</span>
        </button>
      </div>
      <button class="how-to-play-btn" id="how-to-play-btn"><span aria-hidden="true">📖</span> How to play</button>
      ${onlineCountHtml()}
    </div>
  `

  document.getElementById('name-input')?.addEventListener('input', (e) => {
    setPlayerName((e.target as HTMLInputElement).value)
  })

  document.getElementById('about-btn')!.addEventListener('click', openAbout)
  document.getElementById('settings-btn')!.addEventListener('click', openSettings)
  document.getElementById('how-to-play-btn')!.addEventListener('click', openHowToPlay)

  document.getElementById('quick-match-btn')!.addEventListener('click', (e) => {
    ;(e.currentTarget as HTMLButtonElement).disabled = true
    quickMatch()
  })

  const goalSelect = document.getElementById('quick-goal-select') as HTMLSelectElement | null
  if (goalSelect) {
    goalSelect.value = quickGoal
    goalSelect.addEventListener('change', () => {
      setQuickGoal(sanitizeQuickGoal(goalSelect.value))
    })
  }

  document.getElementById('rooms-btn')!.addEventListener('click', browseRooms)
}

/**
 * The goal to pair on, under the Quick Match button: random (any goal, so the
 * fastest pairing) or one goal, which only pairs with players on that goal.
 */
function quickGoalPickerHtml(): string {
  const options = [RANDOM_GOAL, ...getQuickGoals()]
    .map((g) => `<option value="${g.type}">${escapeAttr(g.label)}</option>`)
    .join('')
  return `
    <label class="quick-goal">
      <span class="quick-goal-label">Goal</span>
      <select class="quick-goal-select" id="quick-goal-select">${options}</select>
    </label>
  `
}

export function errorMessage(reason: string): string {
  switch (reason) {
    case 'full':
      return 'Room is full'
    case 'not_found':
      return 'Room not found — it may have expired'
    case 'already_in_room':
      return 'You are already in a room'
    case 'room_limit':
      return 'Server is busy — try again later'
    case 'rematch_expired':
      return 'Rematch expired — start a new game'
    case 'seat_lost':
      return 'The room closed while you were disconnected'
    default:
      return 'Something went wrong'
  }
}
