// @vitest-environment happy-dom
//
// The pact editor's condition section: the switch adds and removes the block,
// the fields write it, and resource edits keep it pointing at a live resource.
// DOM tier because the form is what is under test.

import { beforeEach, describe, expect, it } from 'vitest'
import { parseTreeFile } from '@game/shared'
import testTreeFile from '@game/shared/test-trees/test.json'
import {
  cloneTree,
  renameResource,
  resourceReferences,
  setPactKind,
} from '../src/dev/editor/model.js'
import { createPactsView } from '../src/dev/editor/views/pacts.js'

function mount() {
  const tree = cloneTree(parseTreeFile(testTreeFile))
  const index = tree.pacts.findIndex((p) => p.id === 'drum-accord')
  const host = document.createElement('div')
  document.body.append(host)
  createPactsView().mount(host, {
    tree,
    markDirty: () => {},
    setStatus: () => {},
    requestRefresh: () => {},
  })
  const control = (label: string): HTMLInputElement | HTMLSelectElement | undefined =>
    [...host.querySelectorAll('.ed-gen-card')[index].querySelectorAll<HTMLElement>('.ed-gen-field')]
      .find((f) => f.querySelector('.ed-gen-field-label')?.textContent === label)
      ?.querySelector<HTMLInputElement | HTMLSelectElement>('input, select') ?? undefined
  const set = (label: string, value: string): void => {
    const input = control(label)!
    input.value = value
    input.dispatchEvent(new Event('change'))
  }
  const toggle = (on: boolean): void => {
    const box = control('Only if the enemy spends') as HTMLInputElement
    box.checked = on
    box.dispatchEvent(new Event('change'))
  }
  return { tree, pact: tree.pacts[index], control, set, toggle }
}

beforeEach(() => {
  document.body.innerHTML = ''
})

describe('pact editor — condition', () => {
  it('turns a condition on, keeps every edit, and turns it off', () => {
    const { pact, control, set, toggle } = mount()
    expect(control('Within /s')).toBeUndefined()
    toggle(true)
    set('Amount', '5000')
    set('Within /s', '15')
    set('Resource', 'r1')
    expect(pact.condition).toEqual({
      type: 'enemySpent',
      resource: 'r1',
      amount: 5000,
      withinSec: 15,
    })
    toggle(false)
    expect(pact).not.toHaveProperty('condition')
  })

  it('follows a resource rename, and blocks deleting its resource', () => {
    const { tree, pact, set, toggle } = mount()
    toggle(true)
    set('Resource', 'r1')
    expect(resourceReferences(tree, 'r1')).toContain("pact 'drum-accord' condition")
    renameResource(tree, 'r1', 'ale')
    expect(pact.condition?.resource).toBe('ale')
  })

  it('drops the condition with the rest of the timings on a switch to passive', () => {
    const { tree, pact, toggle } = mount()
    toggle(true)
    pact.effects = []
    expect(setPactKind(tree, pact.id, 'passive').ok).toBe(true)
    expect(pact).not.toHaveProperty('condition')
  })
})
