// @vitest-environment happy-dom
//
// The How to play slideshow: opened from the lobby and the About dialog, paged
// by buttons, dots and arrow keys, never past either end. DOM tier because the
// failures are clicks and keys on the rendered dialog; the copy checks ride
// along because the slides import panel modules that need `#app`.

import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { DEFAULT_MODE, getModeDefinition, getModeFlavor } from '@game/shared'

vi.mock('../src/game.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/game.js')>()),
  quickMatch: vi.fn(),
  createRoom: vi.fn(),
  joinRoom: vi.fn(),
  getState: () => ({ playerName: '', roomError: null }),
  setPlayerName: vi.fn(),
}))

let renderLobbyScreen: (typeof import('../src/ui/lobby.js'))['renderLobbyScreen']
let slidesModule: typeof import('../src/ui/how-to-play/slides.js')

beforeAll(async () => {
  // `ui/helpers.ts` resolves `#app` at import time, so it must exist first.
  document.body.innerHTML = '<div id="app"></div>'
  ;({ renderLobbyScreen } = await import('../src/ui/lobby.js'))
  slidesModule = await import('../src/ui/how-to-play/slides.js')
})

afterEach(() => {
  for (const id of ['how-to-play-overlay', 'about-overlay']) {
    const overlay = document.getElementById(id)
    // Close through the shell so its key listeners go, then drop the node now
    // rather than after the fade.
    overlay?.querySelector<HTMLButtonElement>('.modal-close')?.click()
    overlay?.remove()
  }
  document.querySelectorAll('.fake-overlay').forEach((el) => {
    el.remove()
  })
})

const overlay = (): HTMLElement | null => document.getElementById('how-to-play-overlay')
const button = (id: string): HTMLButtonElement => document.querySelector<HTMLButtonElement>(id)!
const shownSlide = (): string =>
  overlay()!.querySelector<HTMLElement>('.how-to-play-slide:not([hidden])')!.dataset.slide!
const press = (key: string): void => {
  document.dispatchEvent(new KeyboardEvent('keydown', { key }))
}

async function openFromLobby(): Promise<HTMLElement> {
  renderLobbyScreen()
  button('#how-to-play-btn').click()
  await vi.waitFor(() => {
    expect(overlay()).not.toBeNull()
  })
  return overlay()!
}

describe('how to play slideshow (DOM)', () => {
  it('opens from the lobby on the first slide', async () => {
    const el = await openFromLobby()

    expect(el.querySelector('h2')!.textContent).toBe('How to play')
    expect(el.querySelectorAll('.how-to-play-slide:not([hidden])')).toHaveLength(1)
    expect(shownSlide()).toBe('race')
    expect(button('#how-to-play-prev').disabled).toBe(true)
    expect(el.querySelector('#how-to-play-count')!.textContent).toBe(
      `1 / ${slidesModule.SLIDES.length}`,
    )
  })

  it('pages with the buttons and jumps with the dots', async () => {
    const el = await openFromLobby()

    button('#how-to-play-next').click()
    expect(shownSlide()).toBe('score')
    button('#how-to-play-prev').click()
    expect(shownSlide()).toBe('race')

    el.querySelectorAll<HTMLButtonElement>('.how-to-play-dot')[3].click()
    expect(shownSlide()).toBe(slidesModule.SLIDES[3].id)
    expect(el.querySelectorAll('.how-to-play-dot')[3].getAttribute('aria-current')).toBe('step')
  })

  it('pages with the arrow keys and stops at both ends', async () => {
    await openFromLobby()
    const last = slidesModule.SLIDES.at(-1)!.id

    press('ArrowLeft')
    expect(shownSlide()).toBe('race')

    for (const _ of slidesModule.SLIDES) press('ArrowRight')
    expect(shownSlide()).toBe(last)
    expect(button('#how-to-play-next').disabled).toBe(true)

    press('ArrowRight')
    expect(shownSlide()).toBe(last)
  })

  it('ignores the arrow keys while another dialog is on top', async () => {
    await openFromLobby()
    document.body.insertAdjacentHTML('beforeend', '<div class="modal-overlay fake-overlay"></div>')

    press('ArrowRight')
    expect(shownSlide()).toBe('race')
  })

  it('does not stack a second slideshow on a repeat click', async () => {
    await openFromLobby()
    button('#how-to-play-btn').click()
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(document.querySelectorAll('#how-to-play-overlay')).toHaveLength(1)
  })

  it('opens from the About dialog', async () => {
    renderLobbyScreen()
    button('#about-btn').click()
    button('#about-how-to-play-btn').click()

    await vi.waitFor(() => {
      expect(overlay()).not.toBeNull()
    })
  })
})

describe('how to play slides', () => {
  const modeDef = getModeDefinition(DEFAULT_MODE)
  const ctx = { modeDef, flavor: getModeFlavor(modeDef) }

  it('have unique ids', () => {
    const ids = slidesModule.SLIDES.map((s) => s.id)
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('name every unlock in the default mode, and no raw ids', () => {
    for (const slide of slidesModule.SLIDES) {
      const text = slide.body(ctx)
      expect(text, slide.id).not.toContain(slidesModule.MISSING_UNLOCK)
      expect(text, slide.id).not.toMatch(/\b[rgu]\d+\b/)
    }
  })
})
