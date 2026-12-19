/**
 * An upgrade's level limit: its authored `purchaseLimit` plus whatever the
 * `upgradeLimit` effects of upgrades the player holds add to it.
 *
 * Every purchase path (server validation, client prediction, the simulator and
 * the bot) asks {@link isMaxed} here, so a raise is honored the same way on
 * both sides of the network with no extra state on the wire: the limit is
 * derived from the upgrade counts every snapshot already carries.
 */

import { prepareEffect } from './effects/index.js'
import type { UpgradeLimitParams } from './effects/index.js'
import type { ModeDefinition } from './modes/types.js'
import type { PlayerState, UpgradeDefinition } from './types.js'

/** The effect type that raises another upgrade's limit. */
const UPGRADE_LIMIT_EFFECT = 'upgradeLimit'

/** One raise of a target's limit: `value` levels per owned level of `raiser`. */
interface UpgradeLimitRaise {
  readonly raiser: string
  readonly value: number
}

const raisesByMode = new WeakMap<
  ModeDefinition,
  ReadonlyMap<string, readonly UpgradeLimitRaise[]>
>()

/**
 * Every raise in `mode`, keyed by the upgrade it raises.
 *
 * The `upgradeLimit` effect reads no player state, so the table is built once per
 * mode and cached: a limit check is then a sum over the target's own raisers
 * rather than a scan of the whole tree, which matters because the tree view asks
 * for every node on every render.
 */
export function upgradeLimitRaises(
  mode: ModeDefinition,
): ReadonlyMap<string, readonly UpgradeLimitRaise[]> {
  const cached = raisesByMode.get(mode)
  if (cached) return cached
  const raises = new Map<string, UpgradeLimitRaise[]>()
  for (const u of mode.upgrades) {
    for (const ref of u.effects ?? []) {
      if (ref.type !== UPGRADE_LIMIT_EFFECT) continue
      const { upgrade, value } = prepareEffect(ref).params as UpgradeLimitParams
      let list = raises.get(upgrade)
      if (!list) {
        list = []
        raises.set(upgrade, list)
      }
      list.push({ raiser: u.id, value })
    }
  }
  raisesByMode.set(mode, raises)
  return raises
}

/**
 * How many levels of `upgrade` the player may hold now: the authored
 * `purchaseLimit` plus `value × owned` for every raise the player holds.
 * An unlimited upgrade stays unlimited.
 */
export function upgradeLimit(
  state: Readonly<PlayerState>,
  mode: ModeDefinition,
  upgrade: UpgradeDefinition,
): number {
  let limit = upgrade.purchaseLimit
  if (limit === Infinity) return limit
  for (const { raiser, value } of upgradeLimitRaises(mode).get(upgrade.id) ?? []) {
    limit += value * (state.upgrades[raiser] ?? 0)
  }
  return limit
}

/** Whether the player already holds as many levels of `upgrade` as they may. */
export function isMaxed(
  state: Readonly<PlayerState>,
  mode: ModeDefinition,
  upgrade: UpgradeDefinition,
): boolean {
  return (state.upgrades[upgrade.id] ?? 0) >= upgradeLimit(state, mode, upgrade)
}

/**
 * Boot validation for `upgradeLimit` refs, returning the greatest limit each
 * upgrade could ever reach.
 *
 * Throws on a raise of an unknown upgrade, of an unlimited one (∞ + 1 means
 * nothing), of the raiser itself, or a cycle of raises (A raises B raises A),
 * whose reachable limits would be infinite.
 *
 * The reachable limit is the authored one plus every raiser bought to its own
 * reachable limit; a `comingSoon` raiser is never bought, so it adds nothing.
 * Like the slot budget's bound it is an upper estimate: a choice group's raisers
 * are all summed and prerequisites are not walked, so it never rejects a valid
 * mode. The checks that used to assume `purchaseLimit` was final (a
 * prerequisite's `minLevel`, the `attackStat` zero-multiplier bound, slot
 * grants) read this instead.
 *
 * Judged by ref fields, as the rest of `validateModeDefinition` is: the schema
 * pass (`prepareEffect`) runs later, so a malformed field is skipped here and
 * reported there.
 */
export function validateUpgradeLimits(id: string, mode: ModeDefinition): Map<string, number> {
  const byId = new Map(mode.upgrades.map((u) => [u.id, u]))
  const raisesOf = new Map<string, UpgradeLimitRaise[]>()
  for (const u of mode.upgrades) {
    for (const ref of u.effects ?? []) {
      if (ref.type !== UPGRADE_LIMIT_EFFECT) continue
      const { upgrade: target, value } = ref
      if (typeof target !== 'string' || typeof value !== 'number') continue
      const targetDef = byId.get(target)
      if (!targetDef)
        throw new Error(`[${id}] upgrade '${u.id}' raises the limit of unknown upgrade '${target}'`)
      if (target === u.id)
        throw new Error(`[${id}] upgrade '${u.id}' raises its own limit — set its purchaseLimit`)
      if (targetDef.purchaseLimit === Infinity)
        throw new Error(
          `[${id}] upgrade '${u.id}' raises the limit of '${target}', which has no limit`,
        )
      if (u.comingSoon) continue // never bought, so it raises nothing
      let list = raisesOf.get(target)
      if (!list) {
        list = []
        raisesOf.set(target, list)
      }
      list.push({ raiser: u.id, value })
    }
  }

  const reachable = new Map<string, number>()
  const visiting: string[] = []
  const resolve = (upgradeId: string): number => {
    const known = reachable.get(upgradeId)
    if (known !== undefined) return known
    if (visiting.includes(upgradeId)) {
      const cycle = [...visiting.slice(visiting.indexOf(upgradeId)), upgradeId]
      throw new Error(`[${id}] upgrade limit raises form a cycle: ${cycle.join(' → ')}`)
    }
    visiting.push(upgradeId)
    let limit = byId.get(upgradeId)?.purchaseLimit ?? 0
    for (const { raiser, value } of raisesOf.get(upgradeId) ?? []) {
      limit += value * resolve(raiser)
    }
    visiting.pop()
    reachable.set(upgradeId, limit)
    return limit
  }
  for (const u of mode.upgrades) resolve(u.id)
  return reachable
}
