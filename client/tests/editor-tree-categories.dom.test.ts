// @vitest-environment happy-dom
//
// The tree editor shows one category at a time, like the game with categories
// on. DOM tier because the behavior is the category bar's wiring: which nodes
// the canvas draws, and where a new root lands.

import { afterEach, describe, expect, it } from 'vitest'
import { parseTreeFile } from '@game/shared'
import type { TreeFile } from '@game/shared'
import testTreeFile from '@game/shared/test-trees/test.json'
import { categoryOf, cloneTree } from '../src/dev/editor/model.js'
import { createTreeView } from '../src/dev/editor/views/tree.js'
import type { EditorContext, EditorView } from '../src/dev/editor/views/types.js'

let view: EditorView | null = null

function mount(): { tree: TreeFile; status: string[] } {
  const tree = cloneTree(parseTreeFile(testTreeFile))
  const status: string[] = []
  const ctx: EditorContext = {
    tree,
    markDirty: () => {},
    setStatus: (text) => status.push(text),
    requestRefresh: () => {},
  }
  const host = document.createElement('div')
  document.body.appendChild(host)
  view = createTreeView()
  view.mount(host, ctx)
  return { tree, status }
}

const button = (id: string) => document.querySelector<HTMLButtonElement>(`#${id}`)!
const nameField = () => document.querySelector<HTMLInputElement>('#ed-cat-name')!
const iconField = () => document.querySelector<HTMLInputElement>('#ed-cat-icon')!
const colorField = () => document.querySelector<HTMLInputElement>('#ed-cat-color')!
const drawn = () =>
  [...document.querySelectorAll<HTMLElement>('.ed-node')].map((n) => n.dataset.nodeId)

afterEach(() => {
  view?.unmount()
  view = null
  document.body.innerHTML = ''
})

describe('tree editor categories', () => {
  it('opens on the first category and draws only its nodes', () => {
    mount()
    expect(nameField().value).toBe('Goal')
    expect(drawn()).toEqual(['goal'])
  })

  it('steps through categories with the arrows, wrapping around', () => {
    mount()
    button('ed-cat-next').click()
    expect(nameField().value).toBe('Base Production')
    button('ed-cat-prev').click()
    button('ed-cat-prev').click()
    expect(nameField().value).toBe('Conditions')
  })

  it('shows the whole tree under All, and returns to the category after', () => {
    mount()
    button('ed-cat-next').click()
    const all = document.querySelector<HTMLInputElement>('#ed-cat-all')!
    all.click()
    expect(drawn()).toContain('goal')
    expect(drawn()).toContain('g1-g2')
    expect(button('ed-cat-next').disabled).toBe(true)
    all.click()
    expect(nameField().value).toBe('Base Production')
  })

  it('adds a root to the category on screen', () => {
    const { tree } = mount()
    button('ed-cat-next').click()
    button('ed-add-btn').click()
    const added = drawn().find((id) => id?.startsWith('node'))!
    expect(categoryOf(tree, added)).toBe(tree.categories[1].id)
  })

  it('renames the category on screen', () => {
    const { tree } = mount()
    nameField().value = 'Throne'
    nameField().dispatchEvent(new Event('change'))
    expect(tree.flavors[0].categories[0].name).toBe('Throne')
  })

  it('sets the icon of the category on screen', () => {
    const { tree } = mount()
    expect(iconField().value).toBe('👑')
    iconField().value = '🏆'
    iconField().dispatchEvent(new Event('change'))
    expect(tree.flavors[0].categories[0].icon).toBe('🏆')
  })

  it('sets the color of the category on screen', () => {
    const { tree } = mount()
    expect(colorField().value).toBe('#facc15')
    colorField().value = '#123456'
    colorField().dispatchEvent(new Event('change'))
    expect(tree.flavors[0].categories[0].color).toBe('#123456')
  })

  it('adds a category, switches to it, and deletes it while empty', () => {
    const { tree } = mount()
    const before = tree.categories.length
    button('ed-cat-add').click()
    expect(tree.categories).toHaveLength(before + 1)
    expect(iconField().value).toBe('📁')
    expect(colorField().value).toBe('#94a3b8')
    expect(drawn()).toEqual([])
    expect(button('ed-cat-delete').disabled).toBe(false)
    button('ed-cat-delete').click()
    expect(tree.categories).toHaveLength(before)
  })

  it("won't delete a category that holds nodes", () => {
    mount()
    expect(button('ed-cat-delete').disabled).toBe(true)
  })

  it('drops a selection that a re-mounted tree puts in another category', () => {
    const { tree } = mount()
    document
      .querySelector('.ed-node[data-node-id="goal"]')!
      .dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }))
    window.dispatchEvent(new PointerEvent('pointerup'))
    expect(button('ed-delete-btn').disabled).toBe(false)

    // An import where the goal sits in the second category re-mounts the view.
    const imported = cloneTree(tree)
    imported.categories[1].upgrades.push(...imported.categories[0].upgrades.splice(0))
    view!.unmount()
    document.body.innerHTML = ''
    const host = document.createElement('div')
    document.body.appendChild(host)
    view!.mount(host, {
      tree: imported,
      markDirty: () => {},
      setStatus: () => {},
      requestRefresh: () => {},
    })
    expect(drawn()).toEqual([])
    expect(button('ed-delete-btn').disabled).toBe(true)
  })
})

describe('tree editor islands', () => {
  const islands = () =>
    [...document.querySelectorAll<SVGGElement>('.ed-island')].map((g) => g.dataset.island)
  const showAll = () => {
    document.querySelector<HTMLInputElement>('#ed-cat-all')!.click()
  }
  const rootOffset = (tree: TreeFile, category: string) => ({
    ...tree.categories.find((c) => c.id === category)!.upgrades[0].offset,
  })

  it('draws every island under All, and none for one category', () => {
    mount()
    expect(islands()).toEqual([])
    showAll()
    expect(islands()).toEqual(['c0', 'c1', 'c2', 'c3', 'c4', 'c5', 'c6', 'c7', 'c8', 'c9'])
    expect(document.querySelectorAll('.ed-island-label')).toHaveLength(10)
  })

  it('drags a whole island by its label, snapped, and leaves the others', () => {
    const { tree, status } = mount()
    showAll()
    const attack = rootOffset(tree, 'c6')
    const espionage = rootOffset(tree, 'c8')
    const label = document.querySelector<HTMLElement>('.ed-island-label[data-island="c6"]')!
    const zoom = Number(
      /scale\((.+)\)/.exec(document.querySelector<HTMLElement>('.ed-canvas')!.style.transform)![1],
    )

    label.dispatchEvent(
      new PointerEvent('pointerdown', { bubbles: true, button: 0, clientX: 0, clientY: 0 }),
    )
    // 100 world px right (snaps to 96), 50 down (snaps to 48).
    window.dispatchEvent(
      new PointerEvent('pointermove', { clientX: 100 * zoom, clientY: 50 * zoom }),
    )
    window.dispatchEvent(new PointerEvent('pointerup'))

    expect(rootOffset(tree, 'c6')).toEqual({ x: attack.x + 96, y: attack.y + 48 })
    expect(rootOffset(tree, 'c8')).toEqual(espionage)
    expect(status.at(-1)).toBe('Moved island c6')
  })
})
