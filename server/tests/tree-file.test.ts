import { copyFileSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { DEFAULT_MODE, getModeDefinition, getModeFlavor } from '@game/shared'
import { loadTreeFiles } from '../src/trees.js'

// The canonical tree files live in the shared package and are the single source
// of truth (edited via the dev-page tree editor). Every file in `trees/` is a
// mode: the server discovers, validates, and serves them verbatim, and clients
// fetch them, so they must always be valid runtime trees.
const require = createRequire(import.meta.url)
const IDLER_TREE = require.resolve('@game/shared/trees/idler.json')

const tempDirs: string[] = []
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

/** A fresh temp folder holding the given tree files (`name` → source path). */
function treeDir(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'trees-'))
  tempDirs.push(dir)
  for (const [name, source] of Object.entries(files)) copyFileSync(source, join(dir, name))
  return dir
}

describe('canonical tree files', () => {
  it('every tree file loads as a mode, default mode first', () => {
    const files = readdirSync(dirname(IDLER_TREE))
      .filter((file) => file.endsWith('.json'))
      .map((file) => file.slice(0, -'.json'.length))
    const modes = [...loadTreeFiles().keys()]
    expect(modes[0]).toBe(DEFAULT_MODE)
    expect([...modes].sort()).toEqual(files.sort())
  })

  it('every mode has a distinct lobby display name', () => {
    const names = [...loadTreeFiles().keys()].map(
      (mode) => getModeFlavor(getModeDefinition(mode)).displayName,
    )
    expect(new Set(names).size).toBe(names.length)
  })
})

describe('tree discovery', () => {
  it('registers each tree under its file name', () => {
    // The same content under two names is two modes — the file name is the id.
    const dir = treeDir({ 'idler.json': IDLER_TREE, 'renamed.json': IDLER_TREE })
    expect([...loadTreeFiles(dir).keys()]).toEqual([DEFAULT_MODE, 'renamed'])
    expect(getModeDefinition('renamed')).toEqual(getModeDefinition(DEFAULT_MODE))
  })

  it('rejects a file name that is not URL-safe', () => {
    const dir = treeDir({ 'idler.json': IDLER_TREE, 'Bad Name.json': IDLER_TREE })
    expect(() => loadTreeFiles(dir)).toThrow(/file name must be lowercase/u)
  })

  it('rejects a folder without the default mode', () => {
    const dir = treeDir({})
    writeFileSync(join(dir, 'notes.txt'), 'not a tree')
    expect(() => loadTreeFiles(dir)).toThrow(/Default mode tree 'idler\.json' is missing/u)
  })
})
