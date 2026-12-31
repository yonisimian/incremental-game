import {
  activeDebuffExpiresAtSec,
  activePactExpiresAtSec,
  cooldownUntilSec,
  preparingPactOpensAtSec,
  runningPactWatch,
} from '@game/shared'
import type { AttackBlockReason, PlayerState } from '@game/shared'
import type { Countdown } from './format-number.js'

// Where an activation is in its timed life, and the countdown that phase shows
// — one reading for the attack and relations cards and the data panel's rows,
// so their countdowns never disagree. Each card picks its own classes per phase.

/** A timed phase: preparing (an attack's strike, a pact's window), a conditional pact's watch, the window open, or the rest after it. */
type LifecyclePhase = 'preparing' | 'watching' | 'active' | 'cooling'

/** A phase and its countdown. */
export interface LifecycleCountdown<P extends LifecyclePhase = LifecyclePhase> extends Countdown {
  readonly phase: P
}

/**
 * The timed phase of attack `attackId`, from its `attackBlockReason` (which
 * already ranks pending, then the open window, then the rest stamped behind
 * it), or `null` when it is in none.
 */
export function attackLifecycle(
  player: Readonly<PlayerState>,
  attackId: string,
  reason: AttackBlockReason | null,
): LifecycleCountdown | null {
  switch (reason) {
    case 'already-preparing': {
      const readyAt = player.pendingAttacks.find((p) => p.attack === attackId)?.readyAtSec
      return readyAt === undefined
        ? null
        : { phase: 'preparing', template: 'Striking in {}s', untilSec: readyAt }
    }
    case 'already-active': {
      const expiresAt = activeDebuffExpiresAtSec(player, attackId)
      return expiresAt === null
        ? null
        : { phase: 'active', template: 'Active for {}s', untilSec: expiresAt }
    }
    case 'cooling-down': {
      const until = cooldownUntilSec(player, 'attack', attackId)
      return until === null ? null : { phase: 'cooling', template: 'Ready in {}s', untilSec: until }
    }
    default:
      return null
  }
}

/**
 * The timed phase of active pact `pactId` — preparing, watching the enemy, window open, then
 * cooling down — or `null`. The order `pactBlockReason` ranks them in.
 */
export function pactLifecycle(
  player: Readonly<PlayerState>,
  pactId: string,
): LifecycleCountdown | null {
  const opensAt = preparingPactOpensAtSec(player, pactId)
  if (opensAt !== null) return { phase: 'preparing', template: 'Starts in {}s', untilSec: opensAt }
  const watch = runningPactWatch(player, pactId)
  if (watch) return { phase: 'watching', template: 'Watching for {}s', untilSec: watch.endsAtSec }
  const expiresAt = activePactExpiresAtSec(player, pactId)
  if (expiresAt !== null)
    return { phase: 'active', template: 'Active for {}s', untilSec: expiresAt }
  const until = cooldownUntilSec(player, 'pact', pactId)
  return until === null ? null : { phase: 'cooling', template: 'Ready in {}s', untilSec: until }
}
