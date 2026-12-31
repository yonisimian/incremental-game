import { test, expect } from './fixtures/test.js'
import {
  configureGoal,
  createRoom,
  joinRoom,
  openRooms,
  resign,
  startBotMatch,
  startRoom,
  startRoomMatch,
  waitForEnded,
  waitForPlaying,
} from './fixtures/journeys.js'
import { WireObserver } from './fixtures/wire-observer.js'

test('ROOM-01 leaving a room returns to Rooms, where a new room can be created', async ({
  players,
}) => {
  const player = await players.create('RoomReuse')
  await player.open()
  const first = await createRoom(player)

  await player.page.locator('#leave-room-btn').click()
  await expect(player.page.locator('.browse-screen')).toBeVisible()
  const second = await createRoom(player)
  expect(second).not.toBe(first)
})

test('ROOM-02 room code normalizes input and not-found works by Enter and button', async ({
  players,
}) => {
  const player = await players.create('JoinInput')
  await player.open()
  await openRooms(player.page)
  const input = player.page.locator('#room-code-input')

  await input.fill('abcde2')
  await expect(input).toHaveValue('ABCDE2')
  await input.press('Enter')
  await expect(player.page.locator('#browse-error')).toHaveText(/not found/u)

  await input.fill('xyzqr9')
  await player.page.getByRole('button', { name: 'Join', exact: true }).click()
  await expect(player.page.locator('#browse-error')).toHaveText(/not found/u)
})

test('ROOM-03 creator configures all goals and exact settings reach both players', async ({
  players,
}) => {
  const creator = await players.create('Settings-A')
  const joiner = await players.create('Settings-B')
  await Promise.all([creator.open(), joiner.open()])
  await createRoom(creator)

  await configureGoal(creator.page, { type: 'timed', durationSec: 999 })
  await expect(creator.page.locator('#goal-duration-input')).toHaveValue('600')
  await configureGoal(creator.page, { type: 'buy-upgrade' })
  await expect(creator.page.locator('[data-goal-type="buy-upgrade"]')).toHaveClass(/selected/u)
  await configureGoal(creator.page, { type: 'random' })
  await expect(creator.page.locator('[data-goal-type="random"]')).toHaveClass(/selected/u)
  await expect(creator.page.locator('#goal-target-input, #goal-duration-input')).toHaveCount(0)
  await configureGoal(creator.page, { type: 'target-score', target: 5 })
  await expect(creator.page.locator('#goal-target-input')).toHaveValue('10')

  const code = (await creator.page.locator('#room-code').textContent())!
  await joinRoom(joiner, code)
  // A full room waits for the host: the joiner sees the final settings and no
  // way to start; the creator holds the only Start button.
  await expect(joiner.page.locator('#room-settings')).toContainText('10 pts')
  await expect(creator.page.locator('.player-slot-name')).toHaveText(['Settings-A', 'Settings-B'])
  await expect(joiner.page.locator('.player-slot-name')).toHaveText(['Settings-A', 'Settings-B'])
  // Both see the owner tag on the host seat; each sees "(you)" on their own.
  await expect(creator.page.locator('.player-slot').nth(0).locator('.player-tag')).toHaveText([
    'Lobby owner',
    '(you)',
  ])
  await expect(joiner.page.locator('.player-slot').nth(0).locator('.player-tag')).toHaveText([
    'Lobby owner',
  ])
  await expect(joiner.page.locator('.player-slot').nth(1).locator('.player-tag')).toHaveText([
    '(you)',
  ])
  await expect(joiner.page.locator('#room-waiting')).toBeVisible()
  await expect(joiner.page.locator('#room-start-btn')).toHaveCount(0)
  await startRoom(creator)
  await Promise.all([waitForPlaying(creator), waitForPlaying(joiner)])
  await expect(creator.page.locator('#player-bar-score')).toContainText('/ 10')
  await expect(joiner.page.locator('#player-bar-score')).toContainText('/ 10')
  await expect(creator.page.locator('.target-progress')).toContainText('Settings-B')
  await expect(joiner.page.locator('.target-progress')).toContainText('Settings-A')
})

test('ROOM-04 deep-link auto-join clears the consumed room parameter', async ({ players }) => {
  const creator = await players.create('Deep-A')
  const joiner = await players.create('Deep-B')
  await creator.open()
  const code = await createRoom(creator, { type: 'timed', durationSec: 10 })
  await joiner.page.addInitScript(() => {
    localStorage.setItem('player-name', 'Deep-B')
  })

  await joiner.page.goto(`/?room=${code}`)
  await expect(joiner.page.locator('#room-waiting')).toBeVisible()
  await startRoom(creator)
  await Promise.all([waitForPlaying(creator), waitForPlaying(joiner)])
  await expect(joiner.page).toHaveURL('http://127.0.0.1:4173/')
})

test('ROOM-05 HTML-like names remain text at every public DOM sink', async ({ players }) => {
  const creator = await players.create('<img src=x>')
  const joiner = await players.create('SafePlayer')
  await Promise.all([creator.open(), joiner.open()])
  await startRoomMatch(creator, joiner, { type: 'timed', durationSec: 10 })

  await expect(joiner.page.locator('.scoreboard')).toContainText('<img src=x>')
  await expect(joiner.page.locator('img')).toHaveCount(0)
  await resign(creator.page)
  await expect(joiner.page.locator('.end-screen')).toContainText('<img src=x>')
  await expect(joiner.page.locator('img')).toHaveCount(0)
})

test('ROOM-06 a host makes a room public and a second player joins it from the list', async ({
  players,
}) => {
  const host = await players.create('Browse-A')
  const guest = await players.create('Browse-B')
  await Promise.all([host.open(), guest.open()])
  const code = await createRoom(host, { type: 'timed', durationSec: 75 })
  const listed = guest.page.locator(`button[data-code="${code}"]`)

  // A new room is private: the list doesn't show it.
  await expect(host.page.locator('[data-visibility="private"]')).toHaveClass(/selected/u)
  await openRooms(guest.page)
  await expect(guest.page.locator('#browse-loading')).toHaveCount(0)
  await expect(listed).toHaveCount(0)
  // The host's private room still counts against the cap (other tests may share the server).
  await expect(guest.page.locator('#browse-count')).toHaveText(/^[1-9]\d*\/20$/u)

  // Made public, it shows up on the guest's next poll with the host's settings.
  await host.page.locator('[data-visibility="public"]').click()
  await expect(host.page.locator('[data-visibility="public"]')).toHaveClass(/selected/u)
  const row = guest.page.locator('.browse-room', { has: listed })
  await expect(row).toContainText('Browse-A', { timeout: 10_000 })
  await expect(row).toContainText('75s')

  await listed.click()
  await expect(guest.page.locator('#room-code')).toHaveText(code)
  await expect(guest.page.locator('#room-waiting')).toBeVisible()
  await expect(host.page.locator('.player-slot-name')).toHaveText(['Browse-A', 'Browse-B'])
  await startRoom(host)
  await Promise.all([waitForPlaying(host), waitForPlaying(guest)])
})

test('QUEUE-01 four queued clients pair FIFO into isolated matches @chromium-only', async ({
  players,
}) => {
  const names = ['FIFO-A', 'FIFO-B', 'FIFO-C', 'FIFO-D']
  const queued = await Promise.all(names.map(async (name) => players.create(name)))
  const wires = queued.map((player) => new WireObserver(player.page))
  await Promise.all(
    queued.map(async (player) => {
      await player.open()
    }),
  )
  for (const player of queued) {
    await player.page.getByRole('button', { name: /Quick Match/u }).click()
  }
  await Promise.all(queued.map(async (player) => waitForPlaying(player)))

  const opponents = wires.map(
    (wire) => (wire.received('ROUND_START').at(-1) as { opponentName?: string }).opponentName,
  )
  expect(opponents).toEqual(['FIFO-B', 'FIFO-A', 'FIFO-D', 'FIFO-C'])
})

test('QUEUE-02 cancelled player is removed before a later pair @chromium-only', async ({
  players,
}) => {
  const cancelled = await players.create('Cancelled')
  const first = await players.create('Later-A')
  const second = await players.create('Later-B')
  const firstWire = new WireObserver(first.page)
  const secondWire = new WireObserver(second.page)
  await Promise.all([cancelled.open(), first.open(), second.open()])

  await cancelled.page.getByRole('button', { name: /Quick Match/u }).click()
  await cancelled.page.keyboard.press('Escape')
  await expect(cancelled.page.locator('.lobby-screen')).toBeVisible()
  await first.page.getByRole('button', { name: /Quick Match/u }).click()
  await second.page.getByRole('button', { name: /Quick Match/u }).click()
  await Promise.all([waitForPlaying(first), waitForPlaying(second)])
  expect((firstWire.received('ROUND_START').at(-1) as { opponentName?: string }).opponentName).toBe(
    'Later-B',
  )
  expect(
    (secondWire.received('ROUND_START').at(-1) as { opponentName?: string }).opponentName,
  ).toBe('Later-A')
})

test('QUEUE-03 quick match pairs on the picked goal; switching to random widens it @chromium-only', async ({
  players,
}) => {
  const timed = await players.create('Goal-Timed')
  const score = await players.create('Goal-Score')
  const timedWire = new WireObserver(timed.page)
  const scoreWire = new WireObserver(score.page)
  await score.page.clock.install()
  await Promise.all([timed.open(), score.open()])

  await timed.page.getByLabel('Goal').selectOption('timed')
  await timed.page.getByRole('button', { name: /Quick Match/u }).click()
  await score.page.getByLabel('Goal').selectOption('target-score')
  await score.page.getByRole('button', { name: /Quick Match/u }).click()

  // Different goals: both keep waiting, each told which goal it waits on.
  await expect(timed.page.locator('#waiting-goal')).toContainText('Timed')
  await expect(score.page.locator('#waiting-goal')).toContainText('Race to Score')
  await expect(score.page.locator('.waiting-screen')).toBeVisible()

  // Offered once the wait runs long, since someone waits on another goal.
  const anyGoal = score.page.locator('#any-goal-btn')
  await expect(anyGoal).toBeHidden()
  await score.page.clock.fastForward(3_000)
  await anyGoal.click()
  await Promise.all([waitForPlaying(timed), waitForPlaying(score)])
  for (const wire of [timedWire, scoreWire]) {
    const start = wire.received('ROUND_START').at(-1) as { config?: { goal?: { type?: string } } }
    expect(start.config?.goal?.type).toBe('timed')
  }
})

test('QUEUE-04 the random-goal offer follows players joining and leaving other goals @chromium-only', async ({
  players,
}) => {
  const score = await players.create('Offer-Score')
  const timed = await players.create('Offer-Timed')
  await score.page.clock.install()
  await Promise.all([score.open(), timed.open()])

  await score.page.getByLabel('Goal').selectOption('target-score')
  await score.page.getByRole('button', { name: /Quick Match/u }).click()
  await expect(score.page.locator('.waiting-screen')).toBeVisible()
  await score.page.clock.fastForward(3_000)
  const anyGoal = score.page.locator('#any-goal-btn')
  await expect(anyGoal).toBeHidden()

  // Pushed on each queue change, so well inside the periodic status interval.
  const pushed = { timeout: 1_000 }
  await timed.page.getByLabel('Goal').selectOption('timed')
  await timed.page.getByRole('button', { name: /Quick Match/u }).click()
  await expect(anyGoal).toBeVisible(pushed)
  await timed.page.locator('#cancel-queue-btn').click()
  await expect(anyGoal).toBeHidden(pushed)
})

test('BOT-01 bot request works from quick-match waiting', async ({ players }) => {
  const player = await players.create('QueueBot')
  const wire = new WireObserver(player.page)
  await player.open()
  await player.page.getByRole('button', { name: /Quick Match/u }).click()
  await player.page.locator('#bot-btn').click()

  await waitForPlaying(player)
  expect((wire.received('ROUND_START').at(-1) as { opponentName?: string }).opponentName).toBe(
    'Bot',
  )
  await expect(player.page.locator('#pause-btn')).toBeVisible()
})

test('BOT-02 bot request preserves exact room settings @chromium-only', async ({ players }) => {
  const player = await players.create('RoomBot')
  await player.open()
  await startBotMatch(player, { type: 'target-score', target: 500 })

  await expect(player.page.locator('#player-bar-score')).toContainText('/ 500')
  await expect(player.page.locator('#pause-btn')).toBeVisible()
})

test('PERK-01 a room pick offers both the same perks and starts each with their own', async ({
  players,
}) => {
  const creator = await players.create('Perk-A')
  const joiner = await players.create('Perk-B')
  await Promise.all([creator.open(), joiner.open()])
  const code = await createRoom(creator, { type: 'timed', durationSec: 30 }, true)
  await joinRoom(joiner, code)
  await expect(joiner.page.locator('#perk-pick-value')).toHaveText('Pick 1 of 3')
  await startRoom(creator)

  await expect(creator.page.locator('.perks-screen')).toBeVisible()
  await expect(joiner.page.locator('.perks-screen')).toBeVisible()
  const offerOf = async (player: typeof creator) =>
    player.page
      .locator('#perk-cards .perk-card')
      .evaluateAll((cards) => cards.map((card) => (card as HTMLElement).dataset.perk))
  const offer = await offerOf(creator)
  expect(offer).toHaveLength(3)
  expect(await offerOf(joiner)).toEqual(offer)

  // Confirm waits for a selection; the opponent learns only that you're ready.
  await expect(creator.page.locator('#perk-confirm-btn')).toBeDisabled()
  await creator.page.locator(`[data-perk="${offer[0]}"]`).click()
  await creator.page.locator('#perk-confirm-btn').click()
  await expect(creator.page.locator('#perk-status')).toHaveText('Waiting for your opponent…')
  await expect(joiner.page.locator('#perk-status')).toHaveText('Your opponent is ready')
  await joiner.page.locator(`[data-perk="${offer[1]}"]`).click()
  await joiner.page.locator('#perk-confirm-btn').click()

  await Promise.all([waitForPlaying(creator), waitForPlaying(joiner)])
  await expect(creator.page.locator(`#perk-row [data-perk="${offer[0]}"]`)).toBeVisible()
  await expect(creator.page.locator(`#perk-row [data-perk="${offer[1]}"]`)).toHaveCount(0)
  await expect(joiner.page.locator(`#perk-row [data-perk="${offer[1]}"]`)).toBeVisible()
})

test('PERK-02 a quick match against the bot waits on the human pick', async ({ players }) => {
  const player = await players.create('Perk-Bot')
  const wire = new WireObserver(player.page)
  await player.open()
  await player.page.getByRole('button', { name: /Quick Match/u }).click()
  await player.page.locator('#bot-btn').click()

  await expect(player.page.locator('.perks-screen')).toBeVisible()
  // The bot answers its offer at once.
  await expect(player.page.locator('#perk-status')).toHaveText('Your opponent is ready')
  expect(wire.received('ROUND_START')).toHaveLength(0)
  // A quick match opens with a random perk selected: Confirm keeps it.
  const offer = wire.received('PERK_OFFER').at(-1) as { offer: string[]; preselected: string[] }
  expect(offer.preselected).toHaveLength(1)
  await expect(player.page.locator(`[data-perk="${offer.preselected[0]}"]`)).toHaveAttribute(
    'aria-pressed',
    'true',
  )
  await player.page.locator('#perk-confirm-btn').click()
  await waitForPlaying(player)
  const perks = (wire.received('ROUND_START').at(-1) as { perks?: string[] }).perks
  expect(perks).toEqual(offer.preselected)
})

test('PERK-03 the host sets the perk pick and the joiner sees it, clamped', async ({ players }) => {
  const creator = await players.create('Perk-Host')
  const joiner = await players.create('Perk-Guest')
  await Promise.all([creator.open(), joiner.open()])
  const code = await createRoom(creator, undefined, true)
  await joinRoom(joiner, code)
  const shown = joiner.page.locator('#perk-pick-value')
  const commit = async (id: string, value: string): Promise<void> => {
    const input = creator.page.locator(id)
    await input.fill(value)
    await input.dispatchEvent('change')
  }

  await commit('#perk-offered-input', '5')
  await expect(shown).toHaveText('Pick 1 of 5')
  await commit('#perk-pick-input', '2')
  await expect(shown).toHaveText('Pick 2 of 5')
  // A pick above the offer keeps every offered perk.
  await commit('#perk-pick-input', '9')
  await expect(creator.page.locator('#perk-pick-input')).toHaveValue('5')
  await expect(shown).toHaveText('Pick 5 of 5')
  // Lowering the offer pulls the pick down with it.
  await commit('#perk-offered-input', '3')
  await expect(shown).toHaveText('Pick 3 of 3')

  await creator.page.locator('#perk-toggle').click()
  await expect(shown).toHaveText('Off')
  await expect(creator.page.locator('#perk-pick-input')).toBeDisabled()
})

test('PERK-04 a rematch offers the same perks, each player’s last pick selected', async ({
  players,
}) => {
  const creator = await players.create('Again-A')
  const joiner = await players.create('Again-B')
  const creatorWire = new WireObserver(creator.page)
  const joinerWire = new WireObserver(joiner.page)
  const lastOffer = (wire: WireObserver) =>
    wire.received('PERK_OFFER').at(-1) as { offer: string[]; preselected: string[] }
  await Promise.all([creator.open(), joiner.open()])
  const code = await createRoom(creator, { type: 'timed', durationSec: 60 }, true)
  await joinRoom(joiner, code)
  await startRoom(creator)
  await expect(joiner.page.locator('.perks-screen')).toBeVisible()
  const offer = lastOffer(joinerWire).offer
  await creator.page.locator(`[data-perk="${offer[0]}"]`).click()
  await creator.page.locator('#perk-confirm-btn').click()
  await joiner.page.locator(`[data-perk="${offer[1]}"]`).click()
  await joiner.page.locator('#perk-confirm-btn').click()
  await Promise.all([waitForPlaying(creator), waitForPlaying(joiner)])
  await resign(creator.page)
  await Promise.all([waitForEnded(creator), waitForEnded(joiner)])

  await creator.page.locator('#rematch-btn').click()
  await joiner.page.locator('#rematch-btn').click()
  await startRoom(creator)
  await expect(creator.page.locator('.perks-screen')).toBeVisible()
  await expect(joiner.page.locator('.perks-screen')).toBeVisible()
  expect(lastOffer(creatorWire)).toMatchObject({ offer, preselected: [offer[0]] })
  expect(lastOffer(joinerWire)).toMatchObject({ offer, preselected: [offer[1]] })
  await expect(joiner.page.locator(`[data-perk="${offer[1]}"]`)).toHaveAttribute(
    'aria-pressed',
    'true',
  )
  await Promise.all([waitForPlaying(creator), waitForPlaying(joiner)])
  await resign(creator.page)
  await Promise.all([waitForEnded(creator), waitForEnded(joiner)])

  // The guest takes the bot instead and sits first now, still on their own pick.
  await joiner.page.locator('#rematch-btn').click()
  await joiner.page.locator('#bot-btn').click()
  await expect(joiner.page.locator('.perks-screen')).toBeVisible()
  expect(lastOffer(joinerWire)).toMatchObject({ offer, preselected: [offer[1]] })
})
