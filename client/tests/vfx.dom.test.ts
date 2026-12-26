// @vitest-environment happy-dom

/**
 * Unit coverage for the rest of the VFX module
 * ([../src/ui/vfx/index.ts](../src/ui/vfx/index.ts)): click popup/ripple, button
 * pulse, a pact's automatic click and its cursor, purchase flash, score bump,
 * and screen shake.
 *
 * Two assertion shapes, both structural and deterministic under happy-dom + the
 * harness animate shim:
 *   - effects that CREATE a node (popup, ripple) assert the node appears
 *     with the right class/text and is gone after the clock advances;
 *   - effects that only ANIMATE an existing element (pulse, flash, bump, shake)
 *     assert they invoke `animate` on the correct target and no-op when it's
 *     absent.
 * Pixel geometry and real motion stay in Playwright e2e; happy-dom's zeroed
 * layout is fine here because nothing asserts a coordinate.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  bumpScore,
  flashPurchase,
  hideAutoClickCursor,
  pulseClickButton,
  shakeScreen,
  showAutoClickCursor,
  spawnAutoClick,
  spawnClickPopup,
  spawnClickRipple,
} from '../src/ui/vfx/index.js'
import { getLayer } from '../src/ui/vfx/shared.js'
import { installAnimateShim, resetDom } from './dom-harness.js'

/** Attach a `.click-card` (the popup/ripple anchor) to the body. */
function mountClickCard(id?: string): HTMLElement {
  const card = document.createElement('div')
  card.className = 'click-card'
  if (id) card.id = id
  document.body.appendChild(card)
  return card
}

describe('vfx (DOM)', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    installAnimateShim()
    // The overlay is a module singleton; clear stale nodes and re-attach it so
    // each test starts with an empty, document-connected layer.
    const layer = getLayer()
    layer.replaceChildren()
    document.body.appendChild(layer)
  })

  afterEach(() => {
    resetDom()
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  describe('click popup', () => {
    it('floats a "+N" popup and removes it once the animation finishes', () => {
      mountClickCard()

      spawnClickPopup(5)
      expect(getLayer().querySelector('.vfx-popup')?.textContent).toBe('+5')

      vi.advanceTimersByTime(1000)
      expect(getLayer().querySelector('.vfx-popup')).toBeNull()
    })

    it('no-ops when there is no click button to anchor to', () => {
      spawnClickPopup(5)
      expect(getLayer().querySelector('.vfx-popup')).toBeNull()
    })

    describe('flying into a header counter', () => {
      /** Mount `.resource-amount > #header-r0`, the popup's landing target. */
      function mountHeaderAmount(): HTMLElement {
        const amount = document.createElement('span')
        amount.className = 'resource-amount'
        const counter = document.createElement('span')
        counter.id = 'header-r0'
        amount.appendChild(counter)
        document.body.appendChild(amount)
        return amount
      }

      it('bumps the counter when the popup lands, then removes the popup', () => {
        mountClickCard()
        const bump = vi.spyOn(mountHeaderAmount(), 'animate')

        spawnClickPopup(5, undefined, 'header-r0')
        expect(getLayer().querySelector('.vfx-popup')?.textContent).toBe('+5')
        expect(bump).not.toHaveBeenCalled()

        vi.advanceTimersByTime(1000)
        expect(getLayer().querySelector('.vfx-popup')).toBeNull()
        expect(bump).toHaveBeenCalledTimes(1)
      })

      it('caps popups in flight and frees the slots once they land', () => {
        mountClickCard()
        const bump = vi.spyOn(mountHeaderAmount(), 'animate')

        for (let i = 0; i < 20; i++) spawnClickPopup(1, undefined, 'header-r0')
        vi.advanceTimersByTime(1000)
        const landed = bump.mock.calls.length
        expect(landed).toBeGreaterThan(0)
        expect(landed).toBeLessThan(20)

        spawnClickPopup(1, undefined, 'header-r0')
        vi.advanceTimersByTime(1000)
        expect(bump).toHaveBeenCalledTimes(landed + 1)
      })
    })
  })

  describe('click ripple', () => {
    it('adds a ripple and removes it once the animation finishes', () => {
      mountClickCard()

      spawnClickRipple()
      expect(getLayer().querySelector('.vfx-ripple')).not.toBeNull()

      vi.advanceTimersByTime(600)
      expect(getLayer().querySelector('.vfx-ripple')).toBeNull()
    })
  })

  describe('button pulse', () => {
    it('animates the click button', () => {
      const card = mountClickCard()
      const spy = vi.spyOn(card, 'animate')

      pulseClickButton()

      expect(spy).toHaveBeenCalledTimes(1)
    })

    it('no-ops when no button is present', () => {
      expect(() => {
        pulseClickButton()
      }).not.toThrow()
    })
  })

  describe('automatic click', () => {
    it('plays the auto-styled popup and ripple, leaving the card to the player', () => {
      const card = mountClickCard()
      const press = vi.spyOn(card, 'animate')

      spawnAutoClick(3)

      expect(getLayer().querySelector('.vfx-popup.vfx-popup--auto')?.textContent).toBe('+3')
      expect(getLayer().querySelector('.vfx-ripple.vfx-ripple--auto')).not.toBeNull()
      // A press would override the pulse of the player's own click on this card.
      expect(press).not.toHaveBeenCalled()

      vi.advanceTimersByTime(1000)
      expect(getLayer().children).toHaveLength(0)
    })

    it('never uses the real click classes alone', () => {
      mountClickCard()
      spawnAutoClick(3)
      for (const el of getLayer().children) expect(el.className).toMatch(/--auto/)
    })

    it('no-ops when there is no click card (another panel is open)', () => {
      spawnAutoClick(3)
      expect(getLayer().children).toHaveLength(0)
    })

    it('keeps only the popup under reduced motion', () => {
      const card = mountClickCard()
      const press = vi.spyOn(card, 'animate')
      vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('reduce') }))

      spawnAutoClick(3)

      vi.unstubAllGlobals()
      expect(getLayer().querySelector('.vfx-popup--auto')).not.toBeNull()
      expect(getLayer().querySelector('.vfx-ripple')).toBeNull()
      expect(press).not.toHaveBeenCalled()
    })
  })

  describe('automatic-click cursor', () => {
    const cursors = (): HTMLElement[] => [
      ...document.querySelectorAll<HTMLElement>('.auto-click-cursor'),
    ]

    it('puts one hidden-from-AT cursor on the card, once', () => {
      const card = mountClickCard('click-btn-r0')
      showAutoClickCursor('click-btn-r0')
      showAutoClickCursor('click-btn-r0')
      expect(cursors()).toHaveLength(1)
      expect(cursors()[0].parentElement).toBe(card)
      expect(cursors()[0].getAttribute('aria-hidden')).toBe('true')
    })

    it('moves to another card, fading out the old one', () => {
      mountClickCard('click-btn-r0')
      const other = mountClickCard('click-btn-r1')
      showAutoClickCursor('click-btn-r0')
      showAutoClickCursor('click-btn-r1')
      expect(document.querySelector('.auto-click-cursor:not([data-leaving])')?.parentElement).toBe(
        other,
      )
      vi.advanceTimersByTime(250)
      expect(cursors()).toHaveLength(1)
    })

    it('fades out and is removed when hidden', () => {
      mountClickCard('click-btn-r0')
      showAutoClickCursor('click-btn-r0')
      hideAutoClickCursor()
      expect(cursors()[0].hasAttribute('data-leaving')).toBe(true)
      vi.advanceTimersByTime(250)
      expect(cursors()).toHaveLength(0)
    })

    it('taps with each automatic click, the popup and ring coming from its tip', () => {
      mountClickCard('click-btn-r0')
      showAutoClickCursor('click-btn-r0')
      const tap = vi.spyOn(cursors()[0], 'animate')
      // The tip is the cursor box's top-right corner.
      vi.spyOn(cursors()[0], 'getBoundingClientRect').mockReturnValue(new DOMRect(75, 200, 25, 17))

      spawnAutoClick(3, 'click-btn-r0')

      expect(tap).toHaveBeenCalledTimes(1)
      const popup = getLayer().querySelector<HTMLElement>('.vfx-popup--auto')!
      expect(Math.abs(parseFloat(popup.style.left) - 100)).toBeLessThanOrEqual(6)
      expect(popup.style.top).toBe('184px')
      const ring = getLayer().querySelector<HTMLElement>('.vfx-ripple--auto')!
      const radius = parseFloat(ring.style.width) / 2
      expect(parseFloat(ring.style.left) + radius).toBe(100)
      expect(parseFloat(ring.style.top) + radius).toBe(200)
    })

    it('stays still under reduced motion, and leaves at once', () => {
      mountClickCard('click-btn-r0')
      vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('reduce') }))
      showAutoClickCursor('click-btn-r0')
      const tap = vi.spyOn(cursors()[0], 'animate')

      spawnAutoClick(3, 'click-btn-r0')
      expect(tap).not.toHaveBeenCalled()
      hideAutoClickCursor()

      vi.unstubAllGlobals()
      expect(cursors()).toHaveLength(0)
    })
  })
  describe('purchase flash', () => {
    it('flashes the purchased upgrade button and the resource bar', () => {
      const btn = document.createElement('button')
      btn.className = 'upgrade-btn'
      btn.dataset.upgrade = 'u1'
      document.body.appendChild(btn)
      const bar = document.createElement('div')
      bar.id = 'resource-bar'
      document.body.appendChild(bar)
      const btnSpy = vi.spyOn(btn, 'animate')
      const barSpy = vi.spyOn(bar, 'animate')

      flashPurchase('u1')

      expect(btnSpy).toHaveBeenCalledTimes(1)
      expect(barSpy).toHaveBeenCalledTimes(1)
    })

    it('no-ops when the upgrade button is absent', () => {
      expect(() => {
        flashPurchase('missing')
      }).not.toThrow()
    })
  })

  describe('score bump', () => {
    it('animates the target element', () => {
      const el = document.createElement('div')
      el.id = 'score'
      document.body.appendChild(el)
      const spy = vi.spyOn(el, 'animate')

      bumpScore('score')

      expect(spy).toHaveBeenCalledTimes(1)
    })

    it('no-ops when the element is missing', () => {
      expect(() => {
        bumpScore('missing')
      }).not.toThrow()
    })
  })

  describe('screen shake', () => {
    it('animates the playing screen', () => {
      const screen = document.createElement('div')
      screen.className = 'playing-screen'
      document.body.appendChild(screen)
      const spy = vi.spyOn(screen, 'animate')

      shakeScreen('heavy')

      expect(spy).toHaveBeenCalledTimes(1)
    })

    it('no-ops without a playing screen', () => {
      expect(() => {
        shakeScreen()
      }).not.toThrow()
    })

    it('stays still when the user prefers reduced motion', () => {
      const screen = document.createElement('div')
      screen.className = 'playing-screen'
      document.body.appendChild(screen)
      const spy = vi.spyOn(screen, 'animate')
      vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('reduce') }))

      shakeScreen('heavy')

      vi.unstubAllGlobals()
      expect(spy).not.toHaveBeenCalled()
    })
  })
})
