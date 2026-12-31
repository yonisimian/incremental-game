// The three client surfaces that report an incoming *cost inflation* to its
// victim: the price quoted on an upgrade, the marker that explains why it's
// above the tree's number, and the standing warning in the enemy-data panel.
//
// Node tier: every assertion is on rendered markup / a returned string. The
// espionage panel writes its html in `render`, and neither the cost label nor
// the generator card reads a live element.

import { describe, expect, it } from 'vitest'
import {
  applyGeneratorCostFactors,
  createInitialState,
  generatorCostCurrency,
  getGeneratorCost,
  getGeneratorSellRefund,
  getModeDefinition,
  getModeFlavor,
  getResourceIcon,
} from '@game/shared'
import type { EnemyCostFactor, PactCostFactor, UpgradeDefinition } from '@game/shared'
import type { GameState } from '../src/game.js'
import { upgradeBlockReason } from '../src/game.js'
import {
  DISCOUNTED_COST_MARKER,
  formatUpgradeCost,
  INFLATED_COST_MARKER,
} from '../src/ui/helpers.js'
import { formatNumber } from '../src/ui/format-number.js'
import { espionagePanel } from '../src/ui/panels/espionage-panel.js'
import { generatorsPanel } from '../src/ui/panels/generators-panel.js'

const modeDef = getModeDefinition('test')
const flavor = getModeFlavor(modeDef)

/** A ×2 inflation on everything the player might buy. */
const DOUBLE_ALL: EnemyCostFactor[] = [
  { scope: 'upgrade', costFactor: 2 },
  { scope: 'generator', costFactor: 2 },
]

const UPGRADE: UpgradeDefinition = {
  id: 'u-test',
  cost: [{ r0: { baseCost: 100 } }],
  purchaseLimit: 1,
}

/** A pact discount on the test upgrade and on the first generator. */
const MIRRORED: PactCostFactor[] = [
  { pact: 'p2', scope: 'upgrade', id: 'u-test', costFactor: 0.75 },
  { pact: 'p3', scope: 'generator', id: 'g0', costFactor: 0.5 },
]

function makeState(incoming?: EnemyCostFactor[], discounts?: PactCostFactor[]): GameState {
  const player = createInitialState(modeDef)
  player.resources.r0 = 150
  if (incoming) player.incomingCostFactors = incoming
  if (discounts) player.pactCostFactors = discounts
  return {
    screen: 'playing',
    mode: 'test',
    goal: { type: 'timed', label: '⏱ Timed', durationSec: 60 },
    player,
    opponent: { resources: {}, rates: {} },
    opponentPurchaseFeed: [],
    incomingAttacks: [],
    pactBonuses: [],
    opponentPacts: [],
    opponentPactWindows: [],
    incomingAutoClicksPerSec: 0,
    debuffs: [],
    timeLeft: 60,
    paused: false,
    resigning: false,
    vsBot: false,
    matchId: null,
    seatToken: null,
    upgrades: modeDef.upgrades,
    countdown: 0,
    endData: null,
    playerName: 'p1',
    quickGoal: 'random',
    queuedGoal: null,
    opponentName: 'p2',
    roomCode: null,
    roomSettings: null,
    roomPlayers: [],
    isRoomCreator: false,
    roomSeatToken: null,
    roomOpponentAway: false,
    serverActiveRooms: 0,
    onlinePlayers: 0,
    queuedGoals: [],
    roomError: null,
    publicRooms: null,
  }
}

describe('upgrade price label', () => {
  it('quotes the inflated price, marked', () => {
    const label = formatUpgradeCost(makeState(DOUBLE_ALL), UPGRADE, flavor)
    expect(label).toContain('200')
    expect(label).toContain(INFLATED_COST_MARKER)
  })

  it('quotes the authored price unmarked when nobody is attacking', () => {
    const label = formatUpgradeCost(makeState(), UPGRADE, flavor)
    expect(label).toContain('100')
    expect(label).not.toContain(INFLATED_COST_MARKER)
  })

  // A whole-scope attack names every upgrade, but a price it didn't move has
  // nothing to explain — a free upgrade must not render as a bare "⬆".
  it('leaves a price the attack did not move unmarked', () => {
    const free: UpgradeDefinition = { id: 'u-free', cost: [{}], purchaseLimit: 1 }
    expect(formatUpgradeCost(makeState(DOUBLE_ALL), free, flavor)).not.toContain(
      INFLATED_COST_MARKER,
    )
    // Growth-only inflation on a flat cost: the curve has no growth to steepen.
    const growthOnly: EnemyCostFactor[] = [{ scope: 'upgrade', scalingFactor: 2 }]
    expect(formatUpgradeCost(makeState(growthOnly), UPGRADE, flavor)).not.toContain(
      INFLATED_COST_MARKER,
    )
  })

  // The card's affordability shading has to agree with the quote, or a node
  // reads as buyable at a price the server will refuse.
  it('shades affordability against the inflated price', () => {
    const withUpgrade = (s: GameState): GameState => ({ ...s, upgrades: [UPGRADE] })
    expect(upgradeBlockReason(withUpgrade(makeState()), UPGRADE.id)).toBeNull()
    expect(upgradeBlockReason(withUpgrade(makeState(DOUBLE_ALL)), UPGRADE.id)).toBe('unaffordable')
  })

  // A pact discount is the same seam in the other direction: the
  // quote drops, and the marker points the other way so a price *below* the
  // tree's number reads as a treaty rather than a bug.
  it('quotes the discounted price, marked down', () => {
    const label = formatUpgradeCost(makeState(undefined, MIRRORED), UPGRADE, flavor)
    expect(label).toContain('75')
    expect(label).toContain(DISCOUNTED_COST_MARKER)
    expect(label).not.toContain(INFLATED_COST_MARKER)
  })

  // Both in force: the mark follows where the price landed.
  it('marks an item that is both inflated and discounted by where it landed', () => {
    const label = formatUpgradeCost(makeState(DOUBLE_ALL, MIRRORED), UPGRADE, flavor)
    expect(label).toContain('150') // 100 × 2 × 0.75
    expect(label).toContain(INFLATED_COST_MARKER)
    expect(label).not.toContain(DISCOUNTED_COST_MARKER)
  })

  // Growth-only inflation leaves level 0 alone and bites from level 1 on.
  it('marks a growth-inflated price only once it has actually moved', () => {
    const expo: UpgradeDefinition = {
      id: 'u-expo',
      cost: [{ r0: { baseCost: 100, scaleType: 'exponential', scaleFactor: 2 } }],
      purchaseLimit: 5,
    }
    const steepen = makeState([{ scope: 'upgrade', scalingFactor: 2 }])
    const atLevel0 = formatUpgradeCost(steepen, expo, flavor)
    expect(atLevel0).toContain('100')
    expect(atLevel0).not.toContain(INFLATED_COST_MARKER)

    steepen.player.upgrades[expo.id] = 1
    // ×2 growth doubled → ×3: level 1 costs 300 rather than the authored 200.
    const atLevel1 = formatUpgradeCost(steepen, expo, flavor)
    expect(atLevel1).toContain('300')
    expect(atLevel1).toContain(INFLATED_COST_MARKER)
  })
})

describe('generator card', () => {
  /** The first generator, its own currency, and its authored prices. */
  const g0 = modeDef.generators[0]
  const costIcon = getResourceIcon(flavor, generatorCostCurrency(g0))
  const basePrice = getGeneratorCost(g0, 0)
  const baseRefund = getGeneratorSellRefund(g0, 1, 0.5, 1)

  /** The upgrade whose `generatorUnlock` effect gates `g0`. */
  const unlockId = modeDef.upgrades.find((u) =>
    (u.effects ?? []).some((e) => e.type === 'generatorUnlock' && e.generator === g0.id),
  )!.id

  /** The panel's markup for a player owning one `g0` (so buy *and* sell show). */
  function renderWithG0(incoming?: EnemyCostFactor[], discounts?: PactCostFactor[]): string {
    const state = makeState(incoming, discounts)
    state.player.upgrades[unlockId] = 1
    state.player.generators[g0.id] = 1
    // Enough of g0's currency to afford the inflated copy, so the price shows
    // rather than a disabled button.
    state.player.resources[generatorCostCurrency(g0)] = 1e6
    const container = { innerHTML: '' } as HTMLElement
    generatorsPanel.render(container, state)
    return container.innerHTML
  }

  it('quotes the inflated buy price, marked, while refunding the authored one', () => {
    const html = renderWithG0([{ scope: 'generator', costFactor: 2 }])
    expect(html).toContain(`Buy 1 — ${costIcon}${formatNumber(basePrice * 2)}`)
    expect(html).toContain(INFLATED_COST_MARKER)
    // The refund is the player's *own* price: an inflated one would let a heavy
    // attack be sold back at a profit.
    expect(html).toContain(`+${costIcon}${formatNumber(baseRefund)}`)
  })

  it('leaves both figures authored when nobody is attacking', () => {
    const html = renderWithG0()
    expect(html).toContain(`Buy 1 — ${costIcon}${formatNumber(basePrice)}`)
    expect(html).not.toContain(INFLATED_COST_MARKER)
    expect(html).not.toContain(DISCOUNTED_COST_MARKER)
    expect(html).toContain(`+${costIcon}${formatNumber(baseRefund)}`)
  })

  it('quotes a pact-discounted buy price, marked down, and refunds off the discounted one', () => {
    const html = renderWithG0(undefined, MIRRORED)
    expect(html).toContain(`Buy 1 — ${costIcon}${formatNumber(basePrice * 0.5)}`)
    expect(html).toContain(DISCOUNTED_COST_MARKER)
    expect(html).not.toContain(INFLATED_COST_MARKER)
    expect(html).toContain(`+${costIcon}${formatNumber(baseRefund * 0.5)}`)
  })

  // Growth-only inflation can't move the first copy's price (`base · r⁰`), so
  // an unowned card has nothing to mark yet.
  it('leaves an unmoved price unmarked under a growth-only attack', () => {
    const state = makeState([{ scope: 'generator', scalingFactor: 2 }])
    state.player.upgrades[unlockId] = 1
    state.player.resources[generatorCostCurrency(g0)] = 1e6
    const container = { innerHTML: '' } as HTMLElement
    generatorsPanel.render(container, state)
    expect(container.innerHTML).toContain(`Buy 1 — ${costIcon}${formatNumber(basePrice)}`)
    expect(container.innerHTML).not.toContain(INFLATED_COST_MARKER)
  })

  it('quotes the steepened next copy, marked, while refunding along the authored curve', () => {
    const html = renderWithG0([{ scope: 'generator', scalingFactor: 2 }])
    const steepened = getGeneratorCost(
      applyGeneratorCostFactors(g0, { costFactor: 1, scalingFactor: 2 }),
      1,
    )
    expect(steepened).toBeGreaterThan(getGeneratorCost(g0, 1))
    expect(html).toContain(`Buy 1 — ${costIcon}${formatNumber(steepened)}`)
    expect(html).toContain(INFLATED_COST_MARKER)
    expect(html).toContain(`+${costIcon}${formatNumber(baseRefund)}`)
  })
})

describe('enemy-data panel — standing inflation warning', () => {
  function render(state: GameState): string {
    const container = { innerHTML: '' } as HTMLElement
    espionagePanel.render(container, state)
    return container.innerHTML
  }

  it('warns while an inflation is present, with no espionage researched', () => {
    const html = render(makeState([{ scope: 'upgrade', costFactor: 1.25 }]))
    expect(html).toContain('espionage-warning')
    expect(html).toContain('upgrades cost 25% more')
    // Ungated: the rest of the panel is still the locked teaser.
    expect(html).toContain('No intel yet')
  })

  it('names a single-entity target by its flavor name', () => {
    const html = render(makeState([{ scope: 'generator', id: 'g0', costFactor: 2 }]))
    expect(html).toContain('100% more')
    expect(html).toContain(flavor.generators[0].name)
  })

  // The two knobs compound differently over a run, so they get one line each
  // rather than a single summed percentage.
  it('reports base-price and growth inflation separately', () => {
    const html = render(makeState([{ scope: 'upgrade', costFactor: 1.5, scalingFactor: 1.2 }]))
    expect(html).toContain('cost 50% more')
    expect(html).toContain('price growth is 20% steeper')
  })

  it('reports a growth-only inflation as growth alone', () => {
    const html = render(makeState([{ scope: 'generator', id: 'g0', scalingFactor: 1.5 }]))
    expect(html).toContain('price growth is 50% steeper')
    expect(html).toContain(flavor.generators[0].name)
    expect(html).not.toContain('% more')
  })

  it('warns about an enemy refund cut', () => {
    const state = makeState()
    state.player.incomingRefundFactor = 0.5
    expect(render(state)).toContain('Selling a generator refunds 50% less')
  })

  it('stays silent when no attack is in force', () => {
    expect(render(makeState())).not.toContain('espionage-warning')
  })
})
