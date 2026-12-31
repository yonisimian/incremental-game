// The key map: defaults, the player's changes and how they're stored, one key
// per action, and labels. Unit tier: no DOM, a Map stands in for localStorage.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const store = new Map<string, string>()

vi.stubGlobal('localStorage', {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => store.set(k, v),
  removeItem: (k: string) => store.delete(k),
})

type KeyMap = typeof import('../src/ui/key-map.js')

/** A fresh copy of the module, reading whatever is stored now. */
async function load(): Promise<KeyMap> {
  vi.resetModules()
  return import('../src/ui/key-map.js')
}

/** A keydown as the browser would build it, with no modifiers unless given. */
function keydown(code: string, mods: Partial<KeyboardEvent> = {}): KeyboardEvent {
  return {
    code,
    key: '',
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    metaKey: false,
    ...mods,
  } as KeyboardEvent
}

beforeEach(() => {
  store.clear()
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('key map — defaults', () => {
  it('puts every action on its default key', async () => {
    const km = await load()
    expect(km.actionFor(keydown('Space'))).toBe('click')
    expect(km.actionFor(keydown('KeyZ'))).toBe('clickTarget')
    expect(km.actionFor(keydown('Tab'))).toBe('highlight')
    expect(km.actionFor(keydown('Digit1'))).toBe('tab0')
    expect(km.actionFor(keydown('Digit0'))).toBe('tab9')
    expect(km.actionFor(keydown('ArrowLeft'))).toBe('prevTab')
    expect(km.actionFor(keydown('ArrowRight'))).toBe('nextTab')
    expect(km.actionFor(keydown('Backspace'))).toBe('zoomOut')
    expect(km.actionFor(keydown('KeyP'))).toBe('pause')
    expect(km.actionFor(keydown('F6'))).toBe('diagnostics')
    expect(km.isDefaultKeyMap()).toBe(true)
  })

  it('matches modifiers exactly', async () => {
    const km = await load()
    expect(km.actionFor(keydown('KeyZ', { shiftKey: true }))).toBeNull()
    expect(km.actionFor(keydown('Digit1', { ctrlKey: true }))).toBeNull()
    expect(km.actionFor(keydown('Digit1', { altKey: true }))).toBeNull()
  })

  it('never matches with Meta held, even a key bound with no modifiers', async () => {
    const km = await load()
    expect(km.actionFor(keydown('Digit1', { metaKey: true }))).toBeNull()
  })
})

describe('key map — rebinding', () => {
  it('moves an action to a new key, with its modifiers', async () => {
    const km = await load()
    km.setBinding('click', { code: 'KeyX', ctrl: true })
    expect(km.actionFor(keydown('KeyX', { ctrlKey: true }))).toBe('click')
    expect(km.actionFor(keydown('KeyX'))).toBeNull()
    expect(km.actionFor(keydown('Space'))).toBeNull()
  })

  it('unbinds the action that held the key', async () => {
    const km = await load()
    km.setBinding('click', { code: 'KeyZ' })
    expect(km.actionFor(keydown('KeyZ'))).toBe('click')
    expect(km.bindingOf('clickTarget')).toBeNull()
  })

  it('keeps a stolen action unbound when the thief moves on', async () => {
    const km = await load()
    km.setBinding('click', { code: 'KeyZ' })
    km.setBinding('click', { code: 'KeyX' })
    expect(km.bindingOf('clickTarget')).toBeNull()
    expect(km.actionFor(keydown('KeyZ'))).toBeNull()
  })

  it('unbinds with null', async () => {
    const km = await load()
    km.setBinding('pause', null)
    expect(km.bindingOf('pause')).toBeNull()
    expect(km.actionFor(keydown('KeyP'))).toBeNull()
  })

  it('tells listeners about every change', async () => {
    const km = await load()
    const listener = vi.fn<() => void>()
    km.onKeyMapChange(listener)
    km.setBinding('click', { code: 'KeyX' })
    km.resetBindings()
    expect(listener).toHaveBeenCalledTimes(2)
  })

  it('resets every action to its default', async () => {
    const km = await load()
    km.setBinding('click', { code: 'KeyZ' })
    km.resetBindings()
    expect(km.actionFor(keydown('Space'))).toBe('click')
    expect(km.actionFor(keydown('KeyZ'))).toBe('clickTarget')
    expect(km.isDefaultKeyMap()).toBe(true)
  })
})

describe('key map — storage', () => {
  it('stores only the changes, and nothing once all are defaults again', async () => {
    const km = await load()
    km.setBinding('click', { code: 'KeyX' })
    expect(JSON.parse(store.get('key-map')!)).toEqual({ click: { code: 'KeyX' } })

    km.setBinding('click', { code: 'Space' })
    expect(store.has('key-map')).toBe(false)
  })

  it("keeps a default key's label when the player's layout prints it differently", async () => {
    const km = await load()
    km.setBinding('clickTarget', { code: 'KeyZ', label: 'W' })
    expect(km.keyLabel(km.bindingOf('clickTarget')!)).toBe('W')
    km.setBinding('clickTarget', { code: 'KeyZ', label: 'Z' })
    expect(km.isDefaultKeyMap()).toBe(true)
  })

  it('loads the stored changes', async () => {
    store.set('key-map', JSON.stringify({ click: { code: 'KeyX' }, pause: null }))
    const km = await load()
    expect(km.actionFor(keydown('KeyX'))).toBe('click')
    expect(km.bindingOf('pause')).toBeNull()
    expect(km.actionFor(keydown('KeyZ'))).toBe('clickTarget')
  })

  it('falls back to the defaults on bad JSON', async () => {
    store.set('key-map', '{not json')
    const km = await load()
    expect(km.actionFor(keydown('Space'))).toBe('click')
  })

  it('drops unknown actions and malformed keys', async () => {
    store.set(
      'key-map',
      JSON.stringify({ jump: { code: 'KeyJ' }, click: { code: 42 }, pause: 'KeyQ' }),
    )
    const km = await load()
    expect(km.actionFor(keydown('KeyJ'))).toBeNull()
    expect(km.actionFor(keydown('Space'))).toBe('click')
    expect(km.actionFor(keydown('KeyP'))).toBe('pause')
  })

  it('never lets stale data put two actions on one key', async () => {
    // Both claim X; the first in the list wins, and Z (clickTarget's default) stays.
    store.set('key-map', JSON.stringify({ click: { code: 'KeyX' }, pause: { code: 'KeyX' } }))
    const km = await load()
    expect(km.actionFor(keydown('KeyX'))).toBe('click')
    expect(km.bindingOf('pause')).toBeNull()
  })

  it("lets a player's change win a key over another action's default", async () => {
    store.set('key-map', JSON.stringify({ click: { code: 'KeyZ' } }))
    const km = await load()
    expect(km.actionFor(keydown('KeyZ'))).toBe('click')
    expect(km.bindingOf('clickTarget')).toBeNull()
  })
})

describe('key map — labels', () => {
  it('names letters, digits, arrows and named keys', async () => {
    const km = await load()
    expect(km.keyLabel({ code: 'KeyZ' })).toBe('Z')
    expect(km.keyLabel({ code: 'Digit1' })).toBe('1')
    expect(km.keyLabel({ code: 'ArrowLeft' })).toBe('←')
    expect(km.keyLabel({ code: 'BracketLeft' })).toBe('[')
    expect(km.keyLabel({ code: 'F6' })).toBe('F6')
    expect(km.keyLabel({ code: 'Numpad4' })).toBe('Num 4')
  })

  it('puts modifiers first', async () => {
    const km = await load()
    expect(km.keyParts({ code: 'KeyZ', ctrl: true, alt: true, shift: true })).toEqual([
      'Ctrl',
      'Alt',
      'Shift',
      'Z',
    ])
    expect(km.keyLabel({ code: 'KeyZ', ctrl: true })).toBe('Ctrl+Z')
  })

  it("prefers the label stored with the player's own key", async () => {
    const km = await load()
    expect(km.keyLabel({ code: 'KeyZ', label: 'W' })).toBe('W')
  })

  it('keeps the printed character of a pressed key, but not a shifted or Alt one', async () => {
    const km = await load()
    expect(km.labelFromEvent(keydown('KeyW', { key: 'z' }))).toBe('Z')
    expect(km.labelFromEvent(keydown('Digit1', { key: '!', shiftKey: true }))).toBeUndefined()
    expect(km.labelFromEvent(keydown('KeyZ', { key: 'Ω', altKey: true }))).toBeUndefined()
    expect(km.labelFromEvent(keydown('Space', { key: ' ' }))).toBeUndefined()
    expect(km.labelFromEvent(keydown('F6', { key: 'F6' }))).toBeUndefined()
  })

  it("names default keys by the player's layout where the browser tells it", async () => {
    const realNavigator = globalThis.navigator
    vi.stubGlobal('navigator', {
      keyboard: { getLayoutMap: () => Promise.resolve(new Map([['KeyZ', 'w']])) },
    })
    const km = await load()
    const changed = new Promise<void>((resolve) => {
      km.onKeyMapChange(resolve)
    })
    km.loadKeyboardLayout()
    await changed
    expect(km.keyLabel({ code: 'KeyZ' })).toBe('W')
    expect(km.keyLabel({ code: 'ArrowLeft' })).toBe('←')
    vi.stubGlobal('navigator', realNavigator)
  })
})
