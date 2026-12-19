/**
 * Perk drafts: how a match picks perks before the round. A per-mode sidecar
 * (`shared/perk-drafts/<mode>.json`) lists named presets — how many of the
 * tree's perks are offered and how many a player keeps — and the room lobby
 * picks one of them. The tree says *what* perks exist; the sidecar says how a
 * match picks them, which is a match setting.
 *
 * Loaded beside each tree (after it, since presets are checked against the
 * tree's perks): the server reads the file from disk and serves it, and the
 * client fetches it, so both ends offer the same presets.
 */

import { z } from 'zod'

import { getModeDefinition } from './modes/index.js'
import type { ModeDefinition } from './modes/types.js'
import type { GameMode } from './types.js'

/** The sidecar format version; a format change converts the files instead. */
export const CURRENT_PERK_DRAFT_VERSION = 1

/** Seconds a player has to pick before random perks are picked for them. */
export const PERK_PICK_SEC = 20

const PerkDraftSchema = z.strictObject({
  /** Stable id, sent in room settings. */
  id: z.string().regex(/^[a-z0-9-]+$/u, 'expected lowercase a-z, 0-9 and -'),
  /** What the lobby picker shows. */
  label: z.string().min(1),
  /** How many of the tree's perks are offered (0 = no pick screen). */
  offered: z.number().int().min(0),
  /** How many of the offered perks a player keeps. */
  pick: z.number().int().min(0),
  /** The preset quick matches use, and a new room starts on. Exactly one. */
  default: z.boolean().optional(),
})

export const PerkDraftFileSchema = z.strictObject({
  version: z.literal(CURRENT_PERK_DRAFT_VERSION),
  /** The mode it belongs to; must match the file name. */
  mode: z.string(),
  drafts: z.array(PerkDraftSchema).min(1),
})

/** One pick preset (inferred from its schema). */
export type PerkDraft = z.infer<typeof PerkDraftSchema>
/** A validated sidecar file. */
export type PerkDraftFile = z.infer<typeof PerkDraftFileSchema>

/** What a mode without a sidecar plays with: no perks. */
export const NO_PERKS_DRAFT: PerkDraft = {
  id: 'none',
  label: 'No perks',
  offered: 0,
  pick: 0,
  default: true,
}

/**
 * Check presets against the mode: unique ids, exactly one default, and
 * `pick ≤ offered ≤` the mode's perk count, with `pick = 0` only when nothing is
 * offered (an offer nobody may take is a pick screen for nothing). Throws.
 */
export function validatePerkDrafts(
  mode: string,
  def: ModeDefinition,
  drafts: readonly PerkDraft[],
): void {
  const available = def.perks?.length ?? 0
  const seen = new Set<string>()
  for (const d of drafts) {
    const where = `[${mode}] perk draft '${d.id}'`
    if (seen.has(d.id)) throw new Error(`[${mode}] duplicate perk draft id '${d.id}'`)
    seen.add(d.id)
    if (d.offered > available)
      throw new Error(`${where} offers ${d.offered} perks, but the tree has only ${available}`)
    if (d.pick > d.offered) throw new Error(`${where} picks ${d.pick} of only ${d.offered} offered`)
    if (d.offered > 0 && d.pick === 0)
      throw new Error(`${where} offers ${d.offered} perks but lets the player pick none`)
  }
  const defaults = drafts.filter((d) => d.default === true).length
  if (defaults !== 1)
    throw new Error(`[${mode}] perk drafts need exactly one default (found ${defaults})`)
}

/** Loaded presets, keyed by mode id. */
const DRAFT_REGISTRY = new Map<GameMode, readonly PerkDraft[]>()

/** Validate an untrusted sidecar value into a typed file. Throws a `ZodError`. */
export function parsePerkDraftFile(json: unknown): PerkDraftFile {
  return PerkDraftFileSchema.parse(json)
}

/**
 * Parse, check against the loaded mode, and register a sidecar. Run after
 * `loadTree(mode, …)`. Throws on any invalid input.
 */
export function loadPerkDrafts(mode: GameMode, json: unknown): void {
  const file = parsePerkDraftFile(json)
  if (file.mode !== mode)
    throw new Error(`perk draft file for '${mode}' says it is for '${file.mode}'`)
  validatePerkDrafts(mode, getModeDefinition(mode), file.drafts)
  DRAFT_REGISTRY.set(mode, file.drafts)
}

/** A mode's presets, in file order; a mode with no sidecar has only "No perks". */
export function getPerkDrafts(mode: GameMode): readonly PerkDraft[] {
  return DRAFT_REGISTRY.get(mode) ?? [NO_PERKS_DRAFT]
}

/** The mode's default preset. */
export function getDefaultPerkDraft(mode: GameMode): PerkDraft {
  return getPerkDrafts(mode).find((d) => d.default === true) ?? NO_PERKS_DRAFT
}

/** The preset `id` of a mode, or its default when there is no such preset. */
export function resolvePerkDraft(mode: GameMode, id: string | undefined): PerkDraft {
  return getPerkDrafts(mode).find((d) => d.id === id) ?? getDefaultPerkDraft(mode)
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

/** The perks offered to both players under `draft`: a random `offered` of the mode's. */
export function drawPerkOffer(
  def: ModeDefinition,
  draft: PerkDraft,
  rng: () => number = Math.random,
): string[] {
  return sample(
    (def.perks ?? []).map((p) => p.id),
    draft.offered,
    rng,
  )
}

/** Whether `picks` is exactly `count` distinct perks out of `offer`. */
export function isValidPerkPick(
  offer: readonly string[],
  count: number,
  picks: readonly unknown[],
): picks is string[] {
  if (picks.length !== count) return false
  if (new Set(picks).size !== picks.length) return false
  return picks.every((p) => typeof p === 'string' && offer.includes(p))
}

/** A random valid pick: what a player who didn't choose in time (or the bot) gets. */
export function randomPerkPick(
  offer: readonly string[],
  count: number,
  rng: () => number = Math.random,
): string[] {
  return sample(offer, count, rng)
}
