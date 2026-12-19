/**
 * File I/O for the Queue Simulation tab.
 *
 * Strategies are first-class JSON documents. Saving uses `saveStrategyToFile`
 * (native "Save As" picker, download fallback); loading prefers the File System
 * Access open picker and falls back to `<input type=file>`. The canonical
 * serializer lives in `@game/shared` (`serializeStrategy`) so on-disk round-trips
 * are byte-stable; parsing goes through the shared zod boundary (`parseStrategy`),
 * which throws on malformed input.
 *
 * Reference strategies under `shared/strategies/<mode>/*.json` are bundled at
 * build time via `import.meta.glob` and listed alongside session strategies.
 */

import { parseMatchLog, parseStrategy } from '@game/shared'
import type { GameMode, MatchLog, QueueStrategy } from '@game/shared'

import { isAbort, isEmbeddedWebview, JSON_TYPES, saveStrategyToFile } from '../strategy-file.js'
import type { OpenPicker } from '../strategy-file.js'

// Re-exported so the Queue tab keeps importing save from one place.
export { saveStrategyToFile }

// ─── Load ──────────────────────────────────────────────────────────────

/**
 * Prompt for a JSON file and parse it into a validated strategy. Returns `null`
 * if the user cancels. Throws (ZodError / SyntaxError) on malformed content —
 * the caller surfaces the message. Does NOT check mode compatibility.
 */
export async function loadStrategyFromFile(): Promise<QueueStrategy | null> {
  const raw = await pickJson()
  return raw === null ? null : parseStrategy(raw)
}

/**
 * Prompt for a match log (the end screen's export) and validate it. Returns
 * `null` if the user cancels; throws on malformed content, like
 * {@link loadStrategyFromFile}.
 */
export async function loadMatchLogFromFile(): Promise<MatchLog | null> {
  const raw = await pickJson()
  return raw === null ? null : parseMatchLog(raw)
}

async function pickJson(): Promise<unknown> {
  const text = await pickFileText()
  if (text === null) return null
  if (text.trim() === '') {
    throw new Error('File is empty — the export may have been interrupted; try exporting again.')
  }
  return JSON.parse(text) as unknown
}

async function pickFileText(): Promise<string | null> {
  const picker = isEmbeddedWebview()
    ? undefined
    : (window as { showOpenFilePicker?: OpenPicker }).showOpenFilePicker
  if (picker) {
    try {
      const [handle] = await picker({ multiple: false, types: JSON_TYPES })
      return await (await handle.getFile()).text()
    } catch (err) {
      if (isAbort(err)) return null // user cancelled — do not fall through
      // Picker present but blocked (e.g. embedded webview): use the input.
    }
  }
  return pickFileTextViaInput()
}

function pickFileTextViaInput(): Promise<string | null> {
  return new Promise((resolve, reject) => {
    const input = document.createElement('input')
    input.type = 'file'
    input.accept = 'application/json,.json'
    input.addEventListener('cancel', () => {
      resolve(null)
    })
    input.addEventListener('change', () => {
      const file = input.files?.[0]
      if (!file) {
        resolve(null)
        return
      }
      file.text().then(resolve, reject)
    })
    input.click()
  })
}

// ─── Bundled reference strategies ────────────────────────────────────────

const BUNDLED = import.meta.glob('../../../shared/strategies/**/*.json', {
  eager: true,
  import: 'default',
})

/**
 * Parsed, mode-filtered reference strategies bundled from `shared/strategies/`,
 * sorted by name. Invalid files are skipped with a warning rather than breaking
 * the panel. Each is deep-cloned so editing the copy never mutates the import.
 */
export function loadBundledStrategies(mode: GameMode): QueueStrategy[] {
  const out: QueueStrategy[] = []
  for (const [path, raw] of Object.entries(BUNDLED)) {
    try {
      const strategy = parseStrategy(raw)
      if (strategy.mode === mode) out.push(structuredClone(strategy))
    } catch (err) {
      console.warn(`Skipping invalid reference strategy ${path}:`, err)
    }
  }
  return out.sort((a, b) => a.name.localeCompare(b.name))
}
