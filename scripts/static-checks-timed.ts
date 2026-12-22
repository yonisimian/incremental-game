// `pnpm static-checks`, one step at a time, with how long each step takes.
// Root scripts referenced as `pnpm <script>` are expanded into their own steps.

import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'

const scripts: Record<string, string> = JSON.parse(readFileSync('package.json', 'utf8')).scripts

function expand(command: string): string[] {
  return command.split(' && ').flatMap((part) => {
    const name = /^pnpm (\S+)$/.exec(part.trim())?.[1]
    return name && scripts[name] ? expand(scripts[name]) : [part.trim()]
  })
}

const timings: { step: string; ms: number }[] = []
let failed: number | null = null
const started = performance.now()

for (const step of expand(scripts['static-checks'])) {
  console.info(`\n▶ ${step}`)
  const t = performance.now()
  const { status } = spawnSync(step, { shell: true, stdio: 'inherit' })
  timings.push({ step, ms: performance.now() - t })
  if (status !== 0) {
    failed = status ?? 1
    break
  }
}

const total = performance.now() - started
const seconds = (ms: number): string => `${(ms / 1000).toFixed(1).padStart(6)}s`
console.info(
  `\nstatic checks ${failed === null ? 'passed' : 'FAILED'} in ${seconds(total).trim()}:`,
)
for (const { step, ms } of [...timings].sort((a, b) => b.ms - a.ms)) {
  console.info(`${seconds(ms)}  ${Math.round((ms / total) * 100)}%  ${step}`)
}
process.exit(failed ?? 0)
