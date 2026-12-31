// @vitest-environment happy-dom
//
// Text typed into a number box. DOM tier because the guard is an event listener
// on the editor's pane that has to run before each field's own handler. A
// browser reports such a box as empty with `validity.badInput` set; happy-dom
// has no such parsing, so the test sets both by hand.

import { afterEach, describe, expect, it } from 'vitest'
import { DEFAULT_MODE } from '@game/shared'
import { initEditor } from '../src/dev/editor/index.js'

let teardown: (() => void) | null = null

function mount(section: string): HTMLElement {
  const pane = document.createElement('div')
  document.body.appendChild(pane)
  teardown = initEditor(pane, DEFAULT_MODE)
  pane.querySelector<HTMLButtonElement>(`.dev-tab[data-section="${section}"]`)!.click()
  return pane
}

afterEach(() => {
  teardown?.()
  teardown = null
  document.body.innerHTML = ''
})

/** Enter `box`, leave it holding unreadable text, and commit. */
function typeLetters(box: HTMLInputElement): void {
  box.dispatchEvent(new FocusEvent('focusin', { bubbles: true }))
  box.value = ''
  Object.defineProperty(box, 'validity', { value: { badInput: true }, configurable: true })
  box.dispatchEvent(new Event('change', { bubbles: true }))
}

/** The number box labelled `label`, looked up afresh so a re-render shows the tree's value. */
function box(pane: HTMLElement, label: string): HTMLInputElement {
  const field = [...pane.querySelectorAll<HTMLElement>('label')].find((l) =>
    l.textContent.trim().startsWith(label),
  )!
  return field.querySelector<HTMLInputElement>('input[type="number"]')!
}

const remount = (pane: HTMLElement, section: string): void => {
  pane.querySelector<HTMLButtonElement>('.dev-tab[data-section="resources"]')!.click()
  pane.querySelector<HTMLButtonElement>(`.dev-tab[data-section="${section}"]`)!.click()
}

describe('editor number boxes', () => {
  it.each([
    ['attacks', 'Prepare time'],
    ['generators', 'Base cost'],
    ['generators', 'Limit'],
  ])('keeps the %s %s when text is typed, and says so', (section, label) => {
    const pane = mount(section)
    const before = box(pane, label).value
    typeLetters(box(pane, label))
    expect(box(pane, label).value).toBe(before)
    expect(pane.textContent).toContain("That isn't a number")
    remount(pane, section)
    expect(box(pane, label).value).toBe(before)
  })

  it('still takes a number', () => {
    const pane = mount('generators')
    const input = box(pane, 'Base cost')
    input.value = '77'
    input.dispatchEvent(new Event('change', { bubbles: true }))
    remount(pane, 'generators')
    expect(box(pane, 'Base cost').value).toBe('77')
  })
})
