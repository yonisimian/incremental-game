// ─── How to Play: Slideshow ──────────────────────────────────────────
//
// The slides in a modal, paged with the arrow buttons, the dots, ← / → or a
// swipe. The ends don't wrap. Loaded on first open (see `index.ts`).

import { DEFAULT_MODE, getModeDefinition, getModeFlavor } from '@game/shared'
import { openModal } from '../modal.js'
import { openTreeReader } from '../tree-reader.js'
import { SLIDES, type SlideContext } from './slides.js'

/** Horizontal travel, in px, that turns a touch drag into a page turn. */
const SWIPE_MIN_PX = 40

function renderSlides(ctx: SlideContext): string {
  return SLIDES.map(
    (slide, i) => `
      <section class="how-to-play-slide" role="group" aria-roledescription="slide"
        aria-label="${i + 1} of ${SLIDES.length}: ${slide.title}" data-slide="${slide.id}"
        ${i === 0 ? '' : 'hidden'}>
        <h3>${slide.title}</h3>
        ${slide.body(ctx)}
      </section>`,
  ).join('')
}

function renderDots(): string {
  return SLIDES.map(
    (slide, i) =>
      `<button class="how-to-play-dot" data-index="${i}" aria-label="Slide ${i + 1}: ${slide.title}"></button>`,
  ).join('')
}

export function openHowToPlay(): void {
  const modeDef = getModeDefinition(DEFAULT_MODE)
  const ctx: SlideContext = { modeDef, flavor: getModeFlavor(modeDef) }

  const onKeydown = (e: KeyboardEvent): void => {
    // Only while this is the top dialog: the tree reader opens over it.
    const overlays = document.querySelectorAll('.modal-overlay')
    if (overlays[overlays.length - 1] !== overlay) return
    if (e.key === 'ArrowLeft') show(current - 1)
    else if (e.key === 'ArrowRight') show(current + 1)
  }

  const overlay = openModal(
    'how-to-play-overlay',
    'How to play',
    `<div class="modal-body how-to-play-body">
      <div class="how-to-play-slides" id="how-to-play-slides">${renderSlides(ctx)}</div>
      <nav class="how-to-play-nav" aria-label="Slides">
        <div class="how-to-play-dots">${renderDots()}</div>
        <div class="how-to-play-steps">
          <button class="how-to-play-step" id="how-to-play-prev"><span aria-hidden="true">‹</span> Previous</button>
          <span class="how-to-play-count" id="how-to-play-count" aria-hidden="true"></span>
          <button class="how-to-play-step" id="how-to-play-next">Next <span aria-hidden="true">›</span></button>
        </div>
      </nav>
    </div>`,
    {
      onClose: () => {
        document.removeEventListener('keydown', onKeydown)
      },
    },
  )
  if (!overlay) return

  const slides = [...overlay.querySelectorAll<HTMLElement>('.how-to-play-slide')]
  const dots = [...overlay.querySelectorAll<HTMLButtonElement>('.how-to-play-dot')]
  const prev = overlay.querySelector<HTMLButtonElement>('#how-to-play-prev')!
  const next = overlay.querySelector<HTMLButtonElement>('#how-to-play-next')!
  const count = overlay.querySelector<HTMLElement>('#how-to-play-count')!
  let current = 0

  function show(index: number): void {
    if (index < 0 || index >= slides.length) return
    current = index
    slides.forEach((slide, i) => {
      slide.hidden = i !== index
    })
    dots.forEach((dot, i) => {
      if (i === index) dot.setAttribute('aria-current', 'step')
      else dot.removeAttribute('aria-current')
    })
    prev.disabled = index === 0
    next.disabled = index === slides.length - 1
    count.textContent = `${index + 1} / ${slides.length}`
  }

  prev.addEventListener('click', () => {
    show(current - 1)
  })
  next.addEventListener('click', () => {
    show(current + 1)
  })
  dots.forEach((dot, i) => {
    dot.addEventListener('click', () => {
      show(i)
    })
  })
  document.addEventListener('keydown', onKeydown)

  const stage = overlay.querySelector<HTMLElement>('#how-to-play-slides')!
  let swipeStart: { x: number; y: number } | null = null
  stage.addEventListener('pointerdown', (e) => {
    swipeStart = e.pointerType === 'touch' ? { x: e.clientX, y: e.clientY } : null
  })
  stage.addEventListener('pointerup', (e) => {
    if (!swipeStart) return
    const dx = e.clientX - swipeStart.x
    const dy = e.clientY - swipeStart.y
    swipeStart = null
    if (Math.abs(dx) < SWIPE_MIN_PX || Math.abs(dx) < Math.abs(dy)) return
    show(dx < 0 ? current + 1 : current - 1)
  })

  overlay.querySelector('#how-to-play-tree-btn')?.addEventListener('click', openTreeReader)

  show(0)
}
