/**
 * Effects that raise another mechanic's cap: each ref adds `value` to the cap
 * of the id its target param names, per owned level of the upgrade carrying it.
 * Every such effect reads no player state, so its raises are tabled once per
 * mode and a cap check is a sum over the target's own raisers.
 */

import { prepareEffect } from './effects/index.js'
import type { ModeDefinition } from './modes/types.js'
import type { PlayerState } from './types.js'

/** Each raise effect type, and the param naming the id whose cap it raises. */
const RAISE_TARGET = {
  generatorLimit: 'generator',
  upgradeLimit: 'upgrade',
} as const

type RaiseEffect = keyof typeof RAISE_TARGET

/** One raise: `value` per owned level of `raiser`. */
interface LimitRaise {
  readonly raiser: string
  readonly value: number
}

type RaiseTable = ReadonlyMap<string, readonly LimitRaise[]>

const tablesByMode = new WeakMap<ModeDefinition, Map<RaiseEffect, RaiseTable>>()

/** Every `type` raise in `mode`, keyed by the id it raises. Cached per mode. */
function raiseTable(mode: ModeDefinition, type: RaiseEffect): RaiseTable {
  let tables = tablesByMode.get(mode)
  if (!tables) {
    tables = new Map()
    tablesByMode.set(mode, tables)
  }
  const cached = tables.get(type)
  if (cached) return cached
  const table = new Map<string, LimitRaise[]>()
  for (const u of mode.upgrades) {
    for (const ref of u.effects ?? []) {
      if (ref.type !== type) continue
      // The effect's schema has already validated both params.
      const params = prepareEffect(ref).params as Record<string, unknown>
      const target = params[RAISE_TARGET[type]] as string
      let list = table.get(target)
      if (!list) {
        list = []
        table.set(target, list)
      }
      list.push({ raiser: u.id, value: params.value as number })
    }
  }
  tables.set(type, table)
  return table
}

/** `base` plus `value × owned` for every `type` raise of `id` the player holds. */
export function raisedLimit(
  state: Readonly<PlayerState>,
  mode: ModeDefinition,
  type: RaiseEffect,
  id: string,
  base: number,
): number {
  let limit = base
  for (const { raiser, value } of raiseTable(mode, type).get(id) ?? []) {
    limit += value * (state.upgrades[raiser] ?? 0)
  }
  return limit
}
