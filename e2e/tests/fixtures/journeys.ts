import type { Locator, Page } from '@playwright/test'
import { expect } from '@playwright/test'
import type { GamePlayer } from './player.js'

export type GoalSetup =
  | { readonly type: 'target-score'; readonly target?: number }
  | { readonly type: 'timed'; readonly durationSec?: number }
  | { readonly type: 'buy-upgrade' }
  | { readonly type: 'random' }

/**
 * Create a room. Rooms default to perks off here, so a journey starts every
 * player from the same state; a test of the perk pick turns them on (the room's
 * own default, pick 1 of 3).
 */
export async function createRoom(
  player: GamePlayer,
  goal?: GoalSetup,
  perks = false,
): Promise<string> {
  await openRooms(player.page)
  await player.page.getByRole('button', { name: /Create Room/u }).click()
  const code = player.page.locator('#room-code')
  await expect(code).toHaveText(/^[A-HJ-NP-Z2-9]{6}$/u)
  if (goal) await configureGoal(player.page, goal)
  await setPerks(player.page, perks)
  return (await code.textContent())!
}

/** From the lobby, open the Rooms screen; a no-op when already there (e.g. after leaving a room). */
export async function openRooms(page: Page): Promise<void> {
  const rooms = page.locator('#rooms-btn')
  const browse = page.locator('.browse-screen')
  await expect(rooms.or(browse)).toBeVisible()
  if (await rooms.isVisible()) await rooms.click()
  await expect(browse).toBeVisible()
}

/** Turn the room's perk pick on or off with the creator's toggle. */
async function setPerks(page: Page, on: boolean): Promise<void> {
  const toggle = page.locator('#perk-toggle')
  if ((await toggle.getAttribute('aria-pressed')) !== String(on)) await toggle.click()
  await expect(toggle).toHaveAttribute('aria-pressed', String(on))
}

/** On the perk pick screen, confirm the preselected perks, else take the first offered. */
export async function pickPerks(page: Page): Promise<void> {
  const confirm = page.locator('#perk-confirm-btn')
  const cards = page.locator('#perk-cards .perk-card')
  for (let i = 0; !(await confirm.isEnabled()); i++) await cards.nth(i).click()
  await confirm.click()
}

export async function configureGoal(page: Page, goal: GoalSetup): Promise<void> {
  await page.locator(`[data-goal-type="${goal.type}"]`).click()
  if (goal.type === 'target-score' && goal.target !== undefined) {
    const input = page.locator('#goal-target-input')
    await input.fill(String(goal.target))
    await input.dispatchEvent('change')
    await expect(input).toHaveValue(String(Math.max(10, Math.min(100_000_000, goal.target))))
  }
  if (goal.type === 'timed' && goal.durationSec !== undefined) {
    const input = page.locator('#goal-duration-input')
    await input.fill(String(goal.durationSec))
    await input.dispatchEvent('change')
    await expect(input).toHaveValue(String(Math.max(10, Math.min(600, goal.durationSec))))
  }
}

export async function joinRoom(player: GamePlayer, code: string): Promise<void> {
  await openRooms(player.page)
  await player.page.locator('#room-code-input').fill(code)
  await player.page.getByRole('button', { name: 'Join', exact: true }).click()
}

/** The creator's Start button, shown once the second player is in. */
export async function startRoom(creator: GamePlayer): Promise<void> {
  await creator.page.locator('#room-start-btn').click()
}

/**
 * Wait for the round. A match with a perk pick (every quick match on a mode
 * with perks) stops on the pick screen first; confirm a pick there unless the
 * test already has, which locks the cards until the round starts.
 */
export async function waitForPlaying(player: GamePlayer, timeout = 12_000): Promise<void> {
  const playing = player.page.locator('.playing-screen')
  const pickable = player.page.locator('#perk-cards .perk-card:enabled').first()
  await expect(playing.or(pickable)).toBeVisible({ timeout })
  if (await pickable.isVisible()) await pickPerks(player.page)
  await expect(playing).toBeVisible({ timeout })
}

export async function waitForEnded(player: GamePlayer, timeout = 20_000): Promise<void> {
  await expect(player.page.locator('.end-screen')).toBeVisible({ timeout })
}

export async function startRoomMatch(
  creator: GamePlayer,
  joiner: GamePlayer,
  goal: GoalSetup,
): Promise<string> {
  const code = await createRoom(creator, goal)
  await joinRoom(joiner, code)
  await startRoom(creator)
  await Promise.all([waitForPlaying(creator), waitForPlaying(joiner)])
  return code
}

/**
 * Both players rematch from the end screen of a room match: they land back in
 * their room, and the creator starts the next round.
 */
export async function rematchRoomMatch(creator: GamePlayer, joiner: GamePlayer): Promise<void> {
  await creator.page.locator('#rematch-btn').click()
  await joiner.page.locator('#rematch-btn').click()
  await expect(creator.page.locator('#room-start-btn')).toBeVisible()
  await startRoom(creator)
  await Promise.all([waitForPlaying(creator), waitForPlaying(joiner)])
}

export async function startBotMatch(player: GamePlayer, goal: GoalSetup): Promise<void> {
  await createRoom(player, goal)
  await player.page.locator('#room-bot-btn').click()
  await waitForPlaying(player)
}

export async function openPanel(page: Page, index: number): Promise<void> {
  const tab = page.locator(`#tab-${index}`)
  await expect(tab).not.toHaveAttribute('aria-disabled', 'true')
  // State broadcasts can replace the tab DOM while WebKit is waiting for click
  // stability. Invoke the current button directly; panel-specific tests assert
  // the resulting selection, while pointer behavior is covered separately.
  await tab.evaluate((element) => {
    ;(element as HTMLButtonElement).click()
  })
  await expect(tab).toHaveAttribute('aria-selected', 'true')
}

/** Resign from the Settings panel (bottom-right tab): one click arms, the second resigns. */
export async function resign(page: Page): Promise<void> {
  await openPanel(page, 9)
  const btn = page.locator('#resign-btn')
  await btn.click()
  await expect(btn).toHaveClass(/confirming/u)
  await btn.click()
}

/**
 * Open the upgrade tree and fly into the island holding `upgradeId`, unless the
 * node is already on screen. The whole map shows only its menu of islands, and
 * a view zoomed into another island clips the node, so go out to the whole map
 * first.
 */
export async function showUpgrade(page: Page, upgradeId: string): Promise<Locator> {
  await openPanel(page, 1)
  const node = page.locator(`[data-upgrade="${upgradeId}"]`)
  if (!(await onScreen(page, node))) {
    const overview = page.locator('.tree-overview-btn')
    if (await overview.isVisible()) await overview.click()
    const island = await node.getAttribute('data-category')
    await page.locator(`.tree-island-btn[data-island="${island}"]`).click()
  }
  await expect(node).toBeVisible()
  return node
}

/** Whether `node` shows and its center lies inside the tree's viewport. */
async function onScreen(page: Page, node: Locator): Promise<boolean> {
  if (!(await node.isVisible())) return false
  const box = await node.boundingBox()
  const view = await page.locator('#tree-viewport').boundingBox()
  if (!box || !view) return false
  const x = box.x + box.width / 2
  const y = box.y + box.height / 2
  return x > view.x && x < view.x + view.width && y > view.y && y < view.y + view.height
}

export async function buyUpgrade(page: Page, upgradeId: string): Promise<void> {
  const node = await showUpgrade(page, upgradeId)
  await node.click()
  const buy = page.locator('#upgrade-detail-buy')
  await expect(buy).toBeEnabled()
  await buy.click()
  await expect(page.locator('#upgrade-detail')).toHaveCount(0)
  await expect(node).toHaveClass(/owned/u)
}

export function ownScore(page: Page) {
  return page.locator('#player-score, #player-bar-score')
}

export function opponentScore(page: Page) {
  return page.locator('#opponent-score, #opponent-bar-score')
}

export async function openClicker(page: Page): Promise<void> {
  await openPanel(page, 0)
  await expect(page.locator('#click-btn-r0')).toBeVisible()
}

/**
 * Click Wood until the header shows more than `amount` (keep it under 1000, where
 * the header prints plain digits). The Play panel must already be open. The clicks
 * run in-page, three per 200 ms, so they stay under the server's 20 clicks/s cap
 * however slow the browser round-trip is.
 */
export async function earn(page: Page, amount: number): Promise<void> {
  await openPanel(page, 0)
  await page.waitForFunction(
    (target) => {
      if (Number(document.getElementById('header-r0')?.textContent) > target) return true
      const button = document.getElementById('click-btn-r0') as HTMLButtonElement
      for (let i = 0; i < 3; i += 1) button.click()
      return false
    },
    amount,
    { polling: 200, timeout: 60_000 },
  )
}

export async function finishTargetMatch(player: GamePlayer): Promise<void> {
  await openClicker(player.page)
  const click = player.page.locator('#click-btn-r0')
  await click.evaluate((button) => {
    for (let i = 0; i < 10; i += 1) (button as HTMLButtonElement).click()
  })
  await waitForEnded(player)
}
