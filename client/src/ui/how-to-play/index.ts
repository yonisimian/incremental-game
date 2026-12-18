// ─── How to Play ─────────────────────────────────────────────────────
//
// Entry point for the lobby and the About dialog. The slideshow is fetched on
// the first open, so the lobby doesn't load it up front.

export function openHowToPlay(): void {
  import('./slideshow.js')
    .then((m) => {
      m.openHowToPlay()
    })
    .catch((err: unknown) => {
      console.error('Failed to load How to play', err)
    })
}
