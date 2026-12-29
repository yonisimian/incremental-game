// @vitest-environment happy-dom
//
// The diagnostics setting survives a reload: a stored "on" shows the overlay at startup.

import { afterEach, expect, it } from 'vitest'
import { resetDom } from './dom-harness.js'

afterEach(() => {
  localStorage.clear()
  resetDom()
})

it('shows the overlay at startup when the player left it on', async () => {
  localStorage.setItem('diagnostics-overlay', 'on')
  const { initPerfOverlay, isDiagnosticsOn } = await import('../src/ui/perf-overlay.js')

  initPerfOverlay()

  expect(isDiagnosticsOn()).toBe(true)
  expect(document.getElementById('perf-overlay')?.style.display).toBe('')
})
