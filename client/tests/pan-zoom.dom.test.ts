// @vitest-environment happy-dom
//
// Pan/zoom's view hooks and flights. DOM tier because both hang off real
// viewport events and animation frames; frames are stepped by hand here.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setupPanZoom, type PanZoomState } from '../src/ui/pan-zoom.js'

let frames = new Map<number, FrameRequestCallback>()
let nextFrame = 1
let now = 0

/** Run the pending animation frames at time `t`. */
function frameAt(t: number): void {
  now = t
  const due = [...frames.values()]
  frames = new Map()
  for (const cb of due) cb(t)
}

beforeEach(() => {
  frames = new Map()
  now = 0
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
    frames.set(nextFrame, cb)
    return nextFrame++
  })
  vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id))
  vi.spyOn(performance, 'now').mockImplementation(() => now)
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  document.body.innerHTML = ''
})

function mount(onChange?: (s: Readonly<PanZoomState>) => void) {
  const viewport = document.createElement('div')
  const canvas = document.createElement('div')
  viewport.appendChild(canvas)
  document.body.appendChild(viewport)
  vi.spyOn(viewport, 'getBoundingClientRect').mockReturnValue(
    DOMRect.fromRect({ x: 0, y: 0, width: 400, height: 400 }),
  )
  const handle = setupPanZoom(viewport, canvas, {
    initialState: { panX: 0, panY: 0, zoom: 1 },
    minZoom: 0.1,
    maxZoom: 4,
    onChange,
  })
  return { viewport, handle }
}

const target: PanZoomState = { panX: -200, panY: -100, zoom: 2 }

describe('pan/zoom onChange', () => {
  it('reports the initial view, then every change', () => {
    const seen: number[] = []
    const { viewport } = mount((s) => seen.push(s.zoom))
    expect(seen).toEqual([1])
    viewport.dispatchEvent(new WheelEvent('wheel', { deltaY: -100, cancelable: true }))
    expect(seen).toHaveLength(2)
    expect(seen[1]).toBeCloseTo(1.1)
  })
})

describe('pan/zoom flyTo', () => {
  it('glides to the target and stops there', () => {
    const { handle } = mount()
    handle.flyTo(target, 300)
    frameAt(150)
    const mid = handle.getState().zoom
    expect(mid).toBeGreaterThan(1)
    expect(mid).toBeLessThan(2)
    frameAt(300)
    expect(handle.getState()).toEqual(target)
    expect(frames.size).toBe(0)
  })

  it('stops where it is when the player grabs the view', () => {
    const { viewport, handle } = mount()
    handle.flyTo(target, 300)
    frameAt(100)
    const held = { ...handle.getState() }
    viewport.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 1, pointerType: 'touch' }))
    frameAt(300)
    expect(handle.getState()).toEqual(held)
  })

  it('jumps straight there with a zero duration', () => {
    const { handle } = mount()
    handle.flyTo(target, 0)
    expect(handle.getState()).toEqual(target)
    expect(frames.size).toBe(0)
  })

  it('jumps straight there under reduced motion', () => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('reduce') }))
    const { handle } = mount()
    handle.flyTo(target)
    expect(handle.getState()).toEqual(target)
  })

  it('clamps the target zoom to the range', () => {
    const { handle } = mount()
    handle.flyTo({ panX: 0, panY: 0, zoom: 10 }, 0)
    expect(handle.getState().zoom).toBe(4)
  })
})
