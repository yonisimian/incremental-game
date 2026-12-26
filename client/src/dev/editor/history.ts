/**
 * Undo/redo history for the editor — a bounded stack of whole-document
 * snapshots. The shell commits a snapshot at the one point every edit passes
 * through (`markDirty`), so any edit any section makes is undoable without
 * per-edit inverse operations.
 *
 * Snapshots are opaque strings (the shell serializes the tree), so a commit
 * that changed nothing is detected by string equality and dropped.
 *
 * Coalescing: a commit carrying the same `key` as the one before it replaces
 * that step instead of adding a new one — typing in a field commits per
 * keystroke, but the whole typing run is one step. `seal()` ends a run (the
 * field's `change` event), as does any undo, redo or un-keyed commit.
 *
 * Each step carries `meta` — what the edit was made in — so undoing or redoing
 * it can bring the user back to where it happened.
 */

/** Default number of undo steps kept. */
const DEFAULT_HISTORY_LIMIT = 100

interface State<M> {
  snapshot: string
  /** Meta of the edit that produced this state (`undefined` for the base state). */
  meta: M | undefined
}

/** What an undo or redo moved to, and the edit it undid or redid. */
export interface HistoryMove<M> {
  /** The snapshot to restore. */
  snapshot: string
  /** Meta of the edit that was undone or redone. */
  meta: M | undefined
}

export class EditHistory<M> {
  private past: State<M>[] = []
  private future: State<M>[] = []
  private present: State<M>
  /** Coalescing key of the open run, or `undefined` when sealed. */
  private openKey: unknown = undefined

  constructor(
    snapshot: string,
    private readonly limit = DEFAULT_HISTORY_LIMIT,
  ) {
    this.present = { snapshot, meta: undefined }
  }

  get canUndo(): boolean {
    return this.past.length > 0
  }

  get canRedo(): boolean {
    return this.future.length > 0
  }

  /** Number of undo steps available. */
  get undoDepth(): number {
    return this.past.length
  }

  /**
   * Record `snapshot` as the current state. Returns `false` (and records
   * nothing) when it equals the current state. A `key` equal to the open run's
   * extends that run in place of adding a step. Any commit clears redo.
   */
  commit(snapshot: string, meta: M, key?: unknown): boolean {
    if (snapshot === this.present.snapshot) return false
    this.future = []
    if (key !== undefined && key === this.openKey) {
      // Extend the run. If it has come back to where it started (typed, then
      // deleted it all), the step is gone too.
      const before = this.past.at(-1)
      if (before?.snapshot === snapshot) {
        this.past.pop()
        this.present = before
        this.openKey = undefined
      } else {
        this.present = { snapshot, meta }
      }
      return true
    }
    this.past.push(this.present)
    if (this.past.length > this.limit) this.past.shift()
    this.present = { snapshot, meta }
    this.openKey = key
    return true
  }

  /** End the open coalescing run, so the next commit is a step of its own. */
  seal(): void {
    this.openKey = undefined
  }

  /** Step back. Returns the snapshot to restore, or `null` with nothing to undo. */
  undo(): HistoryMove<M> | null {
    const previous = this.past.pop()
    if (!previous) return null
    const undone = this.present
    this.future.push(undone)
    this.present = previous
    this.openKey = undefined
    return { snapshot: previous.snapshot, meta: undone.meta }
  }

  /** Step forward again. Returns the snapshot to restore, or `null` with nothing to redo. */
  redo(): HistoryMove<M> | null {
    const next = this.future.pop()
    if (!next) return null
    this.past.push(this.present)
    this.present = next
    this.openKey = undefined
    return { snapshot: next.snapshot, meta: next.meta }
  }

  /** Forget all history and start over from `snapshot` (import / reset). */
  reset(snapshot: string): void {
    this.past = []
    this.future = []
    this.present = { snapshot, meta: undefined }
    this.openKey = undefined
  }
}

/** Input types that don't edit text, so editor undo applies there. */
const NON_TEXT_INPUTS = new Set([
  'button',
  'checkbox',
  'color',
  'file',
  'hidden',
  'image',
  'radio',
  'range',
  'reset',
  'submit',
])

/** Whether `el` is a field the user types text into (its own undo handles it). */
export function isTextEntry(el: Element | null): boolean {
  if (el instanceof HTMLTextAreaElement) return true
  if (el instanceof HTMLInputElement) return !NON_TEXT_INPUTS.has(el.type)
  return el instanceof HTMLElement && el.isContentEditable
}

/**
 * The history action a key press asks for: Ctrl/Cmd+Z undoes, Ctrl/Cmd+Shift+Z
 * and Ctrl/Cmd+Y redo. `null` for anything else.
 */
export function undoShortcut(e: KeyboardEvent): 'undo' | 'redo' | null {
  if (!(e.ctrlKey || e.metaKey) || e.altKey) return null
  // A non-Latin layout (e.g. Hebrew) reports its own letter, so fall back to the physical key.
  const key = /^[a-z]$/iu.test(e.key)
    ? e.key.toLowerCase()
    : e.code.replace(/^Key/u, '').toLowerCase()
  if (key === 'z') return e.shiftKey ? 'redo' : 'undo'
  if (key === 'y' && !e.shiftKey) return 'redo'
  return null
}
