import type { Panel } from '../panels.js'
import type { GameState } from '../../game.js'
import {
  doBuyGenerator,
  doBuyGeneratorMax,
  doSellGenerator,
  externalModifiers,
} from '../../game.js'
import { formatNumber, formatRateFigure } from '../format-number.js'
import { costChangeMarker, purchaseLockCountdown } from '../helpers.js'
import { countdownSpan } from '../counters.js'
import { patchChildren } from '../patch-dom.js'
import {
  type GeneratorDefinition,
  type ModeFlavor,
  getModeDefinition,
  getModeFlavor,
  generatorCostCurrency,
  getGeneratorCost,
  getGeneratorBulkCost,
  baseGeneratorRefundRate,
  getGeneratorRefundRate,
  getGeneratorSellRefund,
  incomingRefundFactor,
  getMaxAffordableGeneratorCount,
  canAffordGenerator,
  canSellGenerator,
  generatorLimit,
  generatorRoom,
  isGeneratorUnlocked,
  resolveGeneratorDef,
  getResourceIcon,
  getGeneratorName,
  getGeneratorIcon,
  readGameSec,
  computeRateBreakdown,
  collectGeneratorOutputs,
  generatorGains,
  boughtGeneratorCount,
  producedGeneratorCount,
  producedGenerator,
  producedResource,
  type ModeDefinition,
} from '@game/shared'

// ─── Helpers ─────────────────────────────────────────────────────────

/** Cache of last rendered HTML to avoid unnecessary DOM churn. */
let prevHtml = ''

/** Per-card display numbers, computed by the caller from game/preview state. */
export interface GeneratorCardNums {
  /** Copies held, bought and produced alike. */
  readonly owned: number
  /**
   * How many of the held copies a meta generator produced. Shown beside the
   * count (`×12 (3 free)`): they don't raise the price and can't be sold, so a
   * price or a dead Sell button reads right. Defaults to none.
   */
  readonly produced?: number
  readonly nextCost: number
  readonly affordable: boolean
  readonly maxAffordable: number
  readonly bulkCost: number
  readonly sellRefund: number
  readonly canSell: boolean
  /**
   * The most copies the player may hold now, raises included, when the
   * generator has a limit. Shown beside the count (`×8/10`); at it, both buy
   * buttons read `Maxed`. Absent = unlimited.
   */
  readonly limit?: number
  /**
   * The marker for a buy price bent off the authored curve — an opponent's
   * attack inflating it (`⬆`) or a pact discounting it (`⬇`), see
   * `costChangeMarker`. Marks the buy button, so a cost off the authored one
   * reads as an attack or a treaty rather than a bug. Defaults to none. The sell
   * refund is never inflated (see `getGeneratorSellRefund`), so the marker sits
   * on the buy side only.
   */
  readonly costMarker?: string
  /**
   * The marker for a sell refund off the mode's base rate (see
   * `costChangeMarker`): `⬆` for a refund upgrade, `⬇` for an opponent's attack
   * cutting it, so a refund off the usual share reads as one of those rather
   * than a bug. Defaults to none.
   */
  readonly refundMarker?: string
  /**
   * The card is shown for a generator this player hasn't unlocked — only
   * possible when copies were stolen from an opponent who had. Buying is barred
   * until the unlocking upgrade is owned, so the buy buttons say so instead of
   * quoting a price that can't be paid. Defaults to unlocked.
   */
  readonly locked?: boolean
  /**
   * An opponent's open attack window is barring every generator purchase.
   * The buy buttons show this markup — a `🔒 Locked N.Ns` countdown — in place of
   * the price, since a price the player cannot pay for a few seconds reads as
   * a bug without the reason. Selling stays live: the lock is on spending.
   * Absent when no lock is in force.
   */
  readonly attackLockLabel?: string
  /**
   * The card's live figures (see {@link LiveRate}). Absent = the authored rate ×
   * owned and no gains, which is what the dev editor's preview (no live
   * economy) shows.
   */
  readonly live?: LiveRate
}

/**
 * A card's live figures, as display text: what its copies deliver now, and
 * what each buy button's copies would add (`+0.5 🪵/s`). The panel leaves them
 * out of the markup it diffs and paints them in place instead (`paintRates`),
 * so a rate that moves every tick never rebuilds the buttons under the
 * player's finger.
 */
interface LiveRate {
  readonly rate: string
  /** What Buy 1 adds. */
  readonly gain: string
  /** What Buy max adds, for all the copies it buys. */
  readonly gainMax: string
}

/**
 * Pure generator-card markup from a definition, a resolved flavor, and the
 * already-computed display numbers — no `GameState`, no mode registry lookup.
 * Shared by the in-game panel and the dev editor's generators preview (the
 * editor's working tree is never registered as a mode, so it can't go through
 * `getModeDefinition`).
 */
export function renderGeneratorCardView(
  def: GeneratorDefinition,
  flavor: ModeFlavor,
  nums: GeneratorCardNums,
): string {
  const { owned, nextCost, affordable, maxAffordable, bulkCost, sellRefund, canSell } = nums
  const locked = nums.locked === true
  const attackLock = nums.attackLockLabel
  const maxed = nums.limit !== undefined && owned >= nums.limit
  const marker = nums.costMarker ? ` ${nums.costMarker}` : ''
  const refundMarker = nums.refundMarker ? ` ${nums.refundMarker}` : ''
  const prodIcon = productionIcon(flavor, def)
  const live = nums.live ?? {
    rate: formatGeneratorRate(def.production.rate * owned, prodIcon),
    gain: '',
    gainMax: '',
  }
  // A gain only where the button can buy: a locked button's label is its reason.
  // The blank span keeps the line, so a lock doesn't shift the cards below.
  const buyOpen = !locked && !maxed && !attackLock
  const gain = (attr: string, text: string, open: boolean): string =>
    open
      ? `<span class="generator-gain" ${attr}="${def.id}">${text}</span>`
      : '<span class="generator-gain"></span>'
  const costIcon = getResourceIcon(flavor, generatorCostCurrency(def))
  const inert = !affordable && !canSell // Dim when we can't buy and can't sell the card.
  // The unlock lock wins over the cap, and both over the attack lock: they are
  // the permanent reasons, and a card that cannot be bought at all has nothing
  // to count down. The same order as `generatorBlockReason`.
  const buyLabel = locked
    ? '🔒 Locked'
    : maxed
      ? 'Maxed'
      : (attackLock ?? `Buy 1 — ${costIcon}${formatNumber(nextCost)}${marker}`)
  const buyMaxLabel = locked
    ? '🔒 Locked'
    : maxed
      ? 'Maxed'
      : (attackLock ??
        `Buy ×${maxAffordable > 1 ? maxAffordable : 0} — ${costIcon}${maxAffordable > 1 ? formatNumber(bulkCost) : '—'}`)
  return `
    <article class="generator-card${inert ? ' too-expensive' : ''}${attackLock ? ' locked-by-attack' : ''}" data-generator="${def.id}">
      <div class="generator-summary">
        <span class="generator-icon">${getGeneratorIcon(flavor, def.id)}</span>
        <span class="generator-info">
          <span class="generator-name">${getGeneratorName(flavor, def.id)}</span>
          <span class="generator-rate" data-rate-for="${def.id}">${live.rate}</span>
        </span>
        <span class="generator-count">×${owned}${nums.limit !== undefined ? `/${nums.limit}` : ''}${producedNote(nums.produced)}</span>
      </div>
      <div class="generator-actions">
        <button class="generator-buy-btn" data-action="buy" ${!affordable ? 'disabled' : ''}>
          <span>${buyLabel}</span>
          ${gain('data-gain-for', live.gain, buyOpen)}
        </button>
        <button class="generator-buy-btn buy-max" data-action="buy-max" ${maxAffordable <= 1 ? 'disabled' : ''}>
          <span>${buyMaxLabel}</span>
          ${gain('data-gain-max-for', live.gainMax, buyOpen && maxAffordable > 1)}
        </button>
      </div>
      <div class="generator-actions">
        <button class="generator-buy-btn generator-sell-btn" data-action="sell" ${!canSell ? 'disabled' : ''}>
          <span>Sell 1 — +${costIcon}${formatNumber(sellRefund)}${refundMarker}</span>
        </button>
      </div>
    </article>
  `
}

/**
 * What a generator's rate line counts in: its resource's icon, or for a meta
 * generator the icon of the generator whose copies it produces (`+0.2 🪓/s`).
 */
function productionIcon(flavor: ModeFlavor, def: GeneratorDefinition): string {
  const resource = producedResource(def)
  return resource !== null
    ? getResourceIcon(flavor, resource)
    : getGeneratorIcon(flavor, producedGenerator(def)!)
}

/** The produced-copies note beside a card's count, or nothing when none are held. */
function producedNote(produced = 0): string {
  return produced > 0
    ? ` <span class="generator-produced">(${formatNumber(produced)} free)</span>`
    : ''
}

/** A generator's rate line: `+38 🪵/s`. */
function formatGeneratorRate(rate: number, icon: string): string {
  return `+${formatRateFigure(rate)} ${icon}/s`
}

/** One shown card: its generator and its numbers, minus the live figures. */
interface CardEntry {
  readonly def: GeneratorDefinition
  readonly nums: GeneratorCardNums
}

/**
 * Every card's live figures: what its copies deliver now (after every bonus,
 * highlight and debuff — the data panel's per-generator figure), and what
 * Buy 1 and Buy max would add, synergies included.
 */
function liveRates(
  state: Readonly<GameState>,
  modeDef: ModeDefinition,
  entries: readonly CardEntry[],
): Record<string, LiveRate> {
  const flavor = getModeFlavor(modeDef)
  const external = (p: Readonly<GameState['player']>) => externalModifiers(p, modeDef)
  const breakdown = computeRateBreakdown(state.player, modeDef, external(state.player))
  const outputs = collectGeneratorOutputs(state.player, modeDef)
  const queries = entries.flatMap(({ def, nums }) => [
    { id: def.id, count: 1 },
    { id: def.id, count: nums.maxAffordable > 1 ? nums.maxAffordable : 0 },
  ])
  const gains = generatorGains(state.player, modeDef, queries, external)
  const result: Record<string, LiveRate> = {}
  entries.forEach(({ def }, i) => {
    const icon = productionIcon(flavor, def)
    const resource = producedResource(def)
    // `byGenerator` lists only generators that produce something. A meta
    // generator's figure is its own output: copies, which no resource-wide stage touches.
    const rate =
      resource === null
        ? outputs[def.id].effective
        : ((breakdown[resource].byGenerator[def.id] as number | undefined) ?? 0)
    const gain = (n: number): string => (n > 0 ? formatGeneratorRate(n, icon) : '')
    result[def.id] = {
      rate: formatGeneratorRate(rate, icon),
      gain: gain(gains[2 * i]),
      gainMax: gain(gains[2 * i + 1]),
    }
  })
  return result
}

/** Write the live figures into the cards in place, touching only text that changed. */
function paintRates(list: HTMLElement, live: Readonly<Record<string, LiveRate>>): void {
  for (const [id, { rate, gain, gainMax }] of Object.entries(live)) {
    setTextIn(list, `[data-rate-for="${id}"]`, rate)
    setTextIn(list, `[data-gain-for="${id}"]`, gain)
    setTextIn(list, `[data-gain-max-for="${id}"]`, gainMax)
  }
}

function setTextIn(root: HTMLElement, selector: string, text: string): void {
  const el = root.querySelector(selector)
  if (el && el.textContent !== text) el.textContent = text
}

/** The figures the diffed markup carries: blank, since `paintRates` owns them. */
const BLANK_LIVE: LiveRate = { rate: '', gain: '', gainMax: '' }

const NO_GENERATORS = `
  <div class="panel-placeholder">
    <span class="placeholder-icon">🏭</span>
    <p>No generators in this mode</p>
  </div>
`

/** The shown cards' numbers, in mode order. */
function cardEntries(state: Readonly<GameState>, modeDef: ModeDefinition): CardEntry[] {
  // A generator shows once it's unlocked *or* once copies are held: an attack
  // can hand over copies of a generator this player never unlocked, and those
  // produce (`collectModifiers` reads owned counts, not gates), so hiding the
  // card would hide live income. Buying more still needs the unlock — hence the
  // per-card `unlocked` gate on the buy buttons below.
  return modeDef.generators
    .filter(
      (def) =>
        isGeneratorUnlocked(state.player, def, modeDef) ||
        (state.player.generators[def.id] ?? 0) > 0,
    )
    .map((def) => {
      const effectiveDef = resolveGeneratorDef(def, state.player, modeDef, 'buy')
      const held = state.player.generators[def.id] ?? 0
      const produced = producedGeneratorCount(state.player, def.id)
      // Prices and refunds sit at the bought copies' place on the curve.
      const owned = boughtGeneratorCount(state.player, def.id)
      const unlocked = isGeneratorUnlocked(state.player, def, modeDef)
      const nextCost = getGeneratorCost(effectiveDef, owned)
      // Buying is gated exactly as `generatorBlockReason` gates it: unlocked,
      // room under the limit, no enemy purchase lock, then affordable.
      const lock = purchaseLockCountdown(state, 'generator', def.id)
      const attackLocked = lock !== null
      const limit = generatorLimit(state.player, modeDef, def)
      const room = generatorRoom(state.player, modeDef, def)
      const buyable = unlocked && room > 0 && !attackLocked
      const affordable = buyable && canAffordGenerator(state.player, effectiveDef)
      const maxAffordable = buyable
        ? getMaxAffordableGeneratorCount(state.player, effectiveDef, room)
        : 0
      const bulkCost =
        maxAffordable > 0 ? getGeneratorBulkCost(effectiveDef, owned, maxAffordable) : 0
      // Refunds are priced at `'sell'` (no enemy inflation, pact discounts in),
      // so the figure shown is the one `applyGeneratorSell` actually credits. The
      // enemy's refund cut is the one attack a refund does take, so it is
      // applied here exactly as the sell applies it, at the player's own refund
      // rate. Marked against the mode's base rate uncut: up for a refund
      // upgrade, down for an attack's cut.
      const sellDef = resolveGeneratorDef(def, state.player, modeDef, 'sell')
      const sellRefund = getGeneratorSellRefund(
        sellDef,
        owned,
        getGeneratorRefundRate(state.player, modeDef, def.id),
        incomingRefundFactor(state.player),
      )
      const refundMarker = costChangeMarker(
        sellRefund,
        getGeneratorSellRefund(sellDef, owned, baseGeneratorRefundRate(modeDef), 1),
      )
      const canSell = canSellGenerator(state.player, effectiveDef)
      // Marked only when the factors in force actually moved this price off the
      // player's own-factor one: up for an attack's inflation, down for a pact's
      // discount.
      const ownDef = resolveGeneratorDef(def, state.player, modeDef, 'own')
      const costMarker = costChangeMarker(nextCost, getGeneratorCost(ownDef, owned))
      const nums: GeneratorCardNums = {
        owned: held,
        ...(produced > 0 ? { produced } : {}),
        nextCost,
        affordable,
        maxAffordable,
        bulkCost,
        sellRefund,
        canSell,
        costMarker,
        refundMarker,
        locked: !unlocked,
        ...(limit !== Infinity ? { limit } : {}),
        ...(lock ? { attackLockLabel: countdownSpan(lock, readGameSec(state.player)) } : {}),
      }
      return { def, nums }
    })
}

/**
 * The cards' markup. With `live` absent the figures are blank: that is the
 * markup `update` diffs, so only a structural change (a price, a count, a lock)
 * rebuilds the cards.
 */
function renderCards(
  flavor: ModeFlavor,
  entries: readonly CardEntry[],
  live?: Readonly<Record<string, LiveRate>>,
): string {
  return entries
    .map(({ def, nums }) =>
      renderGeneratorCardView(def, flavor, { ...nums, live: live?.[def.id] ?? BLANK_LIVE }),
    )
    .join('')
}

/** The panel's markup now: the diff key, and the full markup with live figures. */
function renderPanel(state: Readonly<GameState>): {
  key: string
  html: () => string
  live: Record<string, LiveRate>
} {
  if (!state.mode) return { key: '', html: () => '', live: {} }
  const modeDef = getModeDefinition(state.mode)
  if (modeDef.generators.length === 0) {
    return { key: NO_GENERATORS, html: () => NO_GENERATORS, live: {} }
  }
  const flavor = getModeFlavor(modeDef)
  const entries = cardEntries(state, modeDef)
  const live = liveRates(state, modeDef, entries)
  return {
    key: renderCards(flavor, entries),
    html: () => renderCards(flavor, entries, live),
    live,
  }
}

// ─── Generators Panel ────────────────────────────────────────────────

export const generatorsPanel: Panel = {
  id: 'generators',
  label: 'Generators',
  icon: '🏭',

  render(container, state) {
    const view = renderPanel(state)
    prevHtml = view.key
    container.innerHTML = `<div class="generator-list" id="generator-list">${view.html()}</div>`
  },

  bind() {
    const list = document.getElementById('generator-list')
    if (!list || list.dataset.delegated) return
    list.dataset.delegated = 'true'
    list.addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-action]')
      if (!btn || btn.disabled) return
      const card = btn.closest<HTMLElement>('.generator-card')
      if (!card) return
      const gid = card.dataset.generator
      if (!gid) return

      switch (btn.dataset.action) {
        case 'buy-max':
          doBuyGeneratorMax(gid)
          break
        case 'sell':
          doSellGenerator(gid)
          break
        default:
          doBuyGenerator(gid)
      }
    })
  },

  update(state) {
    const list = document.getElementById('generator-list')
    if (!list) return
    const view = renderPanel(state)
    if (view.key !== prevHtml) {
      prevHtml = view.key
      patchChildren(list, view.html(), 'data-generator')
    } else {
      paintRates(list, view.live)
    }
  },
}
