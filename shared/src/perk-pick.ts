/**
 * The perk pick: how a match hands out perks before the round. A match setting,
 * not part of the mode: the tree says *what* perks exist; these settings say
 * whether a match uses them, how many of the tree's perks are offered, and how
 * many each player keeps. A room's host sets them in the lobby; a quick match
 * plays {@link QUICK_PERK_PICK}, with a random pick already selected.
 */

import type { ModeDefinition } from './modes/types.js'

/** Seconds a player has to pick before random perks are picked for them. */
export const PERK_PICK_SEC = 20

/** A quick match's shorter deadline: its preselected pick is kept when it runs out. */
export const QUICK_PERK_PICK_SEC = 10

/** How a match picks perks: keep `pick` of `offered` perks, when `on`. */
export interface PerkPickSettings {
  /** Whether the match has a perk pick at all. */
  on: boolean
  /** How many of the offered perks a player keeps (1 ≤ pick ≤ offered). */
  pick: number
  /** How many of the mode's perks are offered (offered ≤ the mode's perks). */
  offered: number
}

/** What a new room starts on (clamped to the room's mode). */
export const DEFAULT_PERK_PICK: PerkPickSettings = { on: true, pick: 1, offered: 3 }

/** What every quick match plays (clamped to its mode; off when the mode has no perks). */
export const QUICK_PERK_PICK: PerkPickSettings = { on: true, pick: 1, offered: 3 }

/** No perk pick: what a match plays with when nothing says otherwise. */
export const PERKS_OFF: PerkPickSettings = { on: false, pick: 1, offered: 1 }

/** How many perks the mode has to offer. */
function perkCount(def: ModeDefinition): number {
  return def.perks?.length ?? 0
}

/** `value` rounded and held to `[min, max]`; `fallback` when it isn't a finite number. */
function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  return Math.min(max, Math.max(min, Math.round(value)))
}

/**
 * Hold settings to what the mode can do: `1 ≤ pick ≤ offered ≤` the mode's
 * perks. `on` is kept as is, so a mode with no perks plays none (see
 * {@link perkOfferSize}) without losing the host's choice for the next mode.
 */
export function clampPerkPick(def: ModeDefinition, settings: PerkPickSettings): PerkPickSettings {
  const max = Math.max(1, perkCount(def))
  const offered = clampInt(settings.offered, 1, max, Math.min(DEFAULT_PERK_PICK.offered, max))
  const pick = clampInt(settings.pick, 1, offered, 1)
  return { on: settings.on, pick, offered }
}

/**
 * Apply an untrusted partial update (from a client) to `current`: fields of
 * the wrong type are ignored, numbers are clamped. Never throws.
 */
export function updatePerkPick(
  def: ModeDefinition,
  current: PerkPickSettings,
  update: unknown,
): PerkPickSettings {
  if (typeof update !== 'object' || update === null) return clampPerkPick(def, current)
  const u = update as Record<string, unknown>
  return clampPerkPick(def, {
    on: typeof u.on === 'boolean' ? u.on : current.on,
    pick: typeof u.pick === 'number' ? u.pick : current.pick,
    offered: typeof u.offered === 'number' ? u.offered : current.offered,
  })
}

/** How many perks a match under `settings` offers: 0 = no pick screen. */
export function perkOfferSize(def: ModeDefinition, settings: PerkPickSettings): number {
  if (!settings.on || perkCount(def) === 0) return 0
  return clampPerkPick(def, settings).offered
}

/** `count` distinct items of `items`, at random (a partial Fisher–Yates). */
function sample<T>(items: readonly T[], count: number, rng: () => number): T[] {
  const pool = [...items]
  const out: T[] = []
  for (let i = 0; i < count && pool.length > 0; i++) {
    const j = Math.floor(rng() * pool.length)
    out.push(pool[j])
    pool[j] = pool[pool.length - 1]
    pool.pop()
  }
  return out
}

/** The perks offered to both players: a random `offered` of the mode's. */
export function drawPerkOffer(
  def: ModeDefinition,
  offered: number,
  rng: () => number = Math.random,
): string[] {
  return sample(
    (def.perks ?? []).map((p) => p.id),
    offered,
    rng,
  )
}

/** Whether `picks` is at most `count` distinct perks out of `offer` (a selection in progress). */
export function isPerkSelection(
  offer: readonly string[],
  count: number,
  picks: readonly unknown[],
): picks is string[] {
  if (picks.length > count) return false
  if (new Set(picks).size !== picks.length) return false
  return picks.every((p) => typeof p === 'string' && offer.includes(p))
}

/** Whether `picks` is exactly `count` distinct perks out of `offer`. */
export function isValidPerkPick(
  offer: readonly string[],
  count: number,
  picks: readonly unknown[],
): picks is string[] {
  return picks.length === count && isPerkSelection(offer, count, picks)
}

/**
 * `selected` topped up to `count` with random perks from the rest of the offer:
 * what a player who didn't confirm in time (or the bot) gets.
 */
export function completePerkPick(
  offer: readonly string[],
  count: number,
  selected: readonly string[],
  rng: () => number = Math.random,
): string[] {
  const rest = offer.filter((id) => !selected.includes(id))
  return [...selected, ...sample(rest, count - selected.length, rng)]
}
