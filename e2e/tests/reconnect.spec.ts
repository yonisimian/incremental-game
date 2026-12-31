import { test, expect } from './fixtures/test.js'
import type { Page, WebSocketRoute } from '@playwright/test'
import {
  createRoom,
  joinRoom,
  startRoom,
  startRoomMatch,
  waitForEnded,
  waitForPlaying,
} from './fixtures/journeys.js'
import { extendedTimeout } from './fixtures/time.js'
import { WireObserver } from './fixtures/wire-observer.js'

/** How a dropped connection looks to the server. */
type Drop =
  /** It sees the socket close at once. */
  | 'closed'
  /** It doesn't notice yet (a lost network, until the heartbeat finds out). */
  | 'half-open'

/**
 * Route a page's game socket through to the server, keeping hold of the
 * current one so the test can drop it. Returns a function that drops it; the
 * client then reconnects on a fresh routed socket.
 *
 * Closing a route only closes the page's end, so for a close the server sees,
 * the page closes its own socket, which the route passes on. An init script
 * keeps each socket the page opens to reach it by.
 */
async function droppableSocket(page: Page): Promise<(drop: Drop) => Promise<void>> {
  await page.addInitScript(() => {
    const sockets: WebSocket[] = []
    Object.assign(window, { gameSockets: sockets })
    window.WebSocket = class extends window.WebSocket {
      constructor(...args: ConstructorParameters<typeof WebSocket>) {
        super(...args)
        sockets.push(this)
      }
    }
  })
  let current: WebSocketRoute | undefined
  await page.routeWebSocket(/\/ws$/u, (route) => {
    current = route
    route.connectToServer()
  })
  return async (drop) => {
    if (!current) throw new Error('Expected the game WebSocket to be routed')
    if (drop === 'half-open') {
      await current.close({ code: 1001, reason: 'network lost' })
      return
    }
    await page.evaluate(() => {
      ;(window as unknown as { gameSockets: WebSocket[] }).gameSockets.at(-1)!.close()
    })
  }
}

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

for (const dropKind of ['closed', 'half-open'] as const) {
  test(`RECON-04 a host whose connection drops (${dropKind}) gets the room back, and its code still works`, async ({
    players,
  }) => {
    const host = await players.create('Drop-Host')
    const guest = await players.create('Drop-Guest')
    const drop = await droppableSocket(host.page)
    await Promise.all([host.open(), guest.open()])
    const code = await createRoom(host)

    await drop(dropKind)
    await expect(host.page.locator('.disconnected-screen')).toBeVisible()
    await expect(host.page.locator('#room-code')).toHaveText(code)

    await joinRoom(guest, code)
    await expect(guest.page.locator('.room-screen')).toBeVisible()
    await startRoom(host)
    await Promise.all([waitForPlaying(host), waitForPlaying(guest)])
  })
}

test('RECON-05 a guest whose connection drops holds the start until they are back', async ({
  players,
}) => {
  const host = await players.create('Hold-Host')
  const guest = await players.create('Hold-Guest')
  const drop = await droppableSocket(guest.page)
  await Promise.all([host.open(), guest.open()])
  const code = await createRoom(host)
  await joinRoom(guest, code)
  await expect(host.page.locator('#room-start-btn')).toBeVisible()

  await drop('closed')
  await expect(host.page.locator('#room-opponent-away')).toBeVisible()
  await expect(host.page.locator('.player-tag', { hasText: 'Reconnecting…' })).toBeVisible()

  // Back within the grace: the guest is in the room again, and the host can start.
  await expect(guest.page.locator('.room-screen')).toBeVisible()
  await expect(host.page.locator('#room-start-btn')).toBeVisible()
  await expect(host.page.locator('.player-tag', { hasText: 'Reconnecting…' })).toHaveCount(0)
  await startRoom(host)
  await Promise.all([waitForPlaying(host), waitForPlaying(guest)])
})

// Half-open is the hard case: the server still holds the old entry when the
// client queues again, and must not pair the player with themselves.
test('RECON-06 a player whose connection drops while queued is queued again @chromium-only', async ({
  players,
}) => {
  const queued = await players.create('Queue-Drop')
  const later = await players.create('Queue-Later')
  const drop = await droppableSocket(queued.page)
  const wire = new WireObserver(queued.page)
  await Promise.all([queued.open(), later.open()])
  await queued.page.getByRole('button', { name: /Quick Match/u }).click()
  await expect(queued.page.locator('.waiting-screen')).toBeVisible()

  await drop('half-open')
  await expect(queued.page.locator('.disconnected-screen')).toBeVisible()
  await expect(queued.page.locator('.waiting-screen')).toBeVisible()
  await expect.poll(() => wire.sent('QUICK_MATCH').length).toBe(2)

  await later.page.getByRole('button', { name: /Quick Match/u }).click()
  await Promise.all([waitForPlaying(queued), waitForPlaying(later)])
  expect((wire.received('ROUND_START').at(-1) as { opponentName?: string }).opponentName).toBe(
    'Queue-Later',
  )
})
