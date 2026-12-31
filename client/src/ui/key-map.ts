// ─── Key Map ─────────────────────────────────────────────────────────
//
// Which key does what. Every rebindable hotkey is an action with a default
// key; the player can move any of them in the settings. A player setting,
// persisted to localStorage and read synchronously. Only the player's changes
// are stored, so a later change to a default reaches everyone who kept it.
//
// Keys are physical (`KeyboardEvent.code`), so a binding survives a layout
// switch and digits work on layouts that type other characters without Shift.
// Esc and the Tab focus block are fixed and live in hotkeys.ts, not here.

// ─── Types ───────────────────────────────────────────────────────────

type TabActionId = `tab${0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9}`

export type ActionId =
  | 'click'
  | 'clickTarget'
  | 'highlight'
  | TabActionId
  | 'prevTab'
  | 'nextTab'
  | 'zoomOut'
  | 'pause'
  | 'diagnostics'

/** A physical key plus the modifiers that must be held; the others must not be. */
export interface KeyBinding {
  /** `KeyboardEvent.code`, e.g. `KeyZ`, `Digit1`, `Space`. */
  code: string
  ctrl?: true
  alt?: true
  shift?: true
  /** What the key printed when the player bound it, so their own layout labels it. */
  label?: string
}

interface ActionDef {
  id: ActionId
  label: string
  defaultKey: KeyBinding
  botOnly?: true
}

// ─── Actions ─────────────────────────────────────────────────────────

const TAB_ACTIONS: ActionDef[] = Array.from({ length: 10 }, (_, i) => ({
  id: `tab${i}` as TabActionId,
  label: `Open tab ${i + 1}`,
  defaultKey: { code: `Digit${(i + 1) % 10}` },
}))

/** Every rebindable action, in the order the settings list them. */
export const ACTIONS: readonly ActionDef[] = [
  { id: 'click', label: 'Click', defaultKey: { code: 'Space' } },
  { id: 'clickTarget', label: 'Change what you click', defaultKey: { code: 'KeyZ' } },
  { id: 'highlight', label: 'Move the highlight', defaultKey: { code: 'Tab' } },
  ...TAB_ACTIONS,
  { id: 'prevTab', label: 'Previous tab', defaultKey: { code: 'ArrowLeft' } },
  { id: 'nextTab', label: 'Next tab', defaultKey: { code: 'ArrowRight' } },
  { id: 'zoomOut', label: 'Zoom out the map', defaultKey: { code: 'Backspace' } },
  { id: 'pause', label: 'Pause', defaultKey: { code: 'KeyP' }, botOnly: true },
  { id: 'diagnostics', label: 'Diagnostics overlay', defaultKey: { code: 'F6' } },
]

/** The tab action that opens panel `index` (0…9). */
export function tabAction(index: number): ActionId {
  return `tab${index}` as TabActionId
}

/** The panel a tab action opens, or null for any other action. */
export function tabIndexOf(id: ActionId): number | null {
  const m = /^tab(\d)$/.exec(id)
  return m ? Number(m[1]) : null
}

const ACTION_IDS = new Set<string>(ACTIONS.map((a) => a.id))

// ─── State ───────────────────────────────────────────────────────────

const STORAGE_KEY = 'key-map'

/** The player's changes: a binding, or null for unbound. Absent = default. */
let overrides: Partial<Record<ActionId, KeyBinding | null>> = loadOverrides()
let bindings = resolve(overrides)
let byKey = indexByKey(bindings)
const listeners = new Set<() => void>()

/** The key bound to `id`, or null when unbound. */
export function bindingOf(id: ActionId): KeyBinding | null {
  return bindings.get(id) ?? null
}

/** The action `e` triggers, if any. Never one with Meta held: Cmd belongs to the browser. */
export function actionFor(e: KeyboardEvent): ActionId | null {
  if (e.metaKey) return null
  return (
    byKey.get(keyId({ code: e.code, ctrl: e.ctrlKey, alt: e.altKey, shift: e.shiftKey })) ?? null
  )
}

/** Bind `id` to `key` (null unbinds it). An action that held `key` is left unbound. */
export function setBinding(id: ActionId, key: KeyBinding | null): void {
  // Back on its default key, the action needs no stored change, unless the
  // key prints something else on the player's layout: that label is kept.
  const def = ACTIONS.find((a) => a.id === id)
  const isDefault =
    key !== null &&
    def !== undefined &&
    keyId(key) === keyId(def.defaultKey) &&
    (key.label === undefined || key.label === usLabel(key.code))
  const next: Partial<Record<ActionId, KeyBinding | null>> = Object.fromEntries(
    Object.entries(overrides).filter(([other]) => other !== id),
  )
  if (!isDefault) next[id] = key && clean(key)
  if (key) {
    const holder = byKey.get(keyId(key))
    if (holder && holder !== id) next[holder] = null
  }
  apply(next)
}

/** Put every action back on its default key. */
export function resetBindings(): void {
  apply({})
}

/** Whether every action is on its default key. */
export function isDefaultKeyMap(): boolean {
  return Object.keys(overrides).length === 0
}

/** Call `listener` whenever a binding, or how keys are labelled, changes. */
export function onKeyMapChange(listener: () => void): void {
  listeners.add(listener)
}

function apply(next: Partial<Record<ActionId, KeyBinding | null>>): void {
  overrides = next
  bindings = resolve(next)
  byKey = indexByKey(bindings)
  try {
    if (isDefaultKeyMap()) localStorage.removeItem(STORAGE_KEY)
    else localStorage.setItem(STORAGE_KEY, JSON.stringify(next))
  } catch {
    /* localStorage unavailable */
  }
  notify()
}

function notify(): void {
  for (const listener of listeners) listener()
}

/**
 * The binding of every action: the player's change, else the default. A key
 * two actions would share goes to the first, the player's changes before
 * defaults, so stale stored data can never make one key do two things.
 */
function resolve(changes: Partial<Record<ActionId, KeyBinding | null>>): Map<ActionId, KeyBinding> {
  const result = new Map<ActionId, KeyBinding>()
  const taken = new Set<string>()
  const take = (id: ActionId, key: KeyBinding): void => {
    const k = keyId(key)
    if (taken.has(k)) return
    taken.add(k)
    result.set(id, key)
  }
  for (const a of ACTIONS) {
    const key = changes[a.id]
    if (key) take(a.id, key)
  }
  for (const a of ACTIONS) if (!(a.id in changes)) take(a.id, a.defaultKey)
  return result
}

function indexByKey(map: Map<ActionId, KeyBinding>): Map<string, ActionId> {
  const index = new Map<string, ActionId>()
  for (const [id, key] of map) index.set(keyId(key), id)
  return index
}

function keyId(key: { code: string; ctrl?: boolean; alt?: boolean; shift?: boolean }): string {
  return `${key.ctrl ? 'C' : ''}${key.alt ? 'A' : ''}${key.shift ? 'S' : ''}+${key.code}`
}

/** `key` without false flags or an empty label, as stored. */
function clean(key: KeyBinding): KeyBinding {
  const out: KeyBinding = { code: key.code }
  if (key.ctrl) out.ctrl = true
  if (key.alt) out.alt = true
  if (key.shift) out.shift = true
  if (key.label) out.label = key.label
  return out
}

// ─── Storage ─────────────────────────────────────────────────────────

function loadOverrides(): Partial<Record<ActionId, KeyBinding | null>> {
  let raw: unknown
  try {
    raw = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}')
  } catch {
    return {}
  }
  if (typeof raw !== 'object' || raw === null) return {}
  const out: Partial<Record<ActionId, KeyBinding | null>> = {}
  for (const [id, value] of Object.entries(raw)) {
    if (!ACTION_IDS.has(id)) continue
    if (value === null) out[id as ActionId] = null
    else if (isKeyBinding(value)) out[id as ActionId] = clean(value)
  }
  return out
}

function isKeyBinding(v: unknown): v is KeyBinding {
  if (typeof v !== 'object' || v === null) return false
  const k = v as Record<string, unknown>
  return (
    typeof k.code === 'string' &&
    k.code.length > 0 &&
    (k.label === undefined || typeof k.label === 'string')
  )
}

// ─── Labels ──────────────────────────────────────────────────────────

const NAMED_KEYS: Record<string, string> = {
  Space: 'Space',
  ArrowLeft: '←',
  ArrowRight: '→',
  ArrowUp: '↑',
  ArrowDown: '↓',
  Minus: '-',
  Equal: '=',
  BracketLeft: '[',
  BracketRight: ']',
  Backslash: '\\',
  Semicolon: ';',
  Quote: "'",
  Backquote: '`',
  Comma: ',',
  Period: '.',
  Slash: '/',
  Enter: 'Enter',
}

/** Characters of the player's own layout, where the browser tells us (Chromium). */
let layoutMap: ReadonlyMap<string, string> | null = null

/** Read the keyboard layout once, so default keys show the player's own letters. */
export function loadKeyboardLayout(): void {
  const keyboard = (
    navigator as Navigator & {
      keyboard?: { getLayoutMap?: () => Promise<ReadonlyMap<string, string>> }
    }
  ).keyboard
  keyboard
    ?.getLayoutMap?.()
    .then((map) => {
      layoutMap = map
      notify()
    })
    .catch(() => {
      /* no layout map: US labels stay */
    })
}

/** The key's name alone, without modifiers: `Z`, `1`, `←`, `F6`. */
function baseLabel(key: KeyBinding): string {
  if (key.label) return key.label
  const fromLayout = layoutMap?.get(key.code)
  if (fromLayout?.trim()) return fromLayout.toUpperCase()
  return usLabel(key.code)
}

/** What `code` prints on a US keyboard, or its name. */
function usLabel(code: string): string {
  const named = NAMED_KEYS[code]
  if (named) return named
  const m = /^(?:Key|Digit)(.)$/.exec(code)
  if (m) return m[1]
  return code.replace(/^Numpad/, 'Num ')
}

/** The key and its modifiers, one entry each: `['Ctrl', 'Z']`. */
export function keyParts(key: KeyBinding): string[] {
  const parts: string[] = []
  if (key.ctrl) parts.push('Ctrl')
  if (key.alt) parts.push('Alt')
  if (key.shift) parts.push('Shift')
  parts.push(baseLabel(key))
  return parts
}

/** The key as one string: `Ctrl+Z`. */
export function keyLabel(key: KeyBinding): string {
  return keyParts(key).join('+')
}

/** The key bound to `id` as one string, or null when unbound. */
export function boundKeyLabel(id: ActionId): string | null {
  const key = bindingOf(id)
  return key && keyLabel(key)
}

/**
 * The label a key the player presses should keep: its printed character, if it
 * has one. Not with Shift or Alt held, which change the character (Option+Z
 * types Ω on a Mac).
 */
export function labelFromEvent(e: KeyboardEvent): string | undefined {
  if (e.shiftKey || e.altKey || e.key.length !== 1 || !e.key.trim()) return undefined
  return e.key.toUpperCase()
}
