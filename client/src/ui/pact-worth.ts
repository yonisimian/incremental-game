import { getResourceIcon } from '@game/shared'
import type { ModeDefinition, ModeFlavor, Modifier, PactCondition } from '@game/shared'
import type { GameState } from '../game.js'
import { formatDecimal, formatMultiplier, formatNumber, formatSec } from './format-number.js'
import { modifierTargetLabel } from './modifier-label.js'

// What a pact is worth, in words — shared by the relations panel's cards and
// the data panel's pact rows, so the two can never describe a treaty apart.

/**
 * One resolved bonus as a "worth now" line — `+12% 🪵 production`, `+0.4 per
 * click`. A multiplicative bonus reads as the percentage over 1 (its `cap` is
 * authored in the same terms), an increased one as its fraction in percent, an
 * additive one as the flat amount.
 */
export function pactWorthText(m: Modifier, modeDef: ModeDefinition, flavor: ModeFlavor): string {
  const amount =
    m.stage === 'multiplicative'
      ? `+${formatDecimal((m.value - 1) * 100, 1)}%`
      : m.stage === 'increased'
        ? `+${formatDecimal(m.value * 100, 1)}%`
        : `+${formatMultiplier(m.value)}`
  return `${amount} ${modifierTargetLabel(m.field, modeDef, flavor)}`
}

/**
 * The discount lines for one pact — `−25% on 3 upgrades the enemy already
 * owns` — from the stamped cost factors tagged with it. Entities are counted
 * per scope; a growth-only discount reads as such, since the price the card
 * quotes only moves at the next level.
 */
export function pactDiscountTexts(state: Readonly<GameState>, pactId: string): string[] {
  const mine = (state.player.pactCostFactors ?? []).filter((f) => f.pact === pactId)
  const lines: string[] = []
  for (const scope of ['upgrade', 'generator'] as const) {
    const entries = mine.filter((f) => f.scope === scope)
    if (entries.length === 0) continue
    const what = `${entries.length} ${scope}${entries.length === 1 ? '' : 's'} the enemy already owns`
    // Every entry of one pact carries the same authored factors, so the first
    // speaks for all of them.
    const [first] = entries
    if (first.costFactor !== undefined && first.costFactor !== 1)
      lines.push(`−${formatDecimal((1 - first.costFactor) * 100, 1)}% on ${what}`)
    if (first.scalingFactor !== undefined && first.scalingFactor !== 1)
      lines.push(`−${formatDecimal((1 - first.scalingFactor) * 100, 1)}% price growth on ${what}`)
  }
  return lines
}

/** A conditional pact's terms, as the player reads them: "If the enemy spends 10K 🪵 within 10s". */
export function pactConditionText(condition: PactCondition, flavor: ModeFlavor): string {
  const { resource, amount, withinSec } = condition
  return `If the enemy spends ${formatNumber(amount)} ${getResourceIcon(flavor, resource)} within ${formatSec(withinSec)}`
}
