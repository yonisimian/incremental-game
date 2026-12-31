/**
 * Editor shell — owns the single working-copy `TreeFile` and the file-level
 * toolbar (import / export / copy / reset / status), and hosts one
 * {@link EditorView} section at a time (resources · generators · attacks · pacts ·
 * upgrade tree).
 *
 * Sections are mounted lazily on switch and torn down on leave (each owns its
 * own listeners; the tree section's pan/zoom needs a visible host, which the
 * mount-on-switch guarantees). The shell re-mounts the active section whenever
 * it replaces the tree (import / reset) so views never see their `tree`
 * reference swapped underneath them.
 *
 * Undo / redo also live here: every edit reports through `markDirty`, where the
 * shell snapshots the tree into an {@link EditHistory}. Undo and redo restore a
 * snapshot as a fresh tree and re-mount the section the edit was made in (the
 * same view instance when it is already showing, so its selection survives).
 * Ctrl/Cmd+Z undoes, Ctrl/Cmd+Shift+Z and Ctrl/Cmd+Y redo — except in a text
 * field, where the browser's own undo edits the text.
 */

import { parseTreeFile, type GameMode, type TreeFile } from '@game/shared'
import { bundledTree } from '../bundled-modes.js'
import { cloneTree } from './model.js'
import { exportTree, importTreeFromFile, treeToJson } from './io.js'
import { EditHistory, isTextEntry, undoShortcut, type HistoryMove } from './history.js'
import type { EditorContext, EditorView } from './views/types.js'
import { createTreeView } from './views/tree.js'
import { createResourcesView } from './views/resources.js'
import { createGeneratorsView } from './views/generators.js'
import { createAttacksView } from './views/attacks.js'
import { createPactsView } from './views/pacts.js'
import { createPerksView } from './views/perks.js'
import { createStartingEffectsView } from './views/starting-effects.js'

type Section =
  | 'resources'
  | 'generators'
  | 'attacks'
  | 'pacts'
  | 'perks'
  | 'starting-effects'
  | 'tree'

const SECTIONS: readonly { id: Section; label: string }[] = [
  { id: 'resources', label: '💎 Resources' },
  { id: 'generators', label: '🏭 Generators' },
  { id: 'attacks', label: '💥 Attacks' },
  { id: 'pacts', label: '🤝 Pacts' },
  { id: 'perks', label: '✨ Perks' },
  { id: 'starting-effects', label: '⚙️ Starting Effects' },
  { id: 'tree', label: '🌳 Upgrade Tree' },
]

const VIEW_FACTORIES: Record<Section, () => EditorView> = {
  resources: createResourcesView,
  generators: createGeneratorsView,
  attacks: createAttacksView,
  pacts: createPactsView,
  perks: createPerksView,
  'starting-effects': createStartingEffectsView,
  tree: createTreeView,
}

function buildLayout(mode: GameMode): string {
  const tabs = SECTIONS.map(
    (s) => `<button class="dev-tab" data-section="${s.id}">${s.label}</button>`,
  ).join('')
  return `
    <div class="ed-root">
      <div class="ed-toolbar">
        <button id="ed-import-btn" class="ed-btn">📂 Import</button>
        <input type="file" id="ed-file" accept="application/json,.json" hidden />
        <button id="ed-export-btn" class="ed-btn">💾 Export</button>
        <button id="ed-copy-btn" class="ed-btn">📋 Copy JSON</button>
        <button id="ed-reset-btn" class="ed-btn">↺ Reset to ${mode}</button>
        <button id="ed-undo-btn" class="ed-btn" title="Undo (Ctrl+Z)">↶ Undo</button>
        <button id="ed-redo-btn" class="ed-btn" title="Redo (Ctrl+Shift+Z)">↷ Redo</button>
        <span id="ed-status" class="ed-status"></span>
      </div>
      <nav class="dev-tabs dev-tabs--sub">${tabs}</nav>
      <div class="ed-section-host" id="ed-section-host"></div>
    </div>`
}

interface ShellState {
  tree: TreeFile
  /** File name (without `.json`) the tree exports as — its mode id. */
  name: string
  dirty: boolean
  section: Section
}

function isNumberBox(target: EventTarget | null): target is HTMLInputElement {
  return target instanceof HTMLInputElement && target.type === 'number'
}

/**
 * Mount the editor into a pane element, working on a copy of `mode`'s bundled
 * tree. Returns a teardown function.
 */
export function initEditor(pane: HTMLElement, mode: GameMode): () => void {
  pane.innerHTML = buildLayout(mode)

  const host = pane.querySelector<HTMLDivElement>('#ed-section-host')!
  const status = pane.querySelector<HTMLSpanElement>('#ed-status')!
  const importBtn = pane.querySelector<HTMLButtonElement>('#ed-import-btn')!
  const exportBtn = pane.querySelector<HTMLButtonElement>('#ed-export-btn')!
  const copyBtn = pane.querySelector<HTMLButtonElement>('#ed-copy-btn')!
  const resetBtn = pane.querySelector<HTMLButtonElement>('#ed-reset-btn')!
  const undoBtn = pane.querySelector<HTMLButtonElement>('#ed-undo-btn')!
  const redoBtn = pane.querySelector<HTMLButtonElement>('#ed-redo-btn')!
  const fileInput = pane.querySelector<HTMLInputElement>('#ed-file')!
  const tabs = Array.from(pane.querySelectorAll<HTMLButtonElement>('.dev-tab[data-section]'))

  const state: ShellState = {
    tree: cloneTree(parseTreeFile(bundledTree(mode))),
    name: mode,
    dirty: false,
    section: 'tree',
  }

  let current: EditorView | null = null

  // Each step remembers the section its edit was made in.
  const snapshot = (): string => JSON.stringify(state.tree)
  const history = new EditHistory<Section>(snapshot())

  const syncHistoryButtons = (): void => {
    undoBtn.disabled = !history.canUndo
    redoBtn.disabled = !history.canRedo
  }

  // Record the tree as it is now. Keystrokes in one text field (fields that
  // commit on `input`) coalesce into one step until the field's `change`.
  const commit = (): void => {
    const active = document.activeElement
    const key = isTextEntry(active) ? active : undefined
    if (history.commit(snapshot(), state.section, key)) syncHistoryButtons()
  }

  const setStatus = (text: string, isError = false): void => {
    status.textContent = text
    status.classList.toggle('error', isError)
  }

  const context = (): EditorContext => ({
    tree: state.tree,
    markDirty: () => {
      state.dirty = true
      commit()
    },
    setStatus,
    requestRefresh: () => current?.refresh?.(),
  })

  const syncTabs = (): void => {
    for (const tab of tabs) {
      tab.classList.toggle('active', tab.dataset.section === state.section)
    }
  }

  // Tear down the active section and mount `state.section` fresh against the
  // current tree. Used on section switch and on tree replacement (import/reset).
  const mountSection = (): void => {
    current?.unmount()
    host.innerHTML = ''
    current = VIEW_FACTORIES[state.section]()
    current.mount(host, context())
    syncTabs()
  }

  // Restore an undo/redo snapshot, showing the section its edit was made in.
  const restore = (move: HistoryMove<Section>, verb: string): void => {
    state.tree = JSON.parse(move.snapshot) as TreeFile
    state.dirty = true
    const section = move.meta ?? state.section
    if (section === state.section && current) {
      // Same view instance, so it keeps its selection and viewport.
      current.unmount()
      host.innerHTML = ''
      current.mount(host, context())
    } else {
      state.section = section
      mountSection()
    }
    syncHistoryButtons()
    const label = SECTIONS.find((s) => s.id === section)?.label ?? section
    setStatus(`${verb} (${label})`)
  }

  const undo = (): void => {
    commit() // an edit not reported yet (e.g. mid-drag) becomes its own step
    const move = history.undo()
    if (move) restore(move, 'Undid')
  }

  const redo = (): void => {
    const move = history.redo()
    if (move) restore(move, 'Redid')
  }

  // A field's `change` ends its typing run, after the field's own handler ran.
  // The pane outlives this editor (re-entering the tab re-inits it), so teardown removes this.
  const onChange = (): void => {
    history.seal()
  }
  pane.addEventListener('change', onChange)

  // A number box holding text the browser can't read ("hhh") reports itself as
  // empty, which a field would take for 0. Stopped here on the way down, before
  // any field's own handler, so every number box in the editor is covered: the
  // box goes back to the last number it held.
  const lastNumber = new WeakMap<HTMLInputElement, string>()
  const onFocusIn = (e: FocusEvent): void => {
    if (isNumberBox(e.target)) lastNumber.set(e.target, e.target.value)
  }
  const refuseNonNumber = (e: Event): void => {
    const box = e.target
    if (!isNumberBox(box)) return
    if (!box.validity.badInput) {
      lastNumber.set(box, box.value) // Enter commits without leaving the box
      return
    }
    e.stopPropagation()
    const kept = lastNumber.get(box) ?? ''
    box.value = kept
    setStatus(
      `That isn't a number, so ${kept === '' ? 'the box was cleared' : `${kept} was kept`}`,
      true,
    )
  }
  pane.addEventListener('focusin', onFocusIn)
  pane.addEventListener('change', refuseNonNumber, true)

  const onKeyDown = (e: KeyboardEvent): void => {
    const action = undoShortcut(e)
    if (action === null || isTextEntry(document.activeElement)) return
    e.preventDefault()
    if (action === 'undo') undo()
    else redo()
  }
  window.addEventListener('keydown', onKeyDown)

  undoBtn.addEventListener('click', undo)
  redoBtn.addEventListener('click', redo)

  for (const tab of tabs) {
    tab.addEventListener('click', () => {
      const section = tab.dataset.section as Section
      if (section === state.section) return
      state.section = section
      mountSection()
    })
  }

  // ── Toolbar ──
  importBtn.addEventListener('click', () => {
    fileInput.click()
  })
  fileInput.addEventListener('change', () => {
    const file = fileInput.files?.[0]
    if (!file) return
    void importTreeFromFile(file)
      .then((tree) => {
        state.tree = tree
        state.name = file.name.replace(/\.json$/iu, '')
        state.dirty = false
        history.reset(snapshot())
        syncHistoryButtons()
        mountSection()
        setStatus(`Loaded ${file.name}`)
      })
      .catch((err: unknown) => {
        setStatus(err instanceof Error ? err.message : 'Import failed', true)
      })
      .finally(() => {
        fileInput.value = ''
      })
  })

  exportBtn.addEventListener('click', () => {
    try {
      exportTree(state.tree, state.name)
    } catch (err) {
      setStatus(err instanceof Error ? err.message : 'Export failed', true)
      return
    }
    state.dirty = false
    setStatus(`Exported ${state.name}.json`)
  })

  copyBtn.addEventListener('click', () => {
    let json: string
    try {
      json = treeToJson(state.tree)
    } catch (err) {
      setStatus(err instanceof Error ? err.message : 'Copy failed', true)
      return
    }
    void navigator.clipboard
      .writeText(json)
      .then(() => {
        setStatus(`Copied ${state.name}.json to clipboard`)
      })
      .catch(() => {
        setStatus('Copy to clipboard failed', true)
      })
  })

  resetBtn.addEventListener('click', () => {
    state.tree = cloneTree(parseTreeFile(bundledTree(mode)))
    state.name = mode
    state.dirty = false
    history.reset(snapshot())
    syncHistoryButtons()
    mountSection()
    setStatus(`Reset to ${mode} tree`)
  })

  syncHistoryButtons()
  mountSection()

  return () => {
    window.removeEventListener('keydown', onKeyDown)
    pane.removeEventListener('change', onChange)
    pane.removeEventListener('focusin', onFocusIn)
    pane.removeEventListener('change', refuseNonNumber, true)
    current?.unmount()
    current = null
  }
}
