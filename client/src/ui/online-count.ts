import { getState } from '../game.js'

const ONLINE_COUNT_ID = 'online-count'

const USERS_ICON =
  '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>'

/** How many players are connected, as a number and an icon; hidden until the server reports it. */
export function onlineCountHtml(): string {
  const count = getState().onlinePlayers
  const hidden = count > 0 ? '' : ' hidden'
  return `<p class="online-count" id="${ONLINE_COUNT_ID}" title="${count} online"${hidden}>${count}${USERS_ICON}<span class="sr-only"> online</span></p>`
}

/** Refresh the count on the current screen, if it shows one. */
export function updateOnlineCount(): void {
  const el = document.getElementById(ONLINE_COUNT_ID)
  if (el) el.outerHTML = onlineCountHtml()
}
