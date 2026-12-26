import { test, expect } from './fixtures/test.js'
import { startRoomMatch, waitForEnded } from './fixtures/journeys.js'
import { extendedTimeout } from './fixtures/time.js'
import { WireObserver } from './fixtures/wire-observer.js'

interface Snapshot {
  readonly ackSeq: number
  readonly player: { readonly score: number }
}

test('RECON-01 a reload mid-match resumes the same match with its score', async ({ players }) => {
  const reloader = await players.create('Reload-A')
  const survivor = await players.create('Reload-B')
  const reloaderWire = new WireObserver(reloader.page)
  const survivorWire = new WireObserver(survivor.page)
  await Promise.all([reloader.open(), survivor.open()])
  await startRoomMatch(reloader, survivor, { type: 'timed', durationSec: 120 })

  // Build a score worth checking: the base production climbs it every tick.
  await expect
    .poll(
      () => (reloaderWire.received('STATE_UPDATE').at(-1) as Snapshot | undefined)?.player.score,
    )
    .toBeGreaterThan(0)
  const { matchId } = reloaderWire.received('ROUND_START').at(-1) as { matchId: string }
  const before = (reloaderWire.received('STATE_UPDATE').at(-1) as Snapshot).player.score

  await reloader.page.reload()

  await expect(reloader.page.locator('.playing-screen')).toBeVisible()
  expect(reloaderWire.sent('RESUME').at(-1)).toMatchObject({ type: 'RESUME', matchId })
  expect(reloaderWire.received('MATCH_RESUMED').at(-1)).toMatchObject({ matchId })
  await expect
    .poll(() => (reloaderWire.received('STATE_UPDATE').at(-1) as Snapshot).player.score)
    .toBeGreaterThanOrEqual(before)
  // The screen shows the resumed round, not a fresh one: its score, and its clock already run down.
  await expect(reloader.page.locator('#player-score')).not.toHaveText('0')
  await expect(reloader.page.locator('#timer')).not.toHaveText('2:00')

  // The survivor stayed in the round and saw the other player leave and come back.
  await expect(survivor.page.locator('.playing-screen')).toBeVisible()
  await expect
    .poll(() =>
      survivorWire
        .received('OPPONENT_CONNECTION')
        .map((m) => (m as { connected: boolean }).connected),
    )
    .toEqual([false, true])
  await expect(survivor.page.locator('.end-screen')).toHaveCount(0)
})

test('RECON-02 a closed page holds its seat and tells the survivor', async ({ players }) => {
  const leaver = await players.create('Away-A')
  const survivor = await players.create('Away-B')
  await Promise.all([leaver.open(), survivor.open()])
  await startRoomMatch(leaver, survivor, { type: 'timed', durationSec: 120 })

  await leaver.page.close()
  await expect(
    survivor.page.locator('.toast-text', { hasText: /Away-A disconnected — forfeits in/u }),
  ).toBeVisible()
  await expect(survivor.page.locator('.playing-screen')).toBeVisible()
  await expect(survivor.page.locator('.end-screen')).toHaveCount(0)
})

test('RECON-03 @extended a seat not taken back within the grace forfeits', async ({ players }) => {
  test.setTimeout(extendedTimeout(60_000))
  const leaver = await players.create('Gone-A')
  const survivor = await players.create('Gone-B')
  await Promise.all([leaver.open(), survivor.open()])
  await startRoomMatch(leaver, survivor, { type: 'timed', durationSec: 600 })

  await leaver.page.close()
  await waitForEnded(survivor, extendedTimeout(30_000, 10_000))
  await expect(survivor.page.locator('.result')).toContainText('Disconnected')
})
