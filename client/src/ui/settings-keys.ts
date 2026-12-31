// ─── Settings: Keys ──────────────────────────────────────────────────
//
// The key map's section of the settings: one row per action, its key on a
// button that rebinds it, a × that unbinds it, and a reset. Rendered by both
// settings hosts (the lobby modal and the in-match panel) through
// settings-sections.ts. Not on a coarse pointer, where hotkeys are off.

import {
  ACTIONS,
  type ActionId,
  bindingOf,
  isDefaultKeyMap,
  keyLabel,
  labelFromEvent,
  onKeyMapChange,
  resetBindings,
  setBinding,
} from './key-map.js'
import { escapeAttr } from './helpers.js'

/** Modifier keys on their own: a rebind waits for the key they modify. */
const MODIFIER_CODES = new Set([
  'ShiftLeft',
  'ShiftRight',
  'ControlLeft',
  'ControlRight',
  'AltLeft',
  'AltRight',
  'MetaLeft',
  'MetaRight',
  'OSLeft',
  'OSRight',
])

const ARMED_TEXT = 'Press a key…'
const META_REFUSED = 'Cmd and Win keys belong to the browser. Pick another key.'

/**
 * The row waiting for a key, if any: one at a time, across every host.
 * `byKeyboard`: armed with Enter or Space, so focus comes back to the row's
 * button once bound. Armed by a pointer the button is blurred instead, so a
 * later Space meant for the click hotkey can't land on it and re-arm it.
 */
let armed: { id: ActionId; button: HTMLButtonElement; byKeyboard: boolean } | null = null

// ─── Render ──────────────────────────────────────────────────────────

/** The Keys section, or nothing on a touch screen. */
export function renderKeysSection(): string {
  if (!hasKeyboard()) return ''
  return `
          <details class="settings-section settings-keys">
            <summary class="settings-section-title">Keys</summary>
            <div class="key-rows">${renderKeyRows()}</div>
            <button type="button" class="key-reset" data-key-reset${isDefaultKeyMap() ? ' disabled' : ''}>Reset to defaults</button>
          </details>`
}

function renderKeyRows(): string {
  return ACTIONS.map((a) => {
    const key = bindingOf(a.id)
    const label = a.botOnly ? `${a.label} <span class="key-row-note">(bot matches)</span>` : a.label
    return `
              <div class="key-row" data-key-row="${a.id}">
                <span class="key-row-label">${label}</span>
                <button type="button" class="key-btn${key ? '' : ' unbound'}" data-rebind="${a.id}"
                        aria-label="${a.label}: ${key ? escapeAttr(keyLabel(key)) : 'unbound'}. Change">${key ? escapeAttr(keyLabel(key)) : 'Unbound'}</button>
                <button type="button" class="key-clear" data-unbind="${a.id}"
                        aria-label="Unbind ${a.label}"${key ? '' : ' disabled'}>×</button>
                <span class="key-row-error" role="status"></span>
              </div>`
  }).join('')
}

// ─── Bind ────────────────────────────────────────────────────────────

/** Wire the Keys section inside `root`. Safe to call when it isn't rendered. */
export function bindKeysSection(root: HTMLElement): void {
  root.addEventListener('click', (e) => {
    const target = e.target as HTMLElement
    const rebind = target.closest<HTMLButtonElement>('[data-rebind]')
    const unbind = target.closest<HTMLButtonElement>('[data-unbind]')
    if (rebind) {
      const id = rebind.dataset.rebind as ActionId
      if (armed?.button === rebind) disarm()
      else arm(id, rebind, e.detail === 0)
    } else if (unbind) {
      disarm()
      setBinding(unbind.dataset.unbind as ActionId, null)
    } else if (target.closest('[data-key-reset]')) {
      disarm()
      resetBindings()
    }
  })
}

function arm(id: ActionId, pressed: HTMLButtonElement, byKeyboard: boolean): void {
  // Disarming another row redraws the rows: find this one's button again.
  const rows = pressed.closest('.key-rows')
  disarm()
  const button = rows?.querySelector<HTMLButtonElement>(`[data-rebind="${id}"]`) ?? pressed
  armed = { id, button, byKeyboard }
  if (!byKeyboard) button.blur()
  button.classList.add('armed')
  button.textContent = ARMED_TEXT
  window.addEventListener('keydown', onCaptureKey, true)
  window.addEventListener('pointerdown', onCapturePointer, true)
}

/** Stop waiting for a key, and redraw the rows. */
function disarm(): void {
  if (!armed) return
  armed = null
  window.removeEventListener('keydown', onCaptureKey, true)
  window.removeEventListener('pointerdown', onCapturePointer, true)
  refreshKeyRows(document.body)
}

/**
 * The armed row's key. Caught on `window` in the capture phase, before any
 * hotkey or dialog listener, and stopped there, so the key binds and does
 * nothing else: Esc cancels without closing the dialog.
 */
function onCaptureKey(e: KeyboardEvent): void {
  if (!armed) return
  e.preventDefault()
  e.stopImmediatePropagation()
  const { id, button, byKeyboard } = armed
  const rows = button.closest('.key-rows')
  if (e.key === 'Escape') {
    disarm()
  } else if (MODIFIER_CODES.has(e.code) || !e.code) {
    return
  } else if (e.metaKey) {
    showError(button, META_REFUSED)
    return
  } else {
    disarm()
    const label = labelFromEvent(e)
    setBinding(id, {
      code: e.code,
      ...(e.ctrlKey && { ctrl: true }),
      ...(e.altKey && { alt: true }),
      ...(e.shiftKey && { shift: true }),
      ...(label !== undefined && { label }),
    })
  }
  if (byKeyboard) rows?.querySelector<HTMLButtonElement>(`[data-rebind="${id}"]`)?.focus()
}

/**
 * A press anywhere but the section's own buttons cancels the rebind. Those
 * buttons disarm in their click handler instead: redrawing the rows here would
 * replace the button under the pointer before its click.
 */
function onCapturePointer(e: PointerEvent): void {
  const target = e.target as Element
  if (armed && !target.closest('[data-rebind], [data-unbind], [data-key-reset]')) disarm()
}

function showError(button: HTMLButtonElement, message: string): void {
  const error = button.closest('.key-row')?.querySelector('.key-row-error')
  if (error) error.textContent = message
}

// ─── Refresh ─────────────────────────────────────────────────────────

// A binding can change from another host or a reset; every open section follows.
onKeyMapChange(() => {
  refreshKeyRows(document.body)
})

function refreshKeyRows(root: HTMLElement): void {
  for (const rows of root.querySelectorAll<HTMLElement>('.key-rows')) {
    rows.innerHTML = renderKeyRows()
    const reset = rows.parentElement?.querySelector<HTMLButtonElement>('[data-key-reset]')
    if (reset) reset.disabled = isDefaultKeyMap()
  }
  // The redraw replaced the armed button: the rebind can't finish.
  if (armed) disarm()
}

function hasKeyboard(): boolean {
  return !window.matchMedia('(pointer: coarse)').matches
}
