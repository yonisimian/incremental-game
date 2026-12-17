import { describe, expect, it } from 'vitest'
import { fitZoom } from '../src/ui/pan-zoom.js'

describe('fitZoom', () => {
  const viewport = { width: 400, height: 300 }

  it('fits a wide box to the width', () => {
    expect(fitZoom({ width: 800, height: 100 }, viewport, 0.2, 1)).toBe(0.5)
  })

  it('fits a tall box to the height', () => {
    expect(fitZoom({ width: 100, height: 1000 }, viewport, 0.2, 1)).toBe(0.3)
  })

  it('caps a small box at the max zoom', () => {
    expect(fitZoom({ width: 128, height: 128 }, viewport, 0.2, 1)).toBe(1)
  })

  it('stops at the min zoom for a huge box', () => {
    expect(fitZoom({ width: 10_000, height: 10_000 }, viewport, 0.2, 1)).toBe(0.2)
  })

  it('falls back to the min zoom before the viewport has a size', () => {
    expect(fitZoom({ width: 128, height: 128 }, { width: 0, height: 0 }, 0.2, 1)).toBe(0.2)
  })
})
