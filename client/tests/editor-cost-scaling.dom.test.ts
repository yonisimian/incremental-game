// @vitest-environment happy-dom
//
// The cost rows' scaling controls: picking a formula or a price table, and a
// malformed entry (a falling table, a zero factor) reported under its row while
// the tree keeps its last sound entry. Both the inspector's upgrade cost rows
// and the generators view build the same controls. DOM tier because which box
// shows, what a pick seeds and where a refusal lands are the behavior.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { parseTreeFile, toModeDefinition, type TreeFile } from '@game/shared'
import testTreeFile from '@game/shared/test-trees/test.json'
import { renderInspector, type InspectorContext } from '../src/dev/editor/inspector.js'
import { cloneTree, collectIds, findNode, listCategories } from '../src/dev/editor/model.js'
import { createGeneratorsView } from '../src/dev/editor/views/generators.js'
import type { EditorContext } from '../src/dev/editor/views/types.js'

afterEach(() => {
  document.body.innerHTML = ''
})

interface Row {
  readonly tree: TreeFile
  readonly onChange: ReturnType<typeof vi.fn>
  readonly host: HTMLElement
}

/** Inspect upgrade `nodeId` of a fresh copy of the test tree. */
function inspect(nodeId: string): Row {
  const tree = cloneTree(parseTreeFile(testTreeFile))
  const onChange = vi.fn()
  const ctx: InspectorContext = {
    tree,
    node: findNode(tree, nodeId)!,
    allIds: collectIds(tree),
    currencies: tree.resources.map((key) => ({ key, label: key })),
    parentId: null,
    descendantIds: [nodeId],
    categories: listCategories(tree),
    categoryById: new Map(),
    onReparent: vi.fn(),
    onMoveCategory: vi.fn(),
    onChange,
  }
  const host = document.createElement('div')
  document.body.appendChild(host)
  renderInspector(host, ctx)
  return { tree, onChange, host }
}

const q = (host: HTMLElement, selector: string): HTMLElement =>
  host.querySelector<HTMLElement>(selector)!
const qInput = (host: HTMLElement, selector: string): HTMLInputElement =>
  host.querySelector<HTMLInputElement>(selector)!
const qSelect = (host: HTMLElement, selector: string): HTMLSelectElement =>
  host.querySelector<HTMLSelectElement>(selector)!

function pick(select: HTMLSelectElement, value: string): void {
  select.value = value
  select.dispatchEvent(new Event('change'))
}

function type(input: HTMLInputElement, value: string): void {
  input.value = value
  input.dispatchEvent(new Event('change'))
}

describe('inspector cost scaling', () => {
  it('offers the five curves and flat', () => {
    const { host } = inspect('curve-power')
    const labels = [...qSelect(host, '.ed-cost-scaling').options].map((o) => o.textContent)
    expect(labels).toEqual(['Flat', 'Linear', 'Exponential', 'Power', 'Logarithmic', 'Table'])
  })

  it('shows a formula its factor box and a table its price list', () => {
    const power = inspect('curve-power').host
    expect(qInput(power, '.ed-cost-factor').hidden).toBe(false)
    expect(qInput(power, '.ed-cost-table').hidden).toBe(true)
    document.body.innerHTML = ''
    const table = inspect('curve-table').host
    expect(qInput(table, '.ed-cost-factor').hidden).toBe(true)
    expect(qInput(table, '.ed-cost-table').value).toBe('25, 60, 150')
  })

  it('switches a formula to a table seeded with its own prices', () => {
    const { tree, host, onChange } = inspect('curve-power')
    pick(qSelect(host, '.ed-cost-scaling'), 'table')
    expect(findNode(tree, 'curve-power')!.cost[0].r0).toEqual({
      baseCost: 10,
      scaleType: 'table',
      table: [40, 90, 160, 250],
    })
    expect(qInput(host, '.ed-cost-table').value).toBe('40, 90, 160, 250')
    expect(onChange).toHaveBeenCalled()
  })

  it('starts a newly picked formula from its default factor', () => {
    const { tree, host } = inspect('curve-table')
    pick(qSelect(host, '.ed-cost-scaling'), 'logarithmic')
    expect(findNode(tree, 'curve-table')!.cost[0].r0).toEqual({
      baseCost: 10,
      scaleType: 'logarithmic',
      scaleFactor: 1,
    })
  })

  it('writes an edited price list', () => {
    const { tree, host } = inspect('curve-table')
    type(qInput(host, '.ed-cost-table'), '20 30, 45')
    expect(findNode(tree, 'curve-table')!.cost[0].r0.table).toEqual([20, 30, 45])
    expect(() => toModeDefinition(tree)).not.toThrow()
  })

  it('refuses a falling table under the row and keeps the last sound one', () => {
    const { tree, host, onChange } = inspect('curve-table')
    const input = q(host, '.ed-cost-table') as HTMLInputElement
    type(input, '25, 20')
    expect(q(host, '.ed-cost-error').textContent).toMatch(/is 20, below level 1's 25/u)
    expect(input.classList.contains('invalid')).toBe(true)
    expect(input.value).toBe('25, 20')
    expect(findNode(tree, 'curve-table')!.cost[0].r0.table).toEqual([25, 60, 150])
    expect(onChange).not.toHaveBeenCalled()

    type(input, '25, 30')
    expect(q(host, '.ed-cost-error').textContent).toBe('')
    expect(findNode(tree, 'curve-table')!.cost[0].r0.table).toEqual([25, 30])
  })

  it('refuses a price list that does not read as numbers', () => {
    const { tree, host } = inspect('curve-table')
    type(qInput(host, '.ed-cost-table'), '25, lots')
    expect(q(host, '.ed-cost-error').textContent).toBe("'lots' is not a number")
    expect(findNode(tree, 'curve-table')!.cost[0].r0.table).toEqual([25, 60, 150])
  })

  it('refuses a base raised above the first table price', () => {
    const { tree, host } = inspect('curve-table')
    type(qInput(host, '.ed-cost-amount'), '30')
    expect(q(host, '.ed-cost-error').textContent).toMatch(/below baseCost 30/u)
    expect(findNode(tree, 'curve-table')!.cost[0].r0.baseCost).toBe(10)
  })

  it('refuses a zero factor', () => {
    const { tree, host } = inspect('curve-power')
    type(qInput(host, '.ed-cost-factor'), '0')
    expect(q(host, '.ed-cost-error').textContent).toMatch(/Factor must be positive/u)
    expect(findNode(tree, 'curve-power')!.cost[0].r0.scaleFactor).toBe(2)
  })

  it('disables scaling on a one-shot upgrade', () => {
    const { host } = inspect('goal')
    expect(qSelect(host, '.ed-cost-scaling').disabled).toBe(true)
    expect(qInput(host, '.ed-cost-factor').disabled).toBe(true)
  })
})

describe('generators view cost scaling', () => {
  function mountGenerators(): { tree: TreeFile; host: HTMLElement } {
    const tree = cloneTree(parseTreeFile(testTreeFile))
    const ctx: EditorContext = {
      tree,
      markDirty: () => {},
      setStatus: () => {},
      requestRefresh: () => {},
    }
    const host = document.createElement('div')
    document.body.append(host)
    createGeneratorsView().mount(host, ctx)
    return { tree, host }
  }

  it('gives the first generator a price table', () => {
    const { tree, host } = mountGenerators()
    const card = q(host, '.ed-gen-card')
    pick(qSelect(card, '.ed-cost-scaling'), 'table')
    // g0: 10 r1 at ×1.15 → 11.5, 13.2, 15.2, 17.5, rounded.
    expect(tree.generators[0].cost).toEqual({
      r1: { baseCost: 10, scaleType: 'table', table: [12, 13, 15, 17] },
    })
    type(qInput(card, '.ed-cost-table'), '12, 9')
    expect(q(card, '.ed-cost-error').textContent).toMatch(/is 9, below level 1's 12/u)
    expect(tree.generators[0].cost.r1.table).toEqual([12, 13, 15, 17])
  })

  it('writes a power curve from the base and factor boxes', () => {
    const { tree, host } = mountGenerators()
    const card = q(host, '.ed-gen-card')
    pick(qSelect(card, '.ed-cost-scaling'), 'power')
    type(qInput(card, '.ed-cost-factor'), '1.5')
    const base = [...card.querySelectorAll<HTMLElement>('.ed-gen-field')]
      .find((f) => f.querySelector('.ed-gen-field-label')?.textContent === 'Base cost')!
      .querySelector('input')!
    type(base, '20')
    expect(tree.generators[0].cost).toEqual({
      r1: { baseCost: 20, scaleType: 'power', scaleFactor: 1.5 },
    })
  })
})
