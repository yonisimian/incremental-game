// @game/shared — barrel export
// Types and constants shared between client and server

export * from './types.js'
export * from './messages.js'
export * from './game-config.js'
export * from './cost.js'
export * from './generators.js'
export * from './generator-sales.js'
export * from './flavor.js'
export * from './highlight.js'
export * from './highlight-battery.js'
export * from './highlight-surge.js'
export * from './sell-surge.js'
export * from './game-clock.js'
export * from './time-bonus.js'
export * from './modifiers/index.js'
export * from './modes/index.js'
export * from './modes/upgrade-tree.js'
export * from './effects/index.js'
export * from './unlock-gates.js'
export * from './prerequisites.js'
export * from './upgrade-groups.js'
export * from './upgrade-costs.js'
export * from './upgrade-limit.js'
export * from './purchase-validation.js'
export * from './purchase-preview.js'
export * from './attacks.js'
export * from './resource-history.js'
export * from './match-log.js'
export * from './cooldowns.js'
export * from './pacts.js'
export { slotCostOf } from './slots.js'
export * from './simulation/index.js'
export * from './perk-pick.js'
export * from './milestones.js'
export * from './conditions.js'
export { countClicks } from './counts.js'
export * from './tree/index.js'
export type {
  ModeDefinition,
  ModeFlavor,
  ResourceFlavor,
  UpgradeFlavor,
  GeneratorFlavor,
  AttackFlavor,
  PactFlavor,
  PerkFlavor,
  MilestoneFlavor,
  CategoryDefinition,
  CategoryFlavor,
} from './modes/types.js'
