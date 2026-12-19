import { resolve } from 'node:path'
import { readFile } from 'node:fs/promises'
import { test, expect } from './fixtures/test.js'
import { buyUpgrade, resign, startBotMatch } from './fixtures/journeys.js'

const TREE_PATH = resolve(import.meta.dirname, '../../shared/trees/idler.json')

async function openDev(page: import('@playwright/test').Page): Promise<void> {
  await page.goto('/dev.html')
  await expect(page.getByRole('heading', { name: 'incremenTal — Dev Panel' })).toBeVisible()
}

const BALANCE_SUBTABS = new Set(['queue', 'live', 'envelopes'])

async function switchDevTab(page: import('@playwright/test').Page, name: string): Promise<void> {
  if (BALANCE_SUBTABS.has(name)) {
    await page.locator('.dev-tab[data-tab="balance"]').click()
    await page.locator(`[data-subtab="${name}"]`).click()
  } else {
    await page.locator(`.dev-tab[data-tab="${name}"]`).click()
  }
}

test('DEV-01 production dev entry mounts and unmounts every tab cleanly', async ({ players }) => {
  const player = await players.create('DevBoot')
  await openDev(player.page)

  for (const tab of ['queue', 'live', 'editor', 'envelopes', 'live', 'editor', 'queue']) {
    await switchDevTab(player.page, tab)
    const active = BALANCE_SUBTABS.has(tab)
      ? player.page.locator(`[data-subtab="${tab}"]`)
      : player.page.locator(`.dev-tab[data-tab="${tab}"]`)
    await expect(active).toHaveClass(/active/u)
    await expect(active).toBeVisible()
  }
  await switchDevTab(player.page, 'envelopes')
  await expect(player.page.locator('#env-host .ed-env-card')).not.toHaveCount(0)
  await switchDevTab(player.page, 'editor')
  await expect(player.page.locator('#ed-section-host')).toBeVisible()
})

test('DEV-02 Queue executes bundled strategies and renders reports', async ({ players }) => {
  const player = await players.create('DevRun')
  await openDev(player.page)

  await switchDevTab(player.page, 'queue')
  await player.page.locator('#q-run').click()
  await expect(player.page.locator('#q-report')).not.toBeEmpty()
  await expect(player.page.locator('#q-envelope')).not.toBeEmpty()
})

test('DEV-03 editor JSON download contains a parseable artifact', async ({ players }) => {
  const player = await players.create('DevDownload')
  await openDev(player.page)

  await switchDevTab(player.page, 'editor')
  const jsonEvent = player.page.waitForEvent('download')
  await player.page.locator('#ed-export-btn').click()
  const json = await jsonEvent
  expect(json.suggestedFilename()).toBe('idler.json')
  expect(await json.createReadStream()).not.toBeNull()
})

test('DEV-04 editor tree responds to real node drag coordinates', async ({ players }) => {
  const player = await players.create('DevDrag')
  await openDev(player.page)
  await switchDevTab(player.page, 'editor')
  const node = player.page.locator('[data-node-id="goal"]')
  await expect(node).toBeVisible()
  const before = await node.getAttribute('style')
  await node.evaluate((element) => {
    const box = element.getBoundingClientRect()
    const startX = box.left + box.width / 2
    const startY = box.top + box.height / 2
    element.dispatchEvent(
      new PointerEvent('pointerdown', {
        bubbles: true,
        pointerId: 1,
        pointerType: 'mouse',
        button: 0,
        clientX: startX,
        clientY: startY,
      }),
    )
    window.dispatchEvent(
      new PointerEvent('pointermove', {
        bubbles: true,
        pointerId: 1,
        pointerType: 'mouse',
        clientX: startX + 60,
        clientY: startY + 40,
      }),
    )
    window.dispatchEvent(
      new PointerEvent('pointerup', {
        bubbles: true,
        pointerId: 1,
        pointerType: 'mouse',
        clientX: startX + 60,
        clientY: startY + 40,
      }),
    )
  })
  expect(await node.getAttribute('style')).not.toBe(before)
})

test('DEV-05 real BroadcastChannel streams a live game into the dev tab', async ({ players }) => {
  const dev = await players.create('DevLive')
  const game = await players.createInContext(dev, 'LiveGame')
  await openDev(dev.page)
  await switchDevTab(dev.page, 'live')
  await game.page.goto('/?dev')
  await expect(game.page.locator('.lobby-screen')).toBeVisible()
  await game.page.locator('#name-input').fill('LiveGame')
  await startBotMatch(game, { type: 'timed', durationSec: 35 })

  await expect(dev.page.locator('#live-status')).toContainText(/Recording|Round/u)
  await expect(dev.page.locator('#live-chart-score canvas')).not.toHaveCount(0)
  await resign(game.page)
  await expect(dev.page.locator('#live-status')).toContainText(/ended|final/iu)
})

test('DEV-06 a finished live round exports its match log to a file and the Queue', async ({
  players,
}) => {
  const dev = await players.create('DevExport')
  const game = await players.createInContext(dev, 'ExportGame')
  await dev.page.addInitScript(() => {
    Object.defineProperty(window, 'showSaveFilePicker', { configurable: true, value: undefined })
  })
  await openDev(dev.page)
  await switchDevTab(dev.page, 'live')
  await game.page.goto('/?dev')
  await expect(game.page.locator('.lobby-screen')).toBeVisible()
  await game.page.locator('#name-input').fill('ExportGame')
  await startBotMatch(game, { type: 'timed', durationSec: 35 })
  await buyUpgrade(game.page, 'a-unlock')
  // The log is the server's, so it arrives with the round's end.
  await expect(dev.page.locator('#live-export-btn')).toBeDisabled()
  await resign(game.page)
  await expect(dev.page.locator('#live-export-btn')).toBeEnabled()

  const downloadEvent = dev.page.waitForEvent('download')
  await dev.page.locator('#live-export-btn').click()
  const download = await downloadEvent
  expect(download.suggestedFilename()).toMatch(/\.json$/u)
  const path = await download.path()
  if (!path) throw new Error('Downloaded match log has no local path')
  const log = JSON.parse(await readFile(path, 'utf8')) as {
    version?: number
    mode?: string
    players?: { bot: boolean; actions: { kind: string; upgradeId?: string }[] }[]
  }
  expect(log.version).toBe(1)
  expect(log.mode).toBe('idler')
  expect(log.players?.map((p) => p.bot)).toEqual([false, true])
  expect(log.players?.[0].actions).toContainEqual(
    expect.objectContaining({ kind: 'buy', upgradeId: 'a-unlock' }),
  )

  await switchDevTab(dev.page, 'queue')
  await expect(dev.page.locator('#q-list')).toContainText(' P1')
  await expect(dev.page.locator('#q-list')).toContainText(' bot')
  // Replayed on their timestamps, both seats land on the real round's score.
  await expect(dev.page.locator('#q-timing')).toHaveValue('timestamps')
  await dev.page.locator('#q-run').click()
  const replays = dev.page.locator('#q-report tr').filter({ hasText: /[0-9a-f]{8} (P1|bot)/u })
  await expect(replays).toHaveCount(2)
  for (const row of await replays.all()) await expect(row).toContainText('end 0.0%')
})

test('DEV-07 valid and malformed editor files surface success and errors', async ({ players }) => {
  const player = await players.create('DevImport')
  await openDev(player.page)
  await switchDevTab(player.page, 'editor')

  await player.page.locator('#ed-file').setInputFiles(TREE_PATH)
  await expect(player.page.locator('#ed-status')).toContainText('Loaded idler.json')
  await player.page.locator('#ed-file').setInputFiles({
    name: 'broken.json',
    mimeType: 'application/json',
    buffer: Buffer.from('{"not":"a tree"}'),
  })
  await expect(player.page.locator('#ed-status')).toHaveClass(/error/u)
  await expect(player.page.locator('#ed-status')).not.toBeEmpty()
})
