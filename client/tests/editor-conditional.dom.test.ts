// @vitest-environment happy-dom
//
// The conditional effect's form is hand-built (its params hold lists of
// effects, which the generated form can't draw), so what it writes back to the
// tree is checked here: the condition, both branches, and the edits it refuses.

import { beforeEach, describe, expect, it } from 'vitest'
import { isEffectAllowedOn, listEffectTypes, parseTreeFile, type TreeFile } from '@game/shared'
import testTreeFile from '../../shared/test-trees/test.json'
import { buildEffectsSection } from '../src/dev/editor/effects-editor.js'
import { cloneTree } from '../src/dev/editor/model.js'

type Ref = { type: string } & Record<string, unknown>

const BONUS: Ref = { type: 'baseModifier', stage: 'additive', field: 'r0', value: 1 }
const CONDITIONAL: Ref = {
  type: 'conditional',
  condition: { type: 'generators', count: 3 },
  then: [BONUS],
}

function mount(initial: readonly Ref[], effectHost: 'upgrade' | 'perk' = 'upgrade') {
  const tree: TreeFile = cloneTree(parseTreeFile(testTreeFile))
  let effects: readonly Ref[] = initial
  document.body.replaceChildren(
    buildEffectsSection({
      tree,
      effectHost,
      getEffects: () => effects,
      setEffects: (next) => {
        effects = next
      },
    }),
  )
  /** The section titled `title`, looked up afresh: some edits rebuild the form. */
  const section = (title: string): HTMLElement =>
    [...document.querySelectorAll<HTMLElement>('.ed-section')].find(
      (s) => s.querySelector('.ed-section-title')!.textContent === title,
    )!
  const add = (title: string, type: string): void => {
    const row = section(title).lastElementChild!
    row.querySelector('select')!.value = type
    row.querySelector('button')!.click()
  }
  const condition = (): HTMLElement => document.querySelector<HTMLElement>('.ed-attack-cost-row')!
  const set = (input: HTMLSelectElement | HTMLInputElement, value: string): void => {
    input.value = value
    input.dispatchEvent(new Event('change'))
  }
  return {
    saved: (): Ref => effects[0],
    section,
    add,
    setKind: (value: string): void => {
      set(condition().querySelectorAll('select')[0], value)
    },
    setSubject: (value: string): void => {
      set(condition().querySelectorAll('select')[1], value)
    },
    setNumber: (value: string): void => {
      set(condition().querySelector('input')!, value)
    },
    offered: (title: string): string[] =>
      [...section(title).lastElementChild!.querySelectorAll('option')].map((o) => o.value),
  }
}

beforeEach(() => {
  document.body.innerHTML = ''
})

describe('effects editor — conditional', () => {
  it('adds one with a condition and an effect to hold', () => {
    const form = mount([])
    form.add('Effects', 'conditional')
    expect(form.saved()).toMatchObject({
      type: 'conditional',
      condition: { type: 'generators', count: 1 },
      then: [{ type: 'baseModifier' }],
    })
  })

  it('edits the condition and keeps the branches', () => {
    const form = mount([CONDITIONAL])
    form.setNumber('100')
    form.setSubject('g0')
    // The subject edit keeps the number typed just before it.
    expect(form.saved()).toEqual({
      ...CONDITIONAL,
      condition: { type: 'generators', generator: 'g0', count: 100 },
    })
    form.setKind('production')
    expect(form.saved()).toMatchObject({
      condition: { type: 'production', amount: 1 },
      then: [BONUS],
    })
  })

  it('refuses a number that is not a positive whole count', () => {
    const form = mount([CONDITIONAL])
    form.setNumber('0')
    form.setNumber('2.5')
    expect(form.saved()).toEqual(CONDITIONAL)
  })

  it('adds an otherwise effect, and drops the key with the last one', () => {
    const form = mount([CONDITIONAL])
    form.add('Otherwise (optional)', 'baseModifier')
    expect(form.saved().otherwise).toHaveLength(1)
    form.section('Otherwise (optional)').querySelector<HTMLElement>('.ed-btn-remove')!.click()
    expect(form.saved()).toEqual(CONDITIONAL)
  })

  it('keeps the last effect held while the condition holds, and says why', () => {
    const form = mount([CONDITIONAL])
    form.section('While it holds').querySelector<HTMLElement>('.ed-btn-remove')!.click()
    expect(form.saved()).toEqual(CONDITIONAL)
    expect(document.body.textContent).toContain('needs at least one effect')
  })

  it('offers a branch only what both it and the outer host may hold', () => {
    const offered = mount([CONDITIONAL], 'perk').offered('While it holds')
    const legal = listEffectTypes().filter(
      (t) => isEffectAllowedOn(t, 'conditional') && isEffectAllowedOn(t, 'perk'),
    )
    expect([...offered].sort()).toEqual([...legal].sort())
    expect(offered).not.toContain('conditional')
  })
})
