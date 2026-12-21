// ─── About Modal ─────────────────────────────────────────────────────
//
// A small overlay opened from the lobby's "i" button. Says what the game is,
// and opens How to play, the upgrade tree (for reading before a first match)
// and the privacy notice.

import { openHowToPlay } from './how-to-play/index.js'
import { openModal } from './modal.js'
import { openPrivacy } from './privacy-modal.js'
import { openTreeReader } from './tree-reader.js'

export function openAbout(): void {
  const overlay = openModal(
    'about-overlay',
    'About',
    `<div class="modal-body about-body">
      <p>
        incremen<span class="brand-t">T</span>al is a head-to-head incremental game: you and a
        rival race to build the bigger score before the clock runs out.
      </p>
      <button class="about-tree-btn" id="about-how-to-play-btn"><span aria-hidden="true">📖</span> How to play</button>
      <button class="about-tree-btn" id="about-tree-btn">🌳 Browse the upgrade tree</button>
      <button class="about-tree-btn" id="about-privacy-btn"><span aria-hidden="true">🔒</span> Privacy</button>
    </div>`,
  )
  if (!overlay) return
  overlay.querySelector('#about-how-to-play-btn')!.addEventListener('click', openHowToPlay)
  overlay.querySelector('#about-tree-btn')!.addEventListener('click', openTreeReader)
  overlay.querySelector('#about-privacy-btn')!.addEventListener('click', openPrivacy)
}
