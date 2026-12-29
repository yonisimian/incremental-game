// @vitest-environment happy-dom
//
// An effect flagged `drawback` (the cost half of a trade-off upgrade) is marked
// as one in the effects editor by a header toggle, toggling mirrors the value so
// the block still saves, and a cleared flag never reaches the tree file as
// `false`. DOM tier because the behavior is the form's: the toggle, the class,
// the field rewrite.

import { beforeEach, describe, expect, it } from 'vitest'
import { parseTreeFile } from '@game/shared'
import testTreeFile from '@game/shared/test-trees/test.json'
import { cloneTree } from '../src/dev/editor/model.js'
import { buildEffectsSection } from '../src/dev/editor/effects-editor.js'

interface EffectEntry {
  readonly type: string
  readonly [param: string]: unknown
}

function mount(initial: EffectEntry) {
  let effects: readonly EffectEntry[] = [initial]
  const section = buildEffectsSection({
    tree: cloneTree(parseTreeFile(testTreeFile)),
    effectHost: 'upgrade',
    getEffects: () => effects,
    setEffects: (next) => {
      effects = next
    },
  })
  document.body.append(section)
  const row = (label: string): HTMLElement =>
    [...section.querySelectorAll<HTMLElement>('.ed-field')].find(
      (r) => r.querySelector('.ed-field-label')?.textContent === label,
    )!
  const block = (): HTMLElement => section.querySelector<HTMLElement>('.ed-effect')!
  const toggle = (): HTMLButtonElement =>
    block().querySelector<HTMLButtonElement>('.ed-effect-drawback')!
  return {
    saved: (): EffectEntry => effects[0],
    marked: (): boolean =>
      block().classList.contains('ed-effect--drawback') &&
      toggle().getAttribute('aria-pressed') === 'true',
    toggleHidden: (): boolean => toggle().hidden === true,
    labels: (): string[] =>
      [...section.querySelectorAll('.ed-field-label')].map((l) => l.textContent),
    number: (label: string): string => row(label).querySelector('input')!.value,
    setNumber: (label: string, value: string): void => {
      const input = row(label).querySelector('input')!
      input.value = value
      input.dispatchEvent(new Event('change'))
    },
    toggleDrawback: (): void => {
      toggle().click()
    },
  }
}

beforeEach(() => {
  document.body.innerHTML = ''
})

describe('effects editor — drawback effects', () => {
  it('marks a flagged effect and leaves an unflagged one plain', () => {
    const flagged = mount({
      type: 'baseModifier',
      stage: 'multiplicative',
      field: 'r0',
      value: 0.5,
      drawback: true,
    })
    expect(flagged.marked()).toBe(true)
    document.body.innerHTML = ''
    const plain = mount({ type: 'baseModifier', stage: 'multiplicative', field: 'r0', value: 2 })
    expect(plain.marked()).toBe(false)
    expect(plain.toggleHidden()).toBe(false)
    expect(plain.labels()).not.toContain('drawback (optional)')
  })

  it('hides the toggle on an effect that takes no drawback', () => {
    const form = mount({ type: 'highlightMultiplier', value: 2 })
    expect(form.toggleHidden()).toBe(true)
  })

  it('mirrors the value when toggled on, so the block still saves', () => {
    const form = mount({ type: 'baseModifier', stage: 'multiplicative', field: 'r0', value: 2 })
    form.toggleDrawback()
    expect(form.saved()).toEqual({
      type: 'baseModifier',
      stage: 'multiplicative',
      field: 'r0',
      value: 0.5,
      drawback: true,
    })
    expect(form.number('value')).toBe('0.5')
    expect(form.marked()).toBe(true)
  })

  it('negates an additive value and inverts a cost factor', () => {
    const additive = mount({ type: 'baseModifier', stage: 'additive', field: 'r0', value: 3 })
    additive.toggleDrawback()
    expect(additive.saved()).toMatchObject({ value: -3, drawback: true })
    document.body.innerHTML = ''
    const cost = mount({ type: 'upgradeCost', category: 'c0', costFactor: 0.5 })
    cost.toggleDrawback()
    expect(cost.saved()).toMatchObject({ costFactor: 2, drawback: true })
  })

  it('drops the flag from the tree when it is cleared, rather than saving false', () => {
    const form = mount({
      type: 'attackStat',
      attack: 'a0',
      stat: 'power',
      op: 'mult',
      value: 0.5,
      drawback: true,
    })
    form.toggleDrawback()
    expect(form.saved()).toEqual({
      type: 'attackStat',
      attack: 'a0',
      stat: 'power',
      op: 'mult',
      value: 2,
    })
    expect(form.marked()).toBe(false)
  })

  it('does not add the flag when another field is edited', () => {
    const form = mount({ type: 'baseModifier', stage: 'multiplicative', field: 'r0', value: 2 })
    form.setNumber('value', '3')
    expect(form.saved()).not.toHaveProperty('drawback')
  })
})
