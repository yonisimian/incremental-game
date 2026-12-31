import { test, expect } from './fixtures/test.js'
import { earn, openClicker, openPanel, startRoomMatch } from './fixtures/journeys.js'
import { WireObserver } from './fixtures/wire-observer.js'

interface ObservedStateUpdate {
  readonly player: {
    readonly earned?: Record<string, number>
    readonly milestones?: string[]
  }
}

function latestPlayer(wire: WireObserver): ObservedStateUpdate['player'] | undefined {
  return (wire.received('STATE_UPDATE') as ObservedStateUpdate[]).at(-1)?.player
}

/** The Milestones tab: after Play, Upgrades, Generators, Attack, Relations and Espionage. */
const MILESTONES_TAB = 6

test('MIL-01 a reached milestone is claimed by hand and the server keeps the claim @chromium-only', async ({
  players,
}) => {
  test.slow()
  const actor = await players.create('Milestone-A')
  const observer = await players.create('Milestone-B')
  const wire = new WireObserver(actor.page)
  await Promise.all([actor.open(), observer.open()])
  await startRoomMatch(actor, observer, { type: 'timed', durationSec: 90 })

  await openPanel(actor.page, MILESTONES_TAB)
  const woodpile = actor.page.locator('.milestone-item[data-milestone="woodpile"]')
  await expect(woodpile.locator('.milestone-claim')).toBeDisabled()

  await openClicker(actor.page)
  // Woodpile: earn 250 wood. The 50 the round starts with are held, not earned.
  await earn(actor.page, 300)
  await expect.poll(() => latestPlayer(wire)?.earned?.r0 ?? 0).toBeGreaterThanOrEqual(250)
  // The tab was opened before, yet still shows its dot: a claim is waiting.
  await expect(actor.page.locator(`#tab-${MILESTONES_TAB}`)).toHaveClass(/\bhint\b/u)

  await openPanel(actor.page, MILESTONES_TAB)
  const claim = woodpile.locator('.milestone-claim')
  await expect(claim).toBeEnabled()
  await claim.click()
  await expect(woodpile.locator('.milestone-claimed')).toBeVisible()
  await expect.poll(() => latestPlayer(wire)?.milestones).toEqual(['woodpile'])

  // Nothing else to claim yet, so no dot once the player leaves the tab.
  await openClicker(actor.page)
  await expect(actor.page.locator(`#tab-${MILESTONES_TAB}`)).not.toHaveClass(/\bhint\b/u)
})
