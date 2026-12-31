import type { ModeDefinition } from '../modes/types.js'
import type {
  EffectRef,
  MilestoneDefinition,
  PerkDefinition,
  PlayerState,
  UpgradeDefinition,
} from '../types.js'
import type { EffectDef, EffectHost, EffectOutput } from './types.js'

const registry = new Map<string, EffectDef<unknown>>()

/** A resolved effect plus its parsed params, cached per ref identity. */
interface PreparedEffect {
  readonly def: EffectDef<unknown>
  readonly params: unknown
}
const prepared = new WeakMap<EffectRef, PreparedEffect>()

/** Register an effect implementation under a unique `type` name. */
export function registerEffect<P>(type: string, def: EffectDef<P>): void {
  if (registry.has(type)) {
    throw new Error(`Effect type already registered: ${type}`)
  }
  registry.set(type, def as EffectDef<unknown>)
}

/** Look up a registered effect, or `undefined` if the type is unknown. */
export function resolveEffect(type: string): EffectDef<unknown> | undefined {
  return registry.get(type)
}

/** Every registered effect type name, sorted — the source list for the editor's picker. */
export function listEffectTypes(): string[] {
  return [...registry.keys()].sort()
}

/**
 * Whether effect `type` derives its output from live player state (see
 * {@link EffectDef.dynamic}). Unknown types are not dynamic — `prepareEffect`
 * owns that failure.
 */
export function isDynamicEffect(type: string): boolean {
  return registry.get(type)?.dynamic === true
}

/**
 * Whether effect `type` acts on a pact signer's partner rather than the signer
 * (see {@link EffectDef.partnerDirected}). Unknown types are not —
 * `prepareEffect` owns that failure.
 */
export function isPartnerDirectedEffect(type: string): boolean {
  return registry.get(type)?.partnerDirected === true
}

/**
 * Hosts an effect may be authored on when it declares none: the two
 * production-pipeline hosts, which fit every effect whose output
 * `collectModifiers` (or a gate it feeds) consumes. Offensive effects — the ones
 * only an attack strike or the enemy-debuff pass reads — opt out by declaring
 * their own {@link EffectDef.hosts}.
 */
export const DEFAULT_EFFECT_HOSTS: readonly EffectHost[] = ['mode', 'upgrade']

/** Where effect `type` may be authored (the default set when it declares none). */
export function effectHosts(type: string): readonly EffectHost[] {
  return registry.get(type)?.hosts ?? DEFAULT_EFFECT_HOSTS
}

/**
 * Whether effect `type` may be authored on `host`. An unknown type is allowed
 * here — `prepareEffect` owns that failure, and reporting it as a placement
 * error would be misleading.
 */
export function isEffectAllowedOn(type: string, host: EffectHost): boolean {
  return !registry.has(type) || effectHosts(type).includes(host)
}

/**
 * Resolve and validate a ref once, caching the result by ref identity.
 *
 * Effect refs are immutable data, so each distinct ref is validated exactly once;
 * every later call (e.g. per tick) reuses the cached params. Call this at startup
 * (see `validateModeDefinition`) to fail fast on malformed data.
 *
 * The ref's `type` discriminant is stripped before validation: the effect's
 * schema describes its params only. A strict schema would otherwise reject the
 * leftover `type` key.
 *
 * Throws on an unknown effect type: an unknown type is a bug that should surface
 * immediately rather than be silently dropped.
 */
export function prepareEffect(ref: EffectRef): PreparedEffect {
  const cached = prepared.get(ref)
  if (cached) return cached
  const def = registry.get(ref.type)
  if (!def) {
    throw new Error(`Unknown effect type: ${ref.type}`)
  }
  const { type: _type, ...rawParams } = ref
  const entry: PreparedEffect = { def, params: def.schema.parse(rawParams) }
  prepared.set(ref, entry)
  return entry
}

/**
 * Run an effect for the given state, returning output(s) or `null`.
 * Params are resolved + parsed once per ref (see `prepareEffect`).
 */
export function applyEffect(
  ref: EffectRef,
  state: Readonly<PlayerState>,
  mode: ModeDefinition,
): EffectOutput | readonly EffectOutput[] | null {
  const { def, params } = prepareEffect(ref)
  return def.apply(params, state, mode)
}

/**
 * Normalize an effect's single-or-array (or `null`) output into a flat array,
 * so consumers can iterate uniformly. A single {@link EffectOutput} is a tagged
 * object (a `Modifier` carries `stage`; a `GeneratorCostOutput` carries `kind`),
 * so the presence of either tag distinguishes it from an array.
 */
export function normalizeEffectOutputs(
  out: EffectOutput | readonly EffectOutput[] | null,
): readonly EffectOutput[] {
  if (!out) return []
  return 'stage' in out || 'kind' in out ? [out] : out
}

/** Perk id → definition, built once per mode (read on every held-effect walk). */
const perkByIdCache = new WeakMap<ModeDefinition, ReadonlyMap<string, PerkDefinition>>()

function perkById(mode: ModeDefinition): ReadonlyMap<string, PerkDefinition> {
  let index = perkByIdCache.get(mode)
  if (!index) {
    index = new Map((mode.perks ?? []).map((p) => [p.id, p]))
    perkByIdCache.set(mode, index)
  }
  return index
}

/** Milestone id → definition, built once per mode (read on every held-effect walk). */
const milestoneByIdCache = new WeakMap<ModeDefinition, ReadonlyMap<string, MilestoneDefinition>>()

/** A mode's milestones by id, built once per mode. */
export function milestoneById(mode: ModeDefinition): ReadonlyMap<string, MilestoneDefinition> {
  let index = milestoneByIdCache.get(mode)
  if (!index) {
    index = new Map((mode.milestones ?? []).map((m) => [m.id, m]))
    milestoneByIdCache.set(mode, index)
  }
  return index
}

/** The effect lists in a mode that hold at least one ref of a given type. */
interface TypeHolders {
  readonly refs: ReadonlySet<readonly EffectRef[]>
  readonly upgrades: readonly UpgradeDefinition[]
}

const holdersCache = new WeakMap<ModeDefinition, Map<string, TypeHolders>>()

/** Built once per mode and type, so a typed walk skips every source without one. */
function holdersOf(mode: ModeDefinition, type: string): TypeHolders {
  let byType = holdersCache.get(mode)
  if (!byType) {
    byType = new Map()
    holdersCache.set(mode, byType)
  }
  let holders = byType.get(type)
  if (!holders) {
    const refs = new Set<readonly EffectRef[]>()
    for (const list of [
      mode.effects,
      ...[...mode.upgrades, ...(mode.perks ?? [])].map((s) => s.effects),
      ...(mode.milestones ?? []).map((m) => m.reward.effects),
    ]) {
      if (list?.some((r) => r.type === type)) refs.add(list)
    }
    const upgrades = mode.upgrades.filter((u) => u.effects !== undefined && refs.has(u.effects))
    holders = { refs, upgrades }
    byType.set(type, holders)
  }
  return holders
}

/**
 * Visit every source of effects a player holds, with the level it is held at:
 * the mode's own effects (at `owned = 1`), each owned upgrade's (at its owned
 * count), each of the player's perks (at 1), then each milestone they have
 * claimed (its reward effects, at 1). The one walk every
 * held-effect collector shares, so a new kind of source is added here rather
 * than to each of them. With `type`, only sources holding a ref of it are visited.
 */
export function forEachHeldEffectSource(
  state: Readonly<PlayerState>,
  mode: ModeDefinition,
  visit: (refs: readonly EffectRef[], owned: number) => void,
  type?: string,
): void {
  const holders = type === undefined ? undefined : holdersOf(mode, type)
  const held = (refs: readonly EffectRef[] | undefined): refs is readonly EffectRef[] =>
    refs !== undefined && (!holders || holders.refs.has(refs))
  if (held(mode.effects)) visit(mode.effects, 1)
  for (const upgrade of holders?.upgrades ?? mode.upgrades) {
    const owned = state.upgrades[upgrade.id] ?? 0
    if (owned > 0 && held(upgrade.effects)) visit(upgrade.effects, owned)
  }
  if (state.perks) {
    const perks = perkById(mode)
    for (const id of state.perks) {
      const effects = perks.get(id)?.effects
      if (held(effects)) visit(effects, 1)
    }
  }
  if (state.milestones) {
    const milestones = milestoneById(mode)
    for (const id of state.milestones) {
      const effects = milestones.get(id)?.reward.effects
      if (held(effects)) visit(effects, 1)
    }
  }
}

/**
 * Visit every output of the `type` effects a player holds (see
 * {@link forEachHeldEffectSource}). Refs of any other type are skipped without
 * running them.
 */
export function forEachHeldEffectOutput(
  state: Readonly<PlayerState>,
  mode: ModeDefinition,
  type: string,
  visit: (out: EffectOutput, owned: number) => void,
): void {
  forEachHeldEffectSource(
    state,
    mode,
    (refs, owned) => {
      for (const ref of refs) {
        if (ref.type !== type) continue
        for (const out of normalizeEffectOutputs(applyEffect(ref, state, mode))) visit(out, owned)
      }
    },
    type,
  )
}
