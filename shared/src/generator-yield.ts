import type { PlayerState } from './types.js'
import type { ModeDefinition } from './modes/types.js'
import { collectGeneratorOutputs } from './modes/index.js'
import { generatorRoom, producedGeneratorCount } from './generators.js'
import { metaGenerators, producedGenerator } from './generator-production.js'
import { MAX_RESOURCE } from './game-config.js'

/**
 * Copies per second each generator is being produced at by the player's meta
 * generators, keyed by the produced generator's id (several meta generators
 * naming one target add up). A meta generator's rate composes like any
 * generator's output — `(rate + add) × owned × (1 + inc) × mult` over the
 * modifiers naming it (see `GeneratorOutput`) — and no resource-wide stage
 * touches it. Empty when nothing is being produced.
 */
export function generatorYieldRates(
  state: Readonly<PlayerState>,
  mode: ModeDefinition,
): Record<string, number> {
  const metas = metaGenerators(mode)
  if (!metas.some((g) => (state.generators[g.id] ?? 0) > 0)) return {}
  const outputs = collectGeneratorOutputs(state, mode)
  const rates: Record<string, number> = {}
  for (const gen of metas) {
    const { effective } = outputs[gen.id]
    if (!(effective > 0)) continue
    const target = producedGenerator(gen)!
    rates[target] = Math.min(MAX_RESOURCE, (rates[target] ?? 0) + effective)
  }
  return rates
}

/**
 * Advance one tick of meta-generator production: each produced generator's
 * partial copy ({@link PlayerState.generatorProgress}) grows by its
 * {@link generatorYieldRates} rate × `tickSec`, and every whole copy it fills
 * moves into `state.generators`, counted in `state.producedGenerators` so it
 * never raises the price of the next bought copy.
 *
 * Every rate is read before any copy is credited, so a chain (`g5 → g4 → g0`)
 * advances one step per tick and the order of `mode.generators` never matters.
 * A limited generator takes copies only up to its room (`generatorRoom`):
 * copies past it are lost, so a full generator doesn't bank a burst for when a
 * sale or a raise frees room.
 *
 * Called by the server's match tick and the simulator right after passive
 * income, so a produced copy starts producing on the next tick.
 */
export function applyGeneratorYieldTick(
  state: PlayerState,
  mode: ModeDefinition,
  tickSec: number,
): void {
  const rates = generatorYieldRates(state, mode)
  for (const [target, rate] of Object.entries(rates)) {
    const def = mode.generators.find((g) => g.id === target)
    if (!def) continue
    const progress = (state.generatorProgress?.[target] ?? 0) + rate * tickSec
    const whole = Math.floor(progress)
    state.generatorProgress = { ...state.generatorProgress, [target]: progress - whole }
    const minted = Math.min(whole, generatorRoom(state, mode, def))
    if (minted <= 0) continue
    const produced = producedGeneratorCount(state, target) + minted
    state.generators[target] = (state.generators[target] ?? 0) + minted
    state.producedGenerators = { ...state.producedGenerators, [target]: produced }
  }
}
