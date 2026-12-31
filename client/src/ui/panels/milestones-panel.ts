import type { Panel } from '../panels.js'
import type { GameState } from '../../game.js'
import { doClaimMilestone } from '../../game.js'
import {
  getGeneratorName,
  getMilestoneFlavor,
  getModeDefinition,
  getModeFlavor,
  getResourceIcon,
  getUpgradeName,
  milestoneBlockReason,
  milestoneProgress,
  readGameSec,
} from '@game/shared'
import type {
  Grant,
  MilestoneCondition,
  MilestoneDefinition,
  ModeDefinition,
  ModeFlavor,
} from '@game/shared'
import { countdownSpan } from '../counters.js'
import { formatNumber } from '../format-number.js'
import { patchChildren } from '../patch-dom.js'

/** Cache of last rendered HTML to avoid unnecessary DOM churn on update(). */
let prevHtml = ''

/**
 * A condition as the card states it, from the data and the flavor's names, so
 * the text can't drift from the numbers: "Earn 1,000 🪵", "Own 50 generators",
 * "Own 10 levels of First Generation", "Launch 20 attacks".
 */
function milestoneConditionText(flavor: ModeFlavor, condition: MilestoneCondition): string {
  const n = formatNumber(condition.type === 'earned' ? condition.amount : condition.count)
  switch (condition.type) {
    case 'earned':
      return `Earn ${n} ${getResourceIcon(flavor, condition.resource)}`
    case 'generators':
      return condition.generator === undefined
        ? `Own ${n} generators`
        : `Own ${n} ${getGeneratorName(flavor, condition.generator)}`
    case 'upgrades':
      return condition.upgrade === undefined
        ? `Own ${n} upgrade levels`
        : `Own ${n} levels of ${getUpgradeName(flavor, condition.upgrade)}`
    case 'clicks':
      return `Click ${n} times`
    case 'attacks':
      return `Launch ${n} attacks`
    case 'generatorsBought':
      return condition.generator === undefined
        ? `Buy ${n} generators`
        : `Buy ${n} ${getGeneratorName(flavor, condition.generator)}`
    case 'upgradesBought':
      return condition.upgrade === undefined
        ? `Buy ${n} upgrade levels`
        : `Buy ${n} levels of ${getUpgradeName(flavor, condition.upgrade)}`
  }
}

/** A grant as the card states it: "+40 🪵 · +1 Woodcutter · +1 level of Sharp Axe". */
function grantText(flavor: ModeFlavor, grant: Grant): string {
  const parts = [
    ...Object.entries(grant.resources ?? {}).map(
      ([key, amount]) => `+${formatNumber(amount)} ${getResourceIcon(flavor, key)}`,
    ),
    ...Object.entries(grant.generators ?? {}).map(
      ([key, count]) => `+${formatNumber(count)} ${getGeneratorName(flavor, key)}`,
    ),
    ...Object.entries(grant.upgrades ?? {}).map(
      ([key, count]) =>
        `+${formatNumber(count)} level${count === 1 ? '' : 's'} of ${getUpgradeName(flavor, key)}`,
    ),
  ]
  return parts.join(' · ')
}

/**
 * Where a milestone stands for the player, which picks the card's look:
 * `claimed`, `ready` to claim, `checking` (a race met, not yet settled by the
 * server), `lost` (a race the opponent met first), `expired` (a timed one past
 * its deadline), or `open`.
 */
type CardState = 'claimed' | 'ready' | 'checking' | 'lost' | 'expired' | 'open'

function cardState(state: Readonly<GameState>, modeDef: ModeDefinition, id: string): CardState {
  switch (milestoneBlockReason(state.player, id, modeDef)) {
    case null:
      return 'ready'
    case 'claimed':
      return 'claimed'
    case 'not-reserved':
      return 'checking'
    case 'lost':
      return 'lost'
    case 'expired':
      return 'expired'
    default:
      return 'open'
  }
}

/**
 * The tag beside a race or timed card's name: "Race", "Won — claim it" or
 * "Taken by the opponent" for a race; the time left, or "Expired", for a timed
 * one. None on a regular milestone, or once claimed.
 */
function milestoneTag(
  state: Readonly<GameState>,
  milestone: MilestoneDefinition,
  card: CardState,
): string {
  if (card === 'claimed') return ''
  if (milestone.type === 'race') {
    const text =
      card === 'lost' ? 'Taken by the opponent' : card === 'ready' ? 'Won — claim it' : '🏁 Race'
    return `<span class="milestone-tag">${text}</span>`
  }
  if (milestone.type === 'timed' && milestone.untilSec !== undefined) {
    const text =
      card === 'expired'
        ? 'Expired'
        : countdownSpan(
            { template: '⏱ {duration} left', untilSec: milestone.untilSec },
            readGameSec(state.player),
          )
    return `<span class="milestone-tag">${text}</span>`
  }
  return ''
}

/**
 * One milestone card: icon, name, condition, progress toward it, the reward,
 * and a Claim button that is enabled once it can be claimed. A claimed card
 * shows ✓ in place of the button and dims; a lost race or a passed deadline
 * shows ✗ and dims. A race met but not settled yet reads "Checking…" until the
 * next snapshot says won or lost.
 */
function renderMilestone(
  state: Readonly<GameState>,
  modeDef: ModeDefinition,
  flavor: ModeFlavor,
  milestone: MilestoneDefinition,
): string {
  const { name, icon, description } = getMilestoneFlavor(flavor, milestone.id)
  const card = cardState(state, modeDef, milestone.id)
  const claimed = card === 'claimed'
  const { current, target } = milestoneProgress(state.player, milestone)
  const shown = Math.min(current, target)
  const percent = claimed ? 100 : Math.floor((shown / target) * 100)
  const action = claimed
    ? '<span class="milestone-claimed" aria-label="Claimed">✓</span>'
    : card === 'lost' || card === 'expired'
      ? '<span class="milestone-missed" aria-label="Missed">✗</span>'
      : `<button class="milestone-claim" type="button"${card === 'ready' ? '' : ' disabled'}>${card === 'checking' ? 'Checking…' : 'Claim'}</button>`
  const grant = milestone.reward.grant ? grantText(flavor, milestone.reward.grant) : ''
  return `
    <li class="milestone-item${card === 'claimed' ? ' claimed' : card === 'ready' ? ' ready' : card === 'lost' ? ' lost' : card === 'expired' ? ' expired' : ''}" data-milestone="${milestone.id}">
      <span class="milestone-icon">${icon}</span>
      <span class="milestone-name">${name}${milestoneTag(state, milestone, card)}</span>
      <span class="milestone-condition">${milestoneConditionText(flavor, milestone.condition)}</span>
      <span class="milestone-progress">
        <span class="milestone-bar"><span class="milestone-bar-fill" style="width: ${percent}%"></span></span>
        <span class="milestone-count">${formatNumber(claimed ? target : shown)} / ${formatNumber(target)}</span>
      </span>
      ${description ? `<span class="milestone-reward">${description}</span>` : ''}
      ${grant ? `<span class="milestone-reward milestone-grant">${grant}</span>` : ''}
      ${action}
    </li>
  `
}

function renderMilestones(state: Readonly<GameState>): string {
  if (!state.mode) return ''
  const modeDef = getModeDefinition(state.mode)
  const flavor = getModeFlavor(modeDef)
  return (modeDef.milestones ?? []).map((m) => renderMilestone(state, modeDef, flavor, m)).join('')
}

/**
 * Milestones panel — one card per milestone in the mode, in authored order. A
 * card's reward is claimed by hand once its condition is met
 * (`doClaimMilestone`); nothing is claimed automatically. Only placed in a
 * mode that has milestones (see `getModeUI`).
 */
export const milestonesPanel: Panel = {
  id: 'milestones',
  label: 'Milestones',
  icon: '🏆',

  render(container, state) {
    const html = renderMilestones(state)
    prevHtml = html
    container.innerHTML = `<ul class="milestone-list" id="milestone-list">${html}</ul>`
  },

  bind() {
    const list = document.getElementById('milestone-list')
    if (!list || list.dataset.delegated) return
    list.dataset.delegated = 'true'
    list.addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('.milestone-claim')
      if (!btn || btn.disabled) return
      const id = btn.closest<HTMLElement>('.milestone-item[data-milestone]')?.dataset.milestone
      if (id) doClaimMilestone(id)
    })
  },

  update(state) {
    const html = renderMilestones(state)
    if (html === prevHtml) return
    prevHtml = html
    const list = document.getElementById('milestone-list')
    if (list) patchChildren(list, html, 'data-milestone')
  },
}
