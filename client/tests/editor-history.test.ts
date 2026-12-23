// The editor's undo/redo history: a bounded stack of whole-document snapshots,
// with keyed commits coalescing into one step until sealed.

import { describe, expect, it } from 'vitest'
import { EditHistory } from '../src/dev/editor/history.js'

describe('EditHistory', () => {
  it('starts with nothing to undo or redo', () => {
    const h = new EditHistory<string>('a')
    expect(h.canUndo).toBe(false)
    expect(h.canRedo).toBe(false)
    expect(h.undo()).toBeNull()
    expect(h.redo()).toBeNull()
  })

  it('undoes and redoes commits in order, reporting the edit moved over', () => {
    const h = new EditHistory<string>('a')
    h.commit('b', 'tree')
    h.commit('c', 'attacks')
    expect(h.undo()).toEqual({ snapshot: 'b', meta: 'attacks' })
    expect(h.undo()).toEqual({ snapshot: 'a', meta: 'tree' })
    expect(h.canUndo).toBe(false)
    expect(h.redo()).toEqual({ snapshot: 'b', meta: 'tree' })
    expect(h.redo()).toEqual({ snapshot: 'c', meta: 'attacks' })
    expect(h.canRedo).toBe(false)
  })

  it('drops a commit that changed nothing', () => {
    const h = new EditHistory<string>('a')
    expect(h.commit('a', 'tree')).toBe(false)
    expect(h.canUndo).toBe(false)
  })

  it('clears redo on a new commit', () => {
    const h = new EditHistory<string>('a')
    h.commit('b', 'tree')
    h.undo()
    h.commit('c', 'tree')
    expect(h.canRedo).toBe(false)
    expect(h.undo()?.snapshot).toBe('a')
  })

  it('coalesces commits with the same key into one step', () => {
    const h = new EditHistory<string>('a')
    const field = {}
    h.commit('ab', 'resources', field)
    h.commit('abc', 'resources', field)
    h.commit('abcd', 'resources', field)
    expect(h.undoDepth).toBe(1)
    expect(h.undo()?.snapshot).toBe('a')
    expect(h.redo()?.snapshot).toBe('abcd')
  })

  it('starts a new step after seal, a different key, or no key', () => {
    const h = new EditHistory<string>('a')
    const one = {}
    const two = {}
    h.commit('b', 'tree', one)
    h.seal()
    h.commit('c', 'tree', one)
    h.commit('d', 'tree', two)
    h.commit('e', 'tree')
    h.commit('f', 'tree')
    expect(h.undoDepth).toBe(5)
  })

  it('does not extend a run across an undo', () => {
    const h = new EditHistory<string>('a')
    const field = {}
    h.commit('b', 'tree', field)
    h.commit('c', 'tree', field)
    h.undo()
    h.commit('x', 'tree', field)
    expect(h.undo()?.snapshot).toBe('a')
    expect(h.canUndo).toBe(false)
  })

  it('removes the step when a run comes back to where it started', () => {
    const h = new EditHistory<string>('a')
    const field = {}
    h.commit('ab', 'resources', field)
    h.commit('a', 'resources', field)
    expect(h.canUndo).toBe(false)
    // Typing on starts a fresh step from the base.
    h.commit('ac', 'resources', field)
    expect(h.undo()?.snapshot).toBe('a')
  })

  it('caps the number of undo steps, dropping the oldest', () => {
    const h = new EditHistory<string>('0', 3)
    for (const s of ['1', '2', '3', '4', '5']) h.commit(s, 'tree')
    expect(h.undoDepth).toBe(3)
    expect(h.undo()?.snapshot).toBe('4')
    expect(h.undo()?.snapshot).toBe('3')
    expect(h.undo()?.snapshot).toBe('2')
    expect(h.undo()).toBeNull()
  })

  it('forgets everything on reset', () => {
    const h = new EditHistory<string>('a')
    h.commit('b', 'tree')
    h.commit('c', 'tree')
    h.undo()
    h.reset('z')
    expect(h.canUndo).toBe(false)
    expect(h.canRedo).toBe(false)
    expect(h.commit('z', 'tree')).toBe(false)
  })
})
