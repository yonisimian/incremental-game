import type { PublicRoom } from '@game/shared'
import {
  MAX_ROOMS,
  getAvailableModes,
  getModeDefinition,
  getModeFlavor,
  isAvailableMode,
} from '@game/shared'
import type { GameState } from '../game.js'
import { createRoom, joinRoom, leaveBrowse } from '../game.js'
import { app, escapeAttr } from './helpers.js'
import { errorMessage } from './lobby.js'
import { goalSummary, perkPickLabel } from './screens.js'

// ─── Rooms Screen ────────────────────────────────────────────────────

const CREATE_DESC = 'Choose your settings, invite a friend'
const CREATE_FULL_DESC = 'The server is full — try again soon'

/**
 * Every way into a room: create one, join by code, or pick a public room from
 * the list, which a poll refreshes while the screen is open (see `openBrowse`).
 * Each row shows what a player needs to choose — host, goal, perks (and the
 * mode, once there are several) — and a Join button.
 */
export function renderBrowseScreen(state: Readonly<GameState>): void {
  app.innerHTML = `
    <div class="screen browse-screen">
      <div class="screen-head">
        <button class="quit-btn" id="browse-back-btn">← Back</button>
        <h1>incremen<span class="brand-t">T</span>al</h1>
      </div>
      <div class="lobby-actions">
        <button class="lobby-btn side-icon" id="create-room-btn">
          <span class="btn-icon">➕</span>
          <span class="btn-label">Create Room</span>
          <span class="btn-desc">${CREATE_DESC}</span>
        </button>
        <div class="join-room-row">
          <input
            class="room-code-input"
            id="room-code-input"
            type="text"
            placeholder="Room code"
            aria-label="Room code"
            maxlength="6"
            autocomplete="off"
          />
          <button class="lobby-btn small" id="join-room-btn" disabled>Join</button>
        </div>
      </div>
      <div class="browse-error-slot" id="browse-error-slot"></div>
      <section class="browse-panel" aria-labelledby="browse-title">
        <div class="browse-panel-head">
          <h2 class="browse-title" id="browse-title">Room browser</h2>
          <span class="browse-count" id="browse-count" title="Rooms open, out of the server's limit"></span>
        </div>
        <div class="browse-body" id="browse-body"></div>
      </section>
    </div>
  `

  document.getElementById('browse-back-btn')!.addEventListener('click', leaveBrowse)
  document.getElementById('create-room-btn')!.addEventListener('click', (e) => {
    ;(e.currentTarget as HTMLButtonElement).disabled = createRoom()
  })

  const codeInput = document.getElementById('room-code-input') as HTMLInputElement
  const joinBtn = document.getElementById('join-room-btn') as HTMLButtonElement
  const joinByCode = (): void => {
    const code = codeInput.value.trim()
    if (code.length === 6) joinRoom(code)
  }
  codeInput.addEventListener('input', () => {
    codeInput.value = codeInput.value.toUpperCase().replace(/[^A-Z2-9]/g, '')
    joinBtn.disabled = codeInput.value.length !== 6
  })
  codeInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') joinByCode()
  })
  joinBtn.addEventListener('click', joinByCode)

  // One listener for the whole list, so a refresh needs no rewiring.
  document.getElementById('browse-body')!.addEventListener('click', (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-code]')
    const code = btn?.dataset.code
    if (!btn || !code) return
    btn.disabled = joinRoom(code)
  })

  updateBrowseScreen(state)
}

/** Redraw the error and the list, only when they changed (a poll mostly brings the same list). */
export function updateBrowseScreen(state: Readonly<GameState>): void {
  const errorSlot = document.getElementById('browse-error-slot')
  const body = document.getElementById('browse-body')
  if (!errorSlot || !body) return
  const reason = state.roomError ?? ''
  const create = document.getElementById('create-room-btn') as HTMLButtonElement
  const full = state.publicRooms !== null && state.serverActiveRooms >= MAX_ROOMS
  if (full !== (create.dataset.full === 'true')) {
    create.dataset.full = String(full)
    create.disabled = full
    create.querySelector('.btn-desc')!.textContent = full ? CREATE_FULL_DESC : CREATE_DESC
  } else if (reason && !full) {
    // A create that failed can be tried again.
    create.disabled = false
  }
  if (reason) {
    // So can a join from the list, even when its room is still listed.
    for (const btn of body.querySelectorAll<HTMLButtonElement>('button[data-code]')) {
      btn.disabled = false
    }
  }
  if (errorSlot.dataset.reason !== reason) {
    errorSlot.dataset.reason = reason
    errorSlot.innerHTML = reason
      ? `<p class="lobby-error" id="browse-error">${errorMessage(reason)}</p>`
      : ''
  }
  // Shown once a list arrived: the count rides on it, so the two always agree.
  document.getElementById('browse-count')!.textContent =
    state.publicRooms === null ? '' : `${state.serverActiveRooms}/${MAX_ROOMS}`
  const sig = JSON.stringify(state.publicRooms)
  if (body.dataset.sig === sig) return
  body.dataset.sig = sig
  body.innerHTML = renderList(state.publicRooms)
}

function renderList(rooms: readonly PublicRoom[] | null): string {
  if (rooms === null) return '<div class="spinner" id="browse-loading"></div>'
  if (rooms.length === 0) {
    return '<p class="status-text" id="browse-empty">No public rooms right now.</p>'
  }
  return `<ul class="browse-list" id="browse-list">${rooms.map(renderRow).join('')}</ul>`
}

function renderRow({ code, host, settings }: PublicRoom): string {
  const { mode, goal, perkPick } = settings
  // A mode this client can't show (deploy skew) can't be played from here either.
  if (!isAvailableMode(mode)) return ''
  const perks = perkPickLabel(mode, perkPick)
  // The mode only tells rooms apart once there is more than one.
  const modeName =
    getAvailableModes().length > 1 ? [getModeFlavor(getModeDefinition(mode)).displayName] : []
  const parts = [...modeName, goalSummary(mode, goal), ...(perks ? [`Perks: ${perks}`] : [])]
  const hostHtml = host
    ? `<span class="browse-room-host">${escapeAttr(host)}</span>`
    : '<span class="browse-room-host unnamed">Unnamed host</span>'
  return `
    <li class="browse-room">
      <div class="browse-room-info">
        ${hostHtml}
        <span class="browse-room-settings">${parts.map((p) => `<span class="browse-room-part">${escapeAttr(p)}</span>`).join(' · ')}</span>
      </div>
      <button class="lobby-btn small" data-code="${escapeAttr(code)}" aria-label="Join ${host ? escapeAttr(host) : 'this room'}">Join</button>
    </li>`
}
