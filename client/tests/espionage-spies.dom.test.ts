// @vitest-environment happy-dom
//
// The espionage panel and the editor in a mode with spies: what shows before,
// between and after reports, a Send button that survives the panel's
// re-renders, and the settings an author can type. DOM tier because these are
// about rendered elements; the rules are in shared/tests/spying.test.ts.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createInitialState, getModeDefinition, parseTreeFile, registerMode } from '@game/shared'
import type { OpponentView, PlayerState } from '@game/shared'
import testTreeFile from '@game/shared/test-trees/test.json'
import type { GameState } from '../src/game.js'
import { cloneTree, renameResource, resourceReferences } from '../src/dev/editor/model.js'
import { createResourcesView } from '../src/dev/editor/views/resources.js'

const { doSendSpy } = vi.hoisted(() => ({ doSendSpy: vi.fn() }))
vi.mock('../src/game.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/game.js')>()),
  doSendSpy,
}))

const { espionagePanel } = await import('../src/ui/panels/espionage-panel.js')

const BASE = getModeDefinition('test')

function state(
  owned: readonly string[],
  player: Partial<PlayerState> = {},
  opponent: Partial<OpponentView> = {},
): GameState {
  const base = createInitialState(BASE)
  for (const id of owned) base.upgrades[id] = 1
  // Only the fields the panel reads.
  return {
    mode: 'test',
    player: { ...base, resources: { r0: 500 }, meta: { gameSec: 20 }, ...player },
    opponent: { resources: {}, rates: {}, ...opponent },
    opponentPurchaseFeed: [],
    incomingAttacks: [],
    debuffs: [],
  } as unknown as GameState
}

function mount(s: GameState): void {
  const container = document.createElement('div')
  document.body.append(container)
  espionagePanel.render(container, s)
  espionagePanel.bind?.(s)
}

const button = () => document.querySelector<HTMLButtonElement>('.spy-btn')
const text = () => document.body.textContent.replace(/\s+/g, ' ')

afterEach(() => {
  vi.clearAllMocks()
  document.body.innerHTML = ''
})

describe('espionage panel with spies', () => {
  beforeEach(() => {
    registerMode('test', { ...BASE, spying: { cost: { r0: 100 }, travelSec: 8 } })
  })
  afterEach(() => {
    registerMode('test', BASE)
  })

  it('offers no spy until an upgrade says what to look for', () => {
    mount(state([]))
    expect(button()).toBeNull()
    expect(text()).toContain('No intel yet')
  })

  it('shows only the send button before the first report', () => {
    mount(state(['e-se-mr']))
    expect(text()).toContain('No report yet')
    expect(text()).not.toContain('Enemy Resources')
    button()!.click()
    expect(doSendSpy).toHaveBeenCalledTimes(1)
  })

  it('keeps one button through poor, ready and away', () => {
    mount(state(['e-se-mr'], { resources: { r0: 40 } }))
    const before = button()!
    expect(before.disabled).toBe(true)
    expect(before.textContent).toContain('40/100')

    espionagePanel.update!(state(['e-se-mr']))
    expect(button()).toBe(before)
    expect(before.disabled).toBe(false)

    espionagePanel.update!(state(['e-se-mr'], { spyReturnsAtSec: 26 }))
    expect(button()).toBe(before)
    expect(before.disabled).toBe(true)
    expect(before.textContent).toContain('Back in 6.0s')
  })

  it('dates the report, and marks what it did not cover', () => {
    // The rate and the perks were unlocked after the spy came back.
    mount(
      state(['e-se-mr', 'e-se-mr-ps', 'e-se-pk'], {}, { reportAtSec: 65, resources: { r0: 321 } }),
    )
    expect(text()).toContain('Last report from 1:05')
    const cells = [...document.querySelectorAll('.espionage-table td')].map((c) => c.textContent)
    expect(cells).toContain('321')
    expect(cells).toContain('—')
    expect(text()).toContain('Not in the last report.')
  })

  it('has no spy section where espionage is always on', () => {
    registerMode('test', BASE)
    mount(state(['e-se-mr'], {}, { resources: { r0: 321 } }))
    expect(button()).toBeNull()
    expect(text()).toContain('321')
  })
})

describe('editor spy settings', () => {
  function edit() {
    const tree = cloneTree(parseTreeFile(testTreeFile))
    const status: string[] = []
    const host = document.createElement('div')
    document.body.append(host)
    createResourcesView().mount(host, {
      tree,
      markDirty: () => {},
      setStatus: (t) => {
        status.push(t)
      },
      requestRefresh: () => {},
    })
    const input = (label: string): HTMLInputElement =>
      [...host.querySelectorAll<HTMLElement>('.ed-spying .ed-gen-field')]
        .find((f) => f.textContent.startsWith(label))!
        .querySelector('input')!
    const type = (label: string, value: string): void => {
      const field = input(label)
      field.value = value
      field.dispatchEvent(new Event('change'))
    }
    const toggle = (): void => {
      const box = input('Espionage needs spies')
      box.checked = !box.checked
      box.dispatchEvent(new Event('change'))
    }
    return { tree, status, input, type, toggle }
  }

  it('turns spies on, prices them and turns them off again', () => {
    const { tree, type, toggle } = edit()
    toggle()
    type('Trip', '12')
    type('Cost 🪵', '40')
    expect(tree.spying).toEqual({ cost: { r0: 40 }, travelSec: 12 })
    expect(parseTreeFile(tree).spying).toEqual(tree.spying)
    type('Cost 🪵', '0')
    expect(tree.spying?.cost).toEqual({})
    toggle()
    expect(tree.spying).toBeUndefined()
  })

  it('refuses a trip that takes no time and a negative cost', () => {
    const { tree, status, input, type, toggle } = edit()
    toggle()
    type('Trip', '0')
    expect(status.at(-1)).toMatch(/above 0 seconds/)
    expect(input('Trip').value).toBe('10')
    type('Cost 🪵', '-5')
    expect(status.at(-1)).toMatch(/can't be negative/)
    expect(tree.spying).toEqual({ cost: {}, travelSec: 10 })
  })

  it('follows a renamed resource, and blocks removing a priced one', () => {
    const { tree } = edit()
    tree.spying = { cost: { r1: 5 }, travelSec: 10 }
    expect(resourceReferences(tree, 'r1')).toContain('the spy cost')
    renameResource(tree, 'r1', 'ale')
    expect(tree.spying.cost).toEqual({ ale: 5 })
  })
})
