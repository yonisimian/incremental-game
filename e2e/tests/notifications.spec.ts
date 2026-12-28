import { test, expect } from './fixtures/test.js'
import { buyUpgrade, earn, startRoomMatch, openClicker } from './fixtures/journeys.js'
import { expectUnchanged } from './fixtures/assertions.js'

test('NOTIF-01 wide-screen toasts sit beside the panels, pause on hover, and close on click', async ({
  players,
}) => {
  test.slow()
  const signer = await players.create('Notif-A')
  const viewer = await players.create('Notif-B')
  // The narrowest width that gets the gutter layout: the tightest fit.
  await viewer.page.setViewportSize({ width: 1120, height: 800 })
  await Promise.all([signer.open(), viewer.open()])
  await startRoomMatch(signer, viewer, { type: 'timed', durationSec: 90 })
  await openClicker(signer.page)
  await earn(signer.page, 130) // ir-unlock + pact-node-2

  // A mutual pact the signer unlocks is announced to the viewer as an info toast.
  await buyUpgrade(signer.page, 'ir-unlock')
  await buyUpgrade(signer.page, 'pact-node-2')

  const toast = viewer.page.locator('#toast-layer .toast')
  await expect(toast).toHaveCount(1)
  // Hover first: the toast's 3 s timer is already running.
  await toast.hover()
  // The entrance slide transforms the box; measure where it settles.
  await toast.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)))

  const toastBox = await toast.boundingBox()
  const panelBox = await viewer.page.locator('#panel-container').boundingBox()
  const screenBox = await viewer.page.locator('.playing-screen').boundingBox()
  expect(toastBox!.x).toBeGreaterThanOrEqual(panelBox!.x + panelBox!.width)
  expect(toastBox!.x + toastBox!.width).toBeLessThanOrEqual(1120)
  // The Events rail is level with the play column's frame (0.75rem above the header); the toast heads it, under its title.
  const railBox = await viewer.page.locator('#toast-layer').boundingBox()
  expect(Math.abs(screenBox!.y - 12 - railBox!.y)).toBeLessThanOrEqual(1)
  const titleBox = await viewer.page.locator('.toast-log-title').boundingBox()
  expect(toastBox!.y).toBeGreaterThanOrEqual(titleBox!.y + titleBox!.height)
  expect(
    await viewer.page.evaluate(
      () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
    ),
  ).toBe(true)

  await expectUnchanged(() => toast.count(), 1, 4_000, 200)

  await toast.click()
  await expect(toast).toHaveCount(0)
  // A dismissed toast leaves a line in the rail's log.
  await expect(viewer.page.locator('.toast-log-entry')).toBeVisible()
})
