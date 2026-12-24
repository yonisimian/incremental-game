import type { PublicRoom, RoomErrorReason } from '@game/shared'
import { getModeDefinition, getModeFlavor, isAvailableMode } from '@game/shared'
import type { GameState } from '../game.js'
import { createRoom, joinPublicRoom, leaveBrowse } from '../game.js'
import { app, escapeAttr } from './helpers.js'
import { errorMessage } from './lobby.js'
import { goalSummary, perkPickLabel } from './screens.js'

// ─── Browse Rooms Screen ─────────────────────────────────────────────

/**
 * The public rooms waiting for a second player, refreshed by a poll while the
 * screen is open (see `browseRooms`). Each row shows what a player needs to
 * choose — host, mode, goal, perks — and a Join button.
 */
export function renderBrowseScreen(state: Readonly<GameState>): void {
  app.innerHTML = `
    <div class="screen browse-screen">
      <button class="quit-btn" id="browse-back-btn">← Back</button>
      <h1>incremen<span class="brand-t">T</span>al</h1>
      <h2 class="browse-title">Public rooms</h2>
      <div class="browse-body" id="browse-body"></div>
    </div>
  `

  document.getElementById('browse-back-btn')!.addEventListener('click', leaveBrowse)
  // One listener for the whole body, so a list refresh needs no rewiring.
  document.getElementById('browse-body')!.addEventListener('click', (e) => {
    const target = e.target as HTMLElement
    const create = target.closest<HTMLButtonElement>('#browse-create-btn')
    if (create) {
      create.disabled = createRoom('public')
      return
    }
    const btn = target.closest<HTMLButtonElement>('.browse-join-btn')
    const code = btn?.dataset.code
    if (!btn || !code) return
    btn.disabled = joinPublicRoom(code)
  })

  updateBrowseScreen(state)
}

/** Redraw the list and error, only when they changed (a poll mostly brings the same list). */
export function updateBrowseScreen(state: Readonly<GameState>): void {
  const body = document.getElementById('browse-body')
  if (!body) return
  const sig = JSON.stringify([state.roomError, state.publicRooms])
  if (body.dataset.sig === sig) return
  body.dataset.sig = sig
  const error = state.roomError
    ? `<p class="lobby-error" id="browse-error">${browseErrorMessage(state.roomError)}</p>`
    : ''
  body.innerHTML = error + renderList(state.publicRooms)
}

function renderList(rooms: readonly PublicRoom[] | null): string {
  if (rooms === null) return '<div class="spinner" id="browse-loading"></div>'
  if (rooms.length === 0) {
    return `<p class="status-text" id="browse-empty">No public rooms right now.</p>
      <button class="lobby-btn small" id="browse-create-btn">Create a public room</button>`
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

/** A join from the list fails because the list was stale: say so in its own words. */
function browseErrorMessage(reason: RoomErrorReason): string {
  if (reason === 'full') return 'That room just filled up — pick another'
  if (reason === 'not_found') return 'That room is no longer open'
  return errorMessage(reason)
}
