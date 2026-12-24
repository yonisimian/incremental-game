import type { PublicRoom } from '@game/shared'
import { MAX_ROOMS, getModeDefinition, getModeFlavor, isAvailableMode } from '@game/shared'
import type { GameState } from '../game.js'
import { createRoom, joinPublicRoom, joinRoom, leaveBrowse } from '../game.js'
import { app, escapeAttr } from './helpers.js'
import { errorMessage } from './lobby.js'
import { goalSummary, perkPickLabel } from './screens.js'

// ─── Rooms Screen ────────────────────────────────────────────────────

/**
 * Every way into a room: create one, join by code, or pick a public room from
 * the list, which a poll refreshes while the screen is open (see `openBrowse`).
 * Each row shows what a player needs to choose — host, mode, goal, perks — and
 * a Join button.
 */
export function renderBrowseScreen(state: Readonly<GameState>): void {
  app.innerHTML = `
    <div class="screen browse-screen">
      <button class="quit-btn" id="browse-back-btn">← Back</button>
      <h1>incremen<span class="brand-t">T</span>al</h1>
      <div class="lobby-actions">
        <button class="lobby-btn" id="create-room-btn">
          <span class="btn-label">Create Room</span>
          <span class="btn-desc">Choose your settings, invite a friend</span>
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
          <button class="lobby-btn small" id="join-room-btn">Join</button>
        </div>
      </div>
      <div class="browse-error-slot" id="browse-error-slot"></div>
      <section class="browse-panel" aria-labelledby="browse-title">
        <div class="browse-panel-head">
          <h2 class="browse-title" id="browse-title">Public rooms</h2>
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
  const joinByCode = (): void => {
    const code = codeInput.value.trim()
    if (code.length === 6) joinRoom(code)
  }
  codeInput.addEventListener('input', () => {
    codeInput.value = codeInput.value.toUpperCase().replace(/[^A-Z2-9]/g, '')
  })
  codeInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') joinByCode()
  })
  document.getElementById('join-room-btn')!.addEventListener('click', joinByCode)

  // One listener for the whole list, so a refresh needs no rewiring.
  document.getElementById('browse-body')!.addEventListener('click', (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('.browse-join-btn')
    const code = btn?.dataset.code
    if (!btn || !code) return
    btn.disabled = joinPublicRoom(code)
  })

  updateBrowseScreen(state)
}

/** Redraw the error and the list, only when they changed (a poll mostly brings the same list). */
export function updateBrowseScreen(state: Readonly<GameState>): void {
  const errorSlot = document.getElementById('browse-error-slot')
  const body = document.getElementById('browse-body')
  if (!errorSlot || !body) return
  const reason = state.roomError ?? ''
  // A create that failed can be tried again.
  if (reason) (document.getElementById('create-room-btn') as HTMLButtonElement).disabled = false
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
  const modeName = getModeFlavor(getModeDefinition(mode)).displayName
  const perks = perkPickLabel(mode, perkPick)
  const parts = [modeName, goalSummary(mode, goal), ...(perks ? [`Perks: ${perks}`] : [])]
  const hostHtml = host
    ? `<span class="browse-room-host">${escapeAttr(host)}</span>`
    : '<span class="browse-room-host unnamed">Unnamed host</span>'
  return `
    <li class="browse-room">
      <div class="browse-room-info">
        ${hostHtml}
        <span class="browse-room-settings">${parts.map((p) => `<span class="browse-room-part">${escapeAttr(p)}</span>`).join(' · ')}</span>
      </div>
      <button class="lobby-btn small browse-join-btn" data-code="${escapeAttr(code)}" aria-label="Join ${host ? escapeAttr(host) : 'this room'}">Join</button>
    </li>`
}
