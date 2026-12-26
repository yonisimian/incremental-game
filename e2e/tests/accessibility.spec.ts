import { AxeBuilder } from '@axe-core/playwright'
import type { Page } from '@playwright/test'
import { test, expect } from './fixtures/test.js'
import {
  createRoom,
  joinRoom,
  openPanel,
  openRooms,
  pickPerks,
  resign,
  showUpgrade,
  startRoom,
  waitForEnded,
} from './fixtures/journeys.js'

async function expectNoSeriousViolations(page: Page, state: string): Promise<void> {
  const results = await new AxeBuilder({ page }).analyze()
  const violations = results.violations.filter(
    (violation) => violation.impact === 'serious' || violation.impact === 'critical',
  )
  expect(violations, `${state}: ${JSON.stringify(violations, null, 2)}`).toEqual([])
}

/** Open a modal and wait out its fade-in, so axe never samples a half-faded colour. */
async function openModal(page: Page, button: string, overlayId: string): Promise<void> {
  await page.getByRole('button', { name: button, exact: true }).click()
  const overlay = page.locator(`#${overlayId}`)
  // The fade starts a frame after opening; before that there is no animation to await.
  await expect(overlay).toHaveClass(/\bvisible\b/)
  await overlay.evaluate(async (el) => {
    await Promise.all(el.getAnimations({ subtree: true }).map((animation) => animation.finished))
  })
}

test('A11Y-01 major player screens have no serious or critical axe violations @chromium-only', async ({
  players,
}) => {
  const first = await players.create('A11y-A')
  const second = await players.create('A11y-B')
  await first.open()
  await expectNoSeriousViolations(first.page, 'lobby')

  await openModal(first.page, 'Settings', 'settings-overlay')
  await expectNoSeriousViolations(first.page, 'settings')
  await first.page.getByRole('button', { name: 'Close' }).click()

  await openModal(first.page, 'How to play', 'how-to-play-overlay')
  await expectNoSeriousViolations(first.page, 'how to play')
  await first.page.getByRole('button', { name: 'Close' }).click()

  await openRooms(first.page)
  await expect(first.page.locator('#browse-loading')).toHaveCount(0)
  await expectNoSeriousViolations(first.page, 'rooms')

  await createRoom(first, { type: 'target-score', target: 100 })
  await expectNoSeriousViolations(first.page, 'room')
  await second.open()
  const code = (await first.page.locator('#room-code').textContent())!
  await joinRoom(second, code)
  // A full room waits for the host: axe both sides of that state, then start.
  await expect(first.page.locator('#room-start-btn')).toBeVisible()
  await expectNoSeriousViolations(first.page, 'room-full-creator')
  await expectNoSeriousViolations(second.page, 'room-full-joiner')
  await startRoom(first)
  await Promise.all([
    expect(first.page.locator('.playing-screen')).toBeVisible({ timeout: 12_000 }),
    expect(second.page.locator('.playing-screen')).toBeVisible({ timeout: 12_000 }),
  ])
  await expectNoSeriousViolations(first.page, 'playing')

  await (await showUpgrade(first.page, 'be-mf-mr')).click()
  await expectNoSeriousViolations(first.page, 'upgrade detail')
  await first.page.locator('#upgrade-detail-cancel').click()

  await openPanel(first.page, 9)
  await expectNoSeriousViolations(first.page, 'settings panel')

  await resign(second.page)
  await waitForEnded(first)
  await first.page.mouse.move(0, 0)
  await first.page.locator('.end-actions').evaluate(async (actions) => {
    await Promise.all(
      actions.getAnimations({ subtree: true }).map((animation) => animation.finished),
    )
  })
  await expectNoSeriousViolations(first.page, 'end')
})

test('A11Y-02 waiting, perk pick, countdown, and load-error states pass axe @chromium-only', async ({
  players,
  gameServer,
}) => {
  const waiting = await players.create('A11y-Wait')
  await waiting.open()
  await waiting.page.locator('#quick-match-btn').click()
  await expectNoSeriousViolations(waiting.page, 'waiting')
  await waiting.page.locator('#cancel-queue-btn').click()

  const first = await players.create('A11y-Count-A')
  const second = await players.create('A11y-Count-B')
  await Promise.all([first.open(), second.open()])
  const room = await createRoom(first, { type: 'timed', durationSec: 10 }, true)
  await joinRoom(second, room)
  await startRoom(first)
  await expect(second.page.locator('.perks-screen')).toBeVisible()
  await expectNoSeriousViolations(second.page, 'perk pick')
  await Promise.all([pickPerks(first.page), pickPerks(second.page)])
  await expect(second.page.locator('.countdown-screen')).toBeVisible()
  await expectNoSeriousViolations(second.page, 'countdown')

  const loadError = await players.create('A11y-Error')
  loadError.allowDiagnostics(/Failed to load resource.*500/iu)
  await loadError.page.route(`${gameServer.httpUrl}trees/idler.json`, async (route) => {
    await route.fulfill({ status: 500, body: 'broken' })
  })
  await loadError.page.goto('/')
  await expect(loadError.page.locator('#retry-load-btn')).toBeVisible()
  await expectNoSeriousViolations(loadError.page, 'load-error')
})
