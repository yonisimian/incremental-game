import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { listEffectTypes } from '../src/index.js'

// docs/UNUSED-MECHANICS.md names, in its Mechanic column, every registered
// effect that no shipped tree uses; this keeps that list true both ways.
const TREES = join(import.meta.dirname, '..', 'trees')
const DOC = join(import.meta.dirname, '..', '..', 'docs', 'UNUSED-MECHANICS.md')
const EFFECT_LISTS = new Set(['effects', 'startingEffects'])

function collectEffectTypes(node: unknown, key: string, into: Set<string>): void {
  if (Array.isArray(node)) {
    for (const item of node as unknown[]) collectEffectTypes(item, key, into)
  } else if (node !== null && typeof node === 'object') {
    const record = node as Record<string, unknown>
    if (EFFECT_LISTS.has(key) && typeof record.type === 'string') into.add(record.type)
    for (const [k, v] of Object.entries(record)) collectEffectTypes(v, k, into)
  }
}

function documentedNames(): string[] {
  const doc = readFileSync(DOC, 'utf8')
  return doc
    .slice(doc.indexOf('## The list'))
    .split('\n')
    .filter((line) => line.startsWith('| '))
    .flatMap((line) => [...(line.split('|')[1] ?? '').matchAll(/`(\w+)`/g)].map((m) => m[1]))
}

describe('docs/UNUSED-MECHANICS.md', () => {
  const treeFiles = readdirSync(TREES).filter((file) => file.endsWith('.json'))
  const used = new Set<string>()
  for (const file of treeFiles) {
    collectEffectTypes(JSON.parse(readFileSync(join(TREES, file), 'utf8')), '', used)
  }
  const registered = listEffectTypes()

  it('reads the shipped trees', () => {
    expect(treeFiles.length).toBeGreaterThan(0)
    expect(used.size).toBeGreaterThan(0)
  })

  it('names exactly the registered effects no shipped tree uses', () => {
    const unused = registered.filter((type) => !used.has(type)).sort()
    const documented = documentedNames()
      .filter((name) => registered.includes(name))
      .sort()
    expect(
      documented,
      'add a row for a new unused effect, or delete the row of one a tree now uses',
    ).toEqual(unused)
  })
})
