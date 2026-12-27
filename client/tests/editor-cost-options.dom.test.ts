// @vitest-environment happy-dom
//
// The inspector edits an upgrade's cost options: one block of cost rows per
// option, a button to add another, and a button on each to remove it while
// more than one is left. DOM tier because the blocks are rebuilt from the
// node's cost on every structural edit, and that wiring is what the author meets.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { parseTreeFile, type TreeFile } from '@game/shared'
import testTreeFile from '@game/shared/test-trees/test.json'
import { renderInspector, type InspectorContext } from '../src/dev/editor/inspector.js'
import { cloneTree, collectIds, findNode, listCategories } from '../src/dev/editor/model.js'

function inspect(nodeId: string): { tree: TreeFile; onChange: ReturnType<typeof vi.fn> } {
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
  const container = document.createElement('div')
  document.body.appendChild(container)
  renderInspector(container, ctx)
  return { tree, onChange }
}

/** The inspector's Cost section. */
function costSection(): HTMLElement {
  return [...document.querySelectorAll<HTMLElement>('.ed-section')].find(
    (s) => s.querySelector('h4')?.textContent === 'Cost',
  )!
}

function buttons(label: string): HTMLButtonElement[] {
  return [...costSection().querySelectorAll<HTMLButtonElement>('button')].filter(
    (b) => b.textContent === label,
  )
}

const amounts = (): HTMLInputElement[] => [
  ...costSection().querySelectorAll<HTMLInputElement>('.ed-cost-amount'),
]

afterEach(() => {
  document.body.innerHTML = ''
})

describe('inspector cost options', () => {
  it('shows one option without a remove button', () => {
    inspect('be-af-mr')
    expect(amounts()).toHaveLength(1)
    expect(buttons('Remove this option')).toHaveLength(0)
    expect(buttons('+ alternative cost')).toHaveLength(1)
  })

  it('shows a block per option, each removable', () => {
    inspect('pay-any-way')
    expect(amounts()).toHaveLength(4) // 400 r0 | 100 r0 + 100 r1 | 300 r1
    expect(buttons('Remove this option')).toHaveLength(3)
    expect(buttons('+ currency')).toHaveLength(3)
  })

  it('adds an alternative cost as a new option', () => {
    const { tree, onChange } = inspect('be-af-mr')
    buttons('+ alternative cost')[0].click()
    expect(findNode(tree, 'be-af-mr')!.cost).toHaveLength(2)
    expect(findNode(tree, 'be-af-mr')!.cost[1]).toEqual({ r0: { baseCost: 0 } })
    expect(onChange).toHaveBeenCalled()
    expect(buttons('Remove this option')).toHaveLength(2)
  })

  it('edits one option without touching the others', () => {
    const { tree } = inspect('pay-any-way')
    const last = amounts()[3] // option 3's 300 r1
    last.value = '250'
    last.dispatchEvent(new Event('change'))
    const cost = findNode(tree, 'pay-any-way')!.cost
    expect(cost[2].r1.baseCost).toBe(250)
    expect(cost[0].r0.baseCost).toBe(400)
    expect(cost[1]).toEqual({ r0: { baseCost: 100 }, r1: { baseCost: 100 } })
  })

  it('removes an option, and the last one left has no remove button', () => {
    const { tree } = inspect('pay-any-way')
    buttons('Remove this option')[0].click()
    buttons('Remove this option')[0].click()
    expect(findNode(tree, 'pay-any-way')!.cost).toEqual([
      { r1: { baseCost: 300, scaleType: 'linear', scaleFactor: 50 } },
    ])
    expect(buttons('Remove this option')).toHaveLength(0)
  })
})
