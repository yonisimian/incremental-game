import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { getModeDefinition, parseStrategy, validateStrategyForMode } from '../src/index.js'

// The checked-in strategies name upgrades and generators by id, so a tree edit
// can strand them; nothing else loads them outside the dev panel.
const ROOT = join(import.meta.dirname, '..', 'strategies')
const files = readdirSync(ROOT, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .flatMap((dir) =>
    readdirSync(join(ROOT, dir.name))
      .filter((file) => file.endsWith('.json'))
      .map((file) => ({ mode: dir.name, file })),
  )

describe('checked-in strategies', () => {
  it('finds some', () => {
    expect(files.length).toBeGreaterThan(0)
  })

  it.each(files)('$mode/$file matches its mode', ({ mode, file }) => {
    const strategy = parseStrategy(JSON.parse(readFileSync(join(ROOT, mode, file), 'utf8')))
    expect(strategy.mode).toBe(mode)
    expect(validateStrategyForMode(strategy, getModeDefinition(mode))).toEqual([])
  })
})
