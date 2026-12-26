// ─── Privacy Modal ───────────────────────────────────────────────────
//
// Opened from the About dialog. Keep it true: new player data the game
// collects, stores or sends must show up here.

import { openModal } from './modal.js'

const CONTACT_EMAIL = 'incremental@yonisimian.com'
const LAST_UPDATED = 'December 22, 2026'

export function openPrivacy(): void {
  openModal(
    'privacy-overlay',
    'Privacy',
    `<div class="modal-body privacy-body">
      <p>No accounts, no cookies, no ads and no trackers.</p>
      <p>
        <strong>Your name</strong> is optional. It's sent to the game server so your rival can see
        it, and saved in this browser so you don't have to retype it. The server keeps it only in
        memory while you play, and never saves it.
      </p>
      <p>
        <strong>Your match</strong> runs in the server's memory. When a round ends, both players
        receive a record of it: moves, timings and scores, but no names. It's saved only if you
        choose <em>Export log</em>, and only to your device. While a match is on, this tab keeps
        a random key for your seat in it, so a reload can rejoin; it's gone when the tab closes.
      </p>
      <p>
        <strong>Your settings</strong> stay in this browser. Clearing the site's data removes them.
      </p>
      <p>
        <strong>Hosting:</strong> the game runs on
        <a href="https://render.com/privacy" target="_blank" rel="noopener noreferrer">Render</a>
        and is delivered through
        <a href="https://www.cloudflare.com/privacypolicy/" target="_blank" rel="noopener noreferrer">Cloudflare</a>,
        which may process technical data such as your IP address in their server logs.
      </p>
      <p>
        Questions or requests? Email
        <a href="mailto:${CONTACT_EMAIL}">${CONTACT_EMAIL}</a>.
      </p>
      <p class="privacy-updated">Last updated: ${LAST_UPDATED}</p>
    </div>`,
  )
}
