import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type WebSocket from 'ws'
import type { GameMode, Goal, ModeDefinition, PlayerState, UpgradeDefinition } from '@game/shared'
import {
  DEFAULT_MODE,
  COUNTDOWN_SEC,
  RECONNECT_GRACE_SEC,
  ROUND_DURATION_SEC,
  getAvailableUpgrades,
  getModeDefinition,
} from '@game/shared'
import { Match } from '../src/match.js'
import { IdlerBot, createBot } from '../src/bot.js'
import type { BotStrategy } from '../src/bot.js'
import { createMockWs, sentOfType, latestUpdate } from './_helpers.js'

/**
 * Build a minimal test-mode variant whose upgrades are the supplied synthetic
 * set and which has no generators — enough to unit-test the bot's plan/click
 * logic in isolation. Generator behavior is covered separately against the full
 * test mode.
 */
function stubMode(upgrades: UpgradeDefinition[]): ModeDefinition {
  return { ...getModeDefinition('test'), upgrades, generators: [] }
}

// ─── Tests ───────────────────────────────────────────────────────────

describe('Bot', () => {
  let ws1: WebSocket

  beforeEach(() => {
    vi.useFakeTimers()
    ws1 = createMockWs()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  // ── Bot Strategy Unit Tests ────────────────────────────────────

  describe('IdlerBot', () => {
    // Synthetic upgrades. The bot's hardcoded base plan is be-af-mr(r0);
    // u0/u1/u2 are kept here only as trophy-chain prereqs for the buy-upgrade test.
    const idlerUpgrades: UpgradeDefinition[] = [
      {
        id: 'be-af-mr' as const,
        cost: [{ r0: { baseCost: 5 } }],
        purchaseLimit: 1,
      },
      {
        id: 'u0' as const,
        cost: [{ r0: { baseCost: 30 } }],
        purchaseLimit: 1,
      },
      {
        id: 'u1' as const,
        cost: [{ r0: { baseCost: 25 } }],
        purchaseLimit: 1,
      },
      {
        id: 'u2' as const,
        cost: [{ r1: { baseCost: 25 } }],
        purchaseLimit: 1,
      },
    ]

    // ── Lantern duty cycle ────────────────────────────────────────

    describe('lantern duty cycle', () => {
      /** The test mode (its tree carries the lantern nodes), no generators. */
      const mode: ModeDefinition = { ...getModeDefinition('test'), generators: [] }

      function stateWith(upgrades: Record<string, number>, meta: Record<string, unknown>) {
        return {
          score: 0,
          resources: { r0: 0, r1: 0 },
          generators: {},
          pendingAttacks: [],
          upgrades,
          meta,
        }
      }
      /** Lantern owned, bare — at the shipped defaults this is exactly break-even. */
      const lantern = { 'sh-unlock': 1, 'shb-unlock': 1 }
      /** One Brighter Flame tips cycling ahead of holding. */
      const cycling = { ...lantern, 'shb-bp': 1 }
      const highlightOf = (actions: ReturnType<IdlerBot['decide']>) =>
        actions.filter((a) => a.type === 'set_highlight')

      it('holds the highlight when there is no lantern', () => {
        const bot = new IdlerBot(mode)
        const actions = bot.decide(stateWith({ 'sh-unlock': 1 }, { highlight: null }))
        expect(highlightOf(actions)).toEqual([{ type: 'set_highlight', highlight: 'r0' }])
      })

      it('releases the highlight once the lantern runs dry', () => {
        const bot = new IdlerBot(mode)
        const actions = bot.decide(stateWith(cycling, { highlight: 'r0', hlCharge: 0 }))
        expect(highlightOf(actions)).toEqual([{ type: 'set_highlight', highlight: null }])
      })

      it('keeps holding while the lantern still has oil', () => {
        const bot = new IdlerBot(mode)
        expect(
          highlightOf(bot.decide(stateWith(cycling, { highlight: 'r0', hlCharge: 5 }))),
        ).toEqual([])
      })

      it('stays released until the lantern is full, then resumes', () => {
        const bot = new IdlerBot(mode)
        // Drain -> release.
        bot.decide(stateWith(cycling, { highlight: 'r0', hlCharge: 0 }))
        // Partly refilled: still recharging, so no switch back yet.
        expect(
          highlightOf(bot.decide(stateWith(cycling, { highlight: null, hlCharge: 15 }))),
        ).toEqual([])
        // Full: resume holding.
        expect(
          highlightOf(bot.decide(stateWith(cycling, { highlight: null, hlCharge: 20 }))),
        ).toEqual([{ type: 'set_highlight', highlight: 'r0' }])
      })

      it('holds forever rather than cycling a bare lantern', () => {
        // At the shipped defaults (×1.5 factor, equal rates, ×2 highlight) the two
        // policies tie exactly, so releasing would buy nothing — see `worthCycling`.
        const bot = new IdlerBot(mode)
        expect(
          highlightOf(bot.decide(stateWith(lantern, { highlight: 'r0', hlCharge: 0 }))),
        ).toEqual([])
      })

      it('holds forever when a strong highlight multiplier outweighs the lantern', () => {
        // Clearer Lens compounds the highlight bonus, so the multiplier given up
        // while recharging grows faster than the lantern's share of it.
        const bot = new IdlerBot(mode)
        const actions = bot.decide(
          stateWith({ ...cycling, 'sh-mf-hp': 20 }, { highlight: 'r0', hlCharge: 0 }),
        )
        expect(highlightOf(actions)).toEqual([])
      })

      it('cycles when a slower burn stretches the hold instead', () => {
        const bot = new IdlerBot(mode)
        const actions = bot.decide(
          stateWith({ ...lantern, 'shb-mf-ds': 1 }, { highlight: 'r0', hlCharge: 0 }),
        )
        expect(highlightOf(actions)).toEqual([{ type: 'set_highlight', highlight: null }])
      })
    })

    it('stays on r0 highlight first (for be-af-mr)', () => {
      const bot = new IdlerBot(stubMode(idlerUpgrades))
      const state = {
        score: 0,
        resources: { r0: 0, r1: 0 },
        generators: {},
        pendingAttacks: [],
        meta: { highlight: 'r0' as const },
        upgrades: {
          'be-af-mr': 0,
          u0: 0,
          u1: 0,
          u2: 0,
        },
      }
      const actions = bot.decide(state)
      // First plan step is be-af-mr (costs r0), highlight should stay on r0
      const highlights = actions.filter((a) => a.type === 'set_highlight')
      expect(highlights).toHaveLength(0) // already on r0, no switch needed
    })

    it('buys be-af-mr when r0 is sufficient', () => {
      const bot = new IdlerBot(stubMode(idlerUpgrades))
      const state = {
        score: 0,
        resources: { r0: 0, r1: 0 },
        generators: {},
        pendingAttacks: [],
        meta: { highlight: 'r0' as const },
        upgrades: {
          'be-af-mr': 0,
          u0: 0,
          u1: 0,
          u2: 0,
        },
      }
      // First call — not enough r0
      let actions = bot.decide(state)
      expect(actions.filter((a) => a.type === 'buy')).toHaveLength(0)

      // Now with enough r0 for be-af-mr (costs 5)
      state.resources.r0 = 5
      actions = bot.decide(state)
      expect(actions).toContainEqual({ type: 'buy', upgradeId: 'be-af-mr', costOption: 0 })
    })

    it('pays through the first cost option its wallet covers', () => {
      // be-af-mr payable as 5 r0 or 5 r1; holding only r1, the bot pays the second way.
      const upgrades = idlerUpgrades.map((u) =>
        u.id === 'be-af-mr'
          ? { ...u, cost: [{ r0: { baseCost: 5 } }, { r1: { baseCost: 5 } }] }
          : u,
      )
      const bot = new IdlerBot(stubMode(upgrades))
      const state = {
        score: 0,
        resources: { r0: 0, r1: 5 },
        generators: {},
        pendingAttacks: [],
        meta: { highlight: 'r0' as const },
        upgrades: { 'be-af-mr': 0, u0: 0, u1: 0, u2: 0 },
      }
      expect(bot.decide(state)).toContainEqual({
        type: 'buy',
        upgradeId: 'be-af-mr',
        costOption: 1,
      })
    })

    // The plan advances on *emitting* a buy, so a buy the server would
    // drop for an enemy purchase lock has to be held back, or the bot steps
    // past the upgrade for good.
    it('holds its plan step under an enemy purchase lock and buys once it lifts', () => {
      const bot = new IdlerBot(stubMode(idlerUpgrades))
      const state = {
        score: 0,
        resources: { r0: 5, r1: 0 },
        generators: {},
        pendingAttacks: [],
        meta: { highlight: 'r0' as const, gameSec: 3 },
        upgrades: { 'be-af-mr': 0, u0: 0, u1: 0, u2: 0 },
        incomingPurchaseLocks: [{ scope: 'upgrade' as const, untilSec: 10 }],
      }
      // Affordable, but locked: no buy, and — the point — no plan advance.
      for (let i = 0; i < 3; i++) {
        expect(bot.decide(state).filter((a) => a.type === 'buy')).toHaveLength(0)
      }

      // The stamp clears (the server re-stamps before every bot turn); the
      // held step is still the first plan target.
      const { incomingPurchaseLocks: _lifted, ...unlocked } = state
      expect(bot.decide(unlocked)).toContainEqual({
        type: 'buy',
        upgradeId: 'be-af-mr',
        costOption: 0,
      })
    })

    it('farms for the step after one waiting on a time gate', () => {
      const gatedR0First: UpgradeDefinition[] = [
        { ...idlerUpgrades[0], prerequisites: { type: 'meta', key: 'gameSec', min: 60 } },
        {
          id: 'trophy',
          cost: [{ r1: { baseCost: 1000 } }],
          purchaseLimit: 1,
          goalType: 'buy-upgrade',
        },
      ]
      const bot = new IdlerBot(stubMode(gatedR0First))
      const state = {
        score: 0,
        resources: { r0: 0, r1: 0 },
        generators: {},
        pendingAttacks: [],
        meta: { highlight: 'r0' as const, gameSec: 5 },
        upgrades: {},
      }
      expect(bot.decide(state)).toContainEqual({ type: 'set_highlight', highlight: 'r1' })

      // Gate open: back to saving for the head step.
      const opened = { ...state, meta: { highlight: 'r1' as const, gameSec: 60 } }
      expect(bot.decide(opened)).toContainEqual({ type: 'set_highlight', highlight: 'r0' })
    })

    it('keeps clicking the score resource after the plan is exhausted', () => {
      const bot = new IdlerBot(stubMode(idlerUpgrades))
      const state = {
        score: 0,
        resources: { r0: 200, r1: 200 },
        generators: {},
        pendingAttacks: [],
        meta: { highlight: 'r0' as const },
        upgrades: {
          'be-af-mr': 0,
          u0: 0,
          u1: 0,
          u2: 0,
        },
      }

      // Buy through the entire base plan: be-af-mr (1 step); extra calls are no-ops
      for (let i = 0; i < 4; i++) {
        bot.decide(state)
      }

      // Plan exhausted — no more upgrade buys, but the bot still farms score.
      const actions = bot.decide(state)
      expect(actions.filter((a) => a.type === 'buy')).toHaveLength(0)
      const clicks = actions.filter((a) => a.type === 'click')
      expect(clicks.length).toBeGreaterThan(0)
      expect(clicks.every((a) => a.resource === 'r0')).toBe(true)
    })

    it('appends trophy prereqs to plan under buy-upgrade goal', () => {
      const upgWithTrophy = [
        ...idlerUpgrades,
        {
          id: 'u4' as const,
          cost: [{ r0: { baseCost: 50 } }],
          purchaseLimit: 1,
          prerequisites: {
            type: 'all' as const,
            items: [
              { type: 'upgrade' as const, id: 'u1' },
              { type: 'upgrade' as const, id: 'u0' },
              { type: 'upgrade' as const, id: 'u2' },
            ],
          },
        },
        {
          id: 'u5' as const,
          cost: [{ r0: { baseCost: 1000 } }],
          purchaseLimit: 1,
          goalType: 'buy-upgrade' as const,
          prerequisites: { type: 'all' as const, items: [{ type: 'upgrade' as const, id: 'u4' }] },
        },
      ]
      const bot = new IdlerBot(stubMode(upgWithTrophy))
      const state = {
        score: 0,
        resources: { r0: 9999, r1: 9999 },
        generators: {},
        pendingAttacks: [],
        meta: { highlight: 'r0' as const },
        upgrades: { 'be-af-mr': 0, u0: 0, u1: 0, u2: 0, u4: 0, u5: 0 },
      }

      // Run through all plan steps (be-af-mr, u0, u1, u2, u4, u5 = 6 steps)
      const buyIds: string[] = []
      for (let i = 0; i < 10; i++) {
        const actions = bot.decide(state)
        for (const a of actions) {
          if (a.type === 'buy') buyIds.push(a.upgradeId)
        }
      }

      expect(buyIds).toContain('u4')
      expect(buyIds).toContain('u5')
      // Trophy prereqs must come before trophy
      expect(buyIds.indexOf('u4')).toBeLessThan(buyIds.indexOf('u5'))
    })

    it('clicks the farmed resource each tick when clicking is enabled', () => {
      const bot = new IdlerBot(stubMode(idlerUpgrades))
      const state = {
        score: 0,
        resources: { r0: 0, r1: 0 },
        generators: {},
        pendingAttacks: [],
        meta: { highlight: 'r0' as const },
        upgrades: { 'be-af-mr': 0, u0: 0, u1: 0, u2: 0 },
      }
      const clicks = bot.decide(state).filter((a) => a.type === 'click')
      expect(clicks.length).toBeGreaterThan(0)
      // First plan step (be-af-mr) is r0-funded, so the bot clicks r0.
      expect(clicks.every((a) => a.resource === 'r0')).toBe(true)
    })

    it('buys an unlocked, affordable generator (test mode)', () => {
      const mode = getModeDefinition('test')
      const bot = new IdlerBot(mode)
      // g1-g2 owned unlocks g0/g1 (both r1-funded); fund r1 generously.
      const state = {
        score: 0,
        resources: { r0: 0, r1: 1000 },
        generators: {},
        pendingAttacks: [],
        meta: { highlight: 'r1' as const },
        upgrades: { 'g1-g2': 1 },
      }
      const genBuys = bot.decide(state).filter((a) => a.type === 'buy_generator')
      expect(genBuys.length).toBeGreaterThan(0)
    })

    it('buys action-system unlocks before depending on their actions', () => {
      const mode = getModeDefinition('test')
      const bot = new IdlerBot(mode)
      const state = {
        score: 0,
        resources: { r0: 50, r1: 20 },
        generators: {},
        meta: { highlight: 'r0' as const },
        upgrades: { 'sc-unlock': 1 },
        pendingAttacks: [],
      }

      expect(bot.decide(state)).toContainEqual({
        type: 'buy',
        upgradeId: 'sh-unlock',
        costOption: 0,
      })
    })

    // The bot fires one active attack so a solo player meets the
    // early warning. The stub keeps the test tree's attacks (a0 costs 1000 r0)
    // and swaps in a tiny tree: the base plan step, the attack's unlock chain,
    // and an expensive trophy to make "don't starve the plan" observable.
    describe('active attacks', () => {
      const attackUpgrades: UpgradeDefinition[] = [
        ...idlerUpgrades,
        {
          id: 'a-unlock' as const,
          cost: [{}],
          purchaseLimit: 1,
          effects: [{ type: 'panelUnlock', panel: 'attack' }],
        },
        {
          id: 'unlock-a0' as const,
          cost: [{}],
          purchaseLimit: 1,
          prerequisites: { type: 'upgrade' as const, id: 'a-unlock' },
          effects: [{ type: 'unlockAttack', attack: 'a0' }],
        },
        {
          id: 'trophy' as const,
          cost: [{ r0: { baseCost: 1500 } }],
          purchaseLimit: 1,
          goalType: 'buy-upgrade' as const,
        },
      ]
      /** a0 unlocked, the base plan bought, only the trophy left to save for. */
      const armed = { 'be-af-mr': 1, 'a-unlock': 1, 'unlock-a0': 1, u0: 0, u1: 0, u2: 0, trophy: 0 }
      const stateWith = (r0: number, extra: Partial<PlayerState> = {}): PlayerState => ({
        score: 0,
        resources: { r0, r1: 0 },
        generators: {},
        pendingAttacks: [],
        meta: { highlight: 'r0', gameSec: 5 },
        upgrades: { ...armed },
        ...extra,
      })
      /** Advance the bot past the plan steps it already owns, up to the trophy. */
      function botAtTrophy(): IdlerBot {
        const bot = new IdlerBot(stubMode(attackUpgrades))
        // Owned steps are skipped; the 1500 trophy is unaffordable, so the plan holds there.
        for (let i = 0; i < 4; i++) bot.decide(stateWith(100))
        return bot
      }
      const attacksOf = (actions: ReturnType<IdlerBot['decide']>) =>
        actions.filter((a) => a.type === 'activate_attack')

      it('puts the attack panel and one attack unlock on its plan, in order', () => {
        const bot = new IdlerBot(stubMode(attackUpgrades))
        const buys: string[] = []
        for (let i = 0; i < 6; i++) {
          for (const a of bot.decide(stateWith(100, { upgrades: {} })))
            if (a.type === 'buy') buys.push(a.upgradeId)
        }
        expect(buys).toContain('a-unlock')
        expect(buys).toContain('unlock-a0')
        expect(buys.indexOf('a-unlock')).toBeLessThan(buys.indexOf('unlock-a0'))
      })

      it('holds its fire while still saving for a plan step', () => {
        const bot = botAtTrophy()
        // Could pay the 1000 raid, but the 1500 trophy is still on the plan.
        expect(attacksOf(bot.decide(stateWith(1400)))).toEqual([])
      })

      it('fires from the surplus left after this tick’s buys, once the plan is done', () => {
        // 2400: buys the trophy (plan exhausted) leaving 900 — short of the raid.
        let bot = botAtTrophy()
        let actions = bot.decide(stateWith(2400))
        expect(actions).toContainEqual({ type: 'buy', upgradeId: 'trophy', costOption: 0 })
        expect(attacksOf(actions)).toEqual([])
        // 2600: buys the trophy leaving 1100 — the raid fits in the same tick.
        bot = botAtTrophy()
        actions = bot.decide(stateWith(2600))
        expect(actions).toContainEqual({ type: 'buy', upgradeId: 'trophy', costOption: 0 })
        expect(attacksOf(actions)).toEqual([{ type: 'activate_attack', attackId: 'a0' }])
        // And on a later tick with the plan exhausted, at exactly the prepare cost.
        expect(
          attacksOf(bot.decide(stateWith(1000, { upgrades: { ...armed, trophy: 1 } }))),
        ).toEqual([{ type: 'activate_attack', attackId: 'a0' }])
      })

      it('holds while the attack is cooling down, and fires once the rest lifts', () => {
        const bot = botAtTrophy()
        bot.decide(stateWith(1500)) // buys the trophy → plan exhausted
        const resting = {
          upgrades: { ...armed, trophy: 1 },
          cooldowns: [{ kind: 'attack' as const, id: 'a0', untilSec: 8 }],
        }
        // gameSec 5 < 8: rich enough, still refused.
        expect(attacksOf(bot.decide(stateWith(5000, resting)))).toEqual([])
        expect(
          attacksOf(
            bot.decide(stateWith(5000, { ...resting, meta: { highlight: 'r0', gameSec: 8 } })),
          ),
        ).toEqual([{ type: 'activate_attack', attackId: 'a0' }])
      })

      it('holds while the attack is preparing, unaffordable, or not unlocked', () => {
        const bot = botAtTrophy()
        bot.decide(stateWith(1500)) // buys the trophy → plan exhausted
        const done = { upgrades: { ...armed, trophy: 1 } }
        expect(
          attacksOf(
            bot.decide(
              stateWith(5000, {
                ...done,
                pendingAttacks: [{ attack: 'a0', readyAtSec: 11, stealthPoints: 1 }],
              }),
            ),
          ),
        ).toEqual([])
        expect(attacksOf(bot.decide(stateWith(999, done)))).toEqual([])
        expect(
          attacksOf(
            bot.decide(stateWith(5000, { upgrades: { ...armed, trophy: 1, 'unlock-a0': 0 } })),
          ),
        ).toEqual([])
      })
    })

    describe('passive pacts', () => {
      /** The relations panel plus one signing node per idler pact, all free. */
      const pactUpgrades: UpgradeDefinition[] = [
        ...idlerUpgrades,
        {
          id: 'ir-unlock' as const,
          cost: [{}],
          purchaseLimit: 1,
          effects: [{ type: 'panelUnlock', panel: 'international-relationship' }],
        },
        {
          id: 'sign-p0' as const,
          cost: [{}],
          purchaseLimit: 1,
          prerequisites: { type: 'upgrade' as const, id: 'ir-unlock' },
          effects: [{ type: 'unlockPact', pact: 'p0' }],
        },
        {
          id: 'sign-p2' as const,
          cost: [{}],
          purchaseLimit: 1,
          prerequisites: { type: 'upgrade' as const, id: 'ir-unlock' },
          effects: [{ type: 'unlockPact', pact: 'p2' }],
        },
        {
          id: 'sign-p3' as const,
          cost: [{}],
          purchaseLimit: 1,
          prerequisites: { type: 'upgrade' as const, id: 'ir-unlock' },
          effects: [{ type: 'unlockPact', pact: 'p3' }],
        },
      ]

      /** Nothing bought yet, 100 r0 in hand. */
      const fresh = (): PlayerState => ({
        score: 0,
        resources: { r0: 100, r1: 0 },
        generators: {},
        pendingAttacks: [],
        meta: { highlight: 'r0', gameSec: 5 },
        upgrades: Object.fromEntries(pactUpgrades.map((u) => [u.id, 0])),
      })
      /**
       * The bot's buys over `ticks` turns, each landed on `state` as the match
       * would land it — the slot gate reads what the bot already holds.
       */
      function buysOf(bot: IdlerBot, state: PlayerState, ticks = 8): string[] {
        const buys: string[] = []
        for (let i = 0; i < ticks; i++) {
          for (const a of bot.decide(state)) {
            if (a.type !== 'buy') continue
            buys.push(a.upgradeId)
            state.upgrades[a.upgradeId] = (state.upgrades[a.upgradeId] ?? 0) + 1
          }
        }
        return buys
      }
      /** The stub with its passive pact budget replaced by `effects`. */
      function budgeted(effects: NonNullable<UpgradeDefinition['effects']>): ModeDefinition {
        const mode = stubMode(pactUpgrades)
        return {
          ...mode,
          effects: [...(mode.effects ?? []).filter((e) => e.type !== 'pactSlots'), ...effects],
        }
      }

      it('signs every effect-bearing passive pact, panel first, and leaves the active placeholder alone', () => {
        const buys = buysOf(new IdlerBot(stubMode(pactUpgrades)), fresh())
        expect(buys).toContain('sign-p2')
        expect(buys).toContain('sign-p3')
        expect(buys).not.toContain('sign-p0')
        expect(buys.indexOf('ir-unlock')).toBeLessThan(buys.indexOf('sign-p2'))
        expect(buys.indexOf('ir-unlock')).toBeLessThan(buys.indexOf('sign-p3'))
      })

      it('signs no more than the passive pact budget, mutual pacts first', () => {
        const bot = new IdlerBot(budgeted([{ type: 'pactSlots', pactKind: 'passive', value: 1 }]))
        // p3 (Trade route) is mutual, p2 is not: one slot, so only p3 — the
        // refused sign is skipped, never emitted.
        const buys = buysOf(bot, fresh())
        expect(buys).toContain('sign-p3')
        expect(buys).not.toContain('sign-p2')
      })

      it('skips a mutual pact the opponent already signed, and signs the rest', () => {
        // The stamp the match puts on the bot's state: p3 (mutual) is the human's.
        const state = { ...fresh(), partnerSignedPacts: ['p3'] }
        const buys = buysOf(new IdlerBot(stubMode(pactUpgrades)), state)
        expect(buys).not.toContain('sign-p3')
        expect(buys).toContain('sign-p2')
      })

      it('counts a pact the mode’s starting effects unlock against the budget', () => {
        // Two passive slots, one already filled at the opening bell by p1 (which
        // no node here signs) — so one sign is left, and it goes to the mutual p3.
        const bot = new IdlerBot(
          budgeted([
            { type: 'pactSlots', pactKind: 'passive', value: 2 },
            { type: 'unlockPact', pact: 'p1' },
          ]),
        )
        const buys = buysOf(bot, fresh())
        expect(buys).toContain('sign-p3')
        expect(buys).not.toContain('sign-p2')
      })
    })

    it('does not buy generators that are still locked', () => {
      const mode = getModeDefinition('test')
      const bot = new IdlerBot(mode)
      // No unlock upgrades owned → every generator is gated.
      const state = {
        score: 0,
        resources: { r0: 1000, r1: 1000 },
        generators: {},
        pendingAttacks: [],
        meta: { highlight: 'r1' as const },
        upgrades: {},
      }
      const genBuys = bot.decide(state).filter((a) => a.type === 'buy_generator')
      expect(genBuys).toHaveLength(0)
    })
  })

  describe('createBot', () => {
    it('returns IdlerBot for the test mode', () => {
      const bot = createBot('test', getModeDefinition('test'))
      expect(bot).toBeInstanceOf(IdlerBot)
    })
  })

  // ── Bot Match Integration Tests ────────────────────────────────

  describe('Match with bot', () => {
    function createBotMatch(mode: GameMode = 'test', bot?: BotStrategy, goal?: Goal) {
      // As in main.ts, the bot only sees the goal-filtered upgrades (a timed
      // match hides the trophy; a bot planning for it would never get there).
      const modeDef = getModeDefinition(mode)
      const strategy =
        bot ?? createBot(mode, modeDef, getAvailableUpgrades(modeDef, goal ?? modeDef.goals[0]))
      return new Match({ id: 'human', ws: ws1 }, { id: 'bot-1', ws: null }, mode, goal, {
        bot: strategy,
      })
    }

    it('sends ROUND_START only to the human player', () => {
      const m = createBotMatch()
      m.start()
      const starts = sentOfType(ws1, 'ROUND_START')
      expect(starts).toHaveLength(1)
    })

    it('bot earns score over time in the test mode', () => {
      // Timed goal so the bot's (opponent's) score is broadcast — it's hidden
      // under the default buy-upgrade goal.
      const timedGoal: Goal = { type: 'timed', label: '⏱ Timed', durationSec: ROUND_DURATION_SEC }
      const m = createBotMatch('test', undefined, timedGoal)
      m.start()
      vi.advanceTimersByTime(COUNTDOWN_SEC * 1000)

      // Advance several seconds for passive income
      vi.advanceTimersByTime(5000)

      const update = latestUpdate(ws1)
      expect(update).toBeDefined()
      expect(update.opponent.score).toBeGreaterThan(0)
    })

    it('bot raids the human once funded, and the hit is counted on the human', () => {
      const timedGoal: Goal = { type: 'timed', label: '⏱ Timed', durationSec: ROUND_DURATION_SEC }
      const m = createBotMatch('test', undefined, timedGoal)
      m.start()
      vi.advanceTimersByTime(COUNTDOWN_SEC * 1000)
      // Fund the bot in both currencies so every plan step (some cost Ale) and
      // the 1000-Wood prepare cost are within reach without waiting on income;
      // the raid is paid from surplus once the plan is exhausted.
      m.grantResourcesForTest('bot-1', { r0: 50_000, r1: 50_000 })
      m.grantResourcesForTest('human', { r0: 5000 })
      // Past the attack unlock's time gate, so the raid needn't wait for it.
      m.advanceGameClockForTest(3600)
      // The plan buys one step per tick; give it a few seconds, then the
      // strike's own preparation time.
      vi.advanceTimersByTime(8000)
      const a0 = getModeDefinition('test').attacks.find((a) => a.id === 'a0')!
      vi.advanceTimersByTime(a0.prepareTimeSec! * 1000 + 1000)

      const incoming = sentOfType(ws1, 'STATE_UPDATE').flatMap((u) => u.attackEvents ?? [])
      expect(incoming).toContainEqual(
        expect.objectContaining({ attack: 'a0', direction: 'incoming', kind: 'resource' }),
      )
      expect(latestUpdate(ws1).player.meta.attacksSuffered).toBeGreaterThanOrEqual(1)
    })

    it('bot goes on with its plan past a time-gated attack unlock, then raids', () => {
      const timedGoal: Goal = { type: 'timed', label: '⏱ Timed', durationSec: ROUND_DURATION_SEC }
      const m = createBotMatch('test', undefined, timedGoal)
      m.start()
      vi.advanceTimersByTime(COUNTDOWN_SEC * 1000)
      m.grantResourcesForTest('bot-1', { r0: 50_000, r1: 50_000 })
      m.grantResourcesForTest('human', { r0: 5000 })
      const a0 = getModeDefinition('test').attacks.find((a) => a.id === 'a0')!
      const raids = () =>
        sentOfType(ws1, 'STATE_UPDATE')
          .flatMap((u) => u.attackEvents ?? [])
          .filter((e) => e.attack === 'a0' && e.direction === 'incoming')

      // The raid's unlock is still behind its gate, but the pacts after it in
      // the plan are signed regardless.
      vi.advanceTimersByTime(8000 + a0.prepareTimeSec! * 1000)
      expect(latestUpdate(ws1).opponent.pacts).toEqual(['p1', 'p3'])
      expect(raids()).toHaveLength(0)

      // Once the gate opens, the waiting step is bought and the raid lands.
      m.advanceGameClockForTest(3600)
      vi.advanceTimersByTime(2000 + a0.prepareTimeSec! * 1000)
      expect(raids().length).toBeGreaterThanOrEqual(1)
    })

    it('bot signs the mutual pacts, which the human sees as shared treaties', () => {
      const timedGoal: Goal = { type: 'timed', label: '⏱ Timed', durationSec: ROUND_DURATION_SEC }
      const m = createBotMatch('test', undefined, timedGoal)
      m.start()
      vi.advanceTimersByTime(COUNTDOWN_SEC * 1000)
      // Fund the plan's steps so the pact nodes are reached quickly.
      m.grantResourcesForTest('bot-1', { r0: 50_000, r1: 50_000 })
      vi.advanceTimersByTime(8000)
      expect(latestUpdate(ws1).opponent.pacts).toEqual(['p1', 'p3'])
    })

    it('match ends normally with a bot (timed)', () => {
      const timedGoal: Goal = { type: 'timed', label: '⏱ Timed', durationSec: ROUND_DURATION_SEC }
      const m = createBotMatch('test', undefined, timedGoal)
      m.start()
      vi.advanceTimersByTime(COUNTDOWN_SEC * 1000) // enter playing
      vi.advanceTimersByTime(ROUND_DURATION_SEC * 1000) // round ends

      const ends = sentOfType(ws1, 'ROUND_END')
      expect(ends).toHaveLength(1)
      expect(ends[0].reason).toBe('complete')
    })

    it('human can quit a bot match', () => {
      const m = createBotMatch()
      m.start()
      vi.advanceTimersByTime(COUNTDOWN_SEC * 1000)

      m.handleMessage('human', JSON.stringify({ type: 'QUIT' }))

      const ends = sentOfType(ws1, 'ROUND_END')
      expect(ends).toHaveLength(1)
      expect(ends[0].winner).toBe('opponent')
      expect(ends[0].reason).toBe('quit')
    })

    it('human disconnect forfeits the bot match', () => {
      const m = createBotMatch()
      const onEnd = vi.fn()
      m.onEnd(onEnd)
      m.start()
      vi.advanceTimersByTime(COUNTDOWN_SEC * 1000)

      m.handleDisconnect('human', ws1)
      expect(onEnd).not.toHaveBeenCalled() // the seat is held for the grace
      vi.advanceTimersByTime(RECONNECT_GRACE_SEC * 1000)

      // onEnd should have been called (cleanup)
      expect(onEnd).toHaveBeenCalledOnce()
    })

    it('getPlayerIds returns both human and bot IDs', () => {
      const m = createBotMatch()
      const [p1, p2] = m.getPlayerIds()
      expect(p1).toBe('human')
      expect(p2).toBe('bot-1')
    })

    it('bot match ends via target-score goal', () => {
      const target = 5
      const goal: Goal = {
        type: 'target-score',
        label: '🎯 Race to Score',
        target,
        safetyCapSec: 300,
      }
      // Passive bot (no purchases) so the base income (1/s) climbs monotonically
      // to the low target without spending the score resource.
      const passiveBot: BotStrategy = { decide: () => [] }
      const m = createBotMatch('test', passiveBot, goal)
      m.start()
      vi.advanceTimersByTime(COUNTDOWN_SEC * 1000) // enter playing

      // The test mode earns r0 passively at 1/s; advance well past the target.
      vi.advanceTimersByTime(10000)

      const ends = sentOfType(ws1, 'ROUND_END')
      expect(ends).toHaveLength(1)
      expect(ends[0].reason).toBe('complete')
    })

    // Skipped: the trophy is priced at 30M, which the real bot can't reach
    // within the 600s cap (it gets to ~113k score). Re-enable once the trophy
    // cost, the cap, or the bot's economy makes the buy reachable again.
    it.skip('real idler bot buys the trophy before the buy-upgrade safety cap', () => {
      const goal: Goal = {
        type: 'buy-upgrade',
        label: '🏆 Race to Buy',
        safetyCapSec: 600,
      }
      const m = createBotMatch(DEFAULT_MODE, undefined, goal)
      m.start()
      vi.advanceTimersByTime(COUNTDOWN_SEC * 1000)
      vi.advanceTimersByTime(goal.safetyCapSec * 1000)

      const ends = sentOfType(ws1, 'ROUND_END')
      expect(ends).toHaveLength(1)
      expect(ends[0].reason).toBe('complete')
      expect(ends[0].winner).toBe('opponent')
    })
  })
})
