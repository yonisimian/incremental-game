import {
  conditionTarget,
  getGeneratorName,
  getResourceIcon,
  getUpgradeName,
  type Condition,
  type ModeFlavor,
} from '@game/shared'
import { formatNumber } from './format-number.js'

/**
 * A condition as a card or panel states it, from the data and the flavor's names, so
 * the text can't drift from the numbers: "Earn 1,000 🪵", "Own 50 generators",
 * "Own 10 levels of First Generation", "Launch 20 attacks".
 */
export function conditionText(flavor: ModeFlavor, condition: Condition): string {
  const n = formatNumber(conditionTarget(condition))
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
    case 'holding':
      return `Hold ${n} ${getResourceIcon(flavor, condition.resource)}`
    case 'production':
      return `Produce ${n} ${getResourceIcon(flavor, condition.resource)}/s`
    case 'peakCps':
      return `Reach ${n} clicks/s`
  }
}
