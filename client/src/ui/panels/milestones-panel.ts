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
  isMilestoneClaimed,
  milestoneProgress,
} from '@game/shared'
import type { MilestoneCondition, MilestoneDefinition, ModeFlavor } from '@game/shared'
import { formatNumber } from '../format-number.js'
import { patchChildren } from '../patch-dom.js'

/** Cache of last rendered HTML to avoid unnecessary DOM churn on update(). */
let prevHtml = ''

/**
 * A condition as the card states it, from the data and the flavor's names, so
 * the text can't drift from the numbers: "Earn 1,000 🪵", "Own 50 generators",
 * "Own 10 levels of First Generation".
 */
function milestoneConditionText(flavor: ModeFlavor, condition: MilestoneCondition): string {
  switch (condition.type) {
    case 'earned':
      return `Earn ${formatNumber(condition.amount)} ${getResourceIcon(flavor, condition.resource)}`
    case 'generators':
      return condition.generator === undefined
        ? `Own ${formatNumber(condition.count)} generators`
        : `Own ${formatNumber(condition.count)} ${getGeneratorName(flavor, condition.generator)}`
    case 'upgrades':
      return condition.upgrade === undefined
        ? `Own ${formatNumber(condition.count)} upgrade levels`
        : `Own ${formatNumber(condition.count)} levels of ${getUpgradeName(flavor, condition.upgrade)}`
  }
}

/**
 * One milestone card: icon, name, condition, progress toward it, the reward,
 * and a Claim button that is enabled once the condition is met. A claimed card
 * shows ✓ in place of the button and dims.
 */
function renderMilestone(
  state: Readonly<GameState>,
  flavor: ModeFlavor,
  milestone: MilestoneDefinition,
): string {
  const { name, icon, description } = getMilestoneFlavor(flavor, milestone.id)
  const claimed = isMilestoneClaimed(state.player, milestone.id)
  const { current, target } = milestoneProgress(state.player, milestone)
  const reached = current >= target
  const shown = Math.min(current, target)
  const percent = claimed ? 100 : Math.floor((shown / target) * 100)
  const action = claimed
    ? '<span class="milestone-claimed" aria-label="Claimed">✓</span>'
    : `<button class="milestone-claim" type="button"${reached ? '' : ' disabled'}>Claim</button>`
  return `
    <li class="milestone-item${claimed ? ' claimed' : reached ? ' ready' : ''}" data-milestone="${milestone.id}">
      <span class="milestone-icon">${icon}</span>
      <span class="milestone-name">${name}</span>
      <span class="milestone-condition">${milestoneConditionText(flavor, milestone.condition)}</span>
      <span class="milestone-progress">
        <span class="milestone-bar"><span class="milestone-bar-fill" style="width: ${percent}%"></span></span>
        <span class="milestone-count">${formatNumber(claimed ? target : shown)} / ${formatNumber(target)}</span>
      </span>
      ${description ? `<span class="milestone-reward">${description}</span>` : ''}
      ${action}
    </li>
  `
}

function renderMilestones(state: Readonly<GameState>): string {
  if (!state.mode) return ''
  const modeDef = getModeDefinition(state.mode)
  const flavor = getModeFlavor(modeDef)
  return (modeDef.milestones ?? []).map((m) => renderMilestone(state, flavor, m)).join('')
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
