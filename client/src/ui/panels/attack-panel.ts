import type { Panel } from '../panels.js'
import type { GameState } from '../../game.js'
import { doActivateAttack, getState } from '../../game.js'
import {
  ATTACK_SCALE_STEP,
  attackBlockReason,
  attackLimit,
  attackScale,
  slotCostOf,
  attackSlotsHeld,
  collectAttackParams,
  getAttackCooldownSec,
  getAttackDescription,
  getAttackDurationSec,
  getAttackIcon,
  getAttackName,
  getAttackPrepareCost,
  getAttackPrepareTimeSec,
  getModeDefinition,
  getModeFlavor,
  getResourceIcon,
  isAttackKindCapped,
  openWindowScale,
  readGameSec,
  stampedScale,
  unlockedAttacks,
} from '@game/shared'
import type {
  AttackBlockReason,
  AttackDefinition,
  AttackKind,
  AttackParams,
  ModeDefinition,
  ModeFlavor,
} from '@game/shared'
import { formatMultiplier, formatNumber } from '../format-number.js'
import { counterAttr, countdownSpan, coversAttr } from '../counters.js'
import { patchChildren } from '../patch-dom.js'
import { renderSlotCostBadge, renderSlotsBadge, renderTimingChips } from '../components.js'
import type { TimingChip } from '../components.js'
import { escapeAttr, formatCostSum } from '../helpers.js'
import { attackLifecycle } from '../lifecycle.js'

/** Cache of last rendered HTML to avoid unnecessary DOM churn on update(). */
let prevHtml = ''

/**
 * The scale picked on each scalable attack's slider, by attack id. Kept between
 * strikes and rounds, as a preference; `attackScale` holds it to the attack's
 * own range wherever it is read.
 */
const pickedScale = new Map<string, number>()

/** The scale the card shows: the thrown one while it is in flight or in force, else the picked one. */
function shownScale(
  state: Readonly<GameState>,
  def: AttackDefinition,
  reason: AttackBlockReason | null,
): number {
  if (reason === 'already-preparing')
    return stampedScale(state.player.pendingAttacks.find((p) => p.attack === def.id))
  if (reason === 'already-active') return openWindowScale(state.player, def.id)
  return attackScale(def, pickedScale.get(def.id))
}

/**
 * The slider that picks how hard to throw a scalable attack, or nothing for
 * the others. Everything else on the card (price, power, timings) is quoted at
 * the scale it shows. Locked while a strike is in flight or its window is open.
 */
function renderScale(def: AttackDefinition, name: string, scale: number, locked: boolean): string {
  if (!def.scaling) return ''
  return `
      <label class="attack-scale">
        <span class="attack-scale-label">Force ×${formatMultiplier(scale)}</span>
        <input type="range" class="attack-scale-input" data-attack-scale="${def.id}" aria-label="${escapeAttr(name)} force" min="1" max="${def.scaling.max}" step="${ATTACK_SCALE_STEP}" value="${scale}"${locked ? ' disabled' : ''}>
      </label>`
}

/** Placeholder shown until the viewer unlocks an attack via an `unlockAttack` upgrade. */
function renderLocked(): string {
  return `
    <div class="panel-placeholder">
      <span class="placeholder-icon">⚔️</span>
      <p>No attacks unlocked yet — research the attack tree to unlock one.</p>
    </div>
  `
}

/**
 * The prepare cost of an active attack, formatted with resource icons — at the
 * price the viewer actually pays, `attackStat` discounts included.
 */
function renderCost(flavor: ModeFlavor, def: AttackDefinition, params: AttackParams): string {
  const cost = formatCostSum(getAttackPrepareCost(def, params), flavor)
  return cost === '' ? '' : `<span class="attack-cost">${cost}</span>`
}

/**
 * The prepare cost of an unaffordable attack as `held/needed` per currency, so
 * the player sees the shortfall. The held amounts climb every frame with the
 * resource counters, and a currency is marked `data-met` once it is covered
 * (see `counterAttr`, `coversAttr`). The button itself stays disabled until a
 * snapshot says the attack is affordable: gating comes from state.
 */
function renderShortfall(
  resources: Readonly<Record<string, number>>,
  flavor: ModeFlavor,
  def: AttackDefinition,
  params: AttackParams,
): string {
  const parts = Object.entries(getAttackPrepareCost(def, params))
    .map(([res, amt]) => {
      const held = resources[res] ?? 0
      const icon = getResourceIcon(flavor, res)
      return `<span class="attack-cost-part"${coversAttr(res, amt, held)}><span${counterAttr('own', res)}>${formatNumber(held)}</span>/${formatNumber(amt)} ${icon}</span>`
    })
    .join(' + ')
  return `<span class="attack-status attack-status--blocked">${parts}</span>`
}

/**
 * The attack's power, where owned `attackStat` upgrades have moved it off the
 * authored `1`.
 *
 * The authored description keeps describing the attack's shape ("Steal 10% of the
 * enemy's wood"); this line carries what the multiplier makes of it, so a card
 * can't read as though the upgrade did nothing. `prepareCost` is deliberately
 * absent — the cost row above already quotes the discounted price — and so are
 * the timings, which the chips below quote (see `renderTimings`).
 *
 * This is the only stat a **passive** attack shows: it is never activated, so
 * it has neither a prepare cost nor any timing (`validateModeDefinition` forbids
 * it from declaring one, and forbids an `attackStat` from moving one on it).
 */
function renderStats(params: AttackParams): string {
  if (params.power === 1) return ''
  return `<span class="attack-stats">Power ×${formatMultiplier(params.power)}</span>`
}

/**
 * An active attack's timings as chips: the prepare delay, the debuff window
 * (only for an attack that opens one) and the cooldown (only for an attack that
 * rests), at the seconds owned `attackStat` upgrades resolve them to — an
 * `offset` stat shifts them in seconds, which no factor could say. A timing an
 * upgrade moved is marked as changed. An instant strike (no delay, authored or
 * resolved) quotes no prepare time.
 */
function renderTimings(def: AttackDefinition, params: AttackParams): string {
  const chips: TimingChip[] = []
  const prepare = getAttackPrepareTimeSec(def, params)
  const authoredPrepare = def.prepareTimeSec ?? 0
  if (prepare > 0 || authoredPrepare > 0)
    chips.push({ kind: 'prepare', sec: prepare, baseSec: authoredPrepare })
  if (def.durationSec !== undefined)
    chips.push({
      kind: 'duration',
      sec: getAttackDurationSec(def, params),
      baseSec: def.durationSec,
    })
  if (def.cooldownSec !== undefined)
    chips.push({
      kind: 'cooldown',
      sec: getAttackCooldownSec(def, params),
      baseSec: def.cooldownSec,
    })
  return renderTimingChips(chips)
}

/** The attack's slot-cost badge (see `renderSlotCostBadge`). */
function renderSlotCost(modeDef: ModeDefinition, def: AttackDefinition): string {
  return renderSlotCostBadge(slotCostOf(def), def.kind, isAttackKindCapped(modeDef, def.kind))
}

/** Short label describing why an active attack can't be activated right now. */
function blockLabel(reason: AttackBlockReason): string {
  switch (reason) {
    case 'no-effects':
      return 'No effect yet'
    // `unaffordable` is rendered as a shortfall, and `already-active`,
    // `already-preparing` and `cooling-down` as countdowns, by the caller.
    default:
      return ''
  }
}

/**
 * One active-attack card: a clickable button showing cost, state, or countdown.
 * The status line has five states, checked in lifecycle order — preparing
 * (strike pending), active (debuff window open), cooling down (the rest after
 * the attack finished), blocked, or the price. Below it, the attack's timings
 * always show as chips, so its prepare time, window and rest can be weighed
 * before paying — the live countdown above says where in them it is.
 */
function renderActiveAttack(
  state: Readonly<GameState>,
  flavor: ModeFlavor,
  modeDef: ModeDefinition,
  id: string,
): string {
  const desc = getAttackDescription(flavor, id)
  const def = modeDef.attacks.find((a) => a.id === id)
  if (!def) return ''
  const gameSec = readGameSec(state.player)
  const picked = attackScale(def, pickedScale.get(id))
  const pickedParams = collectAttackParams(state.player, modeDef, id, picked)
  const reason = attackBlockReason(state.player, id, modeDef, pickedParams)
  const scale = shownScale(state, def, reason)
  const params =
    scale === picked ? pickedParams : collectAttackParams(state.player, modeDef, id, scale)
  const life = attackLifecycle(state.player, id, reason)
  const phase = life?.phase
  const disabled = reason !== null
  // Class names spelled out per phase (not built from it) so lint:css sees them.
  const status = life
    ? `<span class="attack-status ${phase === 'preparing' ? 'attack-status--preparing' : phase === 'active' ? 'attack-status--active' : 'attack-status--cooling'}">${countdownSpan(life, gameSec)}</span>`
    : reason === 'unaffordable'
      ? renderShortfall(state.player.resources, flavor, def, params)
      : reason
        ? `<span class="attack-status attack-status--blocked">${blockLabel(reason)}</span>`
        : renderCost(flavor, def, params)
  return `
    <li class="attack-item" data-attack="${id}">
      <button class="attack-btn${phase === 'preparing' ? ' preparing' : phase === 'active' ? ' active' : phase === 'cooling' ? ' cooling' : ''}" type="button"${disabled ? ' disabled' : ''}>
        <span class="attack-icon">${getAttackIcon(flavor, id)}</span>
        <span class="attack-name">${getAttackName(flavor, id)}${renderSlotCost(modeDef, def)}</span>
        ${desc ? `<span class="attack-desc">${desc}</span>` : ''}
        ${status}
        ${renderStats(params)}
        ${renderTimings(def, params)}
      </button>
      ${renderScale(def, getAttackName(flavor, id), scale, phase === 'preparing' || phase === 'active')}
    </li>
  `
}

/**
 * One passive-attack card: always-on, so shown as a non-interactive info card.
 * A passive attack has no cost or timing to quote, but its debuff is scaled by
 * `power` just like a strike is — so the derived line belongs here too, carrying
 * that one stat.
 */
function renderPassiveAttack(
  state: Readonly<GameState>,
  flavor: ModeFlavor,
  modeDef: ModeDefinition,
  id: string,
): string {
  const desc = getAttackDescription(flavor, id)
  const def = modeDef.attacks.find((a) => a.id === id)
  if (!def) return ''
  return `
    <li class="attack-item">
      <button class="attack-btn" type="button" disabled>
        <span class="attack-icon">${getAttackIcon(flavor, id)}</span>
        <span class="attack-name">${getAttackName(flavor, id)}${renderSlotCost(modeDef, def)}</span>
        ${desc ? `<span class="attack-desc">${desc}</span>` : ''}
        ${renderStats(collectAttackParams(state.player, modeDef, id))}
      </button>
    </li>
  `
}

/** The `held / limit` badge for one kind's heading, or nothing for an uncapped kind. */
function renderSlots(
  state: Readonly<GameState>,
  modeDef: ModeDefinition,
  kind: AttackKind,
): string {
  return renderSlotsBadge(
    attackSlotsHeld(state.player, modeDef, kind),
    attackLimit(state.player, modeDef, kind),
    'attack-slots',
  )
}

function renderSection(heading: string, slots: string, items: string): string {
  return `
    <section class="attack-section">
      <h3 class="attack-heading">${heading}${slots}</h3>
      <ul class="attack-list">${items}</ul>
    </section>
  `
}

function renderAttack(state: Readonly<GameState>): string {
  if (!state.mode) return ''
  const modeDef = getModeDefinition(state.mode)
  const unlocked = unlockedAttacks(state.player, modeDef)
  if (unlocked.length === 0) return renderLocked()

  // Split unlocked attacks into their kinds so each renders in its own block.
  const kindOf = new Map(modeDef.attacks.map((a) => [a.id, a.kind]))
  const active = unlocked.filter((id) => kindOf.get(id) === 'active')
  const passive = unlocked.filter((id) => kindOf.get(id) === 'passive')

  const flavor = getModeFlavor(modeDef)
  const activeItems = active.map((id) => renderActiveAttack(state, flavor, modeDef, id)).join('')
  const passiveItems = passive.map((id) => renderPassiveAttack(state, flavor, modeDef, id)).join('')
  return `
    ${active.length > 0 ? renderSection('Active', renderSlots(state, modeDef, 'active'), activeItems) : ''}
    ${passive.length > 0 ? renderSection('Passive', renderSlots(state, modeDef, 'passive'), passiveItems) : ''}
  `
}

/**
 * Attack panel — lists attacks the viewer has unlocked via `unlockAttack`
 * effects. The panel tab itself is gated by a `panelUnlock` upgrade targeting
 * its id (`'attack'`); see `getModeUI`. Individual attacks are hidden until an
 * owning upgrade unlocks them (`isAttackUnlocked`). Active attacks are clickable
 * (pay a prepare cost, then strike after a delay); passive ones are always-on.
 */
export const attackPanel: Panel = {
  id: 'attack',
  label: 'Attack',
  icon: '⚔️',

  render(container, state) {
    const html = renderAttack(state)
    prevHtml = html
    container.innerHTML = `<div class="attack-content" id="attack-content">${html}</div>`
  },

  bind() {
    const content = document.getElementById('attack-content')
    if (!content || content.dataset.delegated) return
    content.dataset.delegated = 'true'
    content.addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('.attack-btn')
      if (!btn || btn.disabled) return
      const item = btn.closest<HTMLElement>('.attack-item[data-attack]')
      const id = item?.dataset.attack
      if (id) doActivateAttack(id, pickedScale.get(id))
    })
    content.addEventListener('input', (e) => {
      const slider = (e.target as HTMLElement).closest<HTMLInputElement>('[data-attack-scale]')
      if (!slider?.dataset.attackScale) return
      pickedScale.set(slider.dataset.attackScale, slider.valueAsNumber)
      attackPanel.update?.(getState())
    })
  },

  update(state) {
    const html = renderAttack(state)
    if (html === prevHtml) return
    prevHtml = html
    const content = document.getElementById('attack-content')
    if (content) patchChildren(content, html, 'data-attack')
  },
}
