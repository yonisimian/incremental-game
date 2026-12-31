import type { Panel } from '../panels.js'
import type { GameState } from '../../game.js'
import { doActivatePact } from '../../game.js'
import {
  getModeDefinition,
  getModeFlavor,
  getPactActivationCost,
  getPactDescription,
  getPactIcon,
  getPactName,
  getPactPrepareTimeSec,
  getResourceIcon,
  pactAutoClicksPerSec,
  pactBlockReason,
  isPactKindCapped,
  pactLimit,
  slotCostOf,
  pactSlotsHeld,
  readGameSec,
  runningPactWatch,
  unlockedPacts,
} from '@game/shared'
import type {
  ModeDefinition,
  ModeFlavor,
  Modifier,
  PactBonus,
  PactDefinition,
  PactKind,
} from '@game/shared'
import { formatDecimal, formatNumber } from '../format-number.js'
import { counterAttr, countdownSpan, coversAttr } from '../counters.js'
import { patchChildren } from '../patch-dom.js'
import { pactConditionText, pactDiscountTexts, pactWorthText } from '../pact-worth.js'
import { pactLifecycle } from '../lifecycle.js'
import { renderSlotCostBadge, renderSlotsBadge, renderTimingChips } from '../components.js'
import type { TimingChip } from '../components.js'

/** Cache of last rendered HTML to avoid unnecessary DOM churn on update(). */
let prevHtml = ''

/** Placeholder shown until the viewer unlocks a pact via an `unlockPact` upgrade. */
function renderLocked(): string {
  return `
    <div class="panel-placeholder">
      <span class="placeholder-icon">🤝</span>
      <p>No pacts unlocked yet — research the relations tree to unlock one.</p>
    </div>
  `
}

/** One resolved bonus as a "worth now" list item (see `pactWorthText`). */
function worthLine(m: Modifier, modeDef: ModeDefinition, flavor: ModeFlavor): string {
  return `<li class="pact-worth">${pactWorthText(m, modeDef, flavor)}</li>`
}

/** The discount list items for one pact (see `pactDiscountTexts`). */
function discountLines(state: Readonly<GameState>, pactId: string): string {
  return pactDiscountTexts(state, pactId)
    .map((line) => `<li class="pact-worth">${line}</li>`)
    .join('')
}

/** The pact's slot-cost badge (see `renderSlotCostBadge`). */
function renderSlotCost(modeDef: ModeDefinition, pact: PactDefinition): string {
  return renderSlotCostBadge(slotCostOf(pact), pact.kind, isPactKindCapped(modeDef, pact.kind))
}

/**
 * One pact card: flavor, a mutual badge, and what the treaty is worth right
 * now — the resolved bonuses the server sent for it, plus any discount stamped
 * under its name. A pact carrying effects that currently resolve to nothing
 * says so, so an unlocked treaty never looks like a dead card.
 */
function renderCard(
  state: Readonly<GameState>,
  modeDef: ModeDefinition,
  flavor: ModeFlavor,
  pact: PactDefinition,
  bonus: PactBonus | undefined,
): string {
  const desc = getPactDescription(flavor, pact.id)
  const worth = (bonus?.modifiers ?? []).map((m) => worthLine(m, modeDef, flavor)).join('')
  const discounts = discountLines(state, pact.id)
  const lines = worth + discounts
  const hasEffects = (pact.effects?.length ?? 0) > 0
  // An opponent's window reaching this player: its countdown and its gift.
  const windowLines = sharedWindowLines(state, modeDef, pact)
  const body =
    lines !== ''
      ? `${windowLines}<ul class="pact-worth-list">${lines}</ul>`
      : windowLines !== ''
        ? windowLines
        : hasEffects
          ? `<span class="pact-worth pact-worth--none">no bonus yet</span>`
          : ''
  return `
    <li class="pact-item" data-pact="${pact.id}">
      <div class="pact-card">
        <span class="pact-icon">${getPactIcon(flavor, pact.id)}</span>
        <span class="pact-name">${getPactName(flavor, pact.id)}${renderSlotCost(modeDef, pact)}${pact.mutual ? ' <span class="pact-mutual">🤝 mutual</span>' : ''}</span>
        ${desc ? `<span class="pact-desc">${desc}</span>` : ''}
        ${body}
      </div>
    </li>
  `
}

/**
 * An active pact's activation cost with resource icons; or, when the player
 * is short, `held/needed` per currency so the shortfall shows — the attack
 * card's two cost states, held amounts climbing every frame and covered
 * currencies marked `data-met` alike.
 */
function renderPactCost(
  resources: Readonly<Record<string, number>>,
  flavor: ModeFlavor,
  pact: PactDefinition,
  short: boolean,
): string {
  const entries = Object.entries(getPactActivationCost(pact))
  if (entries.length === 0) return ''
  const parts = entries
    .map(([res, amt]) => {
      const icon = getResourceIcon(flavor, res)
      if (!short) return `${formatNumber(amt)} ${icon}`
      const held = resources[res] ?? 0
      return `<span class="pact-cost-part"${coversAttr(res, amt, held)}><span${counterAttr('own', res)}>${formatNumber(held)}</span>/${formatNumber(amt)} ${icon}</span>`
    })
    .join(' + ')
  return `<span class="pact-status${short ? ' pact-status--blocked' : ''}">${parts}</span>`
}

/**
 * An active pact's timings as chips, the attack card's way: its prepare time
 * (only when it has one), how long its window stays open, and how long it rests
 * after (only for a pact that rests). No upgrade moves any of them, so none is
 * ever marked as changed.
 */
function renderPactTimings(pact: PactDefinition): string {
  const chips: TimingChip[] = []
  const prepare = getPactPrepareTimeSec(pact)
  if (prepare > 0) chips.push({ kind: 'prepare', sec: prepare })
  if (pact.durationSec !== undefined) chips.push({ kind: 'duration', sec: pact.durationSec })
  if (pact.cooldownSec !== undefined) chips.push({ kind: 'cooldown', sec: pact.cooldownSec })
  return renderTimingChips(chips)
}

/**
 * A conditional pact's terms ("If the enemy spends 10K 🪵 within 10s"), and
 * while it watches, how far the enemy has come. Nothing for any other pact.
 */
function renderCondition(
  state: Readonly<GameState>,
  flavor: ModeFlavor,
  pact: PactDefinition,
): string {
  if (!pact.condition) return ''
  const { resource, amount } = pact.condition
  const watch = runningPactWatch(state.player, pact.id)
  const progress = watch
    ? `<span class="pact-progress">${formatNumber(Math.min(watch.seen, amount))} / ${formatNumber(amount)} ${getResourceIcon(flavor, resource)} spent</span>`
    : ''
  return `<span class="pact-condition">${pactConditionText(pact.condition, flavor)}</span>${progress}`
}

/**
 * One active-pact card: a button with the attack card's lifecycle — preparing
 * (countdown to the window opening), watching (a conditional pact waiting on
 * the enemy, with their progress), active (window open: countdown plus what
 * it is worth now), cooling down (the rest after it), blocked, short of the
 * cost, or the price — with its timing chips last. A click activates it.
 */
function renderActiveCard(
  state: Readonly<GameState>,
  modeDef: ModeDefinition,
  flavor: ModeFlavor,
  pact: PactDefinition,
  bonus: PactBonus | undefined,
): string {
  const id = pact.id
  const desc = getPactDescription(flavor, id)
  const gameSec = readGameSec(state.player)
  const life = pactLifecycle(state.player, id)
  const reason = pactBlockReason(state.player, id, modeDef)
  const worth = (bonus?.modifiers ?? []).map((m) => worthLine(m, modeDef, flavor)).join('')
  const worthList =
    life?.phase === 'active' && worth ? `<ul class="pact-worth-list">${worth}</ul>` : ''
  const phase = life?.phase
  // Class names spelled out per phase (not built from it) so lint:css sees them.
  const status = life
    ? `<span class="pact-status ${phase === 'preparing' ? 'pact-status--preparing' : phase === 'watching' ? 'pact-status--watching' : phase === 'active' ? 'pact-status--active' : 'pact-status--cooling'}">${countdownSpan(life, gameSec)}</span>${worthList}`
    : reason === 'no-effects'
      ? `<span class="pact-status pact-status--blocked">No effect yet</span>`
      : renderPactCost(state.player.resources, flavor, pact, reason === 'unaffordable')
  return `
    <li class="pact-item" data-pact="${id}">
      <button class="pact-btn${phase === 'preparing' ? ' preparing' : phase === 'watching' ? ' watching' : phase === 'active' ? ' active' : phase === 'cooling' ? ' cooling' : ''}" type="button"${reason !== null ? ' disabled' : ''}>
        <span class="pact-icon">${getPactIcon(flavor, id)}</span>
        <span class="pact-name">${getPactName(flavor, id)}${renderSlotCost(modeDef, pact)}${pact.mutual ? ' <span class="pact-mutual">🤝 mutual</span>' : ''}</span>
        ${desc ? `<span class="pact-desc">${desc}</span>` : ''}
        ${renderCondition(state, flavor, pact)}
        ${status}
        ${sharedWindowLines(state, modeDef, pact, 'Enemy’s treaty active for {}s')}
        ${renderPactTimings(pact)}
      </button>
    </li>
  `
}

/**
 * What an opponent's active-pact window is doing for this player: how long it
 * stays open, and — for a pact carrying `partnerAutoClick` — the clicks it is
 * granting (or why it grants none). Shown on the shared-treaty card of a pact
 * this player has not signed, and under the status of their own active card
 * when they have (the two windows are independent, so the `template` names
 * whose this is). Empty when no window of `pact` is open on the other side.
 */
function sharedWindowLines(
  state: Readonly<GameState>,
  modeDef: ModeDefinition,
  pact: PactDefinition,
  template = 'Active for {}s',
): string {
  const window = state.opponentPactWindows.find((w) => w.pact === pact.id)
  if (!window) return ''
  const gameSec = readGameSec(state.player)
  const lines = [
    `<span class="pact-status pact-status--active">${countdownSpan({ template, untilSec: window.expiresAtSec }, gameSec)}</span>`,
  ]
  // Judged by what the treaty's effects output, not by their names.
  const gifts = pactAutoClicksPerSec(pact, state.player, modeDef) > 0
  if (gifts)
    lines.push(
      state.incomingAutoClicksPerSec > 0
        ? `<span class="pact-worth">+${formatDecimal(state.incomingAutoClicksPerSec, 1)} clicks/s for you</span>`
        : `<span class="pact-worth pact-worth--none">free clicks — unlock clicking to use them</span>`,
    )
  return lines.join('')
}

/** The `held / limit` badge for one kind's heading, or nothing for an uncapped kind. */
function renderSlots(state: Readonly<GameState>, modeDef: ModeDefinition, kind: PactKind): string {
  return renderSlotsBadge(
    pactSlotsHeld(state.player, modeDef, kind),
    pactLimit(state.player, modeDef, kind),
    'pact-slots',
  )
}

/** `(heading, slots, items)` — the attack panel's order, so the two never drift. */
function renderSection(heading: string, slots: string, items: string): string {
  return `
    <section class="pact-section">
      <h3 class="pact-heading">${heading}${slots}</h3>
      <ul class="pact-list">${items}</ul>
    </section>
  `
}

/** The opponent's treaties that reach this player — styled apart, since they were not this player's choice. */
function renderSharedSection(items: string): string {
  return `
    <section class="pact-section pact-shared">
      <h3 class="pact-heading">Shared treaties</h3>
      <ul class="pact-list">${items}</ul>
    </section>
  `
}

function renderRelations(state: Readonly<GameState>): string {
  if (!state.mode) return ''
  const modeDef = getModeDefinition(state.mode)
  const unlocked = unlockedPacts(state.player, modeDef)
  const shared = state.opponentPacts
  if (unlocked.length === 0 && shared.length === 0) return renderLocked()

  const pactById = new Map(modeDef.pacts.map((p) => [p.id, p]))
  const bonusById = new Map(state.pactBonuses.map((b) => [b.pact, b]))
  const active = unlocked.filter((id) => pactById.get(id)?.kind === 'active')
  const passive = unlocked.filter((id) => pactById.get(id)?.kind === 'passive')

  const flavor = getModeFlavor(modeDef)
  const card = (id: string): string => {
    const pact = pactById.get(id)
    return pact ? renderCard(state, modeDef, flavor, pact, bonusById.get(id)) : ''
  }
  const activeCard = (id: string): string => {
    const pact = pactById.get(id)
    return pact ? renderActiveCard(state, modeDef, flavor, pact, bonusById.get(id)) : ''
  }
  // The opponent's treaties that reach this player get a shared card — unless
  // this player has also signed the pact, whose own card then carries the
  // worth (passive) or the enemy's open window (active) instead.
  const sharedOnly = shared.filter((id) => !unlocked.includes(id))
  return `
    ${active.length > 0 ? renderSection('Active', renderSlots(state, modeDef, 'active'), active.map(activeCard).join('')) : ''}
    ${passive.length > 0 ? renderSection('Passive', renderSlots(state, modeDef, 'passive'), passive.map(card).join('')) : ''}
    ${sharedOnly.length > 0 ? renderSharedSection(sharedOnly.map(card).join('')) : ''}
  `
}

/**
 * International Relationship panel — lists pacts the viewer has unlocked via
 * `unlockPact` effects, with what each is worth right now (active pacts as
 * buttons that activate them), plus the opponent's treaties that reach the
 * viewer — mutual ones, and open windows carrying a gift. The panel tab itself is
 * gated by a `panelUnlock` upgrade targeting its id
 * (`'international-relationship'`); see `getModeUI`. Individual pacts are
 * hidden until an owning upgrade unlocks them (`isPactUnlocked`).
 */
export const internationalRelationshipPanel: Panel = {
  id: 'international-relationship',
  label: 'Relations',
  icon: '🤝',

  render(container, state) {
    const html = renderRelations(state)
    prevHtml = html
    container.innerHTML = `<div class="pact-content" id="pact-content">${html}</div>`
  },

  bind() {
    const content = document.getElementById('pact-content')
    if (!content || content.dataset.delegated) return
    content.dataset.delegated = 'true'
    content.addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('.pact-btn')
      if (!btn || btn.disabled) return
      const id = btn.closest<HTMLElement>('.pact-item[data-pact]')?.dataset.pact
      if (id) doActivatePact(id)
    })
  },

  update(state) {
    const html = renderRelations(state)
    if (html === prevHtml) return
    prevHtml = html
    const content = document.getElementById('pact-content')
    if (content) patchChildren(content, html, 'data-pact')
  },
}
