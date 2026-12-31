import type { GeneratorDefinition } from './types.js'
import type { ModeDefinition } from './modes/types.js'

/**
 * What a generator produces, read off its `production` (see
 * `GeneratorProduction`). Exactly one of the two helpers below returns an id
 * for any generator.
 */

/** The resource `def` produces, or `null` for a meta generator. */
export function producedResource(def: GeneratorDefinition): string | null {
  return 'resource' in def.production ? def.production.resource : null
}

/** The generator whose copies `def` produces, or `null` for a resource generator. */
export function producedGenerator(def: GeneratorDefinition): string | null {
  return 'generator' in def.production ? def.production.generator : null
}

/** Whether `def` produces copies of another generator rather than a resource. */
export function isMetaGenerator(def: GeneratorDefinition): boolean {
  return producedGenerator(def) !== null
}

const resourceGeneratorCache = new WeakMap<ModeDefinition, readonly GeneratorDefinition[]>()

/**
 * The mode's generators that produce a resource, in mode order. What the
 * mode-wide generator synergies (`allGenerators` production bonuses,
 * `lowerTierBoost`, `dominantGenerator`, `balancedGenerators`) range over:
 * a meta generator's output is copies, not a resource rate, so a bonus sized
 * for resource output would be wildly off-scale on it. A meta generator is
 * boosted only by a modifier naming it.
 */
export function resourceGenerators(mode: ModeDefinition): readonly GeneratorDefinition[] {
  let gens = resourceGeneratorCache.get(mode)
  if (!gens) {
    gens = mode.generators.filter((g) => !isMetaGenerator(g))
    resourceGeneratorCache.set(mode, gens)
  }
  return gens
}

const metaGeneratorCache = new WeakMap<ModeDefinition, readonly GeneratorDefinition[]>()

/** The mode's meta generators, in mode order (empty in most modes). */
export function metaGenerators(mode: ModeDefinition): readonly GeneratorDefinition[] {
  let gens = metaGeneratorCache.get(mode)
  if (!gens) {
    gens = mode.generators.filter(isMetaGenerator)
    metaGeneratorCache.set(mode, gens)
  }
  return gens
}
