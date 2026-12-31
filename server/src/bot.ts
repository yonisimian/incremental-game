import type {
  AttackDefinition,
  GameMode,
  GeneratorDefinition,
  ModeDefinition,
  PlayerState,
  UpgradeDefinition,
} from '@game/shared'
import {
  collectBatteryParams,
  getHighlightMultiplier,
  isHighlightBatteryActive,
  readBatteryCharge,
  readHighlight,
  getPrerequisiteUpgradeIds,
  getCostCurrency,
  generatorCostCurrency,
  getGeneratorCost,
  getUpgradeNextCost,
  isCostAffordable,
  pickUpgradeCost,
  isGeneratorUnlocked,
  isPurchaseLocked,
  resolveGeneratorDef,
  upgradeCostFactors,
  attackBlockReason,
  claimableMilestones,
  collectAttackParams,
  getAttackPrepareCost,
  unlockedAttacks,
  purchaseBlockReason,
  prerequisiteUnlockSec,
} from '@game/shared'

// ─── Types ───────────────────────────────────────────────────────

/** A single bot decision. */
type BotAction =
  | { type: 'click'; resource: string }
  | { type: 'buy'; upgradeId: string; costOption: number }
  | { type: 'buy_generator'; generatorId: string }
  | { type: 'set_highlight'; highlight: string | null }
  | { type: 'activate_attack'; attackId: string }
  | { type: 'claim_milestone'; milestoneId: string }

/** Strategy interface — one `decide` call per game tick. */
export interface BotStrategy {
  /** Return zero or more actions to execute this tick. */
  decide(state: Readonly<PlayerState>, tickSec: number): BotAction[]
}

// ─── Tunables ────────────────────────────────────────────────────────

/** Clicks the bot fires each tick when clicking is enabled. */
const CLICKS_PER_TICK = 4
/** Max generator copies the bot buys in a single tick (keeps `decide` bounded). */
const MAX_GENERATOR_BUYS_PER_TICK = 3
/**
 * While the bot owns fewer than this many generators total (and at least one is
 * unlocked), it farms the generator currency to seed its economy before
 * returning to its plan/score focus. Tune via the balance dev panel.
 */
const GENERATOR_SEED_TARGET = 12

/** Most common cost currency among a set of generators (the "funding" currency). */
function dominantGeneratorCurrency(generators: readonly GeneratorDefinition[]): string | null {
  const counts = new Map<string, number>()
  for (const g of generators) {
    const currency = generatorCostCurrency(g)
    counts.set(currency, (counts.get(currency) ?? 0) + 1)
  }
  let best: string | null = null
  let bestCount = 0
  for (const [cur, count] of counts) {
    if (count > bestCount) {
      best = cur
      bestCount = count
    }
  }
  return best
}

/** Does owning this upgrade unlock one or more generators? */
function unlocksGenerator(upgrade: UpgradeDefinition): boolean {
  return (upgrade.effects ?? []).some((e) => e.type === 'generatorUnlock')
}

/**
 * The active attack the bot learns to fire: the first *armed*
 * active attack — one with effects and a prepare cost — whose unlock upgrade is
 * available, preferring `a0` (the idler's steal) so a bot match exercises the
 * alert against the attack it was designed around. `null` when the mode has no
 * such attack or no available upgrade unlocks it.
 */
function botAttackTarget(
  modeDef: ModeDefinition,
  availableUpgrades: readonly UpgradeDefinition[],
): { attack: AttackDefinition; unlock: UpgradeDefinition } | null {
  const armed = modeDef.attacks.filter(
    (a) => a.kind === 'active' && (a.effects?.length ?? 0) > 0 && a.prepareCost !== undefined,
  )
  armed.sort((a, b) => (a.id === 'a0' ? -1 : b.id === 'a0' ? 1 : 0))
  for (const attack of armed) {
    const unlock = availableUpgrades.find((u) =>
      u.effects?.some((e) => e.type === 'unlockAttack' && e.attack === attack.id),
    )
    if (unlock) return { attack, unlock }
  }
  return null
}

/**
 * The pact-signing upgrades the bot picks up: the unlock node of *passive*
 * pacts that carry effects — the treaties that do something — **mutual ones
 * first**. A solo player then meets a live pact from the bot's side: a mutual
 * one pays the human too and fills their "Shared treaties" list without a
 * second human, a one-sided one discounts the bot. The order is the whole
 * budgeting: once the mode's pact slots (`pactSlots`) are full, `advancePlan`
 * skips the signs the purchase gate refuses, so the mutual ones get the room.
 * Active pacts and placeholders are skipped — the bot does not activate pacts.
 */
function botPactUnlocks(
  modeDef: ModeDefinition,
  availableUpgrades: readonly UpgradeDefinition[],
): UpgradeDefinition[] {
  // One sweep over the tree: the first node that signs each pact. A node that
  // signs two pacts is listed once.
  const unlockByPact = new Map<string, UpgradeDefinition>()
  for (const u of availableUpgrades) {
    for (const e of u.effects ?? []) {
      if (e.type !== 'unlockPact' || typeof e.pact !== 'string' || unlockByPact.has(e.pact))
        continue
      unlockByPact.set(e.pact, u)
    }
  }
  const signable = modeDef.pacts.filter(
    (p) => p.kind === 'passive' && (p.effects?.length ?? 0) > 0 && unlockByPact.has(p.id),
  )
  const chosen = signable.sort((a, b) => Number(b.mutual === true) - Number(a.mutual === true))
  const unlocks = new Set<UpgradeDefinition>()
  for (const pact of chosen) unlocks.add(unlockByPact.get(pact.id)!)
  return [...unlocks]
}

/** Does owning this upgrade unlock the named player-action system? */
function unlocksSystem(upgrade: UpgradeDefinition, system: 'click' | 'highlight'): boolean {
  return (upgrade.effects ?? []).some(
    (effect) => effect.type === 'systemUnlock' && effect.system === system,
  )
}

// ─── Idler Bot ───────────────────────────────────────────────────────

/**
 * Medium-difficulty idler bot.
 *
 * Each tick it: picks a "farm" currency (the generator currency while seeding
 * its economy, otherwise its plan/score currency), highlights and clicks that
 * currency, advances its upgrade plan, and reinvests spare currency into
 * unlocked generators.
 *
 * The plan is: be-af-mr → the generator-unlock upgrades (early, to start
 * passive income) → one active attack → the passive pacts
 * that do something → under the buy-upgrade goal, the Royal Throne (trophy)
 * via its prerequisite chain.
 */
export class IdlerBot implements BotStrategy {
  /** Ordered upgrade plan. */
  private readonly plan: { id: string; currency: string }[]

  private planIndex = 0

  /**
   * Whether the bot is currently in the lantern's recharge half-cycle (highlight
   * released). Hysteresis state, so it must persist between ticks — deriving it
   * from the charge alone would flap at both ends of the tank.
   */
  private recharging = false

  private readonly upgradeMap: ReadonlyMap<string, UpgradeDefinition>

  private readonly modeDef: ModeDefinition

  private readonly generators: readonly GeneratorDefinition[]

  private readonly clicksEnabled: boolean

  private readonly scoreResource: string

  /** Currency the bot farms to fund generators (most common generator cost). */
  private readonly generatorCurrency: string

  constructor(
    modeDef: ModeDefinition,
    availableUpgrades: readonly UpgradeDefinition[] = modeDef.upgrades,
  ) {
    this.modeDef = modeDef
    this.generators = modeDef.generators
    this.clicksEnabled = modeDef.clicksEnabled
    this.scoreResource = modeDef.scoreResource
    this.generatorCurrency = dominantGeneratorCurrency(this.generators) ?? this.scoreResource

    this.upgradeMap = new Map(availableUpgrades.map((u) => [u.id, u]))

    // Unlock the systems the bot already knows how to use before relying on
    // their actions. Without these purchases, the authoritative match rejects
    // every emitted click/highlight and the buy-upgrade trophy is unreachable.
    const basePlan: { id: string; currency: string }[] = []
    const systemUnlocks = availableUpgrades.filter(
      (upgrade) => unlocksSystem(upgrade, 'click') || unlocksSystem(upgrade, 'highlight'),
    )
    for (const upgrade of systemUnlocks) {
      basePlan.push(...this.resolvePath(upgrade, new Set(basePlan.map((step) => step.id))))
    }

    // Core economy seed.
    if (this.upgradeMap.has('be-af-mr')) {
      basePlan.push({ id: 'be-af-mr', currency: 'r0' })
    }
    const includedIds = new Set(basePlan.map((s) => s.id))

    // Generator-unlock upgrades next: buying them early opens up passive
    // income (and the generators panel) as soon as possible.
    for (const upgrade of availableUpgrades) {
      if (!unlocksGenerator(upgrade)) continue
      const path = this.resolvePath(upgrade, includedIds)
      for (const step of path) includedIds.add(step.id)
      basePlan.push(...path)
    }

    // One active attack, so a bot match exercises the offence — and the
    // victim's early warning. Its unlock chain (the attack panel,
    // then its unlock node) rides the plan like the generator unlocks.
    const target = botAttackTarget(modeDef, availableUpgrades)
    if (target) {
      const path = this.resolvePath(target.unlock, includedIds)
      for (const step of path) includedIds.add(step.id)
      basePlan.push(...path)
    }

    // The pact nodes: sign every passive pact that does
    // something, so a bot match shows a treaty from the other side. Their
    // unlock chain (the relations panel, then the node) rides the plan like the
    // attack unlock does.
    for (const unlock of botPactUnlocks(modeDef, availableUpgrades)) {
      const path = this.resolvePath(unlock, includedIds)
      for (const step of path) includedIds.add(step.id)
      basePlan.push(...path)
    }

    // If the trophy is available (buy-upgrade goal), append its prereq chain.
    const trophy = availableUpgrades.find((u) => u.goalType === 'buy-upgrade')
    if (trophy) {
      basePlan.push(...this.resolvePath(trophy, includedIds))
    }

    this.plan = basePlan

    // Validate plan entries against actual upgrade definitions (fail-fast).
    for (const step of this.plan) {
      if (!this.upgradeMap.has(step.id)) {
        throw new Error(
          `[IdlerBot] plan references unknown upgrade '${step.id}'. ` +
            `Available: ${[...this.upgradeMap.keys()].join(', ')}`,
        )
      }
    }
  }

  /**
   * Build a dependency-ordered list of plan steps from `target` back through
   * its prerequisites, skipping anything already covered by `existing`.
   */
  private resolvePath(
    target: UpgradeDefinition,
    existing: ReadonlySet<string>,
  ): { id: string; currency: string }[] {
    const result: { id: string; currency: string }[] = []
    const visited = new Set<string>(existing)

    const visit = (id: string): void => {
      if (visited.has(id)) return
      visited.add(id)
      const def = this.upgradeMap.get(id)
      if (!def) return
      for (const prereq of getPrerequisiteUpgradeIds(def.prerequisites)) {
        visit(prereq)
      }
      result.push({ id, currency: getCostCurrency(def, 'r0') })
    }

    visit(target.id)
    return result
  }

  /**
   * Which currency to farm (highlight + click) this tick. While the bot still
   * wants to stock generators it farms the generator currency; otherwise it
   * follows its plan, ending on the score resource once the plan is exhausted.
   * Steps waiting on a time gate are passed over, like `advancePlan` does.
   */
  private farmCurrency(state: Readonly<PlayerState>): string {
    if (this.shouldFarmGenerators(state)) return this.generatorCurrency
    if (this.planIndex >= this.plan.length) return this.scoreResource
    const working = this.plan.slice(this.planIndex).find(({ id }) => !this.waitsOnClock(state, id))
    return (working ?? this.plan[this.planIndex]).currency
  }

  /** True when only the game clock keeps upgrade `id` from being bought. */
  private waitsOnClock(state: Readonly<PlayerState>, id: string): boolean {
    const def = this.upgradeMap.get(id)
    return (
      def !== undefined &&
      purchaseBlockReason(state, id, this.upgradeMap, this.modeDef) === 'prerequisite' &&
      prerequisiteUnlockSec(def.prerequisites, state) !== null
    )
  }

  /** True while at least one generator is unlocked and the seed target is unmet. */
  private shouldFarmGenerators(state: Readonly<PlayerState>): boolean {
    if (this.generators.length === 0) return false
    let totalOwned = 0
    for (const g of this.generators) totalOwned += state.generators[g.id] ?? 0
    if (totalOwned >= GENERATOR_SEED_TARGET) return false
    return this.generators.some((g) => isGeneratorUnlocked(state, g, this.modeDef))
  }

  /**
   * Buy the current plan target when affordable, advancing the plan. The price
   * is taken out of `wallet` so the rest of this tick's decisions see the money
   * as spent.
   *
   * The plan advances on *emitting* a buy, not on it landing, so what the
   * server would drop is judged here first, by the same `purchaseBlockReason`
   * it uses. A step an earlier buy has made a dead end — a filled slot budget,
   * a closed choice group — is skipped without the doomed emit, and the next
   * step is tried in the same tick. An enemy purchase lock is *held* instead
   * (the window closes on its own; the stamp is refreshed before every bot
   * turn, so this reads the windows open right now). A step behind a time gate
   * keeps its place while the plan goes on past it: a later step is bought
   * only if nothing blocks it, and taken out of the plan once it is. Every
   * other reason is the server's to judge, as it always was.
   */
  private advancePlan(
    state: Readonly<PlayerState>,
    wallet: Record<string, number>,
    actions: BotAction[],
  ): void {
    let index = this.planIndex
    while (index < this.plan.length) {
      const next = this.plan[index]
      const def = this.upgradeMap.get(next.id)
      if (!def) return
      const reason = purchaseBlockReason(state, next.id, this.upgradeMap, this.modeDef)
      if (reason === 'locked-by-attack') return
      if (
        reason === 'maxed' ||
        reason === 'attack-slots' ||
        reason === 'pact-slots' ||
        reason === 'choice-group'
      ) {
        index = this.dropPlanStep(index)
        continue
      }
      if (this.waitsOnClock(state, next.id)) {
        index++ // only the game clock holds it back: wait in place, try what follows
        continue
      }
      // Past a waiting step, the plan's order no longer vouches for this one.
      if (index > this.planIndex && reason !== null) return
      // The first cost option the wallet covers.
      // Priced with any enemy cost inflation folded in (`upgradeCostFactors`), the
      // same way the server will price it — otherwise the bot emits buys that
      // validation rejects, and its plan stalls on an unaffordable target.
      const option = pickUpgradeCost(state, this.modeDef, def, wallet)
      if (option !== null) {
        const owned = state.upgrades[next.id] ?? 0
        const factors = upgradeCostFactors(state, this.modeDef, next.id)
        const cost = getUpgradeNextCost(def, owned, factors, option)
        actions.push({ type: 'buy', upgradeId: next.id, costOption: option })
        for (const [currency, amount] of Object.entries(cost)) wallet[currency] -= amount
        this.dropPlanStep(index)
      }
      return
    }
  }

  /**
   * Done with plan step `index`: step past it at the head, cut it out behind a
   * waiting step. Returns the index of the step to try next.
   */
  private dropPlanStep(index: number): number {
    if (index === this.planIndex) return ++this.planIndex
    this.plan.splice(index, 1)
    return index
  }

  /**
   * Reinvest into unlocked generators, cheapest-first, capped per tick. Spends
   * come out of the tick's shared `wallet` so the bot doesn't emit buys it can't
   * afford; the server re-validates each buy regardless.
   */
  private buyGenerators(
    state: Readonly<PlayerState>,
    wallet: Record<string, number>,
    actions: BotAction[],
  ): void {
    // Stateless per tick, so a lock costs the bot nothing but the doomed
    // actions it would otherwise emit; skip the locked generators.
    const unlocked = this.generators.filter(
      (g) =>
        isGeneratorUnlocked(state, g, this.modeDef) && !isPurchaseLocked(state, 'generator', g.id),
    )
    if (unlocked.length === 0) return

    // Cost-reduction factors depend on owned upgrades, not generator counts, so
    // the resolved defs are stable across this tick's buys.
    const resolved = new Map(
      unlocked.map((g) => [g.id, resolveGeneratorDef(g, state, this.modeDef, 'buy')]),
    )
    const owned: Record<string, number> = { ...state.generators }

    for (let buys = 0; buys < MAX_GENERATOR_BUYS_PER_TICK; buys += 1) {
      let pick: { gen: GeneratorDefinition; cost: number } | null = null
      for (const gen of unlocked) {
        const cost = getGeneratorCost(resolved.get(gen.id)!, owned[gen.id] ?? 0)
        if ((wallet[generatorCostCurrency(gen)] ?? 0) < cost) continue
        if (!pick || cost < pick.cost) pick = { gen, cost }
      }
      if (!pick) break
      actions.push({ type: 'buy_generator', generatorId: pick.gen.id })
      wallet[generatorCostCurrency(pick.gen)] -= pick.cost
      owned[pick.gen.id] = (owned[pick.gen.id] ?? 0) + 1
    }
  }

  /**
   * Fire one unlocked active attack from this tick's *surplus*: only once the
   * upgrade plan is exhausted (a bot that raids itself out of its next upgrade
   * regresses), and only if the prepare cost fits what is left in `wallet`
   * after this tick's buys. One activation per tick keeps `decide` bounded;
   * `attackBlockReason` already refuses a strike that is preparing, whose
   * window is open, or that is cooling down, so this never double-fires.
   */
  private fireAttack(
    state: Readonly<PlayerState>,
    wallet: Readonly<Record<string, number>>,
    actions: BotAction[],
  ): void {
    if (this.planIndex < this.plan.length) return
    for (const id of unlockedAttacks(state, this.modeDef)) {
      const def = this.modeDef.attacks.find((a) => a.id === id)
      if (def?.kind !== 'active') continue
      if (attackBlockReason(state, id, this.modeDef) !== null) continue
      const cost = getAttackPrepareCost(def, collectAttackParams(state, this.modeDef, id))
      if (!isCostAffordable(wallet, cost)) continue
      actions.push({ type: 'activate_attack', attackId: id })
      return
    }
  }

  /**
   * Whether cycling the lantern beats simply holding the highlight forever.
   *
   * Not obvious, and worth checking rather than assuming: releasing gives up the
   * *whole* highlight bonus, not just the lantern's share. Holding forever settles
   * at an empty lantern and pays the plain highlight multiplier continuously;
   * cycling pays the boosted multiplier for `max/drain` seconds and nothing at all
   * for `max/charge` seconds. At the default numbers (×1.5 lantern, equal rates)
   * those are a dead heat, and with a strong highlight multiplier cycling is
   * *worse* — a bot that always cycled would regress.
   *
   * The lantern's factor is sampled at half charge, so a charge-band bonus at
   * either end is ignored: bands only ever make cycling better, so the bias is
   * toward holding, which is the safe direction to be wrong in.
   */
  private worthCycling(state: Readonly<PlayerState>, farm: string): boolean {
    const params = collectBatteryParams(state, this.modeDef)
    if (params.chargeRate <= 0 || params.drainRate <= 0) return false

    const probe = (charge: number): Readonly<PlayerState> => ({
      ...state,
      meta: { ...state.meta, highlight: farm, hlCharge: charge },
    })
    const boosted = getHighlightMultiplier(probe(params.maxCharge / 2), this.modeDef)
    const plain = getHighlightMultiplier(probe(0), this.modeDef)

    const holdSec = params.maxCharge / params.drainRate
    const chargeSec = params.maxCharge / params.chargeRate
    // Released earns the bare rate — multiplier 1, not `plain`.
    const cycleAverage = (holdSec * boosted + chargeSec) / (holdSec + chargeSec)
    return cycleAverage > plain
  }

  /**
   * What to highlight this tick: the farmed resource, or `null` while running the
   * lantern's recharge half-cycle. Plain hysteresis — hold until the lantern is
   * dry, refill until it's full — so the bot switches twice per tank rather than
   * flapping every tick.
   */
  private highlightTarget(state: Readonly<PlayerState>, farm: string): string | null {
    if (!isHighlightBatteryActive(state, this.modeDef)) {
      this.recharging = false
      return farm
    }
    const charge = readBatteryCharge(state)
    if (charge === null || !this.worthCycling(state, farm)) {
      this.recharging = false
      return farm
    }
    const params = collectBatteryParams(state, this.modeDef)
    if (this.recharging) {
      if (charge >= params.maxCharge) this.recharging = false
    } else if (charge <= 0) {
      this.recharging = true
    }
    return this.recharging ? null : farm
  }

  decide(state: Readonly<PlayerState>): BotAction[] {
    const actions: BotAction[] = []

    const farm = this.farmCurrency(state)
    const highlight = this.highlightTarget(state, farm)

    // Highlight the resource we're currently farming (boosts its passive income),
    // or release it to refill the lantern.
    if (readHighlight(state) !== highlight) {
      actions.push({ type: 'set_highlight', highlight })
    }

    // One wallet for the whole tick: every spend below comes out of it, so the
    // bot never emits two actions that are each affordable but not together.
    const wallet: Record<string, number> = { ...state.resources }

    // Advance the upgrade plan (buy the current target when affordable).
    this.advancePlan(state, wallet, actions)

    // Click the farmed resource for active income.
    if (this.clicksEnabled) {
      for (let i = 0; i < CLICKS_PER_TICK; i += 1) {
        actions.push({ type: 'click', resource: farm })
      }
    }

    // Reinvest spare currency into unlocked generators.
    this.buyGenerators(state, wallet, actions)

    // Raid from whatever surplus is left.
    this.fireAttack(state, wallet, actions)

    // Claim every milestone reached: a claim is free, so there's no reason to
    // wait. Last, after the clicks: a replay credits a tick's clicks before its
    // actions, so a claim that boosts clicks must land after them here too.
    for (const m of claimableMilestones(state, this.modeDef))
      actions.push({ type: 'claim_milestone', milestoneId: m.id })

    return actions
  }
}

// ─── Factory ─────────────────────────────────────────────────────────

/**
 * Create a bot strategy for the given game mode.
 *
 * `availableUpgrades` is the goal-filtered list (typically from
 * `getAvailableUpgrades(modeDef, goal)`); bots only consider these. Under
 * goals that hide the trophy, the bot doesn't see it. Under buy-upgrade,
 * the idler bot detects the trophy and builds a plan to reach it via its
 * prerequisite chain.
 *
 * Idler is currently the only mode (the `mode`/`modeDef` plumbing is kept so
 * re-adding modes stays cheap).
 */
export function createBot(
  _mode: GameMode,
  modeDef: ModeDefinition,
  availableUpgrades: readonly UpgradeDefinition[] = modeDef.upgrades,
): BotStrategy {
  return new IdlerBot(modeDef, availableUpgrades)
}
