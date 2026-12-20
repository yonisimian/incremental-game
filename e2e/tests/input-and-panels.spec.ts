import { test, expect } from './fixtures/test.js'
import {
  buyUpgrade,
  createRoom,
  earn,
  openPanel,
  resign,
  showUpgrade,
  startBotMatch,
  startRoomMatch,
  openClicker,
  waitForEnded,
} from './fixtures/journeys.js'
import { expectUnchanged } from './fixtures/assertions.js'
import { WireObserver } from './fixtures/wire-observer.js'

test('INPUT-01 Ctrl panel navigation skips locks and maintains ARIA', async ({ players }) => {
  test.slow()
  const actor = await players.create('Panel-A')
  const observer = await players.create('Panel-B')
  await Promise.all([actor.open(), observer.open()])
  await startRoomMatch(actor, observer, { type: 'timed', durationSec: 90 })
  await openClicker(actor.page)
  await earn(actor.page, 120) // a-unlock + ir-unlock + e-se-mr
  await buyUpgrade(actor.page, 'a-unlock')
  await buyUpgrade(actor.page, 'ir-unlock')
  await buyUpgrade(actor.page, 'e-se-mr')

  await actor.page.keyboard.press('Control+4')
  await expect(actor.page.locator('#tab-3')).toHaveAttribute('aria-selected', 'true')
  await expect(actor.page.locator('#panel-container')).toHaveAttribute('aria-labelledby', 'tab-3')
  await actor.page.keyboard.press('Control+ArrowRight')
  await expect(actor.page.locator('#tab-4')).toHaveAttribute('aria-selected', 'true')
})

test('INPUT-02 repeat and modifier guards do not emit extra click actions', async ({ players }) => {
  const actor = await players.create('Key-A')
  const observerPlayer = await players.create('Key-B')
  const wire = new WireObserver(actor.page)
  await Promise.all([actor.open(), observerPlayer.open()])
  await startRoomMatch(actor, observerPlayer, { type: 'timed', durationSec: 35 })
  await openClicker(actor.page)

  await actor.page.locator('.playing-top').click()
  const sentBefore = wire.sent('ACTION_BATCH').length
  await actor.page.keyboard.press('Space')
  const actionCount = (): number =>
    (wire.sent('ACTION_BATCH').slice(sentBefore) as { actions?: { type?: string }[] }[])
      .flatMap((message) => message.actions ?? [])
      .filter((action) => action.type === 'click').length
  await expect.poll(actionCount).toBe(1)
  const baseline = actionCount()

  await actor.page.evaluate(() => {
    document.body.dispatchEvent(
      new KeyboardEvent('keydown', { bubbles: true, code: 'Space', key: ' ', repeat: true }),
    )
    document.body.dispatchEvent(
      new KeyboardEvent('keydown', { bubbles: true, key: 'x', altKey: true }),
    )
    document.body.dispatchEvent(
      new KeyboardEvent('keydown', { bubbles: true, key: 'x', metaKey: true }),
    )
  })
  // Observe beyond the 100 ms batching interval so a wrongly queued action
  // cannot pass merely because it has not flushed to the wire yet.
  await expectUnchanged(actionCount, baseline, 350, 25)
})

test('INPUT-03 C, P, F6, and Escape execute their context-specific behavior', async ({
  players,
}) => {
  const player = await players.create('Hotkeys')
  await player.open()
  await startBotMatch(player, { type: 'timed', durationSec: 35 })

  await player.page.keyboard.press('c')
  await openPanel(player.page, 1)
  // Cheapest first: be-af-mr (10), then e-se-mr (20); the starting 50 Wood stops short of the next tier.
  await expect(player.page.locator('[data-upgrade="e-se-mr"]')).toHaveClass(/owned/u)

  await player.page.keyboard.press('F6')
  await expect(player.page.locator('#perf-overlay')).toBeVisible()
  await player.page.keyboard.press('p')
  await expect(player.page.locator('#pause-banner')).toBeVisible()
  await player.page.keyboard.press('p')
  await expect(player.page.locator('#pause-banner')).toBeHidden()

  await (await showUpgrade(player.page, 'be-mf-mr')).click()
  await player.page.keyboard.press('Escape')
  await expect(player.page.locator('#upgrade-detail')).toHaveCount(0)
  // Escape opens the Settings panel; resigning still takes the explicit two clicks.
  await player.page.keyboard.press('Escape')
  await expect(player.page.locator('#tab-9')).toHaveAttribute('aria-selected', 'true')
  await expect(player.page.locator('.playing-screen')).toBeVisible()
  await resign(player.page)
  await waitForEnded(player)
  await expect(player.page.locator('.result')).toContainText('You Resigned')
})

test('INPUT-04 tablist arrows, Home, and End move focus and selection', async ({ players }) => {
  const actor = await players.create('Tabs-A')
  const observer = await players.create('Tabs-B')
  await Promise.all([actor.open(), observer.open()])
  await startRoomMatch(actor, observer, { type: 'timed', durationSec: 35 })

  const first = actor.page.locator('#tab-0')
  await first.focus()
  await first.press('ArrowRight')
  await expect(actor.page.locator('#tab-1')).toBeFocused()
  await expect(actor.page.locator('#tab-1')).toHaveAttribute('aria-selected', 'true')
  // End reaches the Settings tab, pinned bottom-right past the empty slots.
  await actor.page.locator('#tab-1').press('End')
  await expect(actor.page.locator('#tab-9')).toBeFocused()
  await actor.page.locator('#tab-9').press('Home')
  await expect(first).toBeFocused()
})

test('INPUT-05 focused room input keeps game hotkeys out', async ({ players }) => {
  const player = await players.create('InputGuard')
  await player.open()
  await createRoom(player, { type: 'timed', durationSec: 35 })
  const input = player.page.locator('#goal-duration-input')
  await input.focus()
  await input.fill('42')
  await input.press('ArrowUp')
  // The increment proves keystrokes reach the input; assert it before typing the
  // hotkey, since Firefox clears a number input when an invalid char arrives.
  await expect(input).toHaveValue('43')
  await input.press('p')

  // The game hotkey stayed suppressed: still on the room screen, focus unmoved.
  await expect(player.page.locator('.room-screen')).toBeVisible()
  await expect(input).toBeFocused()
})

test('INPUT-06 Tab prevents focus wandering while cycling highlight', async ({ players }) => {
  const actor = await players.create('Tab-A')
  const observer = await players.create('Tab-B')
  await Promise.all([actor.open(), observer.open()])
  await startRoomMatch(actor, observer, { type: 'timed', durationSec: 35 })
  await buyUpgrade(actor.page, 'sh-unlock')
  await openPanel(actor.page, 0)
  await actor.page.locator('.playing-top').click()

  const focusedBefore = await actor.page.evaluate(() => document.activeElement?.tagName)
  await actor.page.keyboard.press('Tab')
  await expect(actor.page.locator('#highlight-btn-icon')).toHaveText('🍺')
  expect(await actor.page.evaluate(() => document.activeElement?.tagName)).toBe(focusedBefore)

  // The round button steps the same cycle: after Ale comes released.
  await actor.page.locator('#highlight-btn').click()
  await expect(actor.page.locator('#highlight-btn-icon')).toHaveText('🔎')
  await expect(actor.page.locator('#highlight-mult')).toHaveText('×1')
})

test('INPUT-07 tree wheel/pan transform survives tab switches', async ({ players }) => {
  const actor = await players.create('Pan-A')
  const observer = await players.create('Pan-B')
  await Promise.all([actor.open(), observer.open()])
  await startRoomMatch(actor, observer, { type: 'timed', durationSec: 35 })
  await openPanel(actor.page, 1)
  const viewport = actor.page.locator('#tree-viewport')
  const canvas = actor.page.locator('#tree-canvas')
  const initial = await canvas.getAttribute('style')

  await viewport.hover()
  await actor.page.mouse.wheel(0, -100)
  // Firefox can resolve wheel() before the page handles the event, so wait.
  await expect(canvas).not.toHaveAttribute('style', initial!)
  const zoomed = await canvas.getAttribute('style')
  const box = await viewport.boundingBox()
  expect(box).not.toBeNull()
  await actor.page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2)
  await actor.page.mouse.down()
  await actor.page.mouse.move(box!.x + box!.width / 2 + 40, box!.y + box!.height / 2 + 20)
  await actor.page.mouse.up()
  await expect(canvas).not.toHaveAttribute('style', zoomed!)
  const panned = await canvas.getAttribute('style')

  await openPanel(actor.page, 6)
  await openPanel(actor.page, 1)
  await expect(actor.page.locator('#tree-canvas')).toHaveAttribute('style', panned!)
})

test('INPUT-08 the whole map shows only a menu of the islands until zoomed in', async ({
  players,
}) => {
  const player = await players.create('Map')
  await player.open()
  await startBotMatch(player, { type: 'timed', durationSec: 35 })
  await openPanel(player.page, 1)
  const node = player.page.locator('[data-upgrade="be-mf-mr"]')
  const edges = player.page.locator('.tree-edges')
  const island = await node.getAttribute('data-category')
  const entry = player.page.locator(`.tree-island-btn[data-island="${island}"]`)
  const label = player.page.locator(`.tree-island-label[data-island="${island}"]`)

  await expect(entry).toBeVisible()
  await expect(label).toBeHidden()
  await expect(node).toBeHidden()
  await expect(edges).toBeHidden()

  // The menu's buttons sit apart, however narrow the panel.
  const boxes = await player.page
    .locator('.tree-island-btn')
    .evaluateAll((buttons) => buttons.map((b) => b.getBoundingClientRect().toJSON() as DOMRect))
  for (const [i, a] of boxes.entries()) {
    for (const b of boxes.slice(i + 1)) {
      const apart = a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top
      expect(apart).toBe(true)
    }
  }

  await entry.click()
  await expect(node).toBeVisible()
  await expect(edges).toBeVisible()
  await expect(label).toBeVisible()
  await expect(entry).toBeHidden()

  // A restored zoomed-in view keeps its trees.
  await openPanel(player.page, 6)
  await openPanel(player.page, 1)
  await expect(node).toBeVisible()

  await player.page.locator('.tree-overview-btn').click()
  await expect(node).toBeHidden()
  await expect(entry).toBeVisible()
})
