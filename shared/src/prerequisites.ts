import { formatGameDuration, GAME_SEC_KEY } from './game-clock.js'
import type {
  PlayerState,
  PrerequisiteExpression,
  UpgradeDefinition,
  UpgradePrerequisites,
} from './types.js'

/**
 * The `meta` counters a prerequisite may test. A whitelist rather than a free
 * string: the server is the only writer of these keys, so a key nothing stamps
 * would lock its node forever, and that should fail at boot, not in play.
 *
 * - `attacksSuffered` — how many enemy *active* strikes have landed on this
 *   player, whether or not they moved anything. Stamped by the server's strike
 *   resolution.
 * - `gameSec` — the round's elapsed game seconds, so `min` is a time gate.
 *   Advanced by each round tick (`advanceGameSec`), so time spent paused
 *   doesn't count.
 */
export const PREREQUISITE_META_KEYS = ['attacksSuffered', GAME_SEC_KEY] as const

/** A `meta` key a prerequisite may test (see {@link PREREQUISITE_META_KEYS}). */
export type PrerequisiteMetaKey = (typeof PREREQUISITE_META_KEYS)[number]

/**
 * The `meta` counter of enemy active strikes that have landed on this player.
 * Named here so the server's stamp and the tree's gate share one spelling.
 */
export const ATTACKS_SUFFERED_META_KEY: PrerequisiteMetaKey = 'attacksSuffered'

/** How each `meta` prerequisite reads in a "Requires …" label, given its `min`. */
const PREREQUISITE_META_LABELS: Record<PrerequisiteMetaKey, (min: number) => string> = {
  attacksSuffered: (min) => {
    const label = 'being hit by an enemy attack'
    return min > 1 ? `${label} ×${min}` : label
  },
  gameSec: (min) => `${formatGameDuration(min)} of game time`,
}

function isPrerequisiteMetaKey(key: string): key is PrerequisiteMetaKey {
  return (PREREQUISITE_META_KEYS as readonly string[]).includes(key)
}

/** Whether the given prerequisite declaration is satisfied by the player's owned upgrades. */
export function isPrerequisiteSatisfied(
  prerequisites: UpgradePrerequisites | undefined,
  state: PlayerState,
): boolean {
  const expr = prerequisites ?? null
  if (!expr) return true
  return evaluatePrerequisiteExpression(expr, state)
}

function evaluatePrerequisiteExpression(expr: PrerequisiteExpression, state: PlayerState): boolean {
  if (expr.type === 'upgrade') {
    const minLevel = expr.minLevel ?? 1
    return (state.upgrades[expr.id] ?? 0) >= minLevel
  }

  if (expr.type === 'meta') {
    // An unstamped counter reads as zero — the round starts with none of them.
    const value = state.meta[expr.key]
    return (typeof value === 'number' ? value : 0) >= expr.min
  }

  if (expr.items.length === 0) {
    return expr.type === 'all'
  }

  if (expr.type === 'all') {
    return expr.items.every((item) => evaluatePrerequisiteExpression(item, state))
  }

  return expr.items.some((item) => evaluatePrerequisiteExpression(item, state))
}

/**
 * The game second at which these prerequisites become satisfied if only the
 * clock moves — `null` when waiting alone never satisfies them (an unmet
 * upgrade or counter stands in the way). What a "unlocks in …" countdown
 * counts down to.
 *
 * Already-satisfied prerequisites give a second at or before now (`-Infinity`
 * when no time gate is involved). An `all` group waits for its latest member,
 * an `any` group for its earliest.
 */
export function prerequisiteUnlockSec(
  prerequisites: UpgradePrerequisites | undefined,
  state: PlayerState,
): number | null {
  const unlockSec = (node: PrerequisiteExpression): number | null => {
    if (node.type === 'meta' && node.key === GAME_SEC_KEY) return node.min
    if (node.type === 'upgrade' || node.type === 'meta') {
      return evaluatePrerequisiteExpression(node, state) ? -Infinity : null
    }
    const times = node.items.map(unlockSec)
    if (node.type === 'all') {
      return times.includes(null) ? null : Math.max(-Infinity, ...(times as number[]))
    }
    const reachable = times.filter((t): t is number => t !== null)
    // An empty `any` is never satisfied, like `evaluatePrerequisiteExpression`.
    return reachable.length === 0 ? null : Math.min(...reachable)
  }
  return prerequisites ? unlockSec(prerequisites) : -Infinity
}

/**
 * Get the flat list of upgrade IDs referenced by a prerequisite declaration.
 * `meta` nodes name no upgrade and so contribute nothing here — they cannot
 * take part in a dependency cycle.
 */
export function getPrerequisiteUpgradeIds(
  prerequisites: UpgradePrerequisites | undefined,
): readonly string[] {
  const expr = prerequisites ?? null
  if (!expr) return []
  const ids = new Set<string>()

  const collect = (node: PrerequisiteExpression): void => {
    if (node.type === 'upgrade') {
      ids.add(node.id)
      return
    }
    if (node.type === 'meta') return
    for (const item of node.items) collect(item)
  }

  collect(expr)
  return [...ids]
}

/** Convert a prerequisite declaration into a human-readable label.
 *
 * By default each upgrade is shown by its raw id. Pass `resolveName` to map ids
 * to display names (e.g. flavor names) for a friendlier label. A `meta` node
 * renders its key's label: "being hit by an enemy attack" (with `×N` when it
 * asks for more than one) or "5m of game time".
 */
export function formatPrerequisiteExpression(
  prerequisites: UpgradePrerequisites | undefined,
  resolveName?: (id: string) => string,
): string {
  const expr = prerequisites ?? null
  if (!expr) return ''

  const format = (node: PrerequisiteExpression): string => {
    if (node.type === 'upgrade') {
      const label = resolveName ? resolveName(node.id) : node.id
      const minLevel = node.minLevel ?? 1
      return minLevel > 1 ? `${label} (level ${minLevel}+)` : label
    }
    if (node.type === 'meta') return PREREQUISITE_META_LABELS[node.key](node.min)
    const delimiter = node.type === 'all' ? ' and ' : ' or '
    return node.items
      .map((item) => {
        const rendered = format(item)
        if (item.type !== 'upgrade' && item.type !== 'meta' && item.type !== node.type) {
          return `(${rendered})`
        }
        return rendered
      })
      .join(delimiter)
  }

  return format(expr)
}

/**
 * Validate prerequisites for a single upgrade.
 *
 * `upgradeLimits` gives the greatest level each upgrade could reach once
 * `upgradeLimit` raises are counted (`validateUpgradeLimits`); an upgrade it
 * doesn't list is bounded by its authored `purchaseLimit`.
 */
export function validatePrerequisiteExpression(
  prerequisites: UpgradePrerequisites | undefined,
  upgradeById: ReadonlyMap<string, UpgradeDefinition>,
  upgradeId: string,
  upgradeLimits?: ReadonlyMap<string, number>,
): void {
  if (!prerequisites) return

  const validateNode = (node: PrerequisiteExpression): void => {
    if (node.type === 'upgrade') {
      const target = upgradeById.get(node.id)
      if (!target) {
        throw new Error(
          `[prerequisites] upgrade '${upgradeId}' references unknown prerequisite '${node.id}'`,
        )
      }

      if (node.minLevel !== undefined) {
        if (!Number.isInteger(node.minLevel) || node.minLevel < 1) {
          throw new Error(
            `[prerequisites] upgrade '${upgradeId}' references prerequisite '${node.id}' with invalid minLevel ${node.minLevel}`,
          )
        }
        const maxLevel = upgradeLimits?.get(node.id) ?? target.purchaseLimit
        if (node.minLevel > maxLevel) {
          throw new Error(
            `[prerequisites] upgrade '${upgradeId}' references prerequisite '${node.id}' with minLevel ${node.minLevel} greater than max level ${maxLevel}`,
          )
        }
      }
      return
    }

    if (node.type === 'meta') {
      // The type already narrows `key`, but a mode assembled from JSON or built
      // in code with a cast can still carry a stray string — check at runtime too.
      if (!isPrerequisiteMetaKey(node.key)) {
        throw new Error(
          `[prerequisites] upgrade '${upgradeId}' references unknown meta prerequisite '${String(node.key)}' (known: ${PREREQUISITE_META_KEYS.join(', ')})`,
        )
      }
      if (!Number.isInteger(node.min) || node.min < 1) {
        throw new Error(
          `[prerequisites] upgrade '${upgradeId}' meta prerequisite '${node.key}' has invalid min ${node.min} (must be a positive integer)`,
        )
      }
      return
    }

    if (node.items.length === 0) {
      throw new Error(
        `[prerequisites] upgrade '${upgradeId}' has empty '${node.type}' prerequisite group`,
      )
    }

    for (const item of node.items) {
      validateNode(item)
    }
  }

  validateNode(prerequisites)
}

/**
 * Validate all upgrade prerequisite definitions, detect cycles, and reject any
 * upgrade that can only unlock through a coming-soon one. `upgradeLimits` is
 * as in {@link validatePrerequisiteExpression}.
 */
export function validateUpgradePrerequisites(
  upgrades: readonly UpgradeDefinition[],
  upgradeLimits?: ReadonlyMap<string, number>,
): void {
  const upgradeById = new Map(upgrades.map((u) => [u.id, u]))

  for (const upgrade of upgrades) {
    validatePrerequisiteExpression(upgrade.prerequisites, upgradeById, upgrade.id, upgradeLimits)
  }

  const graph = new Map<string, readonly string[]>()
  for (const upgrade of upgrades) {
    graph.set(upgrade.id, getPrerequisiteUpgradeIds(upgrade.prerequisites))
  }

  const visiting = new Set<string>()
  const visited = new Set<string>()

  const visit = (id: string, path: string[]): void => {
    if (visiting.has(id)) {
      const cycle = [...path, id].join(' -> ')
      throw new Error(`[prerequisites] circular dependency detected: ${cycle}`)
    }
    if (visited.has(id)) return

    visiting.add(id)
    const next = graph.get(id) ?? []
    for (const dep of next) {
      visit(dep, [...path, id])
    }
    visiting.delete(id)
    visited.add(id)
  }

  for (const upgrade of upgrades) {
    visit(upgrade.id, [])
  }

  // Acyclic by now, so plain memoized recursion terminates.
  const reachable = new Map<string, boolean>()
  const canReach = (id: string): boolean => {
    let known = reachable.get(id)
    if (known === undefined) {
      const u = upgradeById.get(id)!
      known = !u.comingSoon && canSatisfy(u.prerequisites)
      reachable.set(id, known)
    }
    return known
  }
  const canSatisfy = (expr: PrerequisiteExpression | undefined): boolean => {
    if (!expr || expr.type === 'meta') return true
    if (expr.type === 'upgrade') return canReach(expr.id)
    return expr.type === 'all' ? expr.items.every(canSatisfy) : expr.items.some(canSatisfy)
  }
  for (const upgrade of upgrades) {
    if (!upgrade.comingSoon && !canReach(upgrade.id)) {
      throw new Error(
        `[prerequisites] upgrade '${upgrade.id}' can never unlock: it requires a coming-soon upgrade`,
      )
    }
  }
}
