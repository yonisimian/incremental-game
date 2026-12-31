import type { Panel } from '../panels.js'
import { doSendSpy } from '../../game.js'
import type { GameState } from '../../game.js'
import { formatNumber } from '../format-number.js'
import {
  describePurchaseTarget,
  escapeAttr,
  formatCostSum,
  formatPercentChange,
  formatTime,
} from '../helpers.js'
import { countdownSpan, counterAttr, coversAttr } from '../counters.js'
import { patchChildren } from '../patch-dom.js'
import {
  enemyDataKeysFor,
  ENEMY_DATA_CPS_KEY,
  ENEMY_DATA_PURCHASES_KEY,
  ENEMY_DATA_PERKS_KEY,
  getModeDefinition,
  getPerkFlavor,
  getModeFlavor,
  getGeneratorIcon,
  getGeneratorName,
  getResourceIcon,
  getResourceName,
  getUpgradeIcon,
  getUpgradeName,
  hasEnemyDataAccess,
  highlightDebuffFactor,
  HIGHLIGHT_FACTOR_TARGET,
  incomingRefundFactor,
  readGameSec,
  spyBlockReason,
} from '@game/shared'
import { getAttackIcon, getAttackName } from '@game/shared'
import type { ModeFlavor, PurchaseEvent, SpySettings } from '@game/shared'

// ─── Helpers ─────────────────────────────────────────────────────────

/** Cache of last rendered HTML to avoid unnecessary DOM churn on update(). */
let prevHtml = ''

/** Masks a cell whose specific intel the viewer hasn't unlocked yet. */
const LOCKED_CELL = '🔒'

/** A cell unlocked after the last spy report was written, so the report lacks it. */
const UNREPORTED_CELL = '—'

/** One resource row's unlock state: which of its metrics the viewer can see. */
interface ResourceIntel {
  readonly key: string
  /** Stockpile unlocked via `accessEnemyData: <key>`. */
  readonly amount: boolean
  /** Per-second rate unlocked via `accessEnemyData: <key>:rate`. */
  readonly rate: boolean
}

/**
 * The spy section of a mode with spies: when the data below was gathered, and
 * the button that sends the next spy. Short on resources, the button shows each
 * currency as `held/needed`, as an attack card does.
 */
function renderSpy(state: Readonly<GameState>, flavor: ModeFlavor, spying: SpySettings): string {
  const modeDef = getModeDefinition(state.mode!)
  const reason = spyBlockReason(state.player, modeDef)
  const away = reason === 'spy-out'
  const { reportAtSec } = state.opponent
  const cost = formatCostSum(spying.cost, flavor)
  let status = `<span class="attack-cost">${cost === '' ? 'Free' : cost}</span>`
  if (away) {
    const untilSec = state.player.spyReturnsAtSec ?? 0
    const gameSec = readGameSec(state.player)
    status = `<span class="attack-status">${countdownSpan({ template: 'Back in {}s', untilSec }, gameSec)}</span>`
  } else if (reason === 'unaffordable') {
    const parts = Object.entries(spying.cost).map(([res, amount]) => {
      const held = state.player.resources[res] ?? 0
      return `<span class="attack-cost-part"${coversAttr(res, amount, held)}><span${counterAttr('own', res)}>${formatNumber(held)}</span>/${formatNumber(amount)} ${getResourceIcon(flavor, res)}</span>`
    })
    status = `<span class="attack-status attack-status--blocked">${parts.join(' + ')}</span>`
  }
  const report =
    reportAtSec === undefined
      ? 'No report yet. Send a spy to learn about the enemy.'
      : `Last report from ${formatTime(reportAtSec)}. The enemy may have changed since.`
  return `
    <section class="espionage-section" data-section="spy">
      <h3 class="espionage-heading">Spy</h3>
      <p class="espionage-report">${report}</p>
      <button class="attack-btn spy-btn${away ? ' preparing' : ''}" type="button" ${reason === null ? '' : 'disabled'}>
        <span class="attack-icon">🕵️</span>
        <span class="attack-name">Send a spy</span>
        ${status}
        <span class="attack-desc">Returns with a report after ${formatNumber(spying.travelSec, 1)}s.</span>
      </button>
    </section>
  `
}

/** Locked teaser shown until the viewer owns an `accessEnemyData` upgrade. */
function renderLocked(): string {
  return `
    <div class="panel-placeholder">
      <span class="placeholder-icon">🕵️</span>
      <p>No intel yet — research espionage to reveal enemy data.</p>
    </div>
  `
}

/**
 * One line per cost inflation the opponent's passive attacks inflict, naming
 * what got dearer and by how much.
 */
function describeCostInflation(state: Readonly<GameState>, flavor: ModeFlavor): string[] {
  const lines: string[] = []
  for (const entry of state.player.incomingCostFactors ?? []) {
    const what = describePurchaseTarget(flavor, entry.scope, entry.id)
    // Base-price and growth inflation are separate sentences: they compound
    // differently over a run, so summing them into one percentage would lie.
    if (entry.costFactor !== undefined && entry.costFactor !== 1)
      lines.push(`💸 Your ${what} cost ${formatPercentChange(entry.costFactor)}% more.`)
    if (entry.scalingFactor !== undefined && entry.scalingFactor !== 1)
      lines.push(
        `📈 Your ${what} price growth is ${formatPercentChange(entry.scalingFactor)}% steeper.`,
      )
  }
  return lines
}

/**
 * One line per enemy purchase lock in force, naming what is embargoed and for
 * how much longer. Both whole scopes locked with the same expiry collapse into
 * one sentence; everything else gets its own line, since the countdowns differ.
 */
function describePurchaseLocks(state: Readonly<GameState>, flavor: ModeFlavor): string[] {
  const locks = state.player.incomingPurchaseLocks ?? []
  const gameSec = readGameSec(state.player)
  const line = (template: string, untilSec: number) =>
    countdownSpan({ template, untilSec }, gameSec)
  const allUpgrades = locks.find((l) => l.scope === 'upgrade' && l.id === undefined)
  const allGenerators = locks.find((l) => l.scope === 'generator' && l.id === undefined)
  const combined = allUpgrades !== undefined && allUpgrades.untilSec === allGenerators?.untilSec
  const lines: string[] = []
  if (combined)
    lines.push(line('🔒 You cannot buy upgrades or generators for {}s.', allUpgrades.untilSec))
  for (const lock of locks) {
    if (combined && (lock === allUpgrades || lock === allGenerators)) continue
    const what = describePurchaseTarget(flavor, lock.scope, lock.id)
    lines.push(line(`🔒 You cannot buy ${what} for {}s.`, lock.untilSec))
  }
  return lines
}

/**
 * One line per enemy strike the viewer's alert can see, soonest
 * first, counting down against the viewer's own `meta.gameSec` — the same clock
 * `readyAtSec` was stamped on (both advance in lockstep). Named when the alert
 * reveals the attack; a bare "Enemy attack" otherwise.
 */
function describeIncomingAttacks(state: Readonly<GameState>, flavor: ModeFlavor): string[] {
  if (state.incomingAttacks.length === 0) return []
  const gameSec = readGameSec(state.player)
  return [...state.incomingAttacks]
    .sort((a, b) => a.readyAtSec - b.readyAtSec)
    .map((a) => {
      const what = a.attack
        ? `${getAttackIcon(flavor, a.attack)} ${getAttackName(flavor, a.attack)}`
        : 'Enemy attack'
      return countdownSpan(
        { template: `⚠️ ${what} lands in {}s.`, untilSec: a.readyAtSec },
        gameSec,
      )
    })
}

/**
 * Standing warning about the passive attacks the opponent holds against this
 * player — a weakened highlight factor, inflated prices, a cut sell refund.
 *
 * Deliberately **ungated and always shown** while an attack is in force, unlike
 * every other section here: the rest of this panel is intel you research, but
 * this is something being done *to* you, and a player who can't see it has no way
 * to explain why their highlight underperforms the number on its own upgrades, or
 * why a card costs more than the tree says. The highlight line also shows while
 * the highlight is released, so a player deciding whether to hold knows the bonus
 * is worth less than its own upgrades advertise.
 *
 * The multiplicative highlight part is summarised as a percentage
 * (`highlightDebuffFactor` means the same thing at every factor). An additive
 * part can't be — its bite depends on the live factor — so it's named as "a flat
 * cut" rather than folded in, which would understate the true reduction.
 */
function renderIncomingDebuffs(state: Readonly<GameState>, flavor: ModeFlavor): string {
  const factor = highlightDebuffFactor(state.debuffs)
  const hasFlat = state.debuffs.some(
    (d) => d.field === HIGHLIGHT_FACTOR_TARGET && d.stage === 'additive',
  )
  // Percentage only, no `(×N)`: `formatMultiplier` rounds to two decimals, so a
  // compounded ×0.855 would print "14.5% (×0.85)" and read as self-contradictory.
  const lines: string[] = []
  if (factor !== 1) {
    const flat = hasFlat ? ', plus a flat cut on top,' : ''
    lines.push(
      `⚔️ Your ✨ highlight bonus is cut by ${formatPercentChange(factor)}%${flat} while the enemy holds this attack.`,
    )
  } else if (hasFlat) {
    lines.push('⚔️ Your ✨ highlight bonus takes a flat cut while the enemy holds this attack.')
  }
  lines.push(...describeCostInflation(state, flavor))
  const refundCut = incomingRefundFactor(state.player)
  if (refundCut < 1)
    lines.push(`🪙 Selling a generator refunds ${formatPercentChange(refundCut)}% less.`)
  lines.push(...describePurchaseLocks(state, flavor))
  lines.push(...describeIncomingAttacks(state, flavor))
  if (lines.length === 0) return ''
  const body = lines.map((line) => `<p class="espionage-warning">${line}</p>`).join('')
  return `
    <section class="espionage-section">
      <h3 class="espionage-heading">Enemy Attacks</h3>
      ${body}
    </section>
  `
}

/**
 * A table of the opponent's resources — current stockpile and per-second
 * production — limited to the metrics the viewer has unlocked via
 * `accessEnemyData`. Each cell is masked until its specific grant is owned, so
 * the table fills in as espionage is researched (main/Wood, secondary/Ale, then
 * their per-sec rates).
 */
function renderResources(
  state: Readonly<GameState>,
  flavor: ModeFlavor,
  rows: readonly ResourceIntel[],
  rates: Record<string, number>,
  spying: boolean,
): string {
  const body = rows
    .map(({ key, amount, rate }) => {
      // Live, a missing value is one the server hasn't answered an optimistic
      // unlock with yet; from a spy, it is one the last report didn't cover.
      const amountKnown = amount && !(spying && !(key in state.opponent.resources))
      const rateKnown = rate && !(spying && !(key in rates))
      const unknown = (unlocked: boolean): string => (unlocked ? UNREPORTED_CELL : LOCKED_CELL)
      const amountCell = amountKnown
        ? formatNumber(state.opponent.resources[key] ?? 0)
        : unknown(amount)
      const amountAttr = amountKnown ? counterAttr('theirs', key) : ''
      const rateCell = rateKnown ? `${formatNumber(rates[key] ?? 0, 1)}/s` : unknown(rate)
      return `
        <tr>
          <td class="espionage-res-name">${getResourceIcon(flavor, key)} ${getResourceName(flavor, key)}</td>
          <td class="espionage-res-value"${amountAttr}>${amountCell}</td>
          <td class="espionage-res-value">${rateCell}</td>
        </tr>
      `
    })
    .join('')
  return `
    <section class="espionage-section">
      <h3 class="espionage-heading">Enemy Resources</h3>
      <table class="espionage-table">
        <thead>
          <tr>
            <th class="espionage-res-name">Resource</th>
            <th class="espionage-res-value">Amount</th>
            <th class="espionage-res-value">Per sec</th>
          </tr>
        </thead>
        <tbody>${body}</tbody>
      </table>
    </section>
  `
}

/**
 * Peak clicks-per-second, unlocked via `accessEnemyData: peakCps`. The label is
 * hardcoded (not flavor-derived) because CPS is a real, flavor-independent
 * metric — unlike resources, it carries no themed name/icon.
 */
function renderActivity(state: Readonly<GameState>, spying: boolean): string {
  const { peakCps } = state.opponent
  const cell = spying && peakCps === undefined ? UNREPORTED_CELL : formatNumber(peakCps ?? 0)
  return `
    <section class="espionage-section">
      <h3 class="espionage-heading">Enemy Activity</h3>
      <table class="espionage-table">
        <tbody>
          <tr>
            <td class="espionage-res-name">🖱️ Max CPS</td>
            <td class="espionage-res-value">${cell}</td>
          </tr>
        </tbody>
      </table>
    </section>
  `
}

/**
 * The perks the opponent took before the round, unlocked via
 * `accessEnemyData: perks` — the only way to learn them, since the pick screen
 * shows that the opponent is ready but never what they chose.
 */
function renderPerks(state: Readonly<GameState>, flavor: ModeFlavor, spying: boolean): string {
  const perks = state.opponent.perks ?? []
  const body =
    perks.length === 0
      ? `<p class="espionage-feed-empty">${spying && !state.opponent.perks ? 'Not in the last report.' : 'No perks.'}</p>`
      : `<table class="espionage-table"><tbody>${perks
          .map((id) => {
            const perk = getPerkFlavor(flavor, id)
            return `
              <tr>
                <td class="espionage-res-name">${escapeAttr(perk.icon)} ${escapeAttr(perk.name)}</td>
              </tr>`
          })
          .join('')}</tbody></table>`
  return `
    <section class="espionage-section">
      <h3 class="espionage-heading">Enemy Perks</h3>
      ${body}
    </section>
  `
}

/**
 * The feed row's text for one purchase, gated by how much intel the viewer has
 * unlocked. The server only sends the fields each tier permits, so we render the
 * most specific form the event carries:
 * - `id` present → the named item (resolved to icon/name via the flavor), from
 *   `purchaseUpgradeId` / `purchaseGeneratorId`.
 * - `kind` only → "an upgrade" / "a generator", from `purchaseKind`.
 * - neither → generic "made a purchase", the base `purchases` tier.
 */
function purchaseLabel(p: PurchaseEvent, flavor: ModeFlavor): string {
  if (p.kind && p.id) {
    const [icon, name] =
      p.kind === 'upgrade'
        ? [getUpgradeIcon(flavor, p.id), getUpgradeName(flavor, p.id)]
        : [getGeneratorIcon(flavor, p.id), getGeneratorName(flavor, p.id)]
    return `🛒 Enemy bought ${icon} ${name}`
  }
  if (p.kind) return `🛒 Enemy bought ${p.kind === 'upgrade' ? 'an upgrade' : 'a generator'}`
  return `🛒 Enemy made a purchase`
}

/**
 * Feed of the opponent's recent purchases, unlocked via `accessEnemyData:
 * purchases` (base). Each row is stamped with the round time, newest first. How
 * much each row says depends on the deeper intel tiers the viewer has unlocked
 * (kind, then the specific upgrade/generator) — see {@link purchaseLabel}.
 */
function renderPurchases(state: Readonly<GameState>, flavor: ModeFlavor): string {
  const purchases = state.opponentPurchaseFeed
  const body =
    purchases.length === 0
      ? `<p class="espionage-feed-empty">No purchases observed yet.</p>`
      : purchases
          .slice()
          .reverse()
          .map(
            (p) => `
              <li class="espionage-feed-item">
                <span class="espionage-feed-time">${formatTime(p.t)}</span>
                <span class="espionage-feed-text">${purchaseLabel(p, flavor)}</span>
              </li>
            `,
          )
          .join('')
  return `
    <section class="espionage-section">
      <h3 class="espionage-heading">Recent Purchases</h3>
      <ul class="espionage-feed">${body}</ul>
    </section>
  `
}

function renderEspionage(state: Readonly<GameState>): string {
  if (!state.mode) return ''
  const modeDef = getModeDefinition(state.mode)
  // In the mode's declared order, keep resources the viewer has any intel on.
  const rows: ResourceIntel[] = modeDef.resources
    .map((key) => {
      const [amountKey, rateKey] = enemyDataKeysFor(key)
      return {
        key,
        amount: hasEnemyDataAccess(state.player, modeDef, amountKey),
        rate: hasEnemyDataAccess(state.player, modeDef, rateKey),
      }
    })
    .filter((r) => r.amount || r.rate)
  const cps = hasEnemyDataAccess(state.player, modeDef, ENEMY_DATA_CPS_KEY)
  const purchases = hasEnemyDataAccess(state.player, modeDef, ENEMY_DATA_PURCHASES_KEY)
  const perks = hasEnemyDataAccess(state.player, modeDef, ENEMY_DATA_PERKS_KEY)
  // Stockpiles and per-second rates are projected by the server into the
  // redacted opponent view — only the keys this viewer has unlocked are present
  // (the opponent's full state is never sent), so we read them directly.
  const flavor = getModeFlavor(modeDef)
  // Incoming attacks are not intel — they're reported whether or not any
  // espionage is researched, so they lead, and they survive the locked state.
  const incoming = renderIncomingDebuffs(state, flavor)
  if (rows.length === 0 && !cps && !purchases && !perks) return `${incoming}${renderLocked()}`
  const spying = modeDef.spying !== undefined
  const spy = modeDef.spying ? renderSpy(state, flavor, modeDef.spying) : ''
  if (spying && state.opponent.reportAtSec === undefined) return `${incoming}${spy}`
  const resources =
    rows.length > 0 ? renderResources(state, flavor, rows, state.opponent.rates, spying) : ''
  return `${incoming}${spy}${resources}${cps ? renderActivity(state, spying) : ''}${perks ? renderPerks(state, flavor, spying) : ''}${purchases ? renderPurchases(state, flavor) : ''}`
}

// ─── Espionage Panel ─────────────────────────────────────────────────

/**
 * Espionage panel — surfaces opponent intel the viewer has unlocked via
 * `accessEnemyData` effects. The server sends only what is unlocked: live, or in
 * a mode with spies as the last report, with a button to send the next. Panel visibility itself is still gated by a `panelUnlock`
 * upgrade targeting `'espionage'`; see `getModeUI`.
 */
export const espionagePanel: Panel = {
  id: 'espionage',
  label: 'Espionage',
  icon: '🕵️',

  render(container, state) {
    const html = renderEspionage(state)
    prevHtml = html
    container.innerHTML = `<div class="espionage-list" id="espionage-list">${html}</div>`
  },

  bind() {
    const list = document.getElementById('espionage-list')
    if (!list || list.dataset.delegated) return
    list.dataset.delegated = 'true'
    list.addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('.spy-btn')
      if (btn && !btn.disabled) doSendSpy()
    })
  },

  update(state) {
    const html = renderEspionage(state)
    if (html === prevHtml) return
    prevHtml = html
    const list = document.getElementById('espionage-list')
    if (list) patchChildren(list, html, 'data-section')
  },
}
