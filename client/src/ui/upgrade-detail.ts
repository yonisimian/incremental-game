import type { GameState } from '../game.js'
import {
  doBuy,
  externalModifiers,
  getState,
  upgradeBlockReason,
  upgradeLevelLimit,
} from '../game.js'
import {
  getModeDefinition,
  getModeFlavor,
  getUpgradeName,
  getUpgradeIcon,
  getUpgradeDescription,
  isUnlimited,
  formatPrerequisiteExpression,
  prerequisiteUnlockSec,
  previewPurchase,
  readGameSec,
  upgradeCostFactors,
  type UpgradeDefinition,
} from '@game/shared'
import {
  formatCostOption,
  formatUpgradeCost,
  escapeAttr,
  purchaseLockCountdown,
  treeGateReason,
} from './helpers.js'
import { countdownAttrs } from './counters.js'
import { formatCountdown } from './format-number.js'
import type { Countdown } from './format-number.js'
import { renderPurchasePreviewRows } from './purchase-preview.js'

// ─── Upgrade Detail Popup ────────────────────────────────────────────
//
// A modal detail view for a single upgrade, opened by clicking a tree node.
// Shows name / cost / description / lock reason with Buy + Cancel actions, or
// just Close when opened read-only from the pre-game tree reader.
// Mounted inside the tree viewport (which is `position: relative; overflow:
// hidden`), so it overlays the tree and is wiped automatically when the panel
// re-renders. `resetUpgradeDetail()` clears module state for that case.

/** The in-game tree's viewport — the default host the popup mounts into. */
const HOST_ID = 'tree-viewport'

let openId: string | null = null
let lastFocused: HTMLElement | null = null
/** The preview markup last written, so a tick rewrites it only on change. */
let shownPreviewHtml = ''

/** Derived display data for the currently-open upgrade. */
interface DetailView {
  readonly name: string
  readonly icon: string
  /**
   * The top line's price: `Maxed`, the price, or, when the Buy buttons carry
   * the prices (several cost options), only the owned count, which may be `''`.
   */
  readonly costLabel: string
  readonly levelLabel: string
  readonly description: string
  /** Rows saying what buying the next level changes; `''` when nothing moves. */
  readonly previewHtml: string
  readonly lockReason: string
  /**
   * Set while the lock reason lifts on its own: an enemy purchase lock, or
   * prerequisites that only wait on the game clock.
   */
  readonly lockCountdown: Countdown | null
  /**
   * The Buy buttons: one per cost option, in the upgrade's order, while there
   * are several to pick from; else a lone Buy.
   */
  readonly buyOptions: readonly BuyOption[]
}

/** A Buy button: the price shown above it, and whether it can be bought now. */
interface BuyOption {
  /** The cost option's price; `''` for a lone Buy, whose price is on the top line. */
  readonly cost: string
  readonly buyable: boolean
}

/** The DOM id of cost option `option`'s Buy button; the first keeps the plain id. */
function buyButtonId(option: number): string {
  return option === 0 ? 'upgrade-detail-buy' : `upgrade-detail-buy-${option}`
}

/** The popup's Buy buttons, one per cost option, in order. */
function buyButtons(): HTMLButtonElement[] {
  return Array.from(document.querySelectorAll<HTMLButtonElement>('.upgrade-detail-buy'))
}

/** The prices above the Buy buttons, one per cost option, in order. */
function optionCostLabels(): HTMLElement[] {
  return Array.from(document.querySelectorAll<HTMLElement>('.upgrade-detail-option-cost'))
}

/**
 * A price label whose single spaces (an amount and its icon) no longer break,
 * so a narrow column wraps it only at the double space between currencies.
 */
function keepAmountsWithIcons(label: string): string {
  return label.replace(/(?<! ) (?! )/gu, '\u00a0')
}

function findUpgrade(state: Readonly<GameState>, id: string): UpgradeDefinition | undefined {
  return state.upgrades.find((u) => u.id === id)
}

/** How {@link openUpgradeDetail} describes the upgrade. */
export interface UpgradeDetailOptions {
  /** The state to describe; absent = the live game's. */
  readonly state?: Readonly<GameState>
  /**
   * Describe the upgrade without offering to buy it (the pre-game tree reader):
   * no Buy button, and only the gating that holds for every player
   * (`treeGateReason`).
   */
  readonly readOnly?: boolean
  /** The tree viewport to overlay; absent = the in-game tree's. */
  readonly host?: HTMLElement
}

function computeView(
  state: Readonly<GameState>,
  u: UpgradeDefinition,
  readOnly = false,
): DetailView {
  const modeDef = getModeDefinition(state.mode!)
  const flavor = getModeFlavor(modeDef)
  const owned = state.player.upgrades[u.id] ?? 0
  const reason = readOnly ? treeGateReason(u) : upgradeBlockReason(state, u.id)

  // The limit in force, raises included, so a raised upgrade reads `3/5`.
  const limit = upgradeLevelLimit(state, u)
  // An upgrade payable several ways gets a Buy button per way, its price above
  // it and enabled by its own affordability, so the player picks what to spend;
  // the top line then drops the prices. One way keeps the plain Buy, which pays
  // like a quick buy, and its price on the top line, as does a maxed or
  // coming-soon upgrade and the read-only reader, which has no Buy.
  const perOption = !readOnly && u.cost.length > 1 && !u.comingSoon && owned < limit

  const costLabel = perOption
    ? isUnlimited(u) && owned > 0
      ? `×${owned}`
      : ''
    : formatUpgradeCost(state, u, flavor)
  const levelLabel = limit > 1 && !isUnlimited(u) && owned > 0 ? `${owned}/${limit}` : ''

  // Without a stated reason a blocked node looks affordable and does nothing on
  // click, which reads as a bug. Maxed and unaffordable need no words: the cost
  // label already says it.
  let lockReason = ''
  let lockCountdown: Countdown | null = null
  if (reason === 'coming-soon') lockReason = 'Not available yet — planned for a later update'
  else if (reason === 'prerequisite') {
    lockReason = `Requires ${formatPrerequisiteExpression(u.prerequisites, (id) => getUpgradeName(flavor, id))}`
    // Count down only when waiting is enough — not while an upgrade is missing
    // too, and not in the read-only reader, which has no round clock.
    const unlockSec = readOnly ? null : prerequisiteUnlockSec(u.prerequisites, state.player)
    if (unlockSec !== null) {
      lockCountdown = { template: `${lockReason} — unlocks in {duration}`, untilSec: unlockSec }
      lockReason = formatCountdown(lockCountdown, readGameSec(state.player))
    }
  } else if (reason === 'choice-group')
    lockReason = 'Another choice in this group has already been selected'
  else if (reason === 'attack-slots') lockReason = 'No attack slots left'
  else if (reason === 'pact-slots') lockReason = 'No pact slots left'
  // Lifts on its own; the countdown is what tells the player to wait rather
  // than look for a fix.
  else if (reason === 'locked-by-attack') {
    const attackLock = purchaseLockCountdown(state, 'upgrade', u.id)!
    lockCountdown = { ...attackLock, template: `Enemy attack — ${attackLock.template}` }
    lockReason = formatCountdown(lockCountdown, readGameSec(state.player))
  }

  const name = getUpgradeName(flavor, u.id)
  const icon = getUpgradeIcon(flavor, u.id)

  const factors = upgradeCostFactors(state.player, modeDef, u.id)
  const buyOptions: BuyOption[] = perOption
    ? u.cost.map((_, option) => ({
        cost: keepAmountsWithIcons(formatCostOption(u, owned, factors, option, flavor)),
        buyable: upgradeBlockReason(state, u.id, state.player, option) === null,
      }))
    : [{ cost: '', buyable: reason === null }]

  // What the next level is worth, in the player's own numbers. Shown even while
  // the upgrade is locked or unaffordable — knowing its worth is planning. Not
  // in the read-only reader (no live economy) or once maxed (nothing to add).
  const previewHtml =
    readOnly || owned >= limit
      ? ''
      : renderPurchasePreviewRows(
          previewPurchase(state.player, modeDef, { kind: 'upgrade', id: u.id }, (p) =>
            externalModifiers(p, modeDef),
          ),
          flavor,
        )

  return {
    // The node already shows the icon; strip a duplicate leading glyph from the
    // header name so it isn't rendered twice next to the hero icon.
    name: name.startsWith(icon) ? name.slice(icon.length).trim() : name,
    icon,
    costLabel,
    levelLabel,
    description: getUpgradeDescription(flavor, u.id),
    previewHtml,
    lockReason,
    lockCountdown,
    buyOptions,
  }
}

function renderMarkup(v: DetailView, readOnly: boolean): string {
  const level = v.levelLabel
    ? `<span class="upgrade-detail-level">${escapeAttr(v.levelLabel)}</span>`
    : ''
  const lock = v.lockReason
    ? `<p class="upgrade-detail-lock" id="upgrade-detail-lock"${countdownAttrs(v.lockCountdown)}>${escapeAttr(v.lockReason)}</p>`
    : ''
  const buyButton = (o: BuyOption, option: number, describedBy = ''): string =>
    `<button class="upgrade-detail-buy" id="${buyButtonId(option)}"${describedBy} ${o.buyable ? '' : 'disabled'}>Buy</button>`
  // Several ways to pay: each price sits above its own Buy, which it describes
  // so a screen reader tells the Buys apart.
  const options = v.buyOptions
    .map((o, option) => {
      const costId = `upgrade-detail-option-cost-${option}`
      return `<div class="upgrade-detail-option">
            <span class="upgrade-detail-option-cost" id="${costId}">${escapeAttr(o.cost)}</span>
            ${buyButton(o, option, ` aria-describedby="${costId}"`)}
          </div>`
    })
    .join('')
  const buy = readOnly
    ? ''
    : v.buyOptions.length > 1
      ? `<div class="upgrade-detail-options">${options}</div>`
      : buyButton(v.buyOptions[0], 0)
  return `
    <div class="upgrade-detail-backdrop" id="upgrade-detail-backdrop">
      <div class="upgrade-detail" id="upgrade-detail" role="dialog" aria-modal="true"
           aria-labelledby="upgrade-detail-name">
        <div class="upgrade-detail-header">
          <span class="upgrade-detail-icon" aria-hidden="true">${v.icon}</span>
          <h3 class="upgrade-detail-name" id="upgrade-detail-name">${escapeAttr(v.name)}</h3>
        </div>
        <div class="upgrade-detail-meta" id="upgrade-detail-meta"${v.costLabel || v.levelLabel ? '' : ' hidden'}>
          <span class="upgrade-detail-cost" id="upgrade-detail-cost">${escapeAttr(v.costLabel)}</span>
          ${level}
        </div>
        <p class="upgrade-detail-desc">${escapeAttr(v.description)}</p>
        <div class="purchase-preview upgrade-detail-preview" id="upgrade-detail-preview"${v.previewHtml ? '' : ' hidden'}>${v.previewHtml}</div>
        ${lock}
        <div class="upgrade-detail-actions">
          ${buy}
          <button class="upgrade-detail-cancel" id="upgrade-detail-cancel">${readOnly ? 'Close' : 'Cancel'}</button>
        </div>
      </div>
    </div>
  `
}

function onBackdropKeydown(e: KeyboardEvent): void {
  if (e.key === 'Escape') {
    e.stopPropagation()
    closeUpgradeDetail()
    return
  }
  // Focus trap: keep Tab cycling between the Buy buttons and Cancel.
  if (e.key === 'Tab') {
    const focusable = [...buyButtons(), document.getElementById('upgrade-detail-cancel')].filter(
      (el): el is HTMLButtonElement => el !== null && !el.hasAttribute('disabled'),
    )
    if (focusable.length === 0) return
    const first = focusable[0]
    const last = focusable[focusable.length - 1]
    const active = document.activeElement
    if (e.shiftKey && active === first) {
      e.preventDefault()
      last.focus()
    } else if (!e.shiftKey && active === last) {
      e.preventDefault()
      first.focus()
    }
  }
}

/** Open the detail popup for the given upgrade id. No-op if host is absent. */
export function openUpgradeDetail(upgradeId: string, options: UpgradeDetailOptions = {}): void {
  const host = options.host ?? document.getElementById(HOST_ID)
  if (!host) return
  const { state = getState(), readOnly = false } = options
  const u = findUpgrade(state, upgradeId)
  if (!u) return

  // Replace any existing popup (e.g. clicking a second node while one is open).
  removePopup()
  openId = upgradeId
  lastFocused = document.activeElement instanceof HTMLElement ? document.activeElement : null

  const view = computeView(state, u, readOnly)
  shownPreviewHtml = view.previewHtml
  host.insertAdjacentHTML('beforeend', renderMarkup(view, readOnly))

  const backdrop = document.getElementById('upgrade-detail-backdrop')
  const dialog = document.getElementById('upgrade-detail')
  const buyBtns = buyButtons()
  const cancelBtn = document.getElementById('upgrade-detail-cancel')
  if (!backdrop || !dialog) return

  // Backdrop click closes; clicks inside the dialog don't bubble out to it.
  backdrop.addEventListener('click', (e) => {
    if (e.target === backdrop) closeUpgradeDetail()
  })
  dialog.addEventListener('click', (e) => {
    e.stopPropagation()
  })
  // Stop pan/zoom from reacting to interactions over the popup.
  backdrop.addEventListener('pointerdown', (e) => {
    e.stopPropagation()
  })
  backdrop.addEventListener('wheel', (e) => {
    e.stopPropagation()
  })
  backdrop.addEventListener('keydown', onBackdropKeydown)

  // A lone Buy names no option, so it pays like a quick buy; with several, each
  // button pays its own.
  buyBtns.forEach((buyBtn, option) => {
    buyBtn.addEventListener('click', () => {
      if (buyBtn.hasAttribute('disabled')) return
      doBuy(upgradeId, buyBtns.length > 1 ? option : undefined)
      closeUpgradeDetail() // close on buy
    })
  })
  cancelBtn?.addEventListener('click', () => {
    closeUpgradeDetail()
  })

  // Focus the primary action (the first enabled Buy, else Cancel).
  const firstBuyable = buyBtns.find((b) => !b.hasAttribute('disabled'))
  if (firstBuyable) firstBuyable.focus()
  else if (cancelBtn instanceof HTMLElement) cancelBtn.focus()
}

/** Close the popup and restore focus to the originating element. */
export function closeUpgradeDetail(): void {
  if (openId === null) return
  removePopup()
  openId = null
  if (lastFocused && document.contains(lastFocused)) lastFocused.focus()
  lastFocused = null
}

/** Whether the detail popup is currently open. */
export function isUpgradeDetailOpen(): boolean {
  return openId !== null
}

/**
 * Refresh the open popup's live fields (cost, Buy-enabled, preview, lock reason) from
 * current state. Called each tick so affordability tracks passive income.
 */
export function updateUpgradeDetail(state: Readonly<GameState>): void {
  if (openId === null) return
  const u = findUpgrade(state, openId)
  if (!u) return
  const v = computeView(state, u)

  // Only touch the DOM when a value actually changes. Reassigning textContent
  // every tick recreates the text node each frame, which makes static labels
  // (e.g. the lock reason) visibly flicker.
  const costEl = document.getElementById('upgrade-detail-cost')
  if (costEl && costEl.textContent !== v.costLabel) costEl.textContent = v.costLabel
  const metaEl = document.getElementById('upgrade-detail-meta')
  const metaHidden = v.costLabel === '' && v.levelLabel === ''
  if (metaEl && metaEl.hidden !== metaHidden) metaEl.hidden = metaHidden

  buyButtons().forEach((buyBtn, option) => {
    // Maxed while open, the per-option Buys outlive their prices: disable them.
    const buyable = (v.buyOptions[option] as BuyOption | undefined)?.buyable ?? false
    if (buyBtn.disabled !== !buyable) buyBtn.disabled = !buyable
  })
  optionCostLabels().forEach((costLabel, option) => {
    const o = v.buyOptions[option] as BuyOption | undefined
    if (o && costLabel.textContent !== o.cost) costLabel.textContent = o.cost
  })

  // The preview tracks income live (a generator bought, a debuff landing). Its
  // markup is rebuilt only when a number in it changes.
  const previewEl = document.getElementById('upgrade-detail-preview')
  if (previewEl && shownPreviewHtml !== v.previewHtml) {
    shownPreviewHtml = v.previewHtml
    previewEl.innerHTML = v.previewHtml
    previewEl.hidden = v.previewHtml === ''
  }

  const lockEl = document.getElementById('upgrade-detail-lock')
  if (!lockEl) return
  if (v.lockCountdown) {
    // The per-frame painter owns the text while it counts down.
    lockEl.dataset.until = String(v.lockCountdown.untilSec)
    lockEl.dataset.countdown = v.lockCountdown.template
  } else {
    delete lockEl.dataset.until
    delete lockEl.dataset.countdown
    if (lockEl.textContent !== v.lockReason) lockEl.textContent = v.lockReason
  }
}

/**
 * Clear module state without touching the DOM. Use when the host DOM is wiped
 * externally (panel re-render / match boundary) so we don't try to refresh a
 * popup whose elements no longer exist.
 */
export function resetUpgradeDetail(): void {
  openId = null
  lastFocused = null
}

function removePopup(): void {
  document.getElementById('upgrade-detail-backdrop')?.remove()
}
