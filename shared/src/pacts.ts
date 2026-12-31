// @game/shared — pure pact rules: which pacts are in force between two
// players, and what each is worth to its beneficiary.
//
// The pact twin of `attacks.ts`. A pact effect only *describes* a buff (its
// `apply` receives one player's state, like every effect); everything that
// needs both players lives here, and nothing here is called by an effect. The
// server is the only side holding both states, so it runs these resolvers and
// ships their results — cost factors stamped on `PlayerState.pactCostFactors`,
// production bonuses on `STATE_UPDATE.pactBonuses`.

import { scaledCost } from './cost.js'
import { cooldownUntilSec, startCooldown } from './cooldowns.js'
import { readEnemyStat } from './effects/enemy-stats.js'
import type { PartnerSnapshot } from './effects/enemy-stats.js'
import { applyEffect, isPartnerDirectedEffect, normalizeEffectOutputs } from './effects/registry.js'
import type { MirrorCostOutput, MirrorModifierOutput } from './effects/types.js'
import { bonusModifier } from './modifiers/pipeline.js'
import type { Modifier } from './modifiers/types.js'
import { readGameSec } from './game-clock.js'
import { isPactUnlocked, unlockedPacts } from './modes/index.js'
import type { ModeDefinition } from './modes/types.js'
import { makeSlotBudget } from './slots.js'
import { isCostAffordable } from './upgrade-costs.js'
import type {
  ActivePact,
  PactCostFactor,
  PactDefinition,
  PactKind,
  PactWatch,
  PlayerState,
  UpgradeDefinition,
} from './types.js'

export type { PartnerSnapshot } from './effects/enemy-stats.js'

// ─── Lookup ──────────────────────────────────────────────────────────

/**
 * `mode.pacts` by id, built once per mode definition and reused by every
 * resolver here — the `flavor.ts` pattern. The collectors run several times a
 * tick and a broadcast, so a map per call would dominate their cost. Keyed by
 * identity: a re-registered (patched) mode is a new key.
 */
const pactIndexCache = new WeakMap<ModeDefinition, ReadonlyMap<string, PactDefinition>>()

function pactIndex(mode: ModeDefinition): ReadonlyMap<string, PactDefinition> {
  let index = pactIndexCache.get(mode)
  if (!index) {
    index = new Map(mode.pacts.map((p) => [p.id, p]))
    pactIndexCache.set(mode, index)
  }
  return index
}

// ─── In force ────────────────────────────────────────────────────────

/**
 * The pacts whose buffs `owner` enjoys right now, in a stable order: every
 * passive pact `owner` has unlocked, then every **mutual** passive pact
 * `partner` has unlocked, then `owner`'s open active-pact windows, then
 * `partner`'s open **mutual** active-pact windows — each skipping a pact
 * already listed. The single walk both pact collectors share, so "what is in
 * force" can't be answered differently for prices than for production. An
 * open window is simply a pact in force for a while.
 *
 * Every pact listed resolves against the *partner*: an owner-held pact reads
 * the enemy by definition, and a partner-held mutual pact benefits `owner` by
 * reading its holder — who is, from `owner`'s side, the enemy. A pact both
 * players have signed appears once, not twice: "the enemy gains the same from
 * yours" is one treaty, not a doubled one.
 */
export function pactsInForce(
  owner: Readonly<PlayerState>,
  partner: Readonly<PlayerState>,
  mode: ModeDefinition,
): PactDefinition[] {
  const pactById = pactIndex(mode)
  const inForce: PactDefinition[] = []
  const seen = new Set<string>()
  for (const id of unlockedPacts(owner, mode)) {
    const pact = pactById.get(id)
    if (pact?.kind !== 'passive') continue
    inForce.push(pact)
    seen.add(id)
  }
  for (const id of unlockedPacts(partner, mode)) {
    const pact = pactById.get(id)
    if (pact?.kind !== 'passive' || pact.mutual !== true || seen.has(id)) continue
    inForce.push(pact)
    seen.add(id)
  }
  for (const id of openWindowIds(owner)) {
    const pact = pactById.get(id)
    if (pact?.kind !== 'active' || seen.has(id)) continue
    inForce.push(pact)
    seen.add(id)
  }
  for (const id of openWindowIds(partner)) {
    const pact = pactById.get(id)
    if (pact?.kind !== 'active' || pact.mutual !== true || seen.has(id)) continue
    inForce.push(pact)
    seen.add(id)
  }
  return inForce
}

/** Ids of the active-pact windows open on `state` at its own game clock. */
function openWindowIds(state: Readonly<PlayerState>): string[] {
  return openPactWindows(state, readGameSec(state)).map((w) => w.pact)
}

/**
 * Whether `pact` reaches the other player while in force: it is `mutual` (they
 * get the same buffs), or it carries a partner-directed effect (a gift such as
 * `partnerAutoClick`, flagged `partnerDirected` in the registry — the same
 * trait the validator reads).
 */
function reachesPartner(pact: PactDefinition): boolean {
  if (pact.mutual === true) return true
  return (pact.effects ?? []).some((ref) => isPartnerDirectedEffect(ref.type))
}

/**
 * `partner`'s open active-pact windows that reach the other player (see
 * {@link reachesPartner}), with their closing time on `partner`'s clock — what
 * lets the viewer count down a treaty they did not sign.
 */
export function sharedPactWindows(
  partner: Readonly<PlayerState>,
  mode: ModeDefinition,
): ActivePact[] {
  const pactById = pactIndex(mode)
  return openPactWindows(partner, readGameSec(partner)).filter((w) => {
    const pact = pactById.get(w.pact)
    return pact?.kind === 'active' && reachesPartner(pact)
  })
}

/**
 * The pacts of `partner`'s that reach the other player right now — unlocked
 * mutual passive ones in mode declaration order, then open active-pact windows
 * that are mutual or carry a gift. What the server reveals of a partner's
 * pacts (`OpponentView.pacts`): only these already affect the viewer, so a
 * one-sided pact stays hidden. A caller that has already computed the
 * `sharedPactWindows` (the server ships both) passes them as `windows`.
 */
export function sharedPacts(
  partner: Readonly<PlayerState>,
  mode: ModeDefinition,
  windows: readonly ActivePact[] = sharedPactWindows(partner, mode),
): string[] {
  const pactById = pactIndex(mode)
  const passive = unlockedPacts(partner, mode).filter((id) => {
    const pact = pactById.get(id)
    return pact?.kind === 'passive' && pact.mutual === true
  })
  return [...passive, ...windows.map((w) => w.pact)]
}

// ─── Cost factors ────────────────────────────────────────────────────

/**
 * The entities a `mirrorCost` output is in force on right now: those in its
 * scope (one named id, or every entity of the scope) that `partner` owns more
 * levels / copies of than `owner` — "they already bought what you are about to
 * buy". Expanding a whole-scope target here is what keeps the stamped list
 * concrete, so the price paths need no scope-wide branch of their own.
 */
function mirroredEntities(
  out: MirrorCostOutput,
  owner: Readonly<PlayerState>,
  partner: Readonly<PlayerState>,
  mode: ModeDefinition,
): string[] {
  const ids =
    out.id !== undefined
      ? [out.id]
      : out.scope === 'upgrade'
        ? mode.upgrades.map((u) => u.id)
        : mode.generators.map((g) => g.id)
  const [own, theirs] =
    out.scope === 'upgrade'
      ? [owner.upgrades, partner.upgrades]
      : [owner.generators, partner.generators]
  return ids.filter((id) => (theirs[id] ?? 0) > (own[id] ?? 0))
}

/**
 * The discounts in force on `owner`'s prices — the cost-path pact collector,
 * gathered from every pact `pactsInForce` lists and resolved against `partner`.
 * Each `mirrorCost`-emitting effect contributes one concrete `{ scope, id }`
 * entry per entity the partner is ahead on (see {@link mirroredEntities}),
 * tagged with the granting pact. No owned-count compounding — a pact is in
 * force or it isn't — and no `power`: pacts have no stats to scale by.
 *
 * The server stamps the result onto {@link PlayerState.pactCostFactors}
 * wherever a price is about to be judged or shown (the same cadence as
 * `incomingCostFactors`, since the partner's level can change on any message);
 * `pactCostFactors` in `cost.ts` is the victim-side read.
 */
export function collectPactCostFactors(
  owner: Readonly<PlayerState>,
  partner: Readonly<PlayerState>,
  mode: ModeDefinition,
): PactCostFactor[] {
  const factors: PactCostFactor[] = []
  for (const pact of pactsInForce(owner, partner, mode)) {
    for (const ref of pact.effects ?? []) {
      for (const out of normalizeEffectOutputs(applyEffect(ref, owner, mode))) {
        if (!('kind' in out) || out.kind !== 'mirrorCost') continue
        for (const id of mirroredEntities(out, owner, partner, mode)) {
          factors.push({
            pact: pact.id,
            scope: out.scope,
            id,
            ...(out.costFactor !== undefined ? { costFactor: out.costFactor } : {}),
            ...(out.scalingFactor !== undefined ? { scalingFactor: out.scalingFactor } : {}),
          })
        }
      }
    }
  }
  return factors
}

// ─── Production bonuses ──────────────────────────────────────────────

/**
 * What one pact in force is worth to its beneficiary right now — for the
 * pipeline (flattened by {@link pactModifiers}) and for the relations panel,
 * which lists it per pact. Resolved server-side and shipped on `STATE_UPDATE`,
 * since the enemy stats it reads are never sent.
 */
export interface PactBonus {
  /** Pact id (matches {@link PactDefinition.id}). */
  readonly pact: string
  /** The resolved modifiers, as authored — may still name the virtual `highlightFactor`. Never empty. */
  readonly modifiers: readonly Modifier[]
}

/**
 * Turn one mirrored rule into the modifier it is worth against `partner`:
 * `perUnit × stat`, bounded by `cap`, applied at the rule's stage — additive
 * adds the bonus, increased adds it to the target's bucket as a fraction,
 * multiplicative scales by `1 + bonus`. `null` when the bonus is
 * nothing (the partner has none of the source), so a worthless pact reports and
 * applies nothing rather than a neutral modifier.
 */
function resolveMirroredModifier(
  out: MirrorModifierOutput,
  partner: PartnerSnapshot,
): Modifier | null {
  const stat = readEnemyStat(partner, out.source)
  const raw = out.perUnit * stat
  const bonus = out.cap === undefined ? raw : Math.min(raw, out.cap)
  if (!(bonus > 0)) return null
  return bonusModifier(out.stage, out.field, bonus)
}

/**
 * What each pact in force is worth to `owner` right now — the production-path
 * pact collector, the twin of {@link collectPactCostFactors}. Walks
 * `pactsInForce`, runs each ref against the owner (the signature every effect
 * is owed; neither pact effect reads it), keeps the `mirrorModifier` outputs
 * and resolves each against the *partner* snapshot — the enemy's stats, and
 * the enemy's **pact-free** rates (see {@link PartnerSnapshot}), which is what
 * keeps two rate-mirroring pacts a single pass rather than a fixed point.
 *
 * Every pact listed resolves against `partner`, a partner-held mutual pact
 * included: it benefits `owner` by reading its holder, who is `owner`'s enemy.
 * So one snapshot suffices, and the server calls this once per player with the
 * roles swapped.
 *
 * A `pactModifier` output (from `pactProductionModifier`) needs no partner: it
 * is kept verbatim, in authoring order beside the resolved mirrors.
 *
 * Bonuses come out **as authored**, which can include the virtual
 * `highlightFactor` field. Run them through `resolveEnemyDebuffs` (whose
 * arithmetic is direction-neutral) before handing them to the pipeline, as the
 * debuffs are. A pact whose rules all resolve to nothing is omitted.
 */
export function collectPactBonuses(
  owner: Readonly<PlayerState>,
  partner: PartnerSnapshot,
  mode: ModeDefinition,
): PactBonus[] {
  const bonuses: PactBonus[] = []
  for (const pact of pactsInForce(owner, partner.state, mode)) {
    const modifiers: Modifier[] = []
    for (const ref of pact.effects ?? []) {
      for (const out of normalizeEffectOutputs(applyEffect(ref, owner, mode))) {
        if (!('kind' in out)) continue
        if (out.kind === 'pactModifier') {
          modifiers.push(out.modifier)
        } else if (out.kind === 'mirrorModifier') {
          const modifier = resolveMirroredModifier(out, partner)
          if (modifier) modifiers.push(modifier)
        }
      }
    }
    if (modifiers.length > 0) bonuses.push({ pact: pact.id, modifiers })
  }
  return bonuses
}

/**
 * The automatic clicks per second `pact` grants the signer's **partner** while
 * in force — its `partnerAutoClick` outputs, summed. Judged by output kind, as
 * every consumer judges an effect, so the relations panel ("does this treaty
 * gift me clicks?") and the server read one figure. `0` for a pact carrying
 * none.
 */
export function pactAutoClicksPerSec(
  pact: PactDefinition,
  signer: Readonly<PlayerState>,
  mode: ModeDefinition,
): number {
  let clicksPerSec = 0
  for (const ref of pact.effects ?? []) {
    for (const out of normalizeEffectOutputs(applyEffect(ref, signer, mode))) {
      if ('kind' in out && out.kind === 'partnerAutoClick') clicksPerSec += out.clicksPerSec
    }
  }
  return clicksPerSec
}

/**
 * Automatic clicks per second `signer`'s open active-pact windows grant their
 * **partner**, summed across windows (two such pacts stack). Judged on the
 * signer's clock, as every window is. Resolved server-side: the partner's click
 * income and click target live there.
 */
export function collectPartnerAutoClicks(
  signer: Readonly<PlayerState>,
  mode: ModeDefinition,
): number {
  const pactById = pactIndex(mode)
  let clicksPerSec = 0
  for (const id of openWindowIds(signer)) {
    const pact = pactById.get(id)
    if (pact?.kind !== 'active') continue
    clicksPerSec += pactAutoClicksPerSec(pact, signer, mode)
  }
  return clicksPerSec
}

/** Flatten resolved bonuses for the pipeline (still unresolved for the virtual target). */
export function pactModifiers(bonuses: readonly PactBonus[]): Modifier[] {
  return bonuses.flatMap((b) => b.modifiers)
}

// ─── Activation ──────────────────────────────────────────────────────
//
// The active-attack lifecycle with the strike removed: activate (pay) →
// preparation (`prepareTimeSec`) → window (`durationSec`) → cooldown
// (`cooldownSec`). Both ends of the window are stamped at activation, on the
// signer's own clock, so the client predicts the whole life with the same
// function the server applies — `applyPactActivation` — and the reconcile
// replays it. Nothing needs the partner's state to open a window, so unlike an
// attack's strike there is no server-side resolution step: a window simply
// reads as in force once the clock reaches `opensAtSec`.

/**
 * Why an active pact cannot be activated right now. `unaffordable` is the only
 * transient reason (wait for income); the rest are permanent for the current
 * state — the order `attackBlockReason` uses.
 */
export type PactBlockReason =
  | 'unknown' // no such pact
  | 'not-active' // a passive pact (always-on, never activated)
  | 'locked' // not yet unlocked (no gating upgrade owned)
  | 'no-effects' // an effect-less placeholder — nothing to activate
  | 'already-preparing' // activated; its window has not opened yet
  | 'watching' // conditional: activated, and waiting on the enemy
  | 'already-active' // this pact's window is still open
  | 'cooling-down' // the window closed; its cooldown has not elapsed
  | 'unaffordable' // valid target, cannot pay the activation cost yet

/**
 * An active pact's activation cost resolved to concrete per-currency amounts,
 * each evaluated at level 0 (pacts have no cost curve). Empty when unset.
 */
export function getPactActivationCost(def: PactDefinition): Record<string, number> {
  const cost: Record<string, number> = {}
  for (const [currency, entry] of Object.entries(def.activationCost ?? {})) {
    cost[currency] = scaledCost(entry, 0)
  }
  return cost
}

/**
 * An active pact's preparation, in game seconds: the delay between activation
 * and its window opening. `0` (the window opens on the activating tick) when
 * unset.
 */
export function getPactPrepareTimeSec(def: PactDefinition): number {
  return def.prepareTimeSec ?? 0
}

/**
 * Game-clock time pact `pactId`'s window opens, while it is still preparing
 * (activated, not yet open), or `null` when it is not preparing. For a
 * conditional pact, the time its watch starts.
 */
export function preparingPactOpensAtSec(
  state: Readonly<PlayerState>,
  pactId: string,
): number | null {
  const gameSec = readGameSec(state)
  const window = state.activePacts?.find((w) => w.pact === pactId && w.opensAtSec > gameSec)
  if (window) return window.opensAtSec
  const watch = state.pactWatches?.find((w) => w.pact === pactId && w.startsAtSec > gameSec)
  return watch?.startsAtSec ?? null
}

/**
 * Game-clock time pact `pactId`'s open window closes, or `null` when none is
 * open. A window still preparing, or closed but not swept yet, reads as `null`.
 */
export function activePactExpiresAtSec(
  state: Readonly<PlayerState>,
  pactId: string,
): number | null {
  const gameSec = readGameSec(state)
  const window = openPactWindows(state, gameSec).find((w) => w.pact === pactId)
  return window?.expiresAtSec ?? null
}

/**
 * The pact windows in `state` in force at `gameSec`: opened (`opensAtSec` at
 * or before it) and not yet closed (strictly before `expiresAtSec`). Pure;
 * every reader applies this test at read time, so a window starts working the
 * moment its preparation ends.
 */
export function openPactWindows(state: Readonly<PlayerState>, gameSec: number): ActivePact[] {
  return (state.activePacts ?? []).filter(
    (w) => w.opensAtSec <= gameSec && w.expiresAtSec > gameSec,
  )
}

/**
 * Drop the pact windows that have closed by `gameSec`, keeping those still
 * preparing; delete the field once empty — absent rather than `[]`, the
 * convention `activeDebuffs` and `cooldowns` follow, so a quiet round carries
 * nothing. The third of the server tick's sweeps, beside `sweepDebuffWindows`
 * and `sweepCooldowns`; the readers already ignore a closed window at read
 * time, so this only bounds the array.
 */
export function sweepPactWindows(state: PlayerState, gameSec: number): void {
  if (!state.activePacts) return
  const live = state.activePacts.filter((w) => w.expiresAtSec > gameSec)
  if (live.length === 0) delete state.activePacts
  else if (live.length !== state.activePacts.length) state.activePacts = live
}

/** The reason pact `pactId` cannot be activated right now, or `null` if it can. */
export function pactBlockReason(
  state: Readonly<PlayerState>,
  pactId: string,
  mode: ModeDefinition,
): PactBlockReason | null {
  const def = pactIndex(mode).get(pactId)
  if (!def) return 'unknown'
  if (def.kind !== 'active') return 'not-active'
  if (!isPactUnlocked(state, mode, pactId)) return 'locked'
  if ((def.effects?.length ?? 0) === 0) return 'no-effects'
  if (preparingPactOpensAtSec(state, pactId) !== null) return 'already-preparing'
  if (runningPactWatch(state, pactId)) return 'watching'
  if (activePactExpiresAtSec(state, pactId) !== null) return 'already-active'
  if (cooldownUntilSec(state, 'pact', pactId) !== null) return 'cooling-down'
  if (!isCostAffordable(state.resources, getPactActivationCost(def))) return 'unaffordable'
  return null
}

/** Whether pact `pactId` can be activated right now (`pactBlockReason === null`). */
export function isValidPactActivation(
  state: Readonly<PlayerState>,
  pactId: string,
  mode: ModeDefinition,
): boolean {
  return pactBlockReason(state, pactId, mode) === null
}

/**
 * Activate pact `pactId` on `state`: deduct the activation cost, schedule its
 * window to open after `prepareTimeSec` and stay open for `durationSec`, and —
 * the window's end being known now — stamp its cooldown to lift `cooldownSec`
 * after that. Mutates `state`; callers validate first
 * (`isValidPactActivation`). Never touches `score`.
 *
 * The window is paid in whole income ticks, judged on the signer's clock for
 * both players: a `durationSec` that is a whole number of ticks pays exactly
 * that many to each side; any other rounds to a neighbouring whole tick.
 *
 * A conditional pact opens a watch instead: its window and its cooldown wait
 * on the enemy (see {@link resolvePactWatches}).
 */
export function applyPactActivation(
  state: PlayerState,
  pactId: string,
  mode: ModeDefinition,
): void {
  const def = pactIndex(mode).get(pactId)
  if (!def) return
  for (const [currency, amount] of Object.entries(getPactActivationCost(def))) {
    state.resources[currency] = (state.resources[currency] ?? 0) - amount
  }
  const opensAtSec = readGameSec(state) + getPactPrepareTimeSec(def)
  if (def.condition) {
    const watch: PactWatch = {
      pact: pactId,
      startsAtSec: opensAtSec,
      endsAtSec: opensAtSec + def.condition.withinSec,
      seen: 0,
    }
    state.pactWatches = [...(state.pactWatches ?? []).filter((w) => w.pact !== pactId), watch]
    return
  }
  openPactWindow(state, def, opensAtSec)
}

/** Open `def`'s window on `state` at `opensAtSec`, and stamp the rest after it. */
function openPactWindow(state: PlayerState, def: PactDefinition, opensAtSec: number): void {
  const pactId = def.id
  const expiresAtSec = opensAtSec + (def.durationSec ?? 0)
  const others = (state.activePacts ?? []).filter((w) => w.pact !== pactId)
  state.activePacts = [...others, { pact: pactId, opensAtSec, expiresAtSec }]
  if (def.cooldownSec !== undefined)
    startCooldown(state, 'pact', pactId, expiresAtSec + def.cooldownSec)
}

// ─── Conditional pacts ───────────────────────────────────────────────
//
// A pact with a `condition` is a bet on the enemy: activate (pay) →
// preparation → watch (`withinSec`) → met: window → cooldown, or missed:
// cooldown alone. Only the server sees the enemy spend, so it counts and
// resolves; the client predicts the watch opening and nothing after it.

/** Pact `pactId`'s watch on `state`, once it has started, or `null`. */
export function runningPactWatch(state: Readonly<PlayerState>, pactId: string): PactWatch | null {
  const gameSec = readGameSec(state)
  return state.pactWatches?.find((w) => w.pact === pactId && w.startsAtSec <= gameSec) ?? null
}

/**
 * Count what the enemy just spent (per resource) toward `watcher`'s running
 * watches. A watch still preparing, or past its end, counts nothing.
 */
export function countEnemySpending(
  watcher: PlayerState,
  spent: Readonly<Record<string, number>>,
  mode: ModeDefinition,
): void {
  if (!watcher.pactWatches) return
  const gameSec = readGameSec(watcher)
  watcher.pactWatches = watcher.pactWatches.map((w) => {
    const condition = pactIndex(mode).get(w.pact)?.condition
    const amount = condition ? (spent[condition.resource] ?? 0) : 0
    if (!(amount > 0) || w.startsAtSec > gameSec || w.endsAtSec <= gameSec) return w
    return { ...w, seen: w.seen + amount }
  })
}

/**
 * End `state`'s watches that are decided: a met condition opens the pact's
 * window now, a watch past its end just starts the cooldown. Returns the ids
 * of the pacts met. Run each tick, after both clocks have advanced.
 */
export function resolvePactWatches(state: PlayerState, mode: ModeDefinition): string[] {
  const met: string[] = []
  const gameSec = readGameSec(state)
  for (const watch of state.pactWatches ?? []) {
    const def = pactIndex(mode).get(watch.pact)
    if (def?.condition && watch.seen >= def.condition.amount) {
      met.push(watch.pact)
    } else if (watch.endsAtSec <= gameSec) {
      dropPactWatch(state, watch.pact)
      if (def?.cooldownSec !== undefined)
        startCooldown(state, 'pact', watch.pact, watch.endsAtSec + def.cooldownSec)
    }
  }
  for (const id of met) meetPactWatch(state, id, mode)
  return met
}

/**
 * Turn pact `pactId`'s watch into its open window, starting now. A no-op
 * without a watch. The simulator calls it for a logged match, where the enemy
 * isn't there to spend.
 */
export function meetPactWatch(state: PlayerState, pactId: string, mode: ModeDefinition): void {
  const def = pactIndex(mode).get(pactId)
  if (!def || !state.pactWatches?.some((w) => w.pact === pactId)) return
  dropPactWatch(state, pactId)
  openPactWindow(state, def, readGameSec(state))
}

/** Remove a watch; the field goes with the last one, as `activePacts` does. */
function dropPactWatch(state: PlayerState, pactId: string): void {
  const left = (state.pactWatches ?? []).filter((w) => w.pact !== pactId)
  if (left.length === 0) delete state.pactWatches
  else state.pactWatches = left
}

// ─── Pact slots ──────────────────────────────────────────────────────
//
// The pact twin of the attack budget: how many pacts of each kind a player
// can *hold*. Unlocking stays derived and monotonic; the cap refuses the
// *purchase* that would exceed it. The algorithm lives in `slots.ts`, shared
// with `attacks.ts`; this is the pact system's description of itself, and the
// rules under their own names.

const pactSlots = makeSlotBudget<PactKind>({
  grantType: 'pactSlots',
  readGrant: (out) =>
    'kind' in out && out.kind === 'pactSlots' ? { kind: out.pactKind, value: out.value } : null,
  unlockType: 'unlockPact',
  readUnlock: (out) => ('kind' in out && out.kind === 'pactUnlock' ? out.pact : null),
  entities: (mode) => mode.pacts,
  isUnlocked: (state, mode, id) => isPactUnlocked(state, mode, id),
  unlocked: (state, mode) => unlockedPacts(state, mode),
})

/** Whether the mode caps how many pacts of `kind` a player may hold. */
export function isPactKindCapped(mode: ModeDefinition, kind: PactKind): boolean {
  return pactSlots.isCapped(mode, kind)
}

/**
 * How many pacts of `kind` this player may hold: the mode's base grant plus
 * `value × owned` for every owned `pactSlots` upgrade naming the kind.
 * `Infinity` for a kind the mode never caps.
 */
export function pactLimit(
  state: Readonly<PlayerState>,
  mode: ModeDefinition,
  kind: PactKind,
): number {
  return pactSlots.limit(state, mode, kind)
}

/**
 * How many slots of `kind` this player's held pacts fill — the unlocked pacts
 * of the kind, each weighted by its `slotCostOf`. Counts *pacts*, not
 * unlock routes (see `SlotBudget.held`).
 */
export function pactSlotsHeld(
  state: Readonly<PlayerState>,
  mode: ModeDefinition,
  kind: PactKind,
): number {
  return pactSlots.held(state, mode, kind)
}

/**
 * Whether buying one more level of `def` fits the player's pact budget —
 * all-or-nothing over the pacts it would newly unlock, counting any slots it
 * grants itself (see `SlotBudget.hasSlotsFor`). An upgrade with no `unlockPact`
 * effect is never blocked here.
 */
export function hasPactSlotsFor(
  state: Readonly<PlayerState>,
  def: UpgradeDefinition,
  mode: ModeDefinition,
): boolean {
  return pactSlots.hasSlotsFor(state, def, mode)
}
