// @vitest-environment happy-dom
//
// The attack editor's scaling section: the switch adds and removes the block,
// and the fields write it. DOM tier because the form is what is under test.

import { beforeEach, describe, expect, it } from 'vitest'
import { parseTreeFile } from '@game/shared'
import testTreeFile from '@game/shared/test-trees/test.json'
import { cloneTree, setAttackKind } from '../src/dev/editor/model.js'
import { createAttacksView } from '../src/dev/editor/views/attacks.js'

function mount() {
  const tree = cloneTree(parseTreeFile(testTreeFile))
  const host = document.createElement('div')
  document.body.append(host)
  createAttacksView().mount(host, {
    tree,
    markDirty: () => {},
    setStatus: () => {},
    requestRefresh: () => {},
  })
  // The first card is `a0`, an active attack.
  const field = (label: string): HTMLInputElement | undefined =>
    [...host.querySelector('.ed-gen-card')!.querySelectorAll<HTMLElement>('.ed-gen-field')]
      .find((f) => f.querySelector('.ed-gen-field-label')?.textContent === label)
      ?.querySelector('input') ?? undefined
  const set = (label: string, value: string): void => {
    const input = field(label)!
    input.value = value
    input.dispatchEvent(new Event('change'))
  }
  const toggle = (on: boolean): void => {
    const box = field('Player picks the force')!
    box.checked = on
    box.dispatchEvent(new Event('change'))
  }
  return { attack: tree.attacks[0], tree, field, set, toggle }
}

beforeEach(() => {
  document.body.innerHTML = ''
})

describe('attack editor — scaling', () => {
  it('turns scaling on with a legal block, edits it, and turns it off', () => {
    const { attack, field, set, toggle } = mount()
    expect(field('Max force ×')).toBeUndefined()

    toggle(true)
    expect(attack.scaling).toEqual({ max: 2, prepareCost: 1, power: 1 })
    set('Max force ×', '3')
    set('Cooldown growth', '0.5')
    set('Cost growth', '0')
    expect(attack.scaling).toEqual({ max: 3, cooldown: 0.5, power: 1 })

    toggle(false)
    expect(attack).not.toHaveProperty('scaling')
  })

  it('drops the block when the attack becomes passive', () => {
    const { attack, tree, toggle } = mount()
    toggle(true)
    setAttackKind(tree, attack.id, 'passive')
    expect(attack).not.toHaveProperty('scaling')
  })
})
