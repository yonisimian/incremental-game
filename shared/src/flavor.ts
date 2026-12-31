import type { MilestoneFlavor, ModeDefinition, ModeFlavor, PerkFlavor } from './modes/types.js'

// ─── Flavor resolution ───────────────────────────────────────────────

/**
 * Resolve the active cosmetic flavor for a mode. Returns the flavor whose `id`
 * matches `flavorId`, or the first (default) flavor when `flavorId` is omitted
 * or unknown. A mode always has at least one flavor (enforced by the schema),
 * so this never returns `undefined`. This is the single seam a future
 * flavor-picker plugs into — render code resolves through here instead of
 * reaching for a fixed flavor.
 */
export function getModeFlavor(mode: ModeDefinition, flavorId?: string): ModeFlavor {
  if (flavorId !== undefined) {
    const match = mode.flavors.find((f) => f.id === flavorId)
    if (match) return match
  }
  return mode.flavors[0]
}

// ─── Cached lookup maps ──────────────────────────────────────────────
// Flavor arrays are tiny (2–6 entries) but looked up on every render tick.
// WeakMap keyed by flavor identity avoids rebuilding on each call.

const resourceIconCache = new WeakMap<ModeFlavor, Map<string, string>>()
const resourceNameCache = new WeakMap<ModeFlavor, Map<string, string>>()
const upgradeNameCache = new WeakMap<ModeFlavor, Map<string, string>>()
const upgradeIconCache = new WeakMap<ModeFlavor, Map<string, string>>()
const upgradeDescCache = new WeakMap<ModeFlavor, Map<string, string>>()
const generatorNameCache = new WeakMap<ModeFlavor, Map<string, string>>()
const generatorIconCache = new WeakMap<ModeFlavor, Map<string, string>>()
const attackNameCache = new WeakMap<ModeFlavor, Map<string, string>>()
const attackIconCache = new WeakMap<ModeFlavor, Map<string, string>>()
const attackDescCache = new WeakMap<ModeFlavor, Map<string, string>>()
const pactNameCache = new WeakMap<ModeFlavor, Map<string, string>>()
const pactIconCache = new WeakMap<ModeFlavor, Map<string, string>>()
const pactDescCache = new WeakMap<ModeFlavor, Map<string, string>>()
const perkCache = new WeakMap<ModeFlavor, Map<string, PerkFlavor>>()
const milestoneCache = new WeakMap<ModeFlavor, Map<string, MilestoneFlavor>>()
const categoryNameCache = new WeakMap<ModeFlavor, Map<string, string>>()
const categoryIconCache = new WeakMap<ModeFlavor, Map<string, string>>()
const categoryColorCache = new WeakMap<ModeFlavor, Map<string, string>>()

function getOrBuild<K extends object, V = string>(
  wm: WeakMap<K, Map<string, V>>,
  key: K,
  build: () => Map<string, V>,
): Map<string, V> {
  let m = wm.get(key)
  if (!m) {
    m = build()
    wm.set(key, m)
  }
  return m
}

function warnMissing(kind: string, id: string): void {
  console.warn(`[flavor] missing ${kind} for '${id}'`)
}

// ─── Public helpers ──────────────────────────────────────────────────

/** Return the display icon for a resource key within the given flavor. */
export function getResourceIcon(flavor: ModeFlavor, key: string): string {
  const m = getOrBuild(
    resourceIconCache,
    flavor,
    () => new Map(flavor.resources.map((r) => [r.key, r.icon])),
  )
  const v = m.get(key)
  if (v === undefined) warnMissing('resource icon', key)
  return v ?? key
}

/** Return the display name for a resource key within the given flavor. */
export function getResourceName(flavor: ModeFlavor, key: string): string {
  const m = getOrBuild(
    resourceNameCache,
    flavor,
    () => new Map(flavor.resources.map((r) => [r.key, r.displayName])),
  )
  const v = m.get(key)
  if (v === undefined) warnMissing('resource name', key)
  return v ?? key
}

/** Return the display name for an upgrade id within the given flavor. */
export function getUpgradeName(flavor: ModeFlavor, id: string): string {
  const m = getOrBuild(
    upgradeNameCache,
    flavor,
    () => new Map(flavor.upgrades.map((u) => [u.id, u.name])),
  )
  const v = m.get(id)
  if (v === undefined) warnMissing('upgrade name', id)
  return v ?? id
}

/** Return the single-glyph node icon for an upgrade id within the given flavor. */
export function getUpgradeIcon(flavor: ModeFlavor, id: string): string {
  const m = getOrBuild(
    upgradeIconCache,
    flavor,
    () => new Map(flavor.upgrades.map((u) => [u.id, u.icon])),
  )
  const v = m.get(id)
  if (v === undefined) warnMissing('upgrade icon', id)
  return v ?? id
}

/** Return the display description for an upgrade id within the given flavor. */
export function getUpgradeDescription(flavor: ModeFlavor, id: string): string {
  const m = getOrBuild(
    upgradeDescCache,
    flavor,
    () => new Map(flavor.upgrades.map((u) => [u.id, u.description])),
  )
  const v = m.get(id)
  if (v === undefined) warnMissing('upgrade description', id)
  return v ?? ''
}

/** Return the display name for a generator id within the given flavor. */
export function getGeneratorName(flavor: ModeFlavor, id: string): string {
  const m = getOrBuild(
    generatorNameCache,
    flavor,
    () => new Map(flavor.generators.map((g) => [g.id, g.name])),
  )
  const v = m.get(id)
  if (v === undefined) warnMissing('generator name', id)
  return v ?? id
}

/** Return the display icon for a generator id within the given flavor. */
export function getGeneratorIcon(flavor: ModeFlavor, id: string): string {
  const m = getOrBuild(
    generatorIconCache,
    flavor,
    () => new Map(flavor.generators.map((g) => [g.id, g.icon])),
  )
  const v = m.get(id)
  if (v === undefined) warnMissing('generator icon', id)
  return v ?? id
}

/** Return the display name for an attack id within the given flavor. */
export function getAttackName(flavor: ModeFlavor, id: string): string {
  const m = getOrBuild(
    attackNameCache,
    flavor,
    () => new Map(flavor.attacks.map((a) => [a.id, a.name])),
  )
  const v = m.get(id)
  if (v === undefined) warnMissing('attack name', id)
  return v ?? id
}

/** Return the display icon for an attack id within the given flavor. */
export function getAttackIcon(flavor: ModeFlavor, id: string): string {
  const m = getOrBuild(
    attackIconCache,
    flavor,
    () => new Map(flavor.attacks.map((a) => [a.id, a.icon])),
  )
  const v = m.get(id)
  if (v === undefined) warnMissing('attack icon', id)
  return v ?? id
}

/** Return the display description for an attack id within the given flavor. */
export function getAttackDescription(flavor: ModeFlavor, id: string): string {
  const m = getOrBuild(
    attackDescCache,
    flavor,
    () => new Map(flavor.attacks.map((a) => [a.id, a.description])),
  )
  const v = m.get(id)
  if (v === undefined) warnMissing('attack description', id)
  return v ?? ''
}

/** Return the display name for a pact id within the given flavor. */
export function getPactName(flavor: ModeFlavor, id: string): string {
  const m = getOrBuild(
    pactNameCache,
    flavor,
    () => new Map(flavor.pacts.map((p) => [p.id, p.name])),
  )
  const v = m.get(id)
  if (v === undefined) warnMissing('pact name', id)
  return v ?? id
}

/** Return the display icon for a pact id within the given flavor. */
export function getPactIcon(flavor: ModeFlavor, id: string): string {
  const m = getOrBuild(
    pactIconCache,
    flavor,
    () => new Map(flavor.pacts.map((p) => [p.id, p.icon])),
  )
  const v = m.get(id)
  if (v === undefined) warnMissing('pact icon', id)
  return v ?? id
}

/** Return the display description for a pact id within the given flavor. */
export function getPactDescription(flavor: ModeFlavor, id: string): string {
  const m = getOrBuild(
    pactDescCache,
    flavor,
    () => new Map(flavor.pacts.map((p) => [p.id, p.description])),
  )
  const v = m.get(id)
  if (v === undefined) warnMissing('pact description', id)
  return v ?? ''
}

/** Return the display name for a category id within the given flavor. */
export function getCategoryName(flavor: ModeFlavor, id: string): string {
  const m = getOrBuild(
    categoryNameCache,
    flavor,
    () => new Map((flavor.categories ?? []).map((c) => [c.id, c.name])),
  )
  const v = m.get(id)
  if (v === undefined) warnMissing('category name', id)
  return v ?? id
}

/** Return the icon for a category id within the given flavor. */
export function getCategoryIcon(flavor: ModeFlavor, id: string): string {
  const m = getOrBuild(
    categoryIconCache,
    flavor,
    () => new Map((flavor.categories ?? []).map((c) => [c.id, c.icon])),
  )
  const v = m.get(id)
  if (v === undefined) warnMissing('category icon', id)
  return v ?? id
}

/** Neutral gray for a category with no color, so a gap still draws. */
const FALLBACK_CATEGORY_COLOR = '#808080'

/** Return the `#rrggbb` color for a category id within the given flavor. */
export function getCategoryColor(flavor: ModeFlavor, id: string): string {
  const m = getOrBuild(
    categoryColorCache,
    flavor,
    () => new Map((flavor.categories ?? []).map((c) => [c.id, c.color])),
  )
  const v = m.get(id)
  if (v === undefined) warnMissing('category color', id)
  return v ?? FALLBACK_CATEGORY_COLOR
}

/**
 * Display data for a perk id within the given flavor: its name, icon and
 * description. An unknown id falls back to the id as name and icon.
 */
export function getPerkFlavor(flavor: ModeFlavor, id: string): PerkFlavor {
  const m = getOrBuild(perkCache, flavor, () => new Map((flavor.perks ?? []).map((p) => [p.id, p])))
  const v = m.get(id)
  if (v === undefined) warnMissing('perk', id)
  return v ?? { id, name: id, icon: id, description: '' }
}

/**
 * Display data for a milestone id within the given flavor: its name, icon and
 * reward description. An unknown id falls back to the id as name and icon.
 */
export function getMilestoneFlavor(flavor: ModeFlavor, id: string): MilestoneFlavor {
  const m = getOrBuild(
    milestoneCache,
    flavor,
    () => new Map((flavor.milestones ?? []).map((p) => [p.id, p])),
  )
  const v = m.get(id)
  if (v === undefined) warnMissing('milestone', id)
  return v ?? { id, name: id, icon: id, description: '' }
}
