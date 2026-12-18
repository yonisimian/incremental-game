/**
 * Markdown link lint: every relative link in a tracked `.md` file resolves to a
 * real file. Links inside code blocks and inline code are ignored.
 *
 * Usage: npx tsx scripts/lint-links.ts
 */

import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const LINK_RE = /\[[^\]]*\]\(([^)\s]+)[^)]*\)/g

const files = execFileSync('git', ['ls-files', '-z', '*.md'], { cwd: ROOT, encoding: 'utf8' })
  .split('\0')
  .filter(Boolean)

const errors: string[] = []

for (const file of files) {
  const abs = resolve(ROOT, file)
  if (!existsSync(abs)) continue // deleted in the working tree
  let inFence = false
  readFileSync(abs, 'utf8')
    .split('\n')
    .forEach((line, i) => {
      if (/^\s*(```|~~~)/.test(line)) inFence = !inFence
      if (inFence) return
      for (const match of line.replace(/`[^`]*`/g, '').matchAll(LINK_RE)) {
        const target = match[1]
        if (/^([a-z]+:|#)/i.test(target)) continue // external / anchor-only
        const path = decodeURIComponent(target.split('#')[0])
        if (!existsSync(resolve(dirname(abs), path))) {
          errors.push(`${file}:${i + 1}: ${target}`)
        }
      }
    })
}

if (errors.length > 0) {
  console.error(`✗ ${errors.length} broken Markdown link(s):`)
  for (const e of errors) console.error(`  - ${e}`)
  process.exitCode = 1
} else {
  console.log(`✓ All relative links in ${files.length} Markdown files resolve.`)
}
