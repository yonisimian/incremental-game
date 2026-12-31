// @vitest-environment happy-dom
//
// The settings' Keys section: a row's key button rebinds its action with the
// next key pressed, which must bind and do nothing else; Esc cancels without
// closing the dialog; × unbinds; a key taken from another action leaves that
// one unbound; reset restores the defaults. DOM tier because the failure is a
// real keydown racing the game's own key listeners.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { openSettings } from '../src/ui/settings-modal.js'
import { initHotkeys } from '../src/ui/hotkeys.js'
import { bindingOf, keyLabel, resetBindings, setBinding } from '../src/ui/key-map.js'
import { initPerfOverlay, isDiagnosticsOn, setDiagnosticsOn } from '../src/ui/perf-overlay.js'
import { renderSettingsSections } from '../src/ui/settings-sections.js'
import { resetDom } from './dom-harness.js'

initPerfOverlay()
initHotkeys()

const rebindBtn = (id: string) =>
  document.querySelector<HTMLButtonElement>(`[data-rebind="${id}"]`)!
const unbindBtn = (id: string) =>
  document.querySelector<HTMLButtonElement>(`[data-unbind="${id}"]`)!
const resetBtn = () => document.querySelector<HTMLButtonElement>('[data-key-reset]')!
const dialogOpen = () => document.getElementById('settings-overlay') !== null

/** Arm a row as a pointer would: a click with a nonzero `detail`. */
function armByPointer(id: string): void {
  rebindBtn(id).dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }))
}

function press(key: string, init: KeyboardEventInit = {}): KeyboardEvent {
  const e = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init })
  ;(document.activeElement ?? document.body).dispatchEvent(e)
  return e
}

afterEach(() => {
  // Leave no row armed: a press outside cancels it.
  document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
  resetBindings()
  setDiagnosticsOn(false)
  resetDom()
  vi.unstubAllGlobals()
})

describe('settings — keys', () => {
  it('lists every action on its default key', () => {
    openSettings()
    expect(rebindBtn('click').textContent).toBe('Space')
    expect(rebindBtn('tab0').textContent).toBe('1')
    expect(rebindBtn('diagnostics').textContent).toBe('F6')
    expect(resetBtn().disabled).toBe(true)
  })

  it('binds the next key pressed, and that key does nothing else', () => {
    openSettings()
    armByPointer('click')
    expect(rebindBtn('click').textContent).toBe('Press a key…')

    // F6 is the diagnostics key: while armed it must only bind.
    press('F6', { code: 'F6' })
    expect(isDiagnosticsOn()).toBe(false)
    expect(bindingOf('click')).toEqual({ code: 'F6' })
    expect(rebindBtn('click').textContent).toBe('F6')
    expect(rebindBtn('diagnostics').textContent).toBe('Unbound')
    expect(resetBtn().disabled).toBe(false)
  })

  it('binds a key with its modifiers, and waits past a lone modifier', () => {
    openSettings()
    armByPointer('pause')
    press('Control', { code: 'ControlLeft', ctrlKey: true })
    expect(rebindBtn('pause').textContent).toBe('Press a key…')
    press('q', { code: 'KeyQ', ctrlKey: true })
    expect(bindingOf('pause')).toEqual({ code: 'KeyQ', ctrl: true, label: 'Q' })
    expect(rebindBtn('pause').textContent).toBe('Ctrl+Q')
  })

  it("labels the key as the player's layout prints it", () => {
    openSettings()
    armByPointer('clickTarget')
    // AZERTY: the key in QWERTY's Z position prints W.
    press('w', { code: 'KeyZ' })
    expect(rebindBtn('clickTarget').textContent).toBe('W')
  })

  it('cancels on Esc, without closing the dialog', () => {
    openSettings()
    armByPointer('click')
    press('Escape', { code: 'Escape' })
    expect(dialogOpen()).toBe(true)
    expect(bindingOf('click')).toEqual({ code: 'Space' })
    expect(rebindBtn('click').textContent).toBe('Space')
  })

  it('cancels on a press anywhere else', () => {
    openSettings()
    armByPointer('click')
    document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
    expect(rebindBtn('click').textContent).toBe('Space')
    press('q', { code: 'KeyQ' })
    expect(bindingOf('click')).toEqual({ code: 'Space' })
  })

  it('moves to another row armed while one waits', () => {
    openSettings()
    armByPointer('click')
    rebindBtn('pause').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
    armByPointer('pause')
    expect(rebindBtn('click').textContent).toBe('Space')
    expect(rebindBtn('pause').textContent).toBe('Press a key…')
    press('q', { code: 'KeyQ' })
    expect(bindingOf('pause')).toEqual({ code: 'KeyQ', label: 'Q' })
    expect(bindingOf('click')).toEqual({ code: 'Space' })
  })

  it('refuses Cmd, and keeps waiting', () => {
    openSettings()
    armByPointer('click')
    press('q', { code: 'KeyQ', metaKey: true })
    expect(bindingOf('click')).toEqual({ code: 'Space' })
    expect(document.querySelector('[data-key-row="click"] .key-row-error')?.textContent).toMatch(
      /browser/,
    )
    press('q', { code: 'KeyQ' })
    expect(bindingOf('click')).toEqual({ code: 'KeyQ', label: 'Q' })
  })

  it('gives focus back to the row when armed from the keyboard', () => {
    openSettings()
    rebindBtn('click').focus()
    rebindBtn('click').click() // Enter or Space on a button: detail 0
    press('q', { code: 'KeyQ' })
    expect(document.activeElement).toBe(rebindBtn('click'))
  })

  it('leaves focus off the row when armed by a pointer', () => {
    openSettings()
    rebindBtn('click').focus()
    armByPointer('click')
    press('q', { code: 'KeyQ' })
    expect(document.activeElement).not.toBe(rebindBtn('click'))
  })

  it('unbinds with ×', () => {
    openSettings()
    unbindBtn('pause').click()
    expect(bindingOf('pause')).toBeNull()
    expect(rebindBtn('pause').textContent).toBe('Unbound')
    expect(unbindBtn('pause').disabled).toBe(true)
  })

  it('shows Unbound on the action whose key was taken', () => {
    openSettings()
    armByPointer('click')
    press('z', { code: 'KeyZ' })
    expect(rebindBtn('click').textContent).toBe('Z')
    expect(rebindBtn('clickTarget').textContent).toBe('Unbound')
  })

  it('resets every action to its default', () => {
    setBinding('click', { code: 'KeyQ' })
    openSettings()
    resetBtn().click()
    expect(bindingOf('click')).toEqual({ code: 'Space' })
    expect(rebindBtn('click').textContent).toBe('Space')
    expect(resetBtn().disabled).toBe(true)
  })

  it('shows the diagnostics key beside its title, and follows a rebind', () => {
    openSettings()
    const hint = () => document.querySelector('[data-diagnostics-key]')!
    expect(hint().textContent).toBe('F6')
    setBinding('diagnostics', { code: 'F7' })
    expect(hint().textContent).toBe(keyLabel({ code: 'F7' }))
    setBinding('diagnostics', null)
    expect(hint().textContent).toBe('')
  })

  it('has no Keys section on a touch screen', () => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('coarse') }))
    expect(renderSettingsSections()).not.toContain('settings-keys')
  })
})

describe('Keys rail', () => {
  it('redraws with a key rebound mid-match', async () => {
    await import('../src/ui/playing.js')
    document.body.insertAdjacentHTML('beforeend', '<aside class="keys-rail"></aside>')
    setBinding('click', { code: 'KeyQ' })
    const rail = document.querySelector('.keys-rail')!
    expect(rail.querySelector('dt')?.textContent).toBe('Q')
    expect(rail.querySelector('dd')?.textContent).toBe('Click')
  })
})
