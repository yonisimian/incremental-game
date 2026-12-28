// @vitest-environment happy-dom
//
// Undo / redo in the editor shell. DOM tier because the behavior is the shell's
// wiring: the keyboard shortcuts, leaving text fields to the browser's own
// undo, coalescing a typing run, and re-mounting the section an edit was made
// in with its selection kept.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_MODE } from '@game/shared'
import { initEditor } from '../src/dev/editor/index.js'

let teardown: (() => void) | null = null

function mount(): HTMLElement {
  const pane = document.createElement('div')
  document.body.appendChild(pane)
  teardown = initEditor(pane, DEFAULT_MODE)
  return pane
}

afterEach(() => {
  teardown?.()
  teardown = null
  document.body.innerHTML = ''
})

/** Press a key where focus is, so it bubbles to the window like a real one. */
function press(key: string, mods: KeyboardEventInit = { ctrlKey: true }): KeyboardEvent {
  const e = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...mods })
  ;(document.activeElement ?? document.body).dispatchEvent(e)
  return e
}

const $ = (selector: string): HTMLElement => document.querySelector<HTMLElement>(selector)!
const btn = (selector: string): HTMLButtonElement =>
  document.querySelector<HTMLButtonElement>(selector)!
const field = (selector: string): HTMLInputElement =>
  document.querySelector<HTMLInputElement>(selector)!
const drawn = (): (string | undefined)[] =>
  [...document.querySelectorAll<HTMLElement>('.ed-node')].map((n) => n.dataset.nodeId)
const tab = (section: string): HTMLButtonElement => btn(`.dev-tab[data-section="${section}"]`)

/** Type `text` into a field that commits per keystroke, then leave it. */
function typeInto(input: HTMLInputElement, text: string): void {
  input.focus()
  for (const ch of text) {
    input.value += ch
    input.dispatchEvent(new Event('input', { bubbles: true }))
  }
  input.dispatchEvent(new Event('change', { bubbles: true }))
  input.blur()
}

const firstResourceName = (): HTMLInputElement =>
  $('.ed-res-table .ed-form-row').querySelectorAll<HTMLInputElement>('input[type="text"]')[2]

describe('editor undo / redo', () => {
  it('undoes with Ctrl+Z and redoes with Ctrl+Shift+Z and Ctrl+Y', () => {
    mount()
    const before = drawn()
    btn('#ed-add-btn').click()
    expect(drawn()).toHaveLength(before.length + 1)

    expect(press('z').defaultPrevented).toBe(true)
    expect(drawn()).toEqual(before)

    press('Z', { ctrlKey: true, shiftKey: true })
    expect(drawn()).toHaveLength(before.length + 1)

    press('z', { metaKey: true })
    expect(drawn()).toEqual(before)
    press('y')
    expect(drawn()).toHaveLength(before.length + 1)
  })

  it('reads the physical key on a non-Latin layout', () => {
    mount()
    const before = drawn()
    btn('#ed-add-btn').click()
    expect(press('ז', { ctrlKey: true, code: 'KeyZ' }).defaultPrevented).toBe(true)
    expect(drawn()).toEqual(before)
  })

  it('leaves Ctrl+Z to the browser inside a text field', () => {
    mount()
    const before = drawn()
    btn('#ed-add-btn').click()
    field('#ed-cat-name').focus()
    expect(press('z').defaultPrevented).toBe(false)
    expect(drawn()).toHaveLength(before.length + 1)
  })

  it('ignores Z without a modifier', () => {
    mount()
    btn('#ed-add-btn').click()
    const after = drawn()
    expect(press('z', {}).defaultPrevented).toBe(false)
    expect(press('z', { ctrlKey: true, altKey: true }).defaultPrevented).toBe(false)
    expect(drawn()).toEqual(after)
  })

  it('keeps the selected node and its inspector across an undo', () => {
    mount()
    $('.ed-node[data-node-id="goal"]').dispatchEvent(
      new PointerEvent('pointerdown', { bubbles: true, button: 0 }),
    )
    window.dispatchEvent(new PointerEvent('pointerup'))
    const flavor = [...document.querySelectorAll('#ed-inspector .ed-section')].find(
      (s) => s.querySelector('h4')?.textContent === 'Flavor',
    )!
    const icon = flavor.querySelectorAll<HTMLInputElement>('input')[1]
    const original = icon.value
    icon.value = '🧪'
    icon.dispatchEvent(new Event('change', { bubbles: true }))
    expect($('.ed-node[data-node-id="goal"]').textContent).toContain('🧪')

    press('z')
    expect($('.ed-node.selected').getAttribute('data-node-id')).toBe('goal')
    expect($('.ed-node[data-node-id="goal"]').textContent).toContain(original)
    expect($('#ed-inspector').textContent).toContain('Flavor')
  })

  it('keeps the canvas pan and zoom across an undo', () => {
    mount()
    $('#ed-viewport').dispatchEvent(new WheelEvent('wheel', { deltaY: -100, cancelable: true }))
    const zoomed = $('#ed-canvas').style.transform
    btn('#ed-add-btn').click()
    press('z')
    expect($('#ed-canvas').style.transform).toBe(zoomed)
  })

  it('recenters when an undo removes the category on the canvas', () => {
    mount()
    const centered = $('#ed-canvas').style.transform
    btn('#ed-cat-add').click()
    expect($('#ed-canvas').style.transform).not.toBe(centered)
    btn('#ed-undo-btn').click()
    expect($('#ed-canvas').style.transform).toBe(centered)
  })

  it('makes one drag one step', () => {
    mount()
    const style = (): string => $('.ed-node[data-node-id="goal"]').style.cssText
    const start = style()
    $('.ed-node[data-node-id="goal"]').dispatchEvent(
      new PointerEvent('pointerdown', { bubbles: true, button: 0, clientX: 0, clientY: 0 }),
    )
    for (const x of [100, 200, 300]) {
      window.dispatchEvent(new PointerEvent('pointermove', { clientX: x, clientY: x }))
    }
    window.dispatchEvent(new PointerEvent('pointerup'))
    expect(style()).not.toBe(start)
    expect(btn('#ed-undo-btn').disabled).toBe(false)

    press('z')
    expect(style()).toBe(start)
    expect(btn('#ed-undo-btn').disabled).toBe(true)
  })

  it('undoes a typing run in one step, then returns to its section', () => {
    mount()
    tab('resources').click()
    const original = firstResourceName().value
    typeInto(firstResourceName(), 'xyz')
    expect(firstResourceName().value).toBe(`${original}xyz`)

    tab('tree').click()
    press('z')
    expect(tab('resources').classList.contains('active')).toBe(true)
    expect(firstResourceName().value).toBe(original)
    expect(btn('#ed-undo-btn').disabled).toBe(true)
    expect($('#ed-status').textContent).toContain('Undid')
  })

  it('splits typing runs at the field change', () => {
    mount()
    tab('resources').click()
    const original = firstResourceName().value
    typeInto(firstResourceName(), 'ab')
    typeInto(firstResourceName(), 'cd')
    press('z')
    expect(firstResourceName().value).toBe(`${original}ab`)
    press('z')
    expect(firstResourceName().value).toBe(original)
  })

  it('drives the toolbar buttons, and forgets history on reset', () => {
    mount()
    const undoBtn = btn('#ed-undo-btn')
    const redoBtn = btn('#ed-redo-btn')
    expect(undoBtn.disabled).toBe(true)
    expect(redoBtn.disabled).toBe(true)

    const before = drawn()
    btn('#ed-add-btn').click()
    undoBtn.click()
    expect(drawn()).toEqual(before)
    expect(redoBtn.disabled).toBe(false)
    redoBtn.click()
    expect(drawn()).toHaveLength(before.length + 1)

    btn('#ed-reset-btn').click()
    expect(undoBtn.disabled).toBe(true)
    expect(redoBtn.disabled).toBe(true)
  })

  it('stops listening once torn down', () => {
    mount()
    btn('#ed-add-btn').click()
    teardown?.()
    teardown = null
    expect(press('z').defaultPrevented).toBe(false)
  })

  it('removes every listener it put on the pane, which outlives it', () => {
    const pane = document.createElement('div')
    document.body.appendChild(pane)
    const added = vi.spyOn(pane, 'addEventListener')
    const removed = vi.spyOn(pane, 'removeEventListener')
    initEditor(pane, DEFAULT_MODE)()
    expect(removed.mock.calls).toEqual(added.mock.calls)
  })
})
