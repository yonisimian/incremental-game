// @game/shared — pure single-step action applier for the strategy simulator.
//
// `applySimAction` applies ONE game action (a single upgrade level, a single
// generator unit, a single generator sale, a highlight switch, or an attack or
// pact activation) to a player
// state, reusing the same
// validators and mutators the server uses so the two can't drift. It does NOT
// expand `count` (the engine does that, one blocking unit at a time) and does
// NOT handle `set_click_rate` / `wait` (those are engine orchestration, not
// state mutations — the server has no such actions).
//
// The result tells the engine what to do next:
//   - applied:   the action fired; advance.
//   - transient: valid target but unaffordable right now — keep waiting (income
//                may make it affordable later), or behind a prerequisite that
//                only waits on the game clock.
//   - permanent: structurally impossible (maxed / choice-group closed /
//                prerequisite unmet / locked / unknown) — give up and report;
//                more time won't help.

import { applyAttackActivation, attackBlockReason } from '../attacks.js'
import { applyGeneratorPurchase, applyGeneratorSell } from '../generators.js'
import { applyHighlightSelection, applyPurchase } from '../modes/index.js'
import type { ModeDefinition } from '../modes/types.js'
import {
  generatorBlockReason,
  generatorSellBlockReason,
  purchaseBlockReason,
} from '../purchase-validation.js'
import { applyPactActivation, pactBlockReason } from '../pacts.js'
import { applyMilestoneClaim, milestoneBlockReason } from '../milestones.js'
import { prerequisiteUnlockSec } from '../prerequisites.js'
import type { PlayerState, UpgradeDefinition } from '../types.js'
import { pickUpgradeCost } from '../upgrade-costs.js'
import type {
  ActivateAttackAction,
  ActivatePactAction,
  BuyAction,
  ClaimMilestoneAction,
  BuyGeneratorAction,
  SellGeneratorAction,
  SetHighlightAction,
} from './strategy.js'

/** A game action that mutates player state (excludes the engine-only kinds). */
export type GameAction =
  | BuyAction
  | BuyGeneratorAction
  | SellGeneratorAction
  | SetHighlightAction
  | ActivateAttackAction
  | ActivatePactAction
  | ClaimMilestoneAction

export type SimApplyResult =
  | { status: 'applied' }
  | { status: 'transient'; reason: TransientBlockReason }
  | { status: 'permanent'; reason: string }

/**
 * The block reasons more game time can lift: `unaffordable` (income),
 * `locked-by-attack` (the enemy's embargo window closes, replayed from a match
 * log), an attack or pact still preparing, open or cooling down, and
 * `time-gated`: an upgrade whose prerequisites only wait on the game clock (an
 * unmet upgrade prerequisite stays a permanent `prerequisite`), `unmet`: a
 * milestone whose condition doesn't hold yet, and `not-reserved`: a race met
 * but not yet settled. A lost race and a passed deadline are permanent.
 */
type TransientBlockReason =
  | 'time-gated'
  | 'unaffordable'
  | 'locked-by-attack'
  | 'already-preparing'
  | 'already-active'
  | 'cooling-down'
  | 'unmet'
  | 'not-reserved'

const TRANSIENT_REASONS: ReadonlySet<string> = new Set<TransientBlockReason>([
  'unaffordable',
  'locked-by-attack',
  'already-preparing',
  'already-active',
  'cooling-down',
  'unmet',
  'not-reserved',
])

/** Transient blocks wait; every other reason is permanent. */
function classify(reason: string): SimApplyResult {
  return TRANSIENT_REASONS.has(reason)
    ? { status: 'transient', reason: reason as TransientBlockReason }
    : { status: 'permanent', reason }
}

/**
 * Apply a single game action to `state` (mutating it). `upgradeMap` is the mode's
 * upgrade lookup (passed in so the engine builds it once, matching the server).
 */
export function applySimAction(
  state: PlayerState,
  action: GameAction,
  mode: ModeDefinition,
  upgradeMap: ReadonlyMap<string, UpgradeDefinition>,
): SimApplyResult {
  switch (action.kind) {
    case 'set_highlight': {
      // Instant and always "applied" — a rejected selection (unknown resource, or
      // highlighting before it's unlocked) is a no-op rather than a block, since
      // more time won't make an unknown resource exist and the save/load boundary
      // already rejects one. `null` releases the highlight. Shares the server's
      // validator, so a strategy can't get a highlight the real game would refuse.
      applyHighlightSelection(state, mode, action.highlight)
      return { status: 'applied' }
    }
    case 'buy': {
      const reason = purchaseBlockReason(
        state,
        action.upgradeId,
        upgradeMap,
        mode,
        action.costOption,
      )
      if (reason === null) {
        // Unblocked with no option named means some option is affordable, so the
        // pick is never null here.
        const option =
          action.costOption ?? pickUpgradeCost(state, mode, upgradeMap.get(action.upgradeId)!)!
        applyPurchase(state, action.upgradeId, mode, option)
        return { status: 'applied' }
      }
      // A time gate opens by waiting, like income; any other unmet prerequisite won't.
      const prerequisites = upgradeMap.get(action.upgradeId)?.prerequisites
      if (reason === 'prerequisite' && prerequisiteUnlockSec(prerequisites, state) !== null) {
        return { status: 'transient', reason: 'time-gated' }
      }
      return classify(reason)
    }
    case 'buy_generator': {
      const reason = generatorBlockReason(state, action.generatorId, mode)
      if (reason === null) {
        applyGeneratorPurchase(state, action.generatorId, mode)
        return { status: 'applied' }
      }
      return classify(reason)
    }
    case 'sell_generator': {
      const reason = generatorSellBlockReason(state, action.generatorId, mode)
      if (reason === null) {
        applyGeneratorSell(state, action.generatorId, mode)
        return { status: 'applied' }
      }
      return classify(reason) // both sell reasons are permanent — never 'transient'
    }
    case 'activate_attack': {
      const reason = attackBlockReason(state, action.attackId, mode)
      if (reason === null) {
        applyAttackActivation(state, action.attackId, mode)
        return { status: 'applied' }
      }
      return classify(reason)
    }
    case 'activate_pact': {
      const reason = pactBlockReason(state, action.pactId, mode)
      if (reason === null) {
        applyPactActivation(state, action.pactId, mode)
        return { status: 'applied' }
      }
      return classify(reason)
    }
    case 'claim_milestone': {
      const reason = milestoneBlockReason(state, action.milestoneId, mode)
      if (reason === null) {
        applyMilestoneClaim(state, action.milestoneId, mode)
        return { status: 'applied' }
      }
      return classify(reason)
    }
  }
}
