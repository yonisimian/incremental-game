// @game/shared — queue-strategy simulation barrel.

export {
  QueueStrategySchema,
  parseStrategy,
  serializeStrategy,
  validateStrategyForMode,
} from './strategy.js'
export type {
  QueueStrategy,
  SimAction,
  WaitCondition,
  BuyAction,
  BuyGeneratorAction,
  SetHighlightAction,
  SetClickRateAction,
  WaitAction,
  ActivateAttackAction,
  ActivatePactAction,
} from './strategy.js'
export { liveActionsToStrategy } from './live-export.js'
export { matchLogToStrategy, compareReplay } from './match-log-import.js'
export type { LogSeat, ReplayGap } from './match-log-import.js'
export { applySimAction } from './apply.js'
export type { GameAction, SimApplyResult } from './apply.js'
export { simulate, DEFAULT_SIM_CAP_SEC } from './simulate.js'
export type {
  SimResult,
  SimEvent,
  SimulateOptions,
  SimGoal,
  SimTiming,
  TickSnapshot,
  NotReached,
} from './simulate.js'
