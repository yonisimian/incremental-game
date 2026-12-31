import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Mock } from 'vitest'
import type WebSocket from 'ws'
import type { AttackDefinition, Goal, ModeDefinition, UpgradeDefinition } from '@game/shared'
import {
  BROADCAST_INTERVAL_MS,
  COUNTDOWN_SEC,
  ROUND_DURATION_SEC,
  TICK_INTERVAL_MS,
  attackSteals,
  collectModifiers,
  createInitialState,
  computePassiveRates,
  getAttackPrepareCost,
  getGeneratorSellRefund,
  NEUTRAL_ATTACK_PARAMS,
  getModeDefinition,
  getUpgradeNextCost,
  NEUTRAL_COST_FACTORS,
  RECONNECT_GRACE_SEC,
  SEAT_REPLACED_CLOSE_CODE,
  registerMode,
  resourceStealAmount,
  validateModeDefinition,
} from '@game/shared'
import { Match } from '../src/match.js'
import { createMockWs, sentOfType, latestUpdate } from './_helpers.js'

// ─── Tests ───────────────────────────────────────────────────────────

const TIMED_GOAL: Goal = {
  type: 'timed',
  label: '⏱ Timed',
  durationSec: ROUND_DURATION_SEC,
}

const BUY_UPGRADE_GOAL: Goal = {
  type: 'buy-upgrade',
  label: '🏆 Race to Buy',
  safetyCapSec: 600,
}

/**
 * Collect every wire hazard in a JSON-parsed message: a `null` (what
 * `JSON.stringify` emits for `Infinity`/`NaN`) or a non-finite number. A clean
 * broadcast has neither — optional fields are omitted, never null.
 */
function wireHazards(node: unknown, path = '$', out: string[] = []): string[] {
  if (node === null) out.push(`${path} = null`)
  else if (typeof node === 'number') {
    if (!Number.isFinite(node)) out.push(`${path} = ${node}`)
  } else if (Array.isArray(node)) {
    node.forEach((v, i) => wireHazards(v, `${path}[${i}]`, out))
  } else if (typeof node === 'object') {
    for (const [k, v] of Object.entries(node)) wireHazards(v, `${path}.${k}`, out)
  }
  return out
}

/** Enough of both currencies to walk the test tree's unlock chains (attack, pact, espionage). */
const UNLOCK_FUNDS = { r0: 20_000, r1: 5_000 }

/** Exactly the authored level-0 price of `upgrades` (their first cost option), summed per currency. */
function priceOf(...upgrades: UpgradeDefinition[]): Record<string, number> {
  const total: Record<string, number> = {}
  for (const u of upgrades)
    for (const [r, e] of Object.entries(u.cost[0])) total[r] = (total[r] ?? 0) + e.baseCost
  return total
}

/** The test tree's buy-upgrade trophy (the Royal Throne). */
const TROPHY = getModeDefinition('test').upgrades.find((u) => u.id === 'goal')!

/** A test-only attack, unlocked by the free `FIXTURE_UNLOCK` under `a-unlock`. */
const FIXTURE_ATTACK = 'fx-attack'
const FIXTURE_UNLOCK = 'fx-unlock'

/** The test tree plus the fixture attack authored as `attack`. */
function withFixtureAttack(attack: Omit<AttackDefinition, 'id'>): ModeDefinition {
  const base = getModeDefinition('test')
  return {
    ...base,
    attacks: [...base.attacks, { ...attack, id: FIXTURE_ATTACK }],
    upgrades: [
      ...base.upgrades,
      {
        id: FIXTURE_UNLOCK,
        // Its parent's category: prerequisites can't cross categories.
        category: base.upgrades.find((u) => u.id === 'a-unlock')!.category,
        cost: [{}],
        purchaseLimit: 1,
        prerequisites: { type: 'upgrade', id: 'a-unlock' },
        effects: [{ type: 'unlockAttack', attack: FIXTURE_ATTACK }],
      },
    ],
    flavors: base.flavors.map((f) => ({
      ...f,
      attacks: [...f.attacks, { id: FIXTURE_ATTACK, name: 'Fixture', icon: '🧪', description: '' }],
      upgrades: [
        ...f.upgrades,
        { id: FIXTURE_UNLOCK, name: 'Fixture', icon: '🧪', description: '' },
      ],
    })),
  }
}

describe('Match', () => {
  let ws1: WebSocket
  let ws2: WebSocket

  beforeEach(() => {
    vi.useFakeTimers()
    ws1 = createMockWs()
    ws2 = createMockWs()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  // ── Factory helpers ──────────────────────────────────────────────

  function createMatch() {
    return new Match({ id: 'p1', ws: ws1 }, { id: 'p2', ws: ws2 }, 'test', TIMED_GOAL)
  }

  /**
   * Move the round clock past every test-tree time prerequisite (the attack
   * unlocks wait up to 2m), so a test can buy them at once.
   */
  function openTimeGates(m: Match): void {
    m.advanceGameClockForTest(3600)
  }

  function startMatch() {
    const m = createMatch()
    m.start()
    return m
  }

  /** Create a match and advance past the countdown into the playing phase. */
  function enterPlaying() {
    const m = startMatch()
    vi.advanceTimersByTime(COUNTDOWN_SEC * 1000)
    return m
  }

  /** Create a bot match (pause is bot-only) and advance into the playing phase. */
  function enterPlayingVsBot() {
    const m = new Match({ id: 'p1', ws: ws1 }, { id: 'bot', ws: null }, 'test', TIMED_GOAL, {
      bot: { decide: () => [] },
    })
    m.start()
    vi.advanceTimersByTime(COUNTDOWN_SEC * 1000)
    return m
  }

  function clickMsg(seq: number, resource?: string) {
    return JSON.stringify({
      type: 'ACTION_BATCH',
      seq,
      actions: [{ type: 'click', timestamp: Date.now(), resource }],
    })
  }

  function buyMsg(upgradeId: string, seq: number) {
    return JSON.stringify({
      type: 'ACTION_BATCH',
      seq,
      actions: [{ type: 'buy', timestamp: Date.now(), upgradeId }],
    })
  }

  function buyGenMsg(generatorId: string, seq: number) {
    return JSON.stringify({
      type: 'ACTION_BATCH',
      seq,
      actions: [{ type: 'buy_generator', timestamp: Date.now(), generatorId }],
    })
  }

  function sellGenMsg(generatorId: string, seq: number) {
    return JSON.stringify({
      type: 'ACTION_BATCH',
      seq,
      actions: [{ type: 'sell_generator', timestamp: Date.now(), generatorId }],
    })
  }

  function pauseMsg() {
    return JSON.stringify({ type: 'PAUSE' })
  }

  function unpauseMsg() {
    return JSON.stringify({ type: 'UNPAUSE' })
  }

  /**
   * Give a player a scoring lead. Both players earn symmetric passive income, so
   * we grant the player the highlight unlock (sh-unlock → ×2 on the score resource r0)
   * so it out-produces the other over time. Resources are granted via the test
   * seam so the purchase is affordable immediately; advance time afterwards for
   * the lead to materialize.
   */
  function giveLead(match: Match, playerId: 'p1' | 'p2') {
    match.grantResourcesForTest(playerId, { r0: 5 }) // sh-unlock is free; grant is harmless
    match.handleMessage(playerId, buyMsg('sh-unlock', 1))
  }

  // ── Creation ─────────────────────────────────────────────────────

  describe('creation', () => {
    it('has a UUID match ID', () => {
      expect(createMatch().id).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
      )
    })

    it('returns both player IDs', () => {
      expect(createMatch().getPlayerIds()).toEqual(['p1', 'p2'])
    })
  })

  // ── Start / countdown ───────────────────────────────────────────

  describe('start / countdown', () => {
    it('sends ROUND_START to both players', () => {
      startMatch()
      expect(sentOfType(ws1, 'ROUND_START')).toHaveLength(1)
      expect(sentOfType(ws2, 'ROUND_START')).toHaveLength(1)
    })

    it('includes round config in ROUND_START', () => {
      startMatch()
      const msg = sentOfType(ws1, 'ROUND_START')[0]
      expect(msg.config.goal).toEqual({
        type: 'timed',
        label: '⏱ Timed',
        durationSec: ROUND_DURATION_SEC,
      })
      expect(msg.matchId).toBeDefined()
      expect(msg.serverTime).toBeGreaterThan(0)
    })

    it("sends each player their own seat's token in ROUND_START", () => {
      const m = startMatch()
      const [t1, t2] = m.getSeatTokens()
      expect(t1).not.toBe(t2)
      expect(sentOfType(ws1, 'ROUND_START')[0].seatToken).toBe(t1)
      expect(sentOfType(ws2, 'ROUND_START')[0].seatToken).toBe(t2)
    })

    it('ignores actions during countdown', () => {
      const m = startMatch()
      m.grantResourcesForTest('p1', { r0: 100 }) // afford sh-unlock, isolating the phase gate
      m.handleMessage('p1', buyMsg('sh-unlock', 1)) // sent during countdown — must be ignored
      vi.advanceTimersByTime(COUNTDOWN_SEC * 1000 + BROADCAST_INTERVAL_MS)
      const u = latestUpdate(ws1)
      expect(u.player.upgrades['sh-unlock']).toBe(0)
    })

    it('pauses and resumes the round timer', () => {
      const m = enterPlayingVsBot()
      m.handleMessage('p1', pauseMsg())
      const pausedUpdate = latestUpdate(ws1)
      expect(pausedUpdate.paused).toBe(true)

      const pausedTimeLeft = pausedUpdate.timeLeft
      vi.advanceTimersByTime(BROADCAST_INTERVAL_MS * 2)
      expect(latestUpdate(ws1).timeLeft).toBe(pausedTimeLeft)

      m.handleMessage('p1', unpauseMsg())
      expect(latestUpdate(ws1).paused).toBe(false)
      vi.advanceTimersByTime(BROADCAST_INTERVAL_MS * 2)
      expect(latestUpdate(ws1).timeLeft).toBeLessThan(pausedTimeLeft)
    })

    it('holds the game clock (and so time prerequisites) still while paused', () => {
      const m = enterPlayingVsBot()
      vi.advanceTimersByTime(BROADCAST_INTERVAL_MS * 2)
      m.handleMessage('p1', pauseMsg())
      const atPause = latestUpdate(ws1).player.meta.gameSec
      expect(atPause).toBeGreaterThan(0)

      vi.advanceTimersByTime(10_000)
      m.handleMessage('p1', unpauseMsg())
      // Both messages broadcast at once, so ten paused seconds added nothing.
      expect(latestUpdate(ws1).player.meta.gameSec).toBe(atPause)
    })

    it('does not jump when the system wall clock steps forward', () => {
      // Regression: the round timer is anchored to the monotonic clock, so a
      // system wall-clock step (NTP correction, VM/host time-sync) must not make
      // the countdown leap. Deriving `timeLeft` from `Date.now()` used to
      // subtract the whole step in a single tick (observed ~3s jumps in dev).
      enterPlaying()
      vi.advanceTimersByTime(BROADCAST_INTERVAL_MS)
      const before = latestUpdate(ws1).timeLeft

      // Step the wall clock forward 3s WITHOUT advancing monotonic time.
      vi.setSystemTime(Date.now() + 3000)

      // One more broadcast interval of real (monotonic) time elapses.
      vi.advanceTimersByTime(BROADCAST_INTERVAL_MS)
      const after = latestUpdate(ws1).timeLeft

      // Only the ~0.5s of real time should be deducted, not the 3s wall-clock step.
      const drop = before - after
      expect(drop).toBeGreaterThan(0)
      expect(drop).toBeLessThan(1)
      expect(drop).toBeCloseTo(BROADCAST_INTERVAL_MS / 1000, 1)
    })

    it('ignores player actions while paused', () => {
      const m = enterPlayingVsBot()
      m.handleMessage('p1', pauseMsg())
      const pausedScore = latestUpdate(ws1).player.score
      m.handleMessage('p1', clickMsg(1))
      vi.advanceTimersByTime(BROADCAST_INTERVAL_MS)
      expect(latestUpdate(ws1).player.score).toBe(pausedScore)
    })

    it('ignores pause requests in a non-bot (PvP) match', () => {
      const m = enterPlaying()
      m.handleMessage('p1', pauseMsg())
      vi.advanceTimersByTime(BROADCAST_INTERVAL_MS)
      expect(latestUpdate(ws1).paused).toBe(false)
    })
  })

  // ── Broadcasting ─────────────────────────────────────────────────

  describe('broadcasting', () => {
    it('includes opponent state in updates', () => {
      const m = enterPlaying()
      giveLead(m, 'p1') // p1 out-produces p2 so the two views are distinguishable
      vi.advanceTimersByTime(2000)

      const u1 = latestUpdate(ws1)
      const u2 = latestUpdate(ws2)
      // p2's view of its opponent mirrors p1's own score, and p1 leads
      expect(u2.opponent.score).toBeCloseTo(u1.player.score, 5)
      expect(u2.opponent.score).toBeGreaterThan(u2.player.score)
    })

    it("omits the opponent's upgrades, generators, and meta from the wire", () => {
      enterPlaying()
      vi.advanceTimersByTime(BROADCAST_INTERVAL_MS)

      const opp = latestUpdate(ws1).opponent
      // The raw opponent state is never shipped — only score (+ unlocked intel).
      expect('upgrades' in opp).toBe(false)
      expect('generators' in opp).toBe(false)
      expect('meta' in opp).toBe(false)
      // No espionage unlocked → no resource/rate intel.
      expect(opp.resources).toEqual({})
      expect(opp.rates).toEqual({})
    })

    it('never wires null or non-finite numbers when a stockpile saturates at the cap', () => {
      const m = enterPlaying()
      // Fill the score resource to the ceiling, then unlock Wood Bank, whose
      // output scales with that near-max stockpile — production now dwarfs a
      // double's remaining headroom, so each tick tips r0 past the ceiling.
      // Before the cap this wired Infinity → null → 0 ("you lost everything");
      // it must now hold at MAX_RESOURCE.
      m.grantResourcesForTest('p1', { r0: Number.MAX_VALUE })
      let seq = 1
      for (let i = 0; i < 4; i++) m.handleMessage('p1', buyMsg('be-af-mr', seq++))
      for (let i = 0; i < 5; i++) m.handleMessage('p1', buyMsg('be-mf-mr', seq++))
      m.handleMessage('p1', buyMsg('be-mr-bank', seq))

      vi.advanceTimersByTime(BROADCAST_INTERVAL_MS)

      // `latestUpdate` parses the JSON the server actually sent, so this is the
      // exact wire form the client would read.
      const update = latestUpdate(ws1)
      expect(update.player.resources.r0).toBe(Number.MAX_VALUE) // saturated, not null/Infinity
      expect(wireHazards(update)).toEqual([])
    })

    it('reveals an opponent resource only to a viewer who unlocked it', () => {
      const m = enterPlaying()
      m.grantResourcesForTest('p2', { r0: 42 }) // opponent stockpile to spy on
      // e-se-mr is unprereq'd and grants `accessEnemyData: r0`.
      m.grantResourcesForTest('p1', UNLOCK_FUNDS)
      m.handleMessage('p1', buyMsg('e-se-mr', 1))
      vi.advanceTimersByTime(BROADCAST_INTERVAL_MS)

      // p1 unlocked r0 → its view of p2 carries p2's actual r0 stockpile.
      expect(latestUpdate(ws1).opponent.resources.r0).toBeCloseTo(
        latestUpdate(ws2).player.resources.r0,
        5,
      )
      // p2 unlocked nothing → no intel on p1.
      expect(latestUpdate(ws2).opponent.resources).toEqual({})
    })

    it('reveals opponent peak CPS only to a viewer who unlocked `e-se-cps`', () => {
      const m = enterPlaying()
      // p2 clicks → non-zero peak CPS.
      m.handleMessage('p2', clickMsg(2))
      // Walk the espionage chain to e-se-cps: e-se-mr → e-se-mr-ps → e-se-cps.
      m.grantResourcesForTest('p1', UNLOCK_FUNDS)
      m.handleMessage('p1', buyMsg('e-se-mr', 1))
      m.handleMessage('p1', buyMsg('e-se-mr-ps', 2))
      m.handleMessage('p1', buyMsg('e-se-cps', 3))
      vi.advanceTimersByTime(BROADCAST_INTERVAL_MS)

      // p1 unlocked CPS intel → sees p2's peak CPS (≥1 after the click).
      expect(latestUpdate(ws1).opponent.peakCps).toBeGreaterThanOrEqual(1)
      // p2 unlocked nothing → peak CPS is withheld entirely.
      expect(latestUpdate(ws2).opponent.peakCps).toBeUndefined()
    })

    it('sends a viewer the debuffs its own passive attacks inflict on the opponent', () => {
      const m = enterPlaying()
      // p1 unlocks the attack panel then the passive attack a2 (−10% enemy r0).
      openTimeGates(m)
      m.grantResourcesForTest('p1', UNLOCK_FUNDS)
      m.handleMessage('p1', buyMsg('a-unlock', 1))
      m.handleMessage('p1', buyMsg('node-3', 2))
      vi.advanceTimersByTime(BROADCAST_INTERVAL_MS)

      // The victim (p2) is told about the incoming debuff so its client can show
      // the true, debuffed rate; the attacker (p1) is not debuffed.
      expect(latestUpdate(ws2).debuffs).toContainEqual({
        stage: 'multiplicative',
        field: 'r0',
        value: 0.9,
      })
      expect(latestUpdate(ws1).debuffs).toEqual([])
    })

    it('sends a highlight-factor debuff unresolved, and lands it on the held resource', () => {
      const base = getModeDefinition('test')
      // A ×0.9 debuff on the *highlight factor* (the virtual target, not a resource).
      const patched = withFixtureAttack({
        kind: 'passive',
        effects: [
          {
            type: 'enemyProductionModifier',
            stage: 'multiplicative',
            field: 'highlightFactor',
            value: 0.9,
          },
        ],
      })
      validateModeDefinition('test', patched)
      registerMode('test', patched)
      try {
        const m = enterPlaying()
        // Both buy sh-unlock (×2 on the highlighted resource) out of their 50
        // starting r0, and both open holding r0 (`initialMeta`), so their
        // production is identical apart from the debuff. Only p1 unlocks the fixture.
        m.handleMessage('p1', buyMsg('sh-unlock', 1))
        m.handleMessage('p2', buyMsg('sh-unlock', 1))
        m.grantResourcesForTest('p1', UNLOCK_FUNDS)
        m.handleMessage('p1', buyMsg('a-unlock', 2))
        m.handleMessage('p1', buyMsg(FIXTURE_UNLOCK, 3))
        vi.advanceTimersByTime(BROADCAST_INTERVAL_MS)

        // The wire carries the *virtual* target, not a resource: once translated
        // it would be indistinguishable from a plain r0 debuff, and p2's UI could
        // no longer report it as a highlight debuff.
        expect(latestUpdate(ws2).debuffs).toContainEqual({
          stage: 'multiplicative',
          field: 'highlightFactor',
          value: 0.9,
        })
        expect(latestUpdate(ws1).debuffs).toEqual([])

        // ...and the income it actually applies lands on the held resource,
        // bonus-scaled: both hold r0 at a ×2 highlight, and the ×0.9 debuff cuts
        // the *bonus* to ×1.9, so p2 earns 1.9/2 = 95% of p1 (not 90%).
        const before1 = latestUpdate(ws1).player.resources.r0
        const before2 = latestUpdate(ws2).player.resources.r0
        vi.advanceTimersByTime(BROADCAST_INTERVAL_MS)
        const gain1 = latestUpdate(ws1).player.resources.r0 - before1
        const gain2 = latestUpdate(ws2).player.resources.r0 - before2
        expect(gain1).toBeGreaterThan(0)
        expect(gain2 / gain1).toBeCloseTo(0.95, 6)
      } finally {
        registerMode('test', base)
      }
    })

    it("applies an enemy clickIncome debuff to the victim's click credit", () => {
      const base = getModeDefinition('test')
      // A ×0.5 *click* debuff (and nothing else) leaves both players' passive
      // production identical, so the only asymmetry left is click income.
      const patched = withFixtureAttack({
        kind: 'passive',
        effects: [
          {
            type: 'enemyProductionModifier',
            stage: 'multiplicative',
            field: 'clickIncome',
            value: 0.5,
          },
        ],
      })
      validateModeDefinition('test', patched)
      registerMode('test', patched)
      try {
        const m = enterPlaying()
        // Only p1 unlocks the fixture, and an attacker never debuffs itself.
        m.grantResourcesForTest('p1', UNLOCK_FUNDS)
        m.handleMessage('p1', buyMsg('a-unlock', 2))
        m.handleMessage('p1', buyMsg(FIXTURE_UNLOCK, 3))
        vi.advanceTimersByTime(BROADCAST_INTERVAL_MS)

        // Snapshot before clicking: no timers advance between here and the
        // clicks, so no passive income lands in between.
        const before1 = latestUpdate(ws1).player.resources.r0
        const before2 = latestUpdate(ws2).player.resources.r0
        m.handleMessage('p1', clickMsg(4))
        m.handleMessage('p2', clickMsg(2))
        vi.advanceTimersByTime(BROADCAST_INTERVAL_MS)

        const gain1 = latestUpdate(ws1).player.resources.r0 - before1
        const gain2 = latestUpdate(ws2).player.resources.r0 - before2
        // Passive income over the interval is equal, so the whole difference is
        // the click: the attacker earns 1, the victim the debuffed 0.5.
        expect(gain1 - gain2).toBeCloseTo(0.5, 6)
      } finally {
        registerMode('test', base)
      }
    })

    it("applies a flat (additive) enemy clickIncome debuff to the victim's click credit", () => {
      const base = getModeDefinition('test')
      // Same isolation as above, but a −2 *additive* click debuff: it
      // subtracts a flat 2 from the victim's per-click income, flooring a base-1
      // click to 0 (`computeClickIncome` clamps at 0, so nothing is drained).
      const patched = withFixtureAttack({
        kind: 'passive',
        effects: [
          {
            type: 'enemyProductionModifier',
            stage: 'additive',
            field: 'clickIncome',
            value: -2,
          },
        ],
      })
      validateModeDefinition('test', patched)
      registerMode('test', patched)
      try {
        const m = enterPlaying()
        m.grantResourcesForTest('p1', UNLOCK_FUNDS)
        m.handleMessage('p1', buyMsg('a-unlock', 2))
        m.handleMessage('p1', buyMsg(FIXTURE_UNLOCK, 3))
        vi.advanceTimersByTime(BROADCAST_INTERVAL_MS)

        const before1 = latestUpdate(ws1).player.resources.r0
        const before2 = latestUpdate(ws2).player.resources.r0
        m.handleMessage('p1', clickMsg(4))
        m.handleMessage('p2', clickMsg(2))
        vi.advanceTimersByTime(BROADCAST_INTERVAL_MS)

        const gain1 = latestUpdate(ws1).player.resources.r0 - before1
        const gain2 = latestUpdate(ws2).player.resources.r0 - before2
        // Attacker earns its base 1; the victim's 1 is cut by the flat 2 and
        // floored to 0 — so the whole click gap is the attacker's 1.
        expect(gain1 - gain2).toBeCloseTo(1, 6)
      } finally {
        registerMode('test', base)
      }
    })

    it('inflates the victim’s upgrade prices and rejects a buy at the authored price', () => {
      const base = getModeDefinition('test')
      // A ×100 inflation on every upgrade, big enough that the victim's whole
      // balance can't cover a price it could otherwise afford outright.
      const patched = withFixtureAttack({
        kind: 'passive',
        effects: [{ type: 'enemyCostModifier', target: 'upgrades', costFactor: 100 }],
      })
      validateModeDefinition('test', patched)
      registerMode('test', patched)
      try {
        const m = enterPlaying()
        // Only p1 unlocks the fixture — an attacker never inflates its own prices.
        m.grantResourcesForTest('p1', UNLOCK_FUNDS)
        m.handleMessage('p1', buyMsg('a-unlock', 1))
        m.handleMessage('p1', buyMsg(FIXTURE_UNLOCK, 2))
        vi.advanceTimersByTime(BROADCAST_INTERVAL_MS)

        // The victim's own state carries the inflation, which is where every
        // price path (its client's prediction included) reads it from.
        expect(latestUpdate(ws2).player.incomingCostFactors).toEqual([
          { scope: 'upgrade', costFactor: 100 },
        ])
        expect(latestUpdate(ws1).player.incomingCostFactors).toBeUndefined()

        const def = patched.upgrades.find((u) => u.id === 'sh-unlock')!
        const price = getUpgradeNextCost(def, 0, NEUTRAL_COST_FACTORS, 0).r0
        // p2 holds more than the authored price and still can't buy: validation
        // charges the inflated one.
        m.handleMessage('p2', buyMsg('sh-unlock', 1))
        vi.advanceTimersByTime(BROADCAST_INTERVAL_MS)
        expect(latestUpdate(ws2).player.resources.r0).toBeGreaterThanOrEqual(price)
        expect(latestUpdate(ws2).player.upgrades['sh-unlock'] ?? 0).toBe(0)

        // With the inflated price covered, the same buy goes through.
        m.grantResourcesForTest('p2', { r0: price * 100 })
        m.handleMessage('p2', buyMsg('sh-unlock', 2))
        vi.advanceTimersByTime(BROADCAST_INTERVAL_MS)
        expect(latestUpdate(ws2).player.upgrades['sh-unlock']).toBe(1)
      } finally {
        registerMode('test', base)
      }
    })

    it('cuts the victim’s generator sell refund, and only the victim’s', () => {
      const base = getModeDefinition('test')
      const patched = withFixtureAttack({
        kind: 'passive',
        effects: [{ type: 'enemyRefundModifier', refundFactor: 0.5 }],
      })
      validateModeDefinition('test', patched)
      registerMode('test', patched)
      try {
        const m = enterPlaying()
        // Only p1 unlocks the fixture; both players then hold two g0 each.
        m.grantResourcesForTest('p1', UNLOCK_FUNDS)
        m.handleMessage('p1', buyMsg('a-unlock', 1))
        m.handleMessage('p1', buyMsg(FIXTURE_UNLOCK, 2))
        for (const id of ['p1', 'p2']) {
          m.grantResourcesForTest(id, { r0: 5000, r1: 100 })
          m.handleMessage(id, buyMsg('g1-g2', 3))
          m.handleMessage(id, buyGenMsg('g0', 4))
          m.handleMessage(id, buyGenMsg('g0', 5))
        }
        vi.advanceTimersByTime(BROADCAST_INTERVAL_MS)
        expect(latestUpdate(ws2).player.incomingRefundFactor).toBe(0.5)
        expect(latestUpdate(ws1).player.incomingRefundFactor).toBeUndefined()
        expect(latestUpdate(ws1).player.generators.g0).toBe(2)
        expect(latestUpdate(ws2).player.generators.g0).toBe(2)

        // Both sell their second copy in the same tick: their own income is
        // identical, so the gap between what each gained is the cut alone.
        const g0 = patched.generators.find((g) => g.id === 'g0')!
        const full = getGeneratorSellRefund(g0, 2, 0.5, 1)
        const cut = getGeneratorSellRefund(g0, 2, 0.5, 0.5)
        expect(cut).toBeLessThan(full)
        const before1 = latestUpdate(ws1).player.resources.r1
        const before2 = latestUpdate(ws2).player.resources.r1
        m.handleMessage('p1', sellGenMsg('g0', 6))
        m.handleMessage('p2', sellGenMsg('g0', 6))
        vi.advanceTimersByTime(BROADCAST_INTERVAL_MS)
        expect(latestUpdate(ws1).player.generators.g0).toBe(1)
        expect(latestUpdate(ws2).player.generators.g0).toBe(1)
        const gain1 = latestUpdate(ws1).player.resources.r1 - before1
        const gain2 = latestUpdate(ws2).player.resources.r1 - before2
        expect(gain1 - gain2).toBeCloseTo(full - cut, 6)
      } finally {
        registerMode('test', base)
      }
    })

    it('sends no cost inflation when neither player has an unlocked passive attack', () => {
      enterPlaying()
      vi.advanceTimersByTime(BROADCAST_INTERVAL_MS)
      expect(latestUpdate(ws1).player.incomingCostFactors).toBeUndefined()
      expect(latestUpdate(ws2).player.incomingCostFactors).toBeUndefined()
    })

    it('sends no debuffs when neither player has an unlocked passive attack', () => {
      enterPlaying()
      vi.advanceTimersByTime(BROADCAST_INTERVAL_MS)
      expect(latestUpdate(ws1).debuffs).toEqual([])
      expect(latestUpdate(ws2).debuffs).toEqual([])
    })

    it('forwards a new opponent purchase (timestamp only) once to a viewer who unlocked `e-se-p`', () => {
      const m = enterPlaying()
      // p1 unlocks the purchase feed (chain: e-se-mr → e-se-mr-ps → e-se-p).
      m.grantResourcesForTest('p1', UNLOCK_FUNDS)
      m.handleMessage('p1', buyMsg('e-se-mr', 1))
      m.handleMessage('p1', buyMsg('e-se-mr-ps', 2))
      m.handleMessage('p1', buyMsg('e-se-p', 3))
      // First broadcast after unlock seeds the watermark to p2's current head —
      // nothing is emitted (the feed is a delta, not the full log).
      vi.advanceTimersByTime(BROADCAST_INTERVAL_MS)
      expect(latestUpdate(ws1).opponent.purchases).toBeUndefined()

      // p2 now buys → next broadcast forwards exactly that one event.
      m.grantResourcesForTest('p2', UNLOCK_FUNDS)
      m.handleMessage('p2', buyMsg('e-se-mr', 1))
      vi.advanceTimersByTime(BROADCAST_INTERVAL_MS)

      const purchases = latestUpdate(ws1).opponent.purchases
      expect(purchases).toBeDefined()
      expect(purchases!.length).toBe(1)
      // Base tier reveals only the timestamp — kind/id stay hidden so the
      // opponent's tree can't be read in devtools.
      const first = purchases![0]
      expect(typeof first.t).toBe('number')
      expect(first.kind).toBeUndefined()
      expect(first.id).toBeUndefined()

      // Each event is sent exactly once: a later broadcast with no new purchase
      // carries no feed delta.
      vi.advanceTimersByTime(BROADCAST_INTERVAL_MS)
      expect(latestUpdate(ws1).opponent.purchases).toBeUndefined()

      // p2 unlocked nothing → no purchase intel on p1 (despite p1's buys).
      expect(latestUpdate(ws2).opponent.purchases).toBeUndefined()
    })

    it('does not retroactively reveal purchases made before the feed was unlocked', () => {
      const m = enterPlaying()
      // p2 buys before p1 has any intel, and the event lands in p2's log.
      m.grantResourcesForTest('p2', UNLOCK_FUNDS)
      m.handleMessage('p2', buyMsg('e-se-mr', 1))
      vi.advanceTimersByTime(BROADCAST_INTERVAL_MS)

      // p1 unlocks the purchase feed (e-se-mr → e-se-mr-ps → e-se-p).
      m.grantResourcesForTest('p1', UNLOCK_FUNDS)
      m.handleMessage('p1', buyMsg('e-se-mr', 1))
      m.handleMessage('p1', buyMsg('e-se-mr-ps', 2))
      m.handleMessage('p1', buyMsg('e-se-p', 3))
      // First broadcast after unlock seeds the watermark past p2's earlier buy —
      // it is never forwarded.
      vi.advanceTimersByTime(BROADCAST_INTERVAL_MS)
      expect(latestUpdate(ws1).opponent.purchases).toBeUndefined()

      // p2 buys again, now after p1's unlock → only this one is forwarded.
      m.grantResourcesForTest('p2', UNLOCK_FUNDS)
      m.handleMessage('p2', buyMsg('e-se-mr-ps', 2))
      vi.advanceTimersByTime(BROADCAST_INTERVAL_MS)
      const purchases = latestUpdate(ws1).opponent.purchases ?? []
      expect(purchases.length).toBe(1)
    })

    it('reveals purchase kind (but not the id) to a viewer who unlocked `e-p-ug`', () => {
      const m = enterPlaying()
      // p1 walks the chain through e-p-ug: e-se-mr → e-se-mr-ps → e-se-p → e-p-ug.
      m.grantResourcesForTest('p1', UNLOCK_FUNDS)
      m.handleMessage('p1', buyMsg('e-se-mr', 1))
      m.handleMessage('p1', buyMsg('e-se-mr-ps', 2))
      m.handleMessage('p1', buyMsg('e-se-p', 3))
      m.handleMessage('p1', buyMsg('e-p-ug', 4))
      vi.advanceTimersByTime(BROADCAST_INTERVAL_MS) // seed the feed watermark

      // p2 buys an upgrade → kind is revealed, the specific id is not.
      m.grantResourcesForTest('p2', UNLOCK_FUNDS)
      m.handleMessage('p2', buyMsg('e-se-mr', 1))
      vi.advanceTimersByTime(BROADCAST_INTERVAL_MS)
      const event = latestUpdate(ws1).opponent.purchases![0]
      expect(event.kind).toBe('upgrade')
      expect(event.id).toBeUndefined()
    })

    it('reveals the specific upgrade id to a viewer who unlocked `e-p-u`', () => {
      const m = enterPlaying()
      m.grantResourcesForTest('p1', UNLOCK_FUNDS)
      m.handleMessage('p1', buyMsg('e-se-mr', 1))
      m.handleMessage('p1', buyMsg('e-se-mr-ps', 2))
      m.handleMessage('p1', buyMsg('e-se-p', 3))
      m.handleMessage('p1', buyMsg('e-p-ug', 4))
      m.handleMessage('p1', buyMsg('e-p-u', 5))
      vi.advanceTimersByTime(BROADCAST_INTERVAL_MS) // seed

      m.grantResourcesForTest('p2', UNLOCK_FUNDS)
      m.handleMessage('p2', buyMsg('e-se-mr', 1))
      vi.advanceTimersByTime(BROADCAST_INTERVAL_MS)
      const event = latestUpdate(ws1).opponent.purchases![0]
      expect(event.kind).toBe('upgrade')
      expect(event.id).toBe('e-se-mr')
    })

    it('reveals generator ids only with `e-p-g`, keeping upgrade ids hidden', () => {
      const m = enterPlaying()
      // p1 takes the generator branch: …→ e-p-ug → e-p-g (but NOT e-p-u).
      m.grantResourcesForTest('p1', UNLOCK_FUNDS)
      m.handleMessage('p1', buyMsg('e-se-mr', 1))
      m.handleMessage('p1', buyMsg('e-se-mr-ps', 2))
      m.handleMessage('p1', buyMsg('e-se-p', 3))
      m.handleMessage('p1', buyMsg('e-p-ug', 4))
      m.handleMessage('p1', buyMsg('e-p-g', 5))
      // p2 unlocks the generators (free `g1-g2` unlocks g0) and is funded before
      // the feed is seeded, so this setup buy isn't part of the delta.
      m.handleMessage('p2', buyMsg('g1-g2', 1))
      m.grantResourcesForTest('p2', { r1: 100 }) // afford g0 (baseCost 10 r1)
      vi.advanceTimersByTime(BROADCAST_INTERVAL_MS) // seed

      // p2 buys a generator and an upgrade.
      m.handleMessage('p2', buyGenMsg('g0', 2))
      m.grantResourcesForTest('p2', UNLOCK_FUNDS)
      m.handleMessage('p2', buyMsg('e-se-mr', 3))
      vi.advanceTimersByTime(BROADCAST_INTERVAL_MS)

      const purchases = latestUpdate(ws1).opponent.purchases ?? []
      const gen = purchases.find((p) => p.kind === 'generator')
      const upg = purchases.find((p) => p.kind === 'upgrade')
      // Generator id is revealed (e-p-g); upgrade id stays hidden (no e-p-u),
      // though its kind is still known via e-p-ug.
      expect(gen?.id).toBe('g0')
      expect(upg).toBeDefined()
      expect(upg!.id).toBeUndefined()
    })

    it('forwards every purchase in a burst larger than the log cap (no silent drop)', () => {
      const m = enterPlaying()
      // p2 unlocks generators and is funded to buy g0 many times in one interval.
      m.handleMessage('p2', buyMsg('g1-g2', 1))
      m.grantResourcesForTest('p2', { r1: 1e12 })
      // p1 unlocks the purchase feed; the seed broadcast lands past p2's setup buy
      // so only the burst below counts as the delta.
      m.grantResourcesForTest('p1', UNLOCK_FUNDS)
      m.handleMessage('p1', buyMsg('e-se-mr', 1))
      m.handleMessage('p1', buyMsg('e-se-mr-ps', 2))
      m.handleMessage('p1', buyMsg('e-se-p', 3))
      vi.advanceTimersByTime(BROADCAST_INTERVAL_MS) // seed watermark to p2's head

      // A burst larger than the per-player log cap (25) between two broadcasts.
      const BURST = 30
      for (let i = 0; i < BURST; i++) {
        m.handleMessage('p2', buyGenMsg('g0', 2 + i))
      }
      vi.advanceTimersByTime(BROADCAST_INTERVAL_MS)

      // Every event is delivered exactly once — the cap drops only forwarded
      // entries, so un-forwarded buys can't scroll off before the next broadcast.
      const purchases = latestUpdate(ws1).opponent.purchases ?? []
      expect(purchases.length).toBe(BURST)
    })
  })

  // ── Race-to-buy score hiding ─────────────────────────────────────

  describe('race-to-buy score hiding', () => {
    function enterPlayingWithGoal(goal: Goal) {
      const m = new Match({ id: 'p1', ws: ws1 }, { id: 'p2', ws: ws2 }, 'test', goal)
      m.start()
      vi.advanceTimersByTime(COUNTDOWN_SEC * 1000)
      return m
    }

    it('omits opponent score from STATE_UPDATE for buy-upgrade goals', () => {
      enterPlayingWithGoal(BUY_UPGRADE_GOAL)
      vi.advanceTimersByTime(BROADCAST_INTERVAL_MS)
      expect(latestUpdate(ws1).opponent.score).toBeUndefined()
      expect(latestUpdate(ws2).opponent.score).toBeUndefined()
    })

    it('still sends opponent score for timed goals', () => {
      enterPlayingWithGoal(TIMED_GOAL)
      vi.advanceTimersByTime(BROADCAST_INTERVAL_MS)
      expect(latestUpdate(ws1).opponent.score).toBeDefined()
    })

    it('omits opponent score from ROUND_END for buy-upgrade goals', () => {
      const m = enterPlayingWithGoal(BUY_UPGRADE_GOAL)
      m.handleMessage('p1', JSON.stringify({ type: 'QUIT' }))
      // Both the quitter and the remaining player get a ROUND_END.
      for (const ws of [ws1, ws2]) {
        const end = sentOfType(ws, 'ROUND_END').at(-1)!
        expect(end.finalScores.player).toBeDefined()
        expect(end.finalScores.opponent).toBeUndefined()
      }
    })
  })

  // ── Round end ────────────────────────────────────────────────────

  describe('round end', () => {
    it('sends ROUND_END with correct winner after timeout', () => {
      const m = enterPlaying()
      giveLead(m, 'p1') // p1 out-produces p2 over the round
      vi.advanceTimersByTime(ROUND_DURATION_SEC * 1000)

      const p1End = sentOfType(ws1, 'ROUND_END')[0]
      const p2End = sentOfType(ws2, 'ROUND_END')[0]
      expect(p1End.winner).toBe('player')
      expect(p1End.reason).toBe('complete')
      expect(p2End.winner).toBe('opponent')
      expect(p2End.reason).toBe('complete')
    })

    it('reports the full goal duration when a timed round runs to completion', () => {
      enterPlaying()
      vi.advanceTimersByTime(ROUND_DURATION_SEC * 1000)
      expect(sentOfType(ws1, 'ROUND_END')[0].durationSec).toBe(ROUND_DURATION_SEC)
      expect(sentOfType(ws2, 'ROUND_END')[0].durationSec).toBe(ROUND_DURATION_SEC)
    })

    it('reports elapsed time to both players when a player quits mid-round', () => {
      const m = enterPlaying()
      vi.advanceTimersByTime(10_000)
      m.handleMessage('p1', JSON.stringify({ type: 'QUIT' }))
      const p1End = sentOfType(ws1, 'ROUND_END')[0]
      const p2End = sentOfType(ws2, 'ROUND_END')[0]
      expect(p1End.durationSec).toBeCloseTo(10, 0)
      expect(p2End.durationSec).toBe(p1End.durationSec)
    })

    it('stamps both players with one elapsed reading even as the clock moves between sends', () => {
      const m = enterPlaying()
      vi.advanceTimersByTime(10_000)
      const base = performance.now()
      let reads = 0
      const spy = vi.spyOn(performance, 'now').mockImplementation(() => base + 7 * reads++)
      m.handleMessage('p1', JSON.stringify({ type: 'QUIT' }))
      spy.mockRestore()
      const p1End = sentOfType(ws1, 'ROUND_END')[0]
      const p2End = sentOfType(ws2, 'ROUND_END')[0]
      expect(p1End.durationSec).toBe(p2End.durationSec)
    })

    it('reports elapsed time from the clock anchor when quitting between ticks', () => {
      // 100ms in is before the first tick, so the tick-cached timer still
      // reads the full duration; the anchor knows the round has run.
      const m = enterPlaying()
      vi.advanceTimersByTime(100)
      m.handleMessage('p1', JSON.stringify({ type: 'QUIT' }))
      expect(sentOfType(ws1, 'ROUND_END')[0].durationSec).toBeCloseTo(0.1, 2)
    })

    it('excludes paused time from the elapsed duration', () => {
      const m = enterPlayingVsBot()
      vi.advanceTimersByTime(10_000)
      m.handleMessage('p1', pauseMsg())
      vi.advanceTimersByTime(30_000)
      m.handleMessage('p1', JSON.stringify({ type: 'QUIT' }))
      expect(sentOfType(ws1, 'ROUND_END')[0].durationSec).toBeCloseTo(10, 0)
    })

    it('counts time before a pause and after a resume, but not the pause itself', () => {
      const m = enterPlayingVsBot()
      vi.advanceTimersByTime(10_000)
      m.handleMessage('p1', pauseMsg())
      vi.advanceTimersByTime(30_000)
      m.handleMessage('p1', unpauseMsg())
      vi.advanceTimersByTime(5_000)
      m.handleMessage('p1', JSON.stringify({ type: 'QUIT' }))
      expect(sentOfType(ws1, 'ROUND_END')[0].durationSec).toBeCloseTo(15, 0)
    })

    it('rounds the elapsed duration to the millisecond', () => {
      const m = enterPlaying()
      vi.advanceTimersByTime(1234.5678)
      m.handleMessage('p1', JSON.stringify({ type: 'QUIT' }))
      const { durationSec } = sentOfType(ws1, 'ROUND_END')[0]
      expect(durationSec).toBe(Math.round(durationSec! * 1000) / 1000)
    })

    it('stamps ROUND_END with the match id', () => {
      const m = enterPlaying()
      m.handleMessage('p1', JSON.stringify({ type: 'QUIT' }))
      expect(sentOfType(ws1, 'ROUND_END')[0].matchId).toBe(m.id)
      expect(sentOfType(ws2, 'ROUND_END')[0].matchId).toBe(m.id)
    })

    it('reports zero duration when a player quits during countdown', () => {
      const m = startMatch()
      m.handleMessage('p1', JSON.stringify({ type: 'QUIT' }))
      expect(sentOfType(ws2, 'ROUND_END')[0].durationSec).toBe(0)
    })

    it('declares a draw when scores are equal', () => {
      enterPlaying()
      vi.advanceTimersByTime(ROUND_DURATION_SEC * 1000)

      expect(sentOfType(ws1, 'ROUND_END')[0].winner).toBe('draw')
      expect(sentOfType(ws2, 'ROUND_END')[0].winner).toBe('draw')
    })

    it('fires the onEnd callback', () => {
      const m = enterPlaying()
      const cb = vi.fn()
      m.onEnd(cb)
      vi.advanceTimersByTime(ROUND_DURATION_SEC * 1000)

      expect(cb).toHaveBeenCalledOnce()
    })
  })

  // ── Disconnect, reconnect grace and resume ──────────────────────

  describe('disconnect and resume', () => {
    const GRACE_MS = RECONNECT_GRACE_SEC * 1000
    const LONG_GOAL = { type: 'timed', label: 'Timed', durationSec: 120 } satisfies Goal

    /** A round that outlasts a grace, so the clock can't end it first. */
    function enterLongRound() {
      const m = new Match({ id: 'p1', ws: ws1 }, { id: 'p2', ws: ws2 }, 'test', LONG_GOAL)
      m.start()
      vi.advanceTimersByTime(COUNTDOWN_SEC * 1000)
      return m
    }

    it('holds the seat and tells the opponent, without ending the round', () => {
      const m = enterPlaying()
      const cb = vi.fn()
      m.onEnd(cb)
      m.handleDisconnect('p1', ws1)

      expect(sentOfType(ws2, 'ROUND_END')).toHaveLength(0)
      expect(sentOfType(ws2, 'OPPONENT_CONNECTION')).toEqual([
        { type: 'OPPONENT_CONNECTION', connected: false, graceSec: RECONNECT_GRACE_SEC },
      ])
      expect(cb).not.toHaveBeenCalled()
    })

    it('keeps the away player producing while the round runs on', () => {
      const m = enterPlaying()
      vi.advanceTimersByTime(BROADCAST_INTERVAL_MS)
      const before = latestUpdate(ws2).opponent.score!
      m.handleDisconnect('p1', ws1)
      vi.advanceTimersByTime(5000)
      expect(latestUpdate(ws2).opponent.score!).toBeGreaterThan(before)
      expect(latestUpdate(ws2).timeLeft).toBeLessThan(ROUND_DURATION_SEC - 4)
    })

    it('forfeits to the remaining player when the grace runs out', () => {
      const m = enterPlaying()
      const cb = vi.fn()
      m.onEnd(cb)
      m.handleDisconnect('p1', ws1)

      vi.advanceTimersByTime(GRACE_MS - 1)
      expect(sentOfType(ws2, 'ROUND_END')).toHaveLength(0)
      vi.advanceTimersByTime(1)
      const p2End = sentOfType(ws2, 'ROUND_END')[0]
      expect(p2End.winner).toBe('player')
      expect(p2End.reason).toBe('forfeit')
      expect(cb).toHaveBeenCalledOnce()
    })

    it('reports the elapsed time, grace included, on a forfeit', () => {
      const m = enterLongRound()
      vi.advanceTimersByTime(10_000)
      m.handleDisconnect('p1', ws1)
      vi.advanceTimersByTime(GRACE_MS)
      expect(sentOfType(ws2, 'ROUND_END')[0].durationSec).toBeCloseTo(10 + RECONNECT_GRACE_SEC, 0)
    })

    it('ends the round normally when time runs out during the grace', () => {
      const m = enterPlaying()
      vi.advanceTimersByTime((ROUND_DURATION_SEC - 5) * 1000)
      m.handleDisconnect('p1', ws1)
      vi.advanceTimersByTime(GRACE_MS)
      const ends = sentOfType(ws2, 'ROUND_END')
      expect(ends).toHaveLength(1)
      expect(ends[0].reason).toBe('complete')
      expect(m.resume(m.getSeatTokens()[0], createMockWs()).kind).toBe('ended')
    })

    it('hands the seat back within the grace, with the round and a fresh snapshot', () => {
      const m = enterLongRound()
      m.handleMessage('p1', clickMsg(3))
      vi.advanceTimersByTime(2000)
      m.handleDisconnect('p1', ws1)
      vi.advanceTimersByTime(3000)

      const ws3 = createMockWs()
      const [t1] = m.getSeatTokens()
      expect(m.resume(t1, ws3)).toEqual({ kind: 'resumed', playerId: 'p1', replaced: null })

      const resumed = sentOfType(ws3, 'MATCH_RESUMED')[0]
      expect(resumed).toMatchObject({
        matchId: m.id,
        seatToken: t1,
        config: { mode: 'test', goal: LONG_GOAL },
        ackSeq: 3,
        countdownSec: 0,
      })
      const snapshot = latestUpdate(ws3)
      expect(snapshot.ackSeq).toBe(3)
      expect(snapshot.player.score).toBeGreaterThan(0)
      expect(snapshot.timeLeft).toBeLessThan(LONG_GOAL.durationSec - 4)
      expect(sentOfType(ws2, 'OPPONENT_CONNECTION').at(-1)).toEqual({
        type: 'OPPONENT_CONNECTION',
        connected: true,
      })

      // Back for good: the grace no longer forfeits, and play goes on over the new socket.
      vi.advanceTimersByTime(GRACE_MS)
      expect(sentOfType(ws2, 'ROUND_END')).toHaveLength(0)
      m.handleMessage('p1', clickMsg(4))
      vi.advanceTimersByTime(BROADCAST_INTERVAL_MS)
      expect(latestUpdate(ws3).ackSeq).toBe(4)
    })

    it('keeps the feed events of an away player for their resume', () => {
      const m = enterLongRound()
      m.grantResourcesForTest('p1', UNLOCK_FUNDS)
      m.handleMessage('p1', buyMsg('e-se-mr', 1))
      m.handleMessage('p1', buyMsg('e-se-mr-ps', 2))
      m.handleMessage('p1', buyMsg('e-se-p', 3))
      vi.advanceTimersByTime(BROADCAST_INTERVAL_MS)
      m.handleDisconnect('p1', ws1)

      m.grantResourcesForTest('p2', UNLOCK_FUNDS)
      m.handleMessage('p2', buyMsg('e-se-mr', 1))
      vi.advanceTimersByTime(BROADCAST_INTERVAL_MS * 3)

      const ws3 = createMockWs()
      m.resume(m.getSeatTokens()[0], ws3)
      expect(latestUpdate(ws3).opponent.purchases).toHaveLength(1)
    })

    it('takes the seat from a live socket, whose later close is ignored', () => {
      const m = enterLongRound()
      const ws3 = createMockWs()
      expect(m.resume(m.getSeatTokens()[0], ws3)).toEqual({
        kind: 'resumed',
        playerId: 'p1',
        replaced: ws1,
      })
      expect((ws1 as unknown as { close: Mock }).close).toHaveBeenCalledWith(
        SEAT_REPLACED_CLOSE_CODE,
        expect.any(String),
      )
      // The opponent never saw a drop, so they hear nothing of it either.
      expect(sentOfType(ws2, 'OPPONENT_CONNECTION')).toHaveLength(0)

      m.handleDisconnect('p1', ws1)
      vi.advanceTimersByTime(GRACE_MS)
      expect(sentOfType(ws2, 'OPPONENT_CONNECTION')).toHaveLength(0)
      expect(sentOfType(ws2, 'ROUND_END')).toHaveLength(0)
    })

    it('tells a resuming player that their opponent is still away', () => {
      const m = enterPlaying()
      m.handleDisconnect('p2', ws2)
      m.handleDisconnect('p1', ws1)
      vi.advanceTimersByTime(10_000)
      const ws3 = createMockWs()
      m.resume(m.getSeatTokens()[0], ws3)
      const away = sentOfType(ws3, 'OPPONENT_CONNECTION')[0]
      expect(away.connected).toBe(false)
      expect(away.graceSec).toBeCloseTo(RECONNECT_GRACE_SEC - 10, 1)
    })

    it('refuses an unknown token, and a seat that forfeited', () => {
      const m = enterPlaying()
      expect(m.resume('not-a-seat', createMockWs()).kind).toBe('invalid')
      m.handleDisconnect('p1', ws1)
      vi.advanceTimersByTime(GRACE_MS)
      expect(m.resume(m.getSeatTokens()[0], createMockWs()).kind).toBe('invalid')
      // The winner can still come back for their result.
      const ws3 = createMockWs()
      expect(m.resume(m.getSeatTokens()[1], ws3).kind).toBe('ended')
      expect(sentOfType(ws3, 'ROUND_END')[0].reason).toBe('forfeit')
    })

    it('hands back the round and its result when it ended while away', () => {
      const m = enterPlaying()
      m.handleDisconnect('p1', ws1)
      m.handleMessage('p2', JSON.stringify({ type: 'QUIT' }))
      const ws3 = createMockWs()
      expect(m.resume(m.getSeatTokens()[0], ws3).kind).toBe('ended')
      expect(sentOfType(ws3, 'MATCH_RESUMED')[0].matchId).toBe(m.id)
      expect(sentOfType(ws3, 'ROUND_END')[0]).toMatchObject({ winner: 'player', reason: 'quit' })
    })

    it('refuses the bot seat', () => {
      const m = enterPlayingVsBot()
      expect(m.resume(m.getSeatTokens()[1], createMockWs()).kind).toBe('invalid')
    })

    it('does nothing once the round has ended', () => {
      const m = enterPlaying()
      vi.advanceTimersByTime(ROUND_DURATION_SEC * 1000) // round ends
      m.handleDisconnect('p1', ws1)

      expect(sentOfType(ws2, 'ROUND_END')).toHaveLength(1)
      expect(sentOfType(ws2, 'OPPONENT_CONNECTION')).toHaveLength(0)
    })
  })

  // ── Edge cases ───────────────────────────────────────────────────

  describe('edge cases', () => {
    it('ignores malformed JSON', () => {
      const m = enterPlaying()
      m.grantResourcesForTest('p1', { r0: 100 })
      m.handleMessage('p1', 'not json{{{')
      vi.advanceTimersByTime(BROADCAST_INTERVAL_MS)
      // Message dropped: no upgrade purchased, no crash
      expect(latestUpdate(ws1).player.upgrades['sh-unlock']).toBe(0)
    })

    it('ignores messages from unknown player IDs', () => {
      const m = enterPlaying()
      m.handleMessage('unknown', buyMsg('sh-unlock', 1))
      vi.advanceTimersByTime(BROADCAST_INTERVAL_MS)
      expect(latestUpdate(ws1).player.upgrades['sh-unlock']).toBe(0)
      expect(latestUpdate(ws2).player.upgrades['sh-unlock']).toBe(0)
    })
  })

  // ── Quit ────────────────────────────────────────────────────────

  describe('quit', () => {
    function quitMsg() {
      return JSON.stringify({ type: 'QUIT' })
    }

    it('awards victory to the opponent when a player quits', () => {
      const m = enterPlaying()
      m.handleMessage('p1', quitMsg())

      const p1End = sentOfType(ws1, 'ROUND_END')[0]
      const p2End = sentOfType(ws2, 'ROUND_END')[0]
      expect(p1End.winner).toBe('opponent')
      expect(p1End.reason).toBe('quit')
      expect(p2End.winner).toBe('player')
      expect(p2End.reason).toBe('quit')
    })

    it('includes correct final scores for both players', () => {
      const m = enterPlaying()
      giveLead(m, 'p1') // p1 builds a score lead
      vi.advanceTimersByTime(2000)
      m.handleMessage('p1', quitMsg())

      const p1End = sentOfType(ws1, 'ROUND_END')[0]
      const p2End = sentOfType(ws2, 'ROUND_END')[0]
      // Scores mirror across the two players' views, with p1 ahead
      expect(p1End.finalScores.player).toBeGreaterThan(p1End.finalScores.opponent!)
      expect(p1End.finalScores.player).toBe(p2End.finalScores.opponent)
      expect(p1End.finalScores.opponent).toBe(p2End.finalScores.player)
    })

    it('allows quitting during countdown', () => {
      const m = startMatch()
      // Still in countdown — quit should work
      m.handleMessage('p1', quitMsg())

      const p2End = sentOfType(ws2, 'ROUND_END')[0]
      expect(p2End.winner).toBe('player')
      expect(p2End.reason).toBe('quit')
    })

    it('fires the onEnd callback on quit', () => {
      const m = enterPlaying()
      const cb = vi.fn()
      m.onEnd(cb)
      m.handleMessage('p1', quitMsg())

      expect(cb).toHaveBeenCalledOnce()
    })

    it('does nothing if already ended', () => {
      const m = enterPlaying()
      vi.advanceTimersByTime(ROUND_DURATION_SEC * 1000) // round ends
      m.handleMessage('p1', quitMsg()) // should not send extra messages

      expect(sentOfType(ws1, 'ROUND_END')).toHaveLength(1)
      expect(sentOfType(ws2, 'ROUND_END')).toHaveLength(1)
    })
  })

  // ── Test mode ─────────────────────────────────────────────────
  describe('test mode', () => {
    function createTestMatch() {
      return new Match({ id: 'p1', ws: ws1 }, { id: 'p2', ws: ws2 }, 'test')
    }

    function enterTestPlaying() {
      const m = createTestMatch()
      m.start()
      vi.advanceTimersByTime(COUNTDOWN_SEC * 1000)
      return m
    }

    /** Enter test mode and buy the highlight-unlock upgrade (sh-unlock) so highlight tests work. */
    function enterTestWithHighlight() {
      const m = enterTestPlaying()
      // Accumulate 5 r0 at base 1/sec (no highlight yet), then buy 'sh-unlock'
      vi.advanceTimersByTime(5000)
      m.handleMessage('p1', buyMsg('sh-unlock', 1))
      ;(ws1.send as ReturnType<typeof vi.fn>).mockClear()
      ;(ws2.send as ReturnType<typeof vi.fn>).mockClear()
      return m
    }

    /**
     * Enter test mode with the highlight *and* the lantern (shb-unlock) owned, and
     * `highlight` selected. Resources are granted rather than accumulated so the
     * battery's opening charge isn't spent waiting to afford the unlock.
     */
    function enterTestWithBattery(highlight: string | null = 'r0') {
      const m = enterTestWithHighlight()
      m.grantResourcesForTest('p1', { r0: 1000 })
      m.handleMessage('p1', buyMsg('shb-unlock', 2))
      m.handleMessage('p1', highlightMsg(highlight, 3))
      ;(ws1.send as ReturnType<typeof vi.fn>).mockClear()
      return m
    }

    function highlightMsg(highlight: string | null, seq: number) {
      return JSON.stringify({
        type: 'ACTION_BATCH',
        seq,
        actions: [{ type: 'set_highlight', timestamp: Date.now(), highlight }],
      })
    }

    function buyMsg(upgradeId: string, seq: number) {
      return JSON.stringify({
        type: 'ACTION_BATCH',
        seq,
        actions: [{ type: 'buy', timestamp: Date.now(), upgradeId }],
      })
    }

    it('sends mode in ROUND_START config', () => {
      const m = createTestMatch()
      m.start()
      const msg = sentOfType(ws1, 'ROUND_START')[0]
      expect(msg.config.mode).toBe('test')
    })

    it('produces r0 and r1 at 1/sec base rate (no highlight)', () => {
      enterTestPlaying()
      // Players start with seed funds, so assert on the per-second delta rather
      // than absolute balances. Without highlight unlock: both at base 1/sec.
      vi.advanceTimersByTime(BROADCAST_INTERVAL_MS)
      const before = latestUpdate(ws1)
      ;(ws1.send as ReturnType<typeof vi.fn>).mockClear()
      vi.advanceTimersByTime(1000)
      const after = latestUpdate(ws1)
      expect(after.player.resources.r0 - before.player.resources.r0).toBeCloseTo(1, 1)
      expect(after.player.resources.r1 - before.player.resources.r1).toBeCloseTo(1, 1)
    })

    it('highlight doubles production after unlock', () => {
      enterTestWithHighlight()
      // Get a baseline by advancing one broadcast interval
      vi.advanceTimersByTime(BROADCAST_INTERVAL_MS)
      const before = latestUpdate(ws1)
      ;(ws1.send as ReturnType<typeof vi.fn>).mockClear()
      vi.advanceTimersByTime(1000)
      const after = latestUpdate(ws1)
      // Default highlight=r0 → r0 gains ~2/sec, r1 gains ~1/sec
      const r0Delta = after.player.resources.r0 - before.player.resources.r0
      const r1Delta = after.player.resources.r1 - before.player.resources.r1
      expect(r0Delta).toBeCloseTo(2, 0)
      expect(r1Delta).toBeCloseTo(1, 0)
    })

    it('score = total r0 produced (highlight = r0 gives 2x)', () => {
      enterTestWithHighlight()
      vi.advanceTimersByTime(1000)
      const u = latestUpdate(ws1)
      // Highlighted r0 → 2/sec → score = r0 produced
      expect(u.player.score).toBeGreaterThan(1.5)
    })

    it('highlight toggle changes production rates', () => {
      const m = enterTestWithHighlight()
      // Switch to r1 highlight
      m.handleMessage('p1', highlightMsg('r1', 2))
      // Snapshot state after switch
      vi.advanceTimersByTime(BROADCAST_INTERVAL_MS)
      const before = latestUpdate(ws1)
      ;(ws1.send as ReturnType<typeof vi.fn>).mockClear()
      vi.advanceTimersByTime(1000)
      const after = latestUpdate(ws1)
      // r0 at 1/sec (not highlighted), r1 at 2/sec (highlighted)
      const r0Delta = after.player.resources.r0 - before.player.resources.r0
      const r1Delta = after.player.resources.r1 - before.player.resources.r1
      expect(r0Delta).toBeCloseTo(1, 0)
      expect(r1Delta).toBeCloseTo(2, 0)
    })

    it('releasing the highlight drops production back to the base rate', () => {
      const m = enterTestWithHighlight()
      m.handleMessage('p1', highlightMsg(null, 2))
      vi.advanceTimersByTime(BROADCAST_INTERVAL_MS)
      const before = latestUpdate(ws1)
      expect(before.player.meta.highlight).toBeNull()
      ;(ws1.send as ReturnType<typeof vi.fn>).mockClear()
      vi.advanceTimersByTime(1000)
      const after = latestUpdate(ws1)
      // Nothing highlighted → neither resource gets the ×2.
      expect(after.player.resources.r0 - before.player.resources.r0).toBeCloseTo(1, 0)
      expect(after.player.resources.r1 - before.player.resources.r1).toBeCloseTo(1, 0)
    })

    it('ignores a highlight naming an unknown resource', () => {
      const m = enterTestWithHighlight()
      m.handleMessage('p1', highlightMsg('nope', 2))
      vi.advanceTimersByTime(BROADCAST_INTERVAL_MS)
      expect(latestUpdate(ws1).player.meta.highlight).toBe('r0')
    })

    it('seeds the lantern at half capacity and drains it while held', () => {
      enterTestWithBattery('r0')
      vi.advanceTimersByTime(BROADCAST_INTERVAL_MS)
      const seeded = latestUpdate(ws1).player.meta.hlCharge as number
      // Default capacity is 20, so it opens at 10 minus whatever already drained.
      expect(seeded).toBeGreaterThan(8)
      expect(seeded).toBeLessThanOrEqual(10)
      ;(ws1.send as ReturnType<typeof vi.fn>).mockClear()
      vi.advanceTimersByTime(2000)
      // Drains at 1/sec while a resource is held.
      expect(latestUpdate(ws1).player.meta.hlCharge as number).toBeCloseTo(seeded - 2, 1)
    })

    it('refills the lantern while the highlight is released', () => {
      enterTestWithBattery(null)
      vi.advanceTimersByTime(BROADCAST_INTERVAL_MS)
      const seeded = latestUpdate(ws1).player.meta.hlCharge as number
      ;(ws1.send as ReturnType<typeof vi.fn>).mockClear()
      vi.advanceTimersByTime(2000)
      expect(latestUpdate(ws1).player.meta.hlCharge as number).toBeCloseTo(seeded + 2, 1)
    })

    it('boosts the held resource while charged, then snaps back at empty', () => {
      enterTestWithBattery('r0')
      // Charged: base 1 × 2 (highlight) × 1.5 (lantern) = 3/sec.
      vi.advanceTimersByTime(BROADCAST_INTERVAL_MS)
      const before = latestUpdate(ws1)
      ;(ws1.send as ReturnType<typeof vi.fn>).mockClear()
      vi.advanceTimersByTime(1000)
      const charged = latestUpdate(ws1)
      expect(charged.player.resources.r0 - before.player.resources.r0).toBeCloseTo(3, 0)

      // Run it dry, then measure again: the ×1.5 is gone but the ×2 remains.
      vi.advanceTimersByTime(30_000)
      expect(latestUpdate(ws1).player.meta.hlCharge).toBe(0)
      ;(ws1.send as ReturnType<typeof vi.fn>).mockClear()
      vi.advanceTimersByTime(BROADCAST_INTERVAL_MS)
      const empty = latestUpdate(ws1)
      ;(ws1.send as ReturnType<typeof vi.fn>).mockClear()
      vi.advanceTimersByTime(1000)
      const after = latestUpdate(ws1)
      expect(after.player.resources.r0 - empty.player.resources.r0).toBeCloseTo(2, 0)
    })

    it('never grows a charge key for a player without the lantern', () => {
      enterTestWithHighlight()
      vi.advanceTimersByTime(2000)
      expect(latestUpdate(ws1).player.meta.hlCharge).toBeUndefined()
    })

    it('Heavy Logging adds +5 base r0/sec', () => {
      const m = enterTestWithHighlight()
      // Wait for enough r0 (u1 costs 25 r0) at 2/sec (highlighted)
      vi.advanceTimersByTime(13_000) // ~26 r0
      m.handleMessage('p1', buyMsg('u1', 2))
      ;(ws1.send as ReturnType<typeof vi.fn>).mockClear()
      vi.advanceTimersByTime(1000)
      const u = latestUpdate(ws1)
      // Base r0 = 1 + 5(HL) = 6, highlighted x2 = 12/sec
      expect(u.player.resources.r0).toBeGreaterThan(11)
    })

    it('cannot buy r0 upgrade with r1', () => {
      const m = enterTestWithHighlight()
      // sh-unlock spent the seed r0; build up only r1 by highlighting it. The
      // player ends with ample r1 but little r0.
      m.handleMessage('p1', highlightMsg('r1', 3))
      vi.advanceTimersByTime(10_000) // r1 climbs (~45), r0 stays low (~15)
      // sc-af-cp costs 25 r0 — unaffordable from r0 despite plentiful r1
      m.handleMessage('p1', buyMsg('sc-af-cp', 4))
      vi.advanceTimersByTime(BROADCAST_INTERVAL_MS)
      const u = latestUpdate(ws1)
      expect(u.player.upgrades['sc-af-cp']).toBe(0)
    })

    it('credits a clicked non-score resource without adding to score', () => {
      const m = enterTestPlaying()
      vi.advanceTimersByTime(BROADCAST_INTERVAL_MS)

      // Baseline: r0 and r1 share the same passive rate (1/sec, no highlight),
      // so over any interval their deltas match — unless a click lands.
      const before = latestUpdate(ws1)
      m.handleMessage('p1', clickMsg(2, 'r1')) // click credits r1, not score
      vi.advanceTimersByTime(BROADCAST_INTERVAL_MS)
      const after = latestUpdate(ws1)

      const scoreDelta = after.player.score - before.player.score
      const r1Delta = after.player.resources.r1 - before.player.resources.r1
      // r1 got the shared passive plus exactly one click (income 1); score got
      // only the passive (clicking r1 must not touch the score resource).
      expect(r1Delta - scoreDelta).toBeCloseTo(1)
    })

    it('credits the score resource on click (adds to score)', () => {
      const m = enterTestPlaying()
      vi.advanceTimersByTime(BROADCAST_INTERVAL_MS)

      const before = latestUpdate(ws1)
      m.handleMessage('p1', clickMsg(2, 'r0')) // r0 is the score resource
      vi.advanceTimersByTime(BROADCAST_INTERVAL_MS)
      const after = latestUpdate(ws1)

      const scoreDelta = after.player.score - before.player.score
      const r1Delta = after.player.resources.r1 - before.player.resources.r1
      // Clicking the score resource adds the click income on top of the shared
      // passive, so score outgrows the untouched r1 by exactly one click.
      expect(scoreDelta - r1Delta).toBeCloseTo(1)
    })

    it('r0 resource is present, no extraneous keys in the test mode', () => {
      enterTestPlaying()
      vi.advanceTimersByTime(5000)
      const u = latestUpdate(ws1)
      expect(u.player.resources.r0).toBeDefined()
      expect(u.player.resources.r1).toBeDefined()
    })
  })

  // ── Target-score goal ──────────────────────────────────────────────
  describe('target-score goal', () => {
    const targetGoal: Goal = {
      type: 'target-score',
      label: '🎯 Race to Score',
      target: 50,
      safetyCapSec: 300,
    }

    function createTargetMatch() {
      return new Match({ id: 'p1', ws: ws1 }, { id: 'p2', ws: ws2 }, 'test', targetGoal)
    }

    function startTargetMatch() {
      const m = createTargetMatch()
      m.start()
      return m
    }

    function enterTargetPlaying() {
      const m = startTargetMatch()
      vi.advanceTimersByTime(COUNTDOWN_SEC * 1000)
      return m
    }

    // A target far above any passive income within the safety cap, so the
    // safety-cap path can be exercised without the target being reached first.
    const highTargetGoal: Goal = {
      type: 'target-score',
      label: '🎯 Race to Score',
      target: 100_000,
      safetyCapSec: 300,
    }

    function enterHighTargetPlaying() {
      const m = new Match({ id: 'p1', ws: ws1 }, { id: 'p2', ws: ws2 }, 'test', highTargetGoal)
      m.start()
      vi.advanceTimersByTime(COUNTDOWN_SEC * 1000)
      return m
    }

    it('sends goal in ROUND_START config', () => {
      startTargetMatch()
      const msg = sentOfType(ws1, 'ROUND_START')[0]
      expect(msg.config.goal).toEqual(targetGoal)
    })

    it('ends when a player reaches the target score', () => {
      const m = enterTargetPlaying()
      giveLead(m, 'p1') // p1 produces 2/sec, p2 1/sec
      vi.advanceTimersByTime(26_000) // p1 crosses 50 before p2
      const p1End = sentOfType(ws1, 'ROUND_END')
      expect(p1End).toHaveLength(1)
      expect(p1End[0].winner).toBe('player')
      expect(p1End[0].reason).toBe('complete')
    })

    it('declares the first player to hit the target as winner', () => {
      const m = enterTargetPlaying()
      giveLead(m, 'p2') // p2 produces 2/sec, p1 1/sec
      vi.advanceTimersByTime(26_000) // p2 crosses 50 before p1

      const p1End = sentOfType(ws1, 'ROUND_END')[0]
      const p2End = sentOfType(ws2, 'ROUND_END')[0]
      expect(p1End.winner).toBe('opponent')
      expect(p2End.winner).toBe('player')
    })

    it('does not end before target is reached', () => {
      const m = enterTargetPlaying()
      giveLead(m, 'p1') // p1 produces 2/sec
      vi.advanceTimersByTime(24_000) // p1 ~48, still under target 50
      expect(sentOfType(ws1, 'ROUND_END')).toHaveLength(0)

      // Cross the target
      vi.advanceTimersByTime(2_000)
      expect(sentOfType(ws1, 'ROUND_END')).toHaveLength(1)
    })

    it('ends with safety-cap reason when time expires without reaching target', () => {
      enterHighTargetPlaying() // target unreachable via passive income
      vi.advanceTimersByTime(highTargetGoal.safetyCapSec * 1000)

      const p1End = sentOfType(ws1, 'ROUND_END')[0]
      expect(p1End.reason).toBe('safety-cap')
      expect(p1End.winner).toBe('draw') // symmetric passive income
    })

    it('safety-cap picks higher score as winner', () => {
      const m = enterHighTargetPlaying() // target unreachable via passive income
      giveLead(m, 'p1') // p1 out-produces p2
      vi.advanceTimersByTime(highTargetGoal.safetyCapSec * 1000)

      const p1End = sentOfType(ws1, 'ROUND_END')[0]
      expect(p1End.reason).toBe('safety-cap')
      expect(p1End.winner).toBe('player')
    })

    it('timeLeft reflects safety cap countdown', () => {
      enterTargetPlaying()
      vi.advanceTimersByTime(10_000 + BROADCAST_INTERVAL_MS)
      const u = latestUpdate(ws1)
      // Should be ~290s remaining (300 - 10)
      expect(u.timeLeft).toBeGreaterThan(280)
      expect(u.timeLeft).toBeLessThan(300)
    })
  })

  // ── Buy-upgrade (trophy) goal ──────────────────────────────────────
  describe('buy-upgrade goal', () => {
    const buyGoal: Goal = {
      type: 'buy-upgrade',
      label: '🏆 Race to Buy',
      safetyCapSec: 600,
    }

    function createBuyMatch() {
      return new Match({ id: 'p1', ws: ws1 }, { id: 'p2', ws: ws2 }, 'test', buyGoal)
    }

    function enterBuyPlaying() {
      const m = createBuyMatch()
      m.start()
      vi.advanceTimersByTime(COUNTDOWN_SEC * 1000)
      return m
    }

    it('sends buy-upgrade goal in ROUND_START config', () => {
      const m = createBuyMatch()
      m.start()
      const msg = sentOfType(ws1, 'ROUND_START')[0]
      expect(msg.config.goal).toEqual(buyGoal)
    })

    it('buying the trophy ends the match with the buyer as winner', () => {
      const m = enterBuyPlaying()
      // The trophy is priced far beyond passive income — grant it via the test seam
      m.grantResourcesForTest('p1', priceOf(TROPHY))
      m.handleMessage('p1', buyMsg('goal', 1))

      const p1End = sentOfType(ws1, 'ROUND_END')[0]
      const p2End = sentOfType(ws2, 'ROUND_END')[0]
      expect(p1End.winner).toBe('player')
      expect(p1End.reason).toBe('complete')
      expect(p2End.winner).toBe('opponent')
      expect(p2End.reason).toBe('complete')
    })

    it('player 2 buying the trophy makes player 2 the winner', () => {
      const m = enterBuyPlaying()
      m.grantResourcesForTest('p2', priceOf(TROPHY))
      m.handleMessage('p2', buyMsg('goal', 1))

      const p1End = sentOfType(ws1, 'ROUND_END')[0]
      const p2End = sentOfType(ws2, 'ROUND_END')[0]
      expect(p1End.winner).toBe('opponent')
      expect(p2End.winner).toBe('player')
    })

    it('buying a non-trophy upgrade does not end the match', () => {
      const m = enterBuyPlaying()
      m.grantResourcesForTest('p1', { r0: 5 })
      m.handleMessage('p1', buyMsg('sh-unlock', 1)) // sh-unlock = Unlock Highlight, not a trophy

      expect(sentOfType(ws1, 'ROUND_END')).toHaveLength(0)
    })

    it('safety-cap expires with score-based winner when nobody buys trophy', () => {
      const m = enterBuyPlaying()
      giveLead(m, 'p1') // p1 out-produces p2; trophy unaffordable via passive income
      vi.advanceTimersByTime(buyGoal.safetyCapSec * 1000)

      const p1End = sentOfType(ws1, 'ROUND_END')[0]
      expect(p1End.reason).toBe('safety-cap')
      expect(p1End.winner).toBe('player')
    })

    it('safety-cap with equal scores is a draw', () => {
      enterBuyPlaying()
      vi.advanceTimersByTime(buyGoal.safetyCapSec * 1000)

      const p1End = sentOfType(ws1, 'ROUND_END')[0]
      expect(p1End.reason).toBe('safety-cap')
      expect(p1End.winner).toBe('draw')
    })

    it('reports each player their own score but hides the opponent at safety cap', () => {
      const m = enterBuyPlaying()
      giveLead(m, 'p1') // p1 builds a score lead
      vi.advanceTimersByTime(buyGoal.safetyCapSec * 1000)

      const p1End = sentOfType(ws1, 'ROUND_END')[0]
      const p2End = sentOfType(ws2, 'ROUND_END')[0]
      // Opponent score is never revealed in race-to-buy.
      expect(p1End.finalScores.opponent).toBeUndefined()
      expect(p2End.finalScores.opponent).toBeUndefined()
      // Each player still gets their own score, and p1 led.
      expect(p1End.finalScores.player).toBeGreaterThan(p2End.finalScores.player)
    })

    it('no further actions are processed after trophy purchase', () => {
      const m = enterBuyPlaying()
      // Grant enough for the trophy plus another upgrade
      m.grantResourcesForTest('p1', { r0: priceOf(TROPHY).r0 + 5 })
      // Send trophy buy and a second buy in the same batch
      m.handleMessage(
        'p1',
        JSON.stringify({
          type: 'ACTION_BATCH',
          seq: 1,
          actions: [
            { type: 'buy', timestamp: Date.now(), upgradeId: 'goal' },
            { type: 'buy', timestamp: Date.now(), upgradeId: 'sh-unlock' },
          ],
        }),
      )

      // Only one ROUND_END — the action after the trophy buy is not processed
      expect(sentOfType(ws1, 'ROUND_END')).toHaveLength(1)
    })
  })

  // ── Active attacks ─────────────────────────────────────────────────

  describe('active attacks', () => {
    const mode = getModeDefinition('test')
    // Resolve the (flattened) upgrade ids that gate the attack panel and a0,
    // rather than hard-coding authoring ids, so the test tracks the tree.
    const panelUpgrade = mode.upgrades.find((u) =>
      u.effects?.some(
        (e) => e.type === 'panelUnlock' && (e as { panel?: string }).panel === 'attack',
      ),
    )!
    const a0Upgrade = mode.upgrades.find((u) =>
      u.effects?.some(
        (e) => e.type === 'unlockAttack' && (e as { attack?: string }).attack === 'a0',
      ),
    )!
    const a5Upgrade = mode.upgrades.find((u) =>
      u.effects?.some(
        (e) => e.type === 'unlockAttack' && (e as { attack?: string }).attack === 'a5',
      ),
    )!

    /** The authored preparation delay of a test-tree attack, in ms, so the tests track the data. */
    const prepareMs = (attackId: string): number =>
      mode.attacks.find((a) => a.id === attackId)!.prepareTimeSec! * 1000
    /** The authored rest after a test-tree attack finishes, in ms (`0` when it has none). */
    const cooldownMs = (attackId: string): number =>
      (mode.attacks.find((a) => a.id === attackId)!.cooldownSec ?? 0) * 1000

    function activateMsg(attackId: string, seq: number) {
      return JSON.stringify({
        type: 'ACTION_BATCH',
        seq,
        actions: [{ type: 'activate_attack', timestamp: Date.now(), attackId }],
      })
    }

    /** Unlock the attack panel + a0 for p1 and grant Wood to raid. */
    function armAttacker(m: Match) {
      openTimeGates(m)
      m.grantResourcesForTest('p1', UNLOCK_FUNDS)
      m.handleMessage('p1', buyMsg(panelUpgrade.id, 1))
      m.handleMessage('p1', buyMsg(a0Upgrade.id, 2))
      m.grantResourcesForTest('p1', { r0: 2000 })
    }

    it('lands a strike after the preparation time, moving Wood between players', () => {
      const m = enterPlaying()
      armAttacker(m)
      m.grantResourcesForTest('p2', { r0: 1000 })

      m.handleMessage('p1', activateMsg('a0', 3))

      // Right after activation the strike is pending, not yet resolved.
      vi.advanceTimersByTime(BROADCAST_INTERVAL_MS)
      expect(latestUpdate(ws1).player.pendingAttacks).toHaveLength(1)

      // Advance past the preparation; the strike lands and drains the pending queue.
      vi.advanceTimersByTime(prepareMs('a0'))
      expect(latestUpdate(ws1).player.pendingAttacks).toHaveLength(0)

      const outgoing = sentOfType(ws1, 'STATE_UPDATE').flatMap((u) => u.attackEvents ?? [])
      expect(outgoing).toContainEqual(
        expect.objectContaining({ attack: 'a0', direction: 'outgoing', resource: 'r0' }),
      )
      const incoming = sentOfType(ws2, 'STATE_UPDATE').flatMap((u) => u.attackEvents ?? [])
      expect(incoming).toContainEqual(
        expect.objectContaining({ attack: 'a0', direction: 'incoming', resource: 'r0' }),
      )

      // The hit is counted on the victim (for `meta` prerequisites), never the attacker.
      expect(latestUpdate(ws2).player.meta.attacksSuffered).toBe(1)
      expect(latestUpdate(ws1).player.meta.attacksSuffered).toBeUndefined()
    })

    it('counts every landed strike on the victim', () => {
      const m = enterPlaying()
      armAttacker(m)
      m.grantResourcesForTest('p1', { r0: 10_000 })
      m.grantResourcesForTest('p2', { r0: 1000 })

      m.handleMessage('p1', activateMsg('a0', 3))
      vi.advanceTimersByTime(BROADCAST_INTERVAL_MS + prepareMs('a0'))
      // a0 opens no window, so its cooldown starts at the strike; wait it out.
      vi.advanceTimersByTime(cooldownMs('a0'))
      m.handleMessage('p1', activateMsg('a0', 4))
      vi.advanceTimersByTime(BROADCAST_INTERVAL_MS + prepareMs('a0'))

      expect(latestUpdate(ws2).player.meta.attacksSuffered).toBe(2)
    })

    it('tells both sides when a strike steals nothing', () => {
      const m = enterPlaying()
      // Unlock the panel + Poach Sawmill (a5); its prepare cost is 10 r1.
      openTimeGates(m)
      m.grantResourcesForTest('p1', UNLOCK_FUNDS)
      m.handleMessage('p1', buyMsg(panelUpgrade.id, 1))
      m.handleMessage('p1', buyMsg(a5Upgrade.id, 2))
      m.grantResourcesForTest('p1', { r1: 100 })
      // p2 owns no Sawmills (g2), so the poach can move nothing.

      m.handleMessage('p1', activateMsg('a5', 3))
      vi.advanceTimersByTime(BROADCAST_INTERVAL_MS + prepareMs('a5'))

      // The attacker is told the strike landed but moved nothing.
      const outgoing = sentOfType(ws1, 'STATE_UPDATE').flatMap((u) => u.attackEvents ?? [])
      expect(outgoing).toContainEqual(
        expect.objectContaining({ attack: 'a5', direction: 'outgoing', kind: 'none' }),
      )
      // The victim also learns an attempt was made against it, though it lost nothing.
      const incoming = sentOfType(ws2, 'STATE_UPDATE').flatMap((u) => u.attackEvents ?? [])
      expect(incoming).toContainEqual(
        expect.objectContaining({ attack: 'a5', direction: 'incoming', kind: 'none' }),
      )
      // Being attacked is what the defensive gate asks about, so a miss counts too.
      expect(latestUpdate(ws2).player.meta.attacksSuffered).toBe(1)
    })

    // ── Rewind ─────────────────────────────────────────────────────

    describe('rewind', () => {
      const rewindUpgrade = mode.upgrades.find((u) =>
        u.effects?.some(
          (e) => e.type === 'unlockAttack' && (e as { attack?: string }).attack === 'rewind',
        ),
      )!
      const rewindEvents = (ws: WebSocket) =>
        sentOfType(ws, 'STATE_UPDATE')
          .flatMap((u) => u.attackEvents ?? [])
          .filter((e) => e.attack === 'rewind')

      /** Unlock Rewind for p1 with plenty to fire it. */
      function armRewinder(m: Match) {
        m.grantResourcesForTest('p1', UNLOCK_FUNDS)
        m.handleMessage('p1', buyMsg(panelUpgrade.id, 1))
        m.handleMessage('p1', buyMsg(rewindUpgrade.id, 2))
        m.grantResourcesForTest('p1', { r0: 5000, r1: 500 })
      }

      it('takes back what the victim gained in the look-back, and refunds what they spent', () => {
        const m = enterPlaying()
        armRewinder(m)
        // Ale p2 holds early in the round, and spends just before the strike.
        m.grantResourcesForTest('p2', { r1: 1000 })
        vi.advanceTimersByTime(11_000)
        const scoreBefore = latestUpdate(ws2).player.score
        // A windfall well inside the look-back, and the Ale spent.
        m.grantResourcesForTest('p2', { r0: 5000, r1: -1000 })
        m.handleMessage('p1', activateMsg('rewind', 3))
        vi.advanceTimersByTime(prepareMs('rewind') + BROADCAST_INTERVAL_MS)

        const events = rewindEvents(ws2)
        expect(events).toHaveLength(1)
        const incoming = events[0]
        expect(incoming).toMatchObject({ direction: 'incoming', kind: 'revert', lookbackSec: 10 })
        if (incoming.kind !== 'revert') throw new Error('no rewind reached the victim')
        // The whole windfall is gone, and the Ale they spent comes back — less
        // the little they brewed since, which the rewind takes as well.
        expect(incoming.lost.r0).toBeGreaterThanOrEqual(5000)
        expect(incoming.gained.r1).toBeGreaterThan(900)
        const victim = latestUpdate(ws2).player
        expect(victim.resources.r0).toBeLessThan(5000)
        expect(victim.resources.r1).toBeGreaterThanOrEqual(1000)
        // Score counts what was ever earned, so the rewind never lowers it.
        expect(victim.score).toBeGreaterThanOrEqual(scoreBefore)

        // The attacker hears the same loss, and gains nothing from it.
        expect(rewindEvents(ws1)).toEqual([{ ...incoming, direction: 'outgoing' }])
        expect(latestUpdate(ws2).player.meta.attacksSuffered).toBe(1)
      })

      it('reads the starting amounts while the round is younger than the look-back', () => {
        const m = enterPlaying()
        armRewinder(m)
        m.grantResourcesForTest('p2', { r0: 3000 })
        m.handleMessage('p1', activateMsg('rewind', 3))
        vi.advanceTimersByTime(prepareMs('rewind') + BROADCAST_INTERVAL_MS)

        // The strike lands at ~6s, before ten seconds have passed: back to the
        // start (plus the income of the tick or so before the next broadcast).
        const start = createInitialState(mode).resources
        const r0 = latestUpdate(ws2).player.resources.r0
        expect(r0).toBeGreaterThanOrEqual(start.r0)
        expect(r0).toBeLessThan(start.r0 + 5)
      })

      it('hands a victim who spent everything back what they held then', () => {
        const m = enterPlaying()
        armRewinder(m)
        // p2 spends its whole starting stockpile; the strike lands before ten
        // seconds have passed, so it goes back to the start.
        const start = createInitialState(mode).resources
        m.grantResourcesForTest('p2', { r0: -start.r0, r1: -start.r1 })
        m.handleMessage('p1', activateMsg('rewind', 3))
        vi.advanceTimersByTime(prepareMs('rewind') + BROADCAST_INTERVAL_MS)

        const [incoming] = rewindEvents(ws2)
        if (incoming.kind !== 'revert') throw new Error('no rewind reached the victim')
        expect(incoming.lost).toEqual({})
        expect(incoming.gained.r0).toBeGreaterThan(0)
        expect(incoming.gained.r1).toBeGreaterThan(0)
        const victim = latestUpdate(ws2).player
        expect(victim.resources.r0).toBeGreaterThanOrEqual(start.r0)
        expect(victim.resources.r1).toBeGreaterThanOrEqual(start.r1)
        expect(rewindEvents(ws1)).toEqual([{ ...incoming, direction: 'outgoing' }])
      })
    })

    // ── Highlight shift ────────────────────────────────────────────

    describe('misdirection (highlight shift)', () => {
      const shiftUpgrade = mode.upgrades.find((u) =>
        u.effects?.some(
          (e) => e.type === 'unlockAttack' && (e as { attack?: string }).attack === 'misdirection',
        ),
      )!

      function highlightMsg(highlight: string | null, seq: number) {
        return JSON.stringify({
          type: 'ACTION_BATCH',
          seq,
          actions: [{ type: 'set_highlight', timestamp: Date.now(), highlight }],
        })
      }

      /** p1 holds Misdirection with Wood to fire it; p2 owns the highlight, on `highlight`. */
      function arm(m: Match, highlight: string | null) {
        m.grantResourcesForTest('p1', UNLOCK_FUNDS)
        m.handleMessage('p1', buyMsg(panelUpgrade.id, 1))
        m.handleMessage('p1', buyMsg(shiftUpgrade.id, 2))
        m.grantResourcesForTest('p1', { r0: 2000 })
        m.grantResourcesForTest('p2', { r0: 5 })
        m.handleMessage('p2', buyMsg('sh-unlock', 1))
        m.handleMessage('p2', highlightMsg(highlight, 2))
      }

      const highlightEvents = (ws: WebSocket) =>
        sentOfType(ws, 'STATE_UPDATE')
          .flatMap((u) => u.attackEvents ?? [])
          .filter((e) => e.attack === 'misdirection')

      it("moves the victim's highlight on the strike and tells both sides", () => {
        const m = enterPlaying()
        arm(m, 'r0')
        m.handleMessage('p1', activateMsg('misdirection', 3))
        vi.advanceTimersByTime(BROADCAST_INTERVAL_MS + prepareMs('misdirection'))

        expect(latestUpdate(ws2).player.meta.highlight).toBe('r1')
        // The attacker learns the strike landed, not where the highlight went.
        const outgoing = highlightEvents(ws1)
        expect(outgoing).toEqual([
          expect.objectContaining({ direction: 'outgoing', kind: 'highlight' }),
        ])
        expect(outgoing[0]).not.toHaveProperty('to')
        expect(highlightEvents(ws2)).toEqual([
          expect.objectContaining({ direction: 'incoming', kind: 'highlight', to: 'r1' }),
        ])
        expect(latestUpdate(ws2).player.meta.attacksSuffered).toBe(1)

        // No lock: the victim can switch straight back.
        m.handleMessage('p2', highlightMsg('r0', 3))
        vi.advanceTimersByTime(BROADCAST_INTERVAL_MS)
        expect(latestUpdate(ws2).player.meta.highlight).toBe('r0')
      })

      it('lights a resource on a victim highlighting nothing', () => {
        const m = enterPlaying()
        arm(m, null)
        m.handleMessage('p1', activateMsg('misdirection', 3))
        vi.advanceTimersByTime(BROADCAST_INTERVAL_MS + prepareMs('misdirection'))

        expect(latestUpdate(ws2).player.meta.highlight).toBe(mode.resources[0])
        expect(highlightEvents(ws2)).toEqual([
          expect.objectContaining({ kind: 'highlight', to: mode.resources[0] }),
        ])
      })

      it('is a miss against a victim with no highlight yet', () => {
        const m = enterPlaying()
        m.grantResourcesForTest('p1', UNLOCK_FUNDS)
        m.handleMessage('p1', buyMsg(panelUpgrade.id, 1))
        m.handleMessage('p1', buyMsg(shiftUpgrade.id, 2))
        m.grantResourcesForTest('p1', { r0: 2000 })
        m.handleMessage('p1', activateMsg('misdirection', 3))
        vi.advanceTimersByTime(BROADCAST_INTERVAL_MS + prepareMs('misdirection'))

        expect(highlightEvents(ws1)).toEqual([
          expect.objectContaining({ direction: 'outgoing', kind: 'none' }),
        ])
      })
    })

    // ── Duration attacks ───────────────────────────────────────────

    /**
     * The fixture attack as a duration attack: halve the victim's r0 and ×100
     * their upgrade prices for `durationSec` after a 1s strike.
     */
    const WINDOW_SEC = 3
    function withDurationAttack(): ModeDefinition {
      return withFixtureAttack({
        kind: 'active',
        prepareCost: { r0: { baseCost: 10 } },
        prepareTimeSec: 1,
        stealthPoints: 1,
        durationSec: WINDOW_SEC,
        effects: [
          {
            type: 'enemyProductionModifier',
            stage: 'multiplicative',
            field: 'r0',
            value: 0.5,
          },
          { type: 'enemyCostModifier', target: 'upgrades', costFactor: 100 },
        ],
      })
    }

    /** Unlock the fixture attack for p1 with enough Wood to fire it. */
    function armWindowAttacker(m: Match) {
      openTimeGates(m)
      m.grantResourcesForTest('p1', UNLOCK_FUNDS)
      m.handleMessage('p1', buyMsg('a-unlock', 1))
      m.handleMessage('p1', buyMsg(FIXTURE_UNLOCK, 2))
      m.grantResourcesForTest('p1', { r0: 100 })
    }

    const debuffEvents = (ws: WebSocket) =>
      sentOfType(ws, 'STATE_UPDATE')
        .flatMap((u) => u.attackEvents ?? [])
        .filter((e) => e.kind === 'debuff')

    it('opens a debuff window on the strike: the victim slows and pays more, then recovers', () => {
      const base = getModeDefinition('test')
      const patched = withDurationAttack()
      validateModeDefinition('test', patched)
      registerMode('test', patched)
      try {
        const m = enterPlaying()
        armWindowAttacker(m)

        // p2's undisturbed rate over one broadcast interval, as the baseline.
        vi.advanceTimersByTime(BROADCAST_INTERVAL_MS)
        const b0 = latestUpdate(ws2).player.resources.r0
        vi.advanceTimersByTime(BROADCAST_INTERVAL_MS)
        const baseline = latestUpdate(ws2).player.resources.r0 - b0
        expect(baseline).toBeGreaterThan(0)

        m.handleMessage('p1', activateMsg(FIXTURE_ATTACK, 3))
        // Past the 1s preparation and into the window.
        vi.advanceTimersByTime(1000 + BROADCAST_INTERVAL_MS)
        expect(latestUpdate(ws1).player.pendingAttacks).toHaveLength(0)
        expect(latestUpdate(ws1).player.activeDebuffs).toEqual([
          expect.objectContaining({ attack: FIXTURE_ATTACK }),
        ])
        // The window is a plain debuff on the wire, and a stamped cost factor.
        expect(latestUpdate(ws2).debuffs).toContainEqual({
          stage: 'multiplicative',
          field: 'r0',
          value: 0.5,
        })
        expect(latestUpdate(ws2).player.incomingCostFactors).toEqual([
          { scope: 'upgrade', costFactor: 100 },
        ])
        expect(latestUpdate(ws1).player.incomingCostFactors).toBeUndefined()
        expect(latestUpdate(ws1).player.activeDebuffs).toBeDefined()

        // Mid-window, p2 earns half.
        const d0 = latestUpdate(ws2).player.resources.r0
        vi.advanceTimersByTime(BROADCAST_INTERVAL_MS)
        const during = latestUpdate(ws2).player.resources.r0 - d0
        expect(during / baseline).toBeCloseTo(0.5, 6)

        // Past the window: swept, cleared, and back to the baseline rate.
        vi.advanceTimersByTime(WINDOW_SEC * 1000)
        expect(latestUpdate(ws1).player.activeDebuffs).toBeUndefined()
        expect(latestUpdate(ws2).debuffs).toEqual([])
        expect(latestUpdate(ws2).player.incomingCostFactors).toBeUndefined()
        const a0 = latestUpdate(ws2).player.resources.r0
        vi.advanceTimersByTime(BROADCAST_INTERVAL_MS)
        const after = latestUpdate(ws2).player.resources.r0 - a0
        expect(after / baseline).toBeCloseTo(1, 6)
      } finally {
        registerMode('test', base)
      }
    })

    it('reports the window once to each side, and refuses re-activation while it is open', () => {
      const base = getModeDefinition('test')
      const patched = withDurationAttack()
      validateModeDefinition('test', patched)
      registerMode('test', patched)
      try {
        const m = enterPlaying()
        armWindowAttacker(m)
        m.handleMessage('p1', activateMsg(FIXTURE_ATTACK, 3))
        vi.advanceTimersByTime(1000 + BROADCAST_INTERVAL_MS)

        // One `debuff` event per side, however many debuff effects the attack
        // carries (two here), and never a `none` — a window is not a miss.
        expect(debuffEvents(ws1)).toEqual([
          expect.objectContaining({
            attack: FIXTURE_ATTACK,
            direction: 'outgoing',
            durationSec: WINDOW_SEC,
          }),
        ])
        expect(debuffEvents(ws2)).toEqual([
          expect.objectContaining({
            attack: FIXTURE_ATTACK,
            direction: 'incoming',
            durationSec: WINDOW_SEC,
          }),
        ])
        const all = sentOfType(ws1, 'STATE_UPDATE').flatMap((u) => u.attackEvents ?? [])
        expect(all.filter((e) => e.kind === 'none')).toEqual([])

        // A second activation while the window is open is rejected outright:
        // nothing pending, nothing paid.
        const held = latestUpdate(ws1).player.resources.r0
        m.handleMessage('p1', activateMsg(FIXTURE_ATTACK, 4))
        vi.advanceTimersByTime(BROADCAST_INTERVAL_MS)
        expect(latestUpdate(ws1).player.pendingAttacks).toHaveLength(0)
        expect(latestUpdate(ws1).player.resources.r0).toBeGreaterThanOrEqual(held)

        // Once it closes, the same attack can be fired again.
        vi.advanceTimersByTime(WINDOW_SEC * 1000)
        expect(latestUpdate(ws1).player.activeDebuffs).toBeUndefined()
        m.handleMessage('p1', activateMsg(FIXTURE_ATTACK, 5))
        vi.advanceTimersByTime(BROADCAST_INTERVAL_MS)
        expect(latestUpdate(ws1).player.pendingAttacks).toHaveLength(1)
      } finally {
        registerMode('test', base)
      }
    })

    it('freezes an open window while the round is paused', () => {
      const base = getModeDefinition('test')
      const patched = withDurationAttack()
      validateModeDefinition('test', patched)
      registerMode('test', patched)
      try {
        const m = enterPlayingVsBot()
        armWindowAttacker(m)
        m.handleMessage('p1', activateMsg(FIXTURE_ATTACK, 3))
        vi.advanceTimersByTime(1000 + BROADCAST_INTERVAL_MS)
        const window = latestUpdate(ws1).player.activeDebuffs?.[0]
        expect(window).toBeDefined()

        // Paused for far longer than the window: game seconds do not advance,
        // so it is still open — same `expiresAtSec`, same remaining time.
        m.handleMessage('p1', pauseMsg())
        vi.advanceTimersByTime(WINDOW_SEC * 10 * 1000)
        m.handleMessage('p1', unpauseMsg())
        vi.advanceTimersByTime(BROADCAST_INTERVAL_MS)
        expect(latestUpdate(ws1).player.activeDebuffs).toEqual([window])
        expect(latestUpdate(ws1).debuffs).toEqual([])

        // And it still closes on game time afterwards.
        vi.advanceTimersByTime(WINDOW_SEC * 1000)
        expect(latestUpdate(ws1).player.activeDebuffs).toBeUndefined()
      } finally {
        registerMode('test', base)
      }
    })

    // ── Cooldown ───────────────────────────────────────────────────

    const REST_SEC = 5
    const FIXTURE_REST = 'fx-rest'

    /**
     * The window attack with a `REST_SEC` cooldown after its window closes, plus
     * an upgrade that halves that cooldown.
     */
    function withCooldownAttack(): ModeDefinition {
      const def = withDurationAttack()
      return {
        ...def,
        attacks: def.attacks.map((a) =>
          a.id === FIXTURE_ATTACK ? { ...a, cooldownSec: REST_SEC } : a,
        ),
        upgrades: [
          ...def.upgrades,
          {
            id: FIXTURE_REST,
            category: def.upgrades.find((u) => u.id === 'a-unlock')!.category,
            cost: [{}],
            purchaseLimit: 1,
            prerequisites: { type: 'upgrade', id: 'a-unlock' },
            effects: [
              {
                type: 'attackStat',
                attack: FIXTURE_ATTACK,
                stat: 'cooldown',
                op: 'mult',
                value: 0.5,
              },
            ],
          },
        ],
        flavors: def.flavors.map((f) => ({
          ...f,
          upgrades: [
            ...f.upgrades,
            { id: FIXTURE_REST, name: 'Rest', icon: '🧪', description: '' },
          ],
        })),
      }
    }

    /** Run `body` with the cooldown fixture registered as the test mode. */
    function withCooldownMode(body: () => void) {
      const base = getModeDefinition('test')
      const patched = withCooldownAttack()
      validateModeDefinition('test', patched)
      registerMode('test', patched)
      try {
        body()
      } finally {
        registerMode('test', base)
      }
    }

    /** Fire the fixture and advance past the 1s preparation, so the strike has landed. */
    function strike(m: Match, seq: number) {
      m.handleMessage('p1', activateMsg(FIXTURE_ATTACK, seq))
      vi.advanceTimersByTime(1000 + BROADCAST_INTERVAL_MS)
    }

    it('stamps the cooldown at the strike, lifting REST_SEC after the window closes', () => {
      withCooldownMode(() => {
        const m = enterPlaying()
        armWindowAttacker(m)
        strike(m, 3)
        const player = latestUpdate(ws1).player
        const window = player.activeDebuffs![0]
        expect(player.cooldowns).toEqual([
          { kind: 'attack', id: FIXTURE_ATTACK, untilSec: window.expiresAtSec + REST_SEC },
        ])
        // The victim carries nothing: the rest is the attacker's.
        expect(latestUpdate(ws2).player.cooldowns).toBeUndefined()
      })
    })

    it('refuses re-activation during the rest however rich the attacker is, then accepts it', () => {
      withCooldownMode(() => {
        const m = enterPlaying()
        armWindowAttacker(m)
        strike(m, 3)
        // Past the window, inside the rest.
        vi.advanceTimersByTime(WINDOW_SEC * 1000)
        expect(latestUpdate(ws1).player.activeDebuffs).toBeUndefined()
        m.grantResourcesForTest('p1', { r0: 1_000_000 })
        const before = latestUpdate(ws1).player.resources.r0
        m.handleMessage('p1', activateMsg(FIXTURE_ATTACK, 4))
        vi.advanceTimersByTime(BROADCAST_INTERVAL_MS)
        const refused = latestUpdate(ws1)
        expect(refused.player.pendingAttacks).toHaveLength(0)
        // Nothing was paid (income only goes up).
        expect(refused.player.resources.r0).toBeGreaterThanOrEqual(before)

        // Past the rest: swept off the wire, and the attack fires again.
        vi.advanceTimersByTime(REST_SEC * 1000)
        expect(latestUpdate(ws1).player.cooldowns).toBeUndefined()
        m.handleMessage('p1', activateMsg(FIXTURE_ATTACK, 5))
        vi.advanceTimersByTime(BROADCAST_INTERVAL_MS)
        expect(latestUpdate(ws1).player.pendingAttacks).toHaveLength(1)
      })
    })

    it('freezes the rest while the round is paused', () => {
      withCooldownMode(() => {
        const m = enterPlayingVsBot()
        armWindowAttacker(m)
        strike(m, 3)
        vi.advanceTimersByTime(WINDOW_SEC * 1000)
        const rest = latestUpdate(ws1).player.cooldowns
        expect(rest).toHaveLength(1)

        m.handleMessage('p1', pauseMsg())
        vi.advanceTimersByTime(REST_SEC * 10 * 1000)
        m.handleMessage('p1', unpauseMsg())
        vi.advanceTimersByTime(BROADCAST_INTERVAL_MS)
        expect(latestUpdate(ws1).player.cooldowns).toEqual(rest)

        vi.advanceTimersByTime(REST_SEC * 1000)
        expect(latestUpdate(ws1).player.cooldowns).toBeUndefined()
      })
    })

    it('freezes the rest against a cooldown upgrade bought mid-rest; the next rest is shorter', () => {
      withCooldownMode(() => {
        const m = enterPlaying()
        armWindowAttacker(m)
        strike(m, 3)
        const first = latestUpdate(ws1).player.cooldowns![0].untilSec
        m.handleMessage('p1', buyMsg(FIXTURE_REST, 4))
        vi.advanceTimersByTime(BROADCAST_INTERVAL_MS)
        expect(latestUpdate(ws1).player.upgrades[FIXTURE_REST]).toBe(1)
        expect(latestUpdate(ws1).player.cooldowns![0].untilSec).toBe(first)

        // Wait out window + rest, fire again: the new rest is half as long.
        vi.advanceTimersByTime((WINDOW_SEC + REST_SEC) * 1000)
        m.grantResourcesForTest('p1', { r0: 100 })
        strike(m, 5)
        const player = latestUpdate(ws1).player
        expect(player.cooldowns![0].untilSec).toBeCloseTo(
          player.activeDebuffs![0].expiresAtSec + REST_SEC / 2,
          6,
        )
      })
    })

    it('starts a steal-only attack’s rest at the strike', () => {
      const base = getModeDefinition('test')
      const patched = withFixtureAttack({
        kind: 'active',
        prepareCost: { r0: { baseCost: 10 } },
        prepareTimeSec: 1,
        stealthPoints: 1,
        cooldownSec: REST_SEC,
        effects: [{ type: 'stealResource', resource: 'r0', fraction: 0.1 }],
      })
      validateModeDefinition('test', patched)
      registerMode('test', patched)
      try {
        const m = enterPlaying()
        armWindowAttacker(m)
        m.handleMessage('p1', activateMsg(FIXTURE_ATTACK, 3))
        vi.advanceTimersByTime(BROADCAST_INTERVAL_MS)
        const readyAt = latestUpdate(ws1).player.pendingAttacks[0].readyAtSec
        vi.advanceTimersByTime(1000)
        const player = latestUpdate(ws1).player
        expect(player.activeDebuffs).toBeUndefined()
        expect(player.cooldowns).toHaveLength(1)
        // Stamped on the tick the strike landed: no earlier than the ready time,
        // within one tick of it.
        const until = player.cooldowns![0].untilSec
        expect(until - REST_SEC).toBeGreaterThanOrEqual(readyAt)
        expect(until - REST_SEC).toBeLessThan(readyAt + TICK_INTERVAL_MS / 1000 + 1e-9)
      } finally {
        registerMode('test', base)
      }
    })

    // ── Purchase lock ──────────────────────────────────────────────

    /** The fixture attack as an embargo: p2 can buy nothing for `WINDOW_SEC`. */
    function withLockAttack(): ModeDefinition {
      return withFixtureAttack({
        kind: 'active',
        prepareCost: { r0: { baseCost: 10 } },
        prepareTimeSec: 1,
        stealthPoints: 1,
        durationSec: WINDOW_SEC,
        effects: [{ type: 'enemyPurchaseLock', target: 'purchases' }],
      })
    }

    it('embargoes the victim’s buys for the window, leaving selling and attacking open', () => {
      const base = getModeDefinition('test')
      const patched = withLockAttack()
      validateModeDefinition('test', patched)
      registerMode('test', patched)
      try {
        const m = enterPlaying()
        armWindowAttacker(m)
        // p2 before the strike: generators unlocked and one g0 held (so there is
        // something to sell), the attack panel + a0 unlocked (so there is
        // something to fire back), and funds for all of it.
        m.handleMessage('p2', buyMsg('g1-g2', 1))
        m.grantResourcesForTest('p2', { r0: 5000, r1: 100 })
        m.handleMessage('p2', buyGenMsg('g0', 2))
        m.grantResourcesForTest('p2', UNLOCK_FUNDS)
        m.handleMessage('p2', buyMsg(panelUpgrade.id, 3))
        m.handleMessage('p2', buyMsg(a0Upgrade.id, 4))
        vi.advanceTimersByTime(BROADCAST_INTERVAL_MS)
        expect(latestUpdate(ws2).player.generators.g0).toBe(1)
        expect(latestUpdate(ws2).player.upgrades['sh-unlock']).toBe(0)

        m.handleMessage('p1', activateMsg(FIXTURE_ATTACK, 3))
        vi.advanceTimersByTime(1000 + BROADCAST_INTERVAL_MS)

        // The stamp lands on the victim only, both scopes, one expiry.
        const window = latestUpdate(ws1).player.activeDebuffs?.[0]
        expect(window).toBeDefined()
        expect(latestUpdate(ws2).player.incomingPurchaseLocks).toEqual([
          { scope: 'upgrade', untilSec: window!.expiresAtSec },
          { scope: 'generator', untilSec: window!.expiresAtSec },
        ])
        expect(latestUpdate(ws1).player.incomingPurchaseLocks).toBeUndefined()
        // It is a plain debuff on the wire — nothing new for the toast to learn.
        expect(debuffEvents(ws2)).toEqual([
          expect.objectContaining({ attack: FIXTURE_ATTACK, direction: 'incoming' }),
        ])

        // Mid-window: a *free* upgrade and an affordable generator are both
        // dropped — this is not affordability — while a sale and an attack
        // activation go through.
        m.handleMessage('p2', buyMsg('sh-unlock', 5))
        m.handleMessage('p2', buyGenMsg('g0', 6))
        m.handleMessage('p2', sellGenMsg('g0', 7))
        m.handleMessage('p2', activateMsg('a0', 8))
        vi.advanceTimersByTime(BROADCAST_INTERVAL_MS)
        expect(latestUpdate(ws2).player.upgrades['sh-unlock']).toBe(0)
        expect(latestUpdate(ws2).player.generators.g0).toBe(0)
        expect(latestUpdate(ws2).player.generatorSales?.g0.sold).toBe(1)
        expect(latestUpdate(ws2).player.pendingAttacks).toHaveLength(1)

        // Past the window: the stamp is gone and the same buys land.
        vi.advanceTimersByTime(WINDOW_SEC * 1000)
        expect(latestUpdate(ws2).player.incomingPurchaseLocks).toBeUndefined()
        m.handleMessage('p2', buyMsg('sh-unlock', 9))
        m.handleMessage('p2', buyGenMsg('g0', 10))
        vi.advanceTimersByTime(BROADCAST_INTERVAL_MS)
        expect(latestUpdate(ws2).player.upgrades['sh-unlock']).toBe(1)
        expect(latestUpdate(ws2).player.generators.g0).toBe(1)
      } finally {
        registerMode('test', base)
      }
    })

    // ── Attack alert ───────────────────────────────────────────────

    describe('attack alert', () => {
      /**
       * The test mode plus three free alert nodes for the *victim* (p2): 12
       * perception (a 4s lead on a0's 3 stealth), a +3 level (+1s on a0), and a
       * reveal. Patched here rather than read from the tree's own alert nodes so
       * the numbers stay this test's. `a0Stealth` overrides a0's stealth.
       */
      function withAlertNodes(a0Stealth?: number): ModeDefinition {
        const base = getModeDefinition('test')
        const node = (id: string, effects: ModeDefinition['upgrades'][number]['effects']) => ({
          id,
          category: base.upgrades[0].category,
          cost: [{}],
          purchaseLimit: 1,
          effects,
        })
        const upgrades = [
          ...base.upgrades,
          node('t-alert', [{ type: 'attackAlert', perception: 12 }]),
          node('t-longer', [{ type: 'attackAlert', perception: 3 }]),
          node('t-reveal', [{ type: 'attackAlert', revealAttack: true }]),
        ]
        const flavor = base.flavors[0]
        expect(base.attacks.find((a) => a.id === 'a0')?.stealthPoints).toBe(3)
        const patched: ModeDefinition = {
          ...base,
          upgrades,
          attacks:
            a0Stealth === undefined
              ? base.attacks
              : base.attacks.map((a) => (a.id === 'a0' ? { ...a, stealthPoints: a0Stealth } : a)),
          flavors: [
            {
              ...flavor,
              upgrades: [
                ...flavor.upgrades,
                { id: 't-alert', name: 'Alert', icon: '🛡️', description: '' },
                { id: 't-longer', name: 'Longer', icon: '🛡️', description: '' },
                { id: 't-reveal', name: 'Reveal', icon: '🛡️', description: '' },
              ],
            },
          ],
        }
        validateModeDefinition('test', patched)
        return patched
      }

      /** p1 arms a0 and fires it; returns the strike's `readyAtSec` as p1 sees it. */
      function fireA0(m: Match, seq: number): number {
        m.handleMessage('p1', activateMsg('a0', seq))
        vi.advanceTimersByTime(BROADCAST_INTERVAL_MS)
        const pending = latestUpdate(ws1).player.pendingAttacks
        expect(pending).toHaveLength(1)
        return pending[0].readyAtSec
      }

      it('is absent for a viewer with no alert grant, however close the strike', () => {
        const m = enterPlaying()
        armAttacker(m)
        fireA0(m, 3)
        // Right up to the last broadcast before it lands, p2 sees nothing.
        vi.advanceTimersByTime(prepareMs('a0') - BROADCAST_INTERVAL_MS)
        expect(latestUpdate(ws2).opponent.incomingAttacks).toBeUndefined()
        // Serialized, not merely typed: the field must not reach the wire.
        expect(JSON.stringify(latestUpdate(ws2).opponent)).not.toContain('incomingAttacks')
      })

      it('warns the victim once the strike is within the lead, and drops it when it lands', () => {
        const base = getModeDefinition('test')
        registerMode('test', withAlertNodes())
        try {
          const m = enterPlaying()
          armAttacker(m)
          m.handleMessage('p2', buyMsg('t-alert', 1)) // 12 ÷ 3 = 4s lead vs a 6s prepare
          const readyAtSec = fireA0(m, 3)

          // Just after activation: ~5.5s remain, outside the 4s lead.
          expect(latestUpdate(ws2).opponent.incomingAttacks).toBeUndefined()

          // Two more seconds in: inside the lead. No reveal → no attack id.
          vi.advanceTimersByTime(2000)
          const warned = latestUpdate(ws2).opponent.incomingAttacks
          expect(warned).toEqual([{ readyAtSec }])
          expect(JSON.stringify(warned)).not.toContain('attack')
          // The attacker is never warned about their own strike.
          expect(latestUpdate(ws1).opponent.incomingAttacks).toBeUndefined()

          // Landed: the list is gone with the pending entry.
          vi.advanceTimersByTime(prepareMs('a0'))
          expect(latestUpdate(ws1).player.pendingAttacks).toHaveLength(0)
          expect(latestUpdate(ws2).opponent.incomingAttacks).toBeUndefined()
        } finally {
          registerMode('test', base)
        }
      })

      it('names the attack only with a reveal grant, and levels extend the lead', () => {
        const base = getModeDefinition('test')
        registerMode('test', withAlertNodes())
        try {
          const m = enterPlaying()
          armAttacker(m)
          m.handleMessage('p2', buyMsg('t-alert', 1))
          m.handleMessage('p2', buyMsg('t-longer', 2)) // 15 ÷ 3 = 5s lead
          m.handleMessage('p2', buyMsg('t-reveal', 3))
          const readyAtSec = fireA0(m, 3)

          // ~5.5s remain: still outside even the extended lead.
          expect(latestUpdate(ws2).opponent.incomingAttacks).toBeUndefined()
          // A second on: inside a 5s lead but not a 4s one. Not the exact 5.0s edge —
          // a tick and a broadcast due together fire in no guaranteed order.
          vi.advanceTimersByTime(BROADCAST_INTERVAL_MS * 2)
          expect(latestUpdate(ws2).opponent.incomingAttacks).toEqual([{ readyAtSec, attack: 'a0' }])
        } finally {
          registerMode('test', base)
        }
      })

      it('shortens the lead for a stealthier attack, without moving the strike', () => {
        const base = getModeDefinition('test')
        registerMode('test', withAlertNodes(6))
        try {
          const m = enterPlaying()
          armAttacker(m)
          m.handleMessage('p2', buyMsg('t-alert', 1)) // 12 ÷ 6 = 2s lead
          const readyAtSec = fireA0(m, 3)

          // Two seconds in (~3.5s left): a 3-stealth a0 would be warned by now, this one is not.
          vi.advanceTimersByTime(2000)
          expect(latestUpdate(ws2).opponent.incomingAttacks).toBeUndefined()
          // Two more (~1.5s left): inside the 2s lead.
          vi.advanceTimersByTime(2000)
          expect(latestUpdate(ws2).opponent.incomingAttacks).toEqual([{ readyAtSec }])
          // Stealth never moves the strike: it lands on a0's own prepare time (~1.5s on).
          vi.advanceTimersByTime(2000)
          expect(latestUpdate(ws1).player.pendingAttacks).toHaveLength(0)
        } finally {
          registerMode('test', base)
        }
      })
    })

    it('rejects an activation the player cannot afford', () => {
      const m = enterPlaying()
      m.grantResourcesForTest('p1', UNLOCK_FUNDS)
      m.handleMessage('p1', buyMsg(panelUpgrade.id, 1))
      m.handleMessage('p1', buyMsg(a0Upgrade.id, 2))
      // Drain p1 to one short of the prepare cost, read from the tree — early
      // income would otherwise cover a cheaply-tuned cost and arm the attack.
      vi.advanceTimersByTime(BROADCAST_INTERVAL_MS)
      const held = latestUpdate(ws1).player.resources.r0
      const cost = getAttackPrepareCost(
        mode.attacks.find((a) => a.id === 'a0')!,
        NEUTRAL_ATTACK_PARAMS,
      ).r0
      m.grantResourcesForTest('p1', { r0: cost - 1 - held })

      m.handleMessage('p1', activateMsg('a0', 3))
      vi.advanceTimersByTime(BROADCAST_INTERVAL_MS)
      expect(latestUpdate(ws1).player.pendingAttacks).toHaveLength(0)
    })
  })

  // ── Attack slots ───────────────────────────────────────────────────

  describe('attack slots', () => {
    const mode = getModeDefinition('test')
    const panelUpgrade = mode.upgrades.find((u) =>
      u.effects?.some((e) => e.type === 'panelUnlock' && e.panel === 'attack'),
    )!
    /** The unlock nodes for the test tree's first two active attacks. */
    const unlockOf = (attack: string) =>
      mode.upgrades.find((u) =>
        u.effects?.some((e) => e.type === 'unlockAttack' && e.attack === attack),
      )!
    const a0Upgrade = unlockOf('a0')
    const a1Upgrade = unlockOf('a1')

    /** The test mode with its active budget squeezed to one slot. */
    function oneActiveSlot(): ModeDefinition {
      return {
        ...mode,
        effects: [
          ...(mode.effects ?? []).filter((e) => e.type !== 'attackSlots'),
          { type: 'attackSlots', attackKind: 'active', value: 1 },
          { type: 'attackSlots', attackKind: 'passive', value: 4 },
        ],
      }
    }

    it('rejects a buy that would unlock an attack past the player’s slots', () => {
      const patched = oneActiveSlot()
      validateModeDefinition('test', patched)
      registerMode('test', patched)
      try {
        const m = enterPlaying()
        openTimeGates(m)
        m.grantResourcesForTest('p1', UNLOCK_FUNDS)
        m.handleMessage('p1', buyMsg(panelUpgrade.id, 1))
        m.handleMessage('p1', buyMsg(a0Upgrade.id, 2))
        // The one active slot is now held by a0; a1's unlock is refused.
        m.grantResourcesForTest('p1', UNLOCK_FUNDS)
        m.handleMessage('p1', buyMsg(a1Upgrade.id, 3))
        vi.advanceTimersByTime(BROADCAST_INTERVAL_MS)

        const player = latestUpdate(ws1).player
        expect(player.upgrades[a0Upgrade.id]).toBe(1)
        expect(player.upgrades[a1Upgrade.id] ?? 0).toBe(0)
        // The batch is still acknowledged — a refused action is dropped, not
        // left pending for the client to replay forever.
        expect(latestUpdate(ws1).ackSeq).toBe(3)
      } finally {
        registerMode('test', mode)
      }
    })

    it('accepts both unlocks under the authored test-tree budget', () => {
      const m = enterPlaying()
      openTimeGates(m)
      m.grantResourcesForTest('p1', UNLOCK_FUNDS)
      m.handleMessage('p1', buyMsg(panelUpgrade.id, 1))
      m.handleMessage('p1', buyMsg(a0Upgrade.id, 2))
      m.handleMessage('p1', buyMsg(a1Upgrade.id, 3))
      vi.advanceTimersByTime(BROADCAST_INTERVAL_MS)

      const player = latestUpdate(ws1).player
      expect(player.upgrades[a0Upgrade.id]).toBe(1)
      expect(player.upgrades[a1Upgrade.id]).toBe(1)
    })
  })

  // ── Passive pacts ──────────────────────────────────────────────────

  describe('passive pacts', () => {
    const mode = getModeDefinition('test')
    /** The (flattened) upgrades that open the relations panel and sign `p2`. */
    const relationsUpgrade = mode.upgrades.find((u) =>
      u.effects?.some(
        (e) =>
          e.type === 'panelUnlock' &&
          (e as { panel?: string }).panel === 'international-relationship',
      ),
    )!
    const signP2 = mode.upgrades.find((u) =>
      u.effects?.some((e) => e.type === 'unlockPact' && (e as { pact?: string }).pact === 'p2'),
    )!

    /**
     * The test mode with `p2` — its effect-less passive pact — re-authored as a
     * shared-research treaty: every upgrade the enemy is ahead on at half
     * price. Patched here so the seam is testable before the tree authors it.
     */
    function withResearchPact(): ModeDefinition {
      const base = getModeDefinition('test')
      return {
        ...base,
        pacts: base.pacts.map((p) =>
          p.id === 'p2'
            ? {
                ...p,
                effects: [{ type: 'mirrorCostModifier', target: 'upgrades', costFactor: 0.5 }],
              }
            : p,
        ),
      }
    }

    /** Sign p2 for `playerId`, granting exactly the two nodes' price so balances stay comparable. */
    function signResearch(m: Match, playerId: 'p1' | 'p2', seq: number) {
      m.grantResourcesForTest(playerId, priceOf(relationsUpgrade, signP2))
      m.handleMessage(playerId, buyMsg(relationsUpgrade.id, seq))
      m.handleMessage(playerId, buyMsg(signP2.id, seq + 1))
    }

    it('refuses a sign past the passive pact budget', () => {
      const base = getModeDefinition('test')
      const signP3 = mode.upgrades.find((u) =>
        u.effects?.some((e) => e.type === 'unlockPact' && (e as { pact?: string }).pact === 'p3'),
      )!
      const capped: ModeDefinition = {
        ...base,
        effects: [
          ...(base.effects ?? []).filter((e) => e.type !== 'pactSlots'),
          { type: 'pactSlots', pactKind: 'passive', value: 1 },
        ],
      }
      validateModeDefinition('test', capped)
      registerMode('test', capped)
      try {
        const m = enterPlaying()
        signResearch(m, 'p1', 1)
        m.handleMessage('p1', buyMsg(signP3.id, 3))
        vi.advanceTimersByTime(BROADCAST_INTERVAL_MS)
        expect(latestUpdate(ws1).player.upgrades[signP2.id]).toBe(1)
        expect(latestUpdate(ws1).player.upgrades[signP3.id] ?? 0).toBe(0)
      } finally {
        registerMode('test', base)
      }
    })

    it('stamps the discount on the signatory while the partner is ahead, and only then', () => {
      const base = getModeDefinition('test')
      const patched = withResearchPact()
      validateModeDefinition('test', patched)
      registerMode('test', patched)
      try {
        const m = enterPlaying()
        signResearch(m, 'p1', 1)
        vi.advanceTimersByTime(BROADCAST_INTERVAL_MS)
        // Signed, but the partner owns nothing p1 doesn't: nothing stamped.
        expect(latestUpdate(ws1).player.pactCostFactors).toBeUndefined()

        // The partner buys Axe Handling (10 🪵, affordable from the seed funds).
        m.handleMessage('p2', buyMsg('be-af-mr', 1))
        vi.advanceTimersByTime(BROADCAST_INTERVAL_MS)
        expect(latestUpdate(ws1).player.pactCostFactors).toEqual([
          { pact: 'p2', scope: 'upgrade', id: 'be-af-mr', costFactor: 0.5 },
        ])
        // One-sided: the partner is never stamped, even though p1 holds the
        // two pact nodes they don't.
        expect(latestUpdate(ws2).player.pactCostFactors).toBeUndefined()

        // Level for level, the discount lifts.
        m.handleMessage('p1', buyMsg('be-af-mr', 3))
        vi.advanceTimersByTime(BROADCAST_INTERVAL_MS)
        expect(latestUpdate(ws1).player.pactCostFactors).toBeUndefined()
      } finally {
        registerMode('test', base)
      }
    })

    it('refreshes the stamp before an action batch, so a buy pays the discounted price', () => {
      const base = getModeDefinition('test')
      const patched = withResearchPact()
      validateModeDefinition('test', patched)
      registerMode('test', patched)
      try {
        const m = enterPlaying()
        signResearch(m, 'p1', 1)
        // No broadcast between the partner's buy and p1's: the discount has to
        // be stamped on message receipt, not on the tick.
        m.handleMessage('p2', buyMsg('be-af-mr', 1))
        m.handleMessage('p1', buyMsg('be-af-mr', 3))
        vi.advanceTimersByTime(BROADCAST_INTERVAL_MS)
        const p1 = latestUpdate(ws1).player
        const p2 = latestUpdate(ws2).player
        expect(p1.upgrades['be-af-mr']).toBe(1)
        expect(p2.upgrades['be-af-mr']).toBe(1)
        // Same seed funds, same income since: p1 paid 5 for what cost p2 10.
        expect(p1.resources.r0 - p2.resources.r0).toBeCloseTo(5, 6)
      } finally {
        registerMode('test', base)
      }
    })

    // ── Production bonuses ─────────────────────────────────────────

    /** `p3` re-authored with the given mirrored rule (and `mutual` flag). */
    function withStatPact(rule: Record<string, unknown>, mutual: boolean): ModeDefinition {
      const base = getModeDefinition('test')
      return {
        ...base,
        pacts: base.pacts.map((p) =>
          p.id === 'p3' ? { ...p, mutual, effects: [{ type: 'mirrorStatModifier', ...rule }] } : p,
        ),
      }
    }
    const signP3 = mode.upgrades.find((u) =>
      u.effects?.some((e) => e.type === 'unlockPact' && (e as { pact?: string }).pact === 'p3'),
    )!
    function signTrade(m: Match, playerId: 'p1' | 'p2', seq: number) {
      m.grantResourcesForTest(playerId, priceOf(relationsUpgrade, signP3))
      m.handleMessage(playerId, buyMsg(relationsUpgrade.id, seq))
      m.handleMessage(playerId, buyMsg(signP3.id, seq + 1))
    }
    /** A player's r0 gain over one broadcast interval, from the latest snapshot. */
    function incomeOver(ws: WebSocket): number {
      const before = latestUpdate(ws).player.resources.r0
      vi.advanceTimersByTime(BROADCAST_INTERVAL_MS)
      return latestUpdate(ws).player.resources.r0 - before
    }
    /** Give `playerId` `count` woodcutters (g0, priced in 🍺). */
    function giveWoodcutters(m: Match, playerId: 'p1' | 'p2', count: number, seq: number) {
      m.handleMessage(playerId, buyMsg('g1-g2', seq))
      m.grantResourcesForTest(playerId, { r1: 100_000 })
      for (let i = 0; i < count; i++) m.handleMessage(playerId, buyGenMsg('g0', seq + 1 + i))
    }

    it('raises the signatory’s rate with the partner’s woodcutters, capped, and back both ways when mutual', () => {
      const base = getModeDefinition('test')
      // +10% 🪵 per enemy woodcutter, up to +50%.
      const patched = withStatPact(
        {
          source: 'generator:g0',
          field: 'r0',
          stage: 'multiplicative',
          perUnit: 0.1,
          cap: 0.5,
        },
        true,
      )
      validateModeDefinition('test', patched)
      registerMode('test', patched)
      try {
        const m = enterPlaying()
        signTrade(m, 'p1', 1)
        vi.advanceTimersByTime(BROADCAST_INTERVAL_MS)
        const baseline = incomeOver(ws1)
        expect(baseline).toBeGreaterThan(0)

        // Two enemy woodcutters: +20% for p1. p2's own rate rises too (their
        // woodcutters produce for them), so the comparison is against p1's
        // *own* baseline, not against p2.
        giveWoodcutters(m, 'p2', 2, 1)
        vi.advanceTimersByTime(BROADCAST_INTERVAL_MS)
        expect(incomeOver(ws1) / baseline).toBeCloseTo(1.2, 6)

        // Ten: the bonus saturates at the cap.
        giveWoodcutters(m, 'p2', 8, 10)
        vi.advanceTimersByTime(BROADCAST_INTERVAL_MS)
        expect(incomeOver(ws1) / baseline).toBeCloseTo(1.5, 6)

        // Mutual: p2 signed nothing, yet p1's woodcutters pay p2 the same way.
        // p2's baseline is measured with its own woodcutters already producing.
        const p2Baseline = incomeOver(ws2)
        giveWoodcutters(m, 'p1', 3, 20)
        vi.advanceTimersByTime(BROADCAST_INTERVAL_MS)
        expect(incomeOver(ws2) / p2Baseline).toBeCloseTo(1.3, 6)
      } finally {
        registerMode('test', base)
      }
    })

    it('does not feed two rate mirrors into each other: each reads the other’s pact-free rate', () => {
      const base = getModeDefinition('test')
      // +50% 🪵 per 1 🪵/s the enemy makes (before *their* pacts).
      const patched = withStatPact(
        { source: 'r0:rate', field: 'r0', stage: 'multiplicative', perUnit: 0.5 },
        false,
      )
      validateModeDefinition('test', patched)
      registerMode('test', patched)
      try {
        const m = enterPlaying()
        signTrade(m, 'p1', 1)
        signTrade(m, 'p2', 1)
        vi.advanceTimersByTime(BROADCAST_INTERVAL_MS)

        // Both sides' own rate R (no generators, no highlight bonus) — the
        // figure each pact reads. A fixed point would instead solve
        // x = R × (1 + 0.5x), a different number.
        const R = computePassiveRates(
          collectModifiers(latestUpdate(ws1).player, patched),
          patched.resources,
        ).r0
        expect(R).toBeGreaterThan(0)
        const expected = R * (1 + 0.5 * R) * (BROADCAST_INTERVAL_MS / 1000)
        expect(incomeOver(ws1)).toBeCloseTo(expected, 6)
        expect(incomeOver(ws2)).toBeCloseTo(expected, 6)
      } finally {
        registerMode('test', base)
      }
    })

    it('credits a click between ticks with the bonuses cached by the last tick', () => {
      const base = getModeDefinition('test')
      // Each click pays +2 🪵 per enemy peak CPS.
      const patched = withStatPact(
        { source: 'peakCps', field: 'clickIncome', stage: 'additive', perUnit: 2 },
        false,
      )
      validateModeDefinition('test', patched)
      registerMode('test', patched)
      try {
        const m = enterPlaying()
        // p1 signs the pact.
        signTrade(m, 'p1', 2)
        // p2 clicks 🍺 four times: peak CPS 4, 🪵 untouched.
        m.handleMessage(
          'p2',
          JSON.stringify({
            type: 'ACTION_BATCH',
            seq: 2,
            actions: Array.from({ length: 4 }, () => ({
              type: 'click',
              timestamp: Date.now(),
              resource: 'r1',
            })),
          }),
        )
        // One tick caches p1's bonus off p2's fresh peak; the click then lands
        // between ticks and reads the cache.
        vi.advanceTimersByTime(TICK_INTERVAL_MS)
        m.handleMessage('p1', clickMsg(4, 'r0'))
        vi.advanceTimersByTime(BROADCAST_INTERVAL_MS)
        // Same seed funds, same spend, same passive 🪵 income: the difference is
        // the one click — the base +1 plus the mirrored 2 × 4.
        const gap = latestUpdate(ws1).player.resources.r0 - latestUpdate(ws2).player.resources.r0
        expect(gap).toBeCloseTo(9, 6)
      } finally {
        registerMode('test', base)
      }
    })

    // ── The wire ────────────────────────────────────────────────────

    it('ships each side’s resolved bonuses and names only the mutual pacts the other holds', () => {
      const base = getModeDefinition('test')
      const patched = withStatPact(
        { source: 'generator:g0', field: 'r0', stage: 'multiplicative', perUnit: 0.1, cap: 0.5 },
        true,
      )
      validateModeDefinition('test', patched)
      registerMode('test', patched)
      try {
        const m = enterPlaying()
        signTrade(m, 'p1', 1)
        vi.advanceTimersByTime(BROADCAST_INTERVAL_MS)
        // Signed but worth nothing yet: absent, not empty.
        expect(latestUpdate(ws1).pactBonuses).toBeUndefined()
        // p2 is told p1's mutual treaty already benefits them; p1 is told
        // nothing about p2, who holds no pact.
        expect(latestUpdate(ws2).opponent.pacts).toEqual(['p3'])
        expect(latestUpdate(ws1).opponent.pacts).toBeUndefined()

        giveWoodcutters(m, 'p2', 2, 1)
        vi.advanceTimersByTime(BROADCAST_INTERVAL_MS)
        expect(latestUpdate(ws1).pactBonuses).toEqual([
          { pact: 'p3', modifiers: [{ stage: 'multiplicative', field: 'r0', value: 1.2 }] },
        ])
        // The mutual side pays p2 off p1's woodcutters — none yet.
        expect(latestUpdate(ws2).pactBonuses).toBeUndefined()
        giveWoodcutters(m, 'p1', 1, 10)
        vi.advanceTimersByTime(BROADCAST_INTERVAL_MS)
        expect(latestUpdate(ws2).pactBonuses).toEqual([
          { pact: 'p3', modifiers: [{ stage: 'multiplicative', field: 'r0', value: 1.1 }] },
        ])
        expect(wireHazards(latestUpdate(ws1))).toEqual([])
        expect(wireHazards(latestUpdate(ws2))).toEqual([])
      } finally {
        registerMode('test', base)
      }
    })

    it('never reveals a one-sided pact in the partner’s snapshot', () => {
      const base = getModeDefinition('test')
      const patched = withResearchPact()
      validateModeDefinition('test', patched)
      registerMode('test', patched)
      try {
        const m = enterPlaying()
        signResearch(m, 'p1', 1)
        m.handleMessage('p2', buyMsg('be-af-mr', 1))
        vi.advanceTimersByTime(BROADCAST_INTERVAL_MS)
        // p1 is stamped; p2's whole message carries no pact field at all.
        expect(latestUpdate(ws1).player.pactCostFactors).toHaveLength(1)
        const toPartner = latestUpdate(ws2)
        expect('pacts' in toPartner.opponent).toBe(false)
        expect('pactBonuses' in toPartner).toBe(false)
        expect(toPartner.player.pactCostFactors).toBeUndefined()
      } finally {
        registerMode('test', base)
      }
    })

    it('serializes cleanly with a discount stamped', () => {
      const base = getModeDefinition('test')
      const patched = withResearchPact()
      validateModeDefinition('test', patched)
      registerMode('test', patched)
      try {
        const m = enterPlaying()
        signResearch(m, 'p1', 1)
        m.handleMessage('p2', buyMsg('be-af-mr', 1))
        vi.advanceTimersByTime(BROADCAST_INTERVAL_MS)
        expect(wireHazards(latestUpdate(ws1))).toEqual([])
      } finally {
        registerMode('test', base)
      }
    })
  })

  describe('active pacts', () => {
    const mode = getModeDefinition('test')
    const relationsUpgrade = mode.upgrades.find((u) =>
      u.effects?.some(
        (e) =>
          e.type === 'panelUnlock' &&
          (e as { panel?: string }).panel === 'international-relationship',
      ),
    )!
    const signP3 = mode.upgrades.find((u) =>
      u.effects?.some((e) => e.type === 'unlockPact' && (e as { pact?: string }).pact === 'p3'),
    )!
    const WINDOW_SEC = 3
    const REST_SEC = 5

    /**
     * The test mode with `p3` (Trade route: +2% 🪵 per enemy woodcutter, mutual)
     * re-authored as an active pact: 10 🪵, open `WINDOW_SEC`, resting `REST_SEC`.
     */
    function withActiveTradeRoute(): ModeDefinition {
      const base = getModeDefinition('test')
      return {
        ...base,
        pacts: base.pacts.map((p) =>
          p.id === 'p3'
            ? {
                ...p,
                kind: 'active' as const,
                activationCost: { r0: { baseCost: 10 } },
                durationSec: WINDOW_SEC,
                cooldownSec: REST_SEC,
              }
            : p,
        ),
      }
    }

    function withActivePactMode(body: () => void) {
      const base = getModeDefinition('test')
      const patched = withActiveTradeRoute()
      validateModeDefinition('test', patched)
      registerMode('test', patched)
      try {
        body()
      } finally {
        registerMode('test', base)
      }
    }

    function activatePactMsg(pactId: string, seq: number) {
      return JSON.stringify({
        type: 'ACTION_BATCH',
        seq,
        actions: [{ type: 'activate_pact', timestamp: Date.now(), pactId }],
      })
    }

    /** Unlock the relations panel and p3 for p1 (granting exactly their price), with Wood to activate it. */
    function armSigner(m: Match) {
      m.grantResourcesForTest('p1', priceOf(relationsUpgrade, signP3))
      m.handleMessage('p1', buyMsg(relationsUpgrade.id, 1))
      m.handleMessage('p1', buyMsg(signP3.id, 2))
      m.grantResourcesForTest('p1', { r0: 100 })
    }

    function incomeOver(ws: WebSocket): number {
      const before = latestUpdate(ws).player.resources.r0
      vi.advanceTimersByTime(BROADCAST_INTERVAL_MS)
      return latestUpdate(ws).player.resources.r0 - before
    }

    it('activates on the wire: pays, opens the window, stamps the rest', () => {
      withActivePactMode(() => {
        const m = enterPlaying()
        armSigner(m)
        vi.advanceTimersByTime(BROADCAST_INTERVAL_MS)
        const before = latestUpdate(ws1).player.resources.r0
        m.handleMessage('p1', activatePactMsg('p3', 3))
        vi.advanceTimersByTime(BROADCAST_INTERVAL_MS)
        const player = latestUpdate(ws1).player
        const window = player.activePacts![0]
        expect(window.pact).toBe('p3')
        expect(player.cooldowns).toEqual([
          { kind: 'pact', id: 'p3', untilSec: window.expiresAtSec + REST_SEC },
        ])
        // Paid 10, then earned a little income.
        expect(player.resources.r0).toBeLessThan(before)
      })
    })

    it('refuses re-activation while open and while resting, however rich; accepts after', () => {
      withActivePactMode(() => {
        const m = enterPlaying()
        armSigner(m)
        m.handleMessage('p1', activatePactMsg('p3', 3))
        vi.advanceTimersByTime(BROADCAST_INTERVAL_MS)
        const first = latestUpdate(ws1).player.activePacts![0]

        m.grantResourcesForTest('p1', { r0: 1_000_000 })
        m.handleMessage('p1', activatePactMsg('p3', 4))
        vi.advanceTimersByTime(WINDOW_SEC * 1000)
        // Closed and swept, but still resting: the second activation was dropped.
        expect(latestUpdate(ws1).player.activePacts).toBeUndefined()
        m.handleMessage('p1', activatePactMsg('p3', 5))
        vi.advanceTimersByTime(BROADCAST_INTERVAL_MS)
        expect(latestUpdate(ws1).player.activePacts).toBeUndefined()

        vi.advanceTimersByTime(REST_SEC * 1000)
        expect(latestUpdate(ws1).player.cooldowns).toBeUndefined()
        m.handleMessage('p1', activatePactMsg('p3', 6))
        vi.advanceTimersByTime(BROADCAST_INTERVAL_MS)
        const second = latestUpdate(ws1).player.activePacts![0]
        expect(second.expiresAtSec).toBeGreaterThan(first.expiresAtSec)
      })
    })

    it('pays both sides while the mutual window is open, and only then', () => {
      withActivePactMode(() => {
        const m = enterPlaying()
        armSigner(m)
        // p2 holds woodcutters, so p1's window is worth something to p1…
        m.handleMessage('p2', buyMsg('g1-g2', 1))
        m.grantResourcesForTest('p2', { r1: 100_000 })
        for (let i = 0; i < 5; i++) m.handleMessage('p2', buyGenMsg('g0', 2 + i))
        vi.advanceTimersByTime(BROADCAST_INTERVAL_MS)
        const p1Baseline = incomeOver(ws1)
        expect(p1Baseline).toBeGreaterThan(0)

        m.handleMessage('p1', activatePactMsg('p3', 3))
        vi.advanceTimersByTime(BROADCAST_INTERVAL_MS)
        // +2% × 5 woodcutters.
        expect(incomeOver(ws1) / p1Baseline).toBeCloseTo(1.1, 6)
        // …and, mutual, p2 sees the treaty p1 signed.
        expect(latestUpdate(ws2).opponent.pacts).toEqual(['p3'])

        vi.advanceTimersByTime(WINDOW_SEC * 1000)
        expect(incomeOver(ws1) / p1Baseline).toBeCloseTo(1, 6)
        expect(latestUpdate(ws2).opponent.pacts).toBeUndefined()
      })
    })

    it('doubles the signer’s clicks while a pactProductionModifier window is open', () => {
      const base = getModeDefinition('test')
      const patched = withActiveTradeRoute()
      const frenzy: ModeDefinition = {
        ...patched,
        pacts: patched.pacts.map((p) =>
          p.id === 'p3'
            ? {
                ...p,
                mutual: false,
                effects: [
                  {
                    type: 'pactProductionModifier',
                    stage: 'multiplicative',
                    field: 'clickIncome',
                    value: 2,
                  },
                ],
              }
            : p,
        ),
      }
      validateModeDefinition('test', frenzy)
      registerMode('test', frenzy)
      try {
        const m = enterPlaying()
        armSigner(m)
        vi.advanceTimersByTime(BROADCAST_INTERVAL_MS)
        /** What one click adds over a broadcast interval, net of passive income. */
        const clickWorth = (seq: number): number => {
          const passive = incomeOver(ws1)
          const before = latestUpdate(ws1).player.resources.r0
          m.handleMessage('p1', clickMsg(seq))
          vi.advanceTimersByTime(BROADCAST_INTERVAL_MS)
          return latestUpdate(ws1).player.resources.r0 - before - passive
        }
        const plain = clickWorth(4)
        expect(plain).toBeGreaterThan(0)

        // A click in the activation's own batch is already doubled.
        const passive = incomeOver(ws1)
        const before = latestUpdate(ws1).player.resources.r0
        m.handleMessage(
          'p1',
          JSON.stringify({
            type: 'ACTION_BATCH',
            seq: 5,
            actions: [
              { type: 'activate_pact', timestamp: Date.now(), pactId: 'p3' },
              { type: 'click', timestamp: Date.now() },
            ],
          }),
        )
        vi.advanceTimersByTime(BROADCAST_INTERVAL_MS)
        const activationCost = 10
        const sameBatch = latestUpdate(ws1).player.resources.r0 - before - passive + activationCost
        expect(sameBatch).toBeCloseTo(plain * 2, 6)
        expect(clickWorth(6)).toBeCloseTo(plain * 2, 6)
        // The partner's clicks are untouched: the pact is one-sided.
        expect(latestUpdate(ws2).pactBonuses ?? []).toEqual([])

        vi.advanceTimersByTime(WINDOW_SEC * 1000)
        expect(clickWorth(7)).toBeCloseTo(plain, 6)
      } finally {
        registerMode('test', base)
      }
    })

    it('opens a conditional pact once the enemy has spent enough, counting only what they spend', () => {
      const base = getModeDefinition('test')
      const patched = withActiveTradeRoute()
      const amount = 60
      const bet: ModeDefinition = {
        ...patched,
        pacts: patched.pacts.map((p) =>
          p.id === 'p3'
            ? { ...p, condition: { type: 'enemySpent', resource: 'r1', amount, withinSec: 10 } }
            : p,
        ),
      }
      validateModeDefinition('test', bet)
      registerMode('test', bet)
      try {
        const m = enterPlaying()
        armSigner(m)
        m.grantResourcesForTest('p2', { r0: 100_000, r1: 100_000 })
        m.handleMessage('p2', buyMsg('g1-g2', 1))
        // Spent before the bet was signed: doesn't count.
        m.handleMessage('p1', activatePactMsg('p3', 3))
        vi.advanceTimersByTime(BROADCAST_INTERVAL_MS)
        const [watch] = latestUpdate(ws1).player.pactWatches!
        expect(watch).toMatchObject({ pact: 'p3', seen: 0 })
        expect(latestUpdate(ws1).player.activePacts).toBeUndefined()

        // The signer's own spending is not the enemy's.
        m.grantResourcesForTest('p1', { r0: 100_000 })
        m.handleMessage('p1', buyMsg('be-af-mr', 4))
        m.handleMessage('p2', buyGenMsg('g0', 2))
        vi.advanceTimersByTime(BROADCAST_INTERVAL_MS)
        const price = getModeDefinition('test').generators.find((g) => g.id === 'g0')!.cost.r1
        expect(latestUpdate(ws1).player.pactWatches![0].seen).toBeCloseTo(price.baseCost, 6)
        // The enemy is not told they are being watched.
        expect(latestUpdate(ws2).opponent.pacts).toBeUndefined()

        for (let i = 0; i < 6; i++) m.handleMessage('p2', buyGenMsg('g0', 3 + i))
        vi.advanceTimersByTime(BROADCAST_INTERVAL_MS)
        const { player } = latestUpdate(ws1)
        expect(player.pactWatches).toBeUndefined()
        expect(player.activePacts).toEqual([expect.objectContaining({ pact: 'p3' })])
      } finally {
        registerMode('test', base)
      }
    })

    describe('partnerAutoClick', () => {
      const GIFT_WINDOW_SEC = 10
      const CLICKS_PER_SEC = 3

      /**
       * p3 as Drum Accord: one-sided, open 10s, giving the partner 3 clicks/s.
       * `gateClicks` starts players without the click unlock; `prepareSec`
       * delays the window's opening after activation.
       */
      function withDrums(body: () => void, gateClicks = false, prepareSec = 0) {
        const base = getModeDefinition('test')
        const patched = withActiveTradeRoute()
        const drums: ModeDefinition = {
          ...patched,
          upgrades: gateClicks
            ? patched.upgrades.map((u) => (u.id === 'sc-unlock' ? { ...u, startOwned: false } : u))
            : patched.upgrades,
          pacts: patched.pacts.map((p) =>
            p.id === 'p3'
              ? {
                  ...p,
                  mutual: false,
                  ...(prepareSec > 0 ? { prepareTimeSec: prepareSec } : {}),
                  durationSec: GIFT_WINDOW_SEC,
                  effects: [{ type: 'partnerAutoClick', clicksPerSec: CLICKS_PER_SEC }],
                }
              : p,
          ),
        }
        validateModeDefinition('test', drums)
        registerMode('test', drums)
        try {
          body()
        } finally {
          registerMode('test', base)
        }
      }

      /** p2's gain in `res` over one broadcast interval. */
      function p2GainOver(res: string): number {
        const before = latestUpdate(ws2).player.resources[res] ?? 0
        vi.advanceTimersByTime(BROADCAST_INTERVAL_MS)
        return (latestUpdate(ws2).player.resources[res] ?? 0) - before
      }

      /** What one of p2's clicks on r0 is worth, measured net of passive income. */
      function p2ClickWorth(m: Match, seq: number): number {
        const passive = p2GainOver('r0')
        const before = latestUpdate(ws2).player.resources.r0
        m.handleMessage('p2', clickMsg(seq))
        vi.advanceTimersByTime(BROADCAST_INTERVAL_MS)
        return latestUpdate(ws2).player.resources.r0 - before - passive
      }

      it('credits the partner 3 clicks/s at their own click income while open, then stops', () => {
        withDrums(() => {
          const m = enterPlaying()
          armSigner(m)
          vi.advanceTimersByTime(BROADCAST_INTERVAL_MS)
          const click = p2ClickWorth(m, 2)
          expect(click).toBeGreaterThan(0)
          const passive = p2GainOver('r0')
          const peakCps = latestUpdate(ws2).player.meta.peakCps

          m.handleMessage('p1', activatePactMsg('p3', 3))
          vi.advanceTimersByTime(BROADCAST_INTERVAL_MS)
          const gift = p2GainOver('r0') - passive
          expect(gift).toBeCloseTo(click * CLICKS_PER_SEC * (BROADCAST_INTERVAL_MS / 1000), 6)
          // Not a real click: the partner's peak CPS never moves.
          expect(latestUpdate(ws2).player.meta.peakCps).toBe(peakCps)
          // The partner sees the treaty, when it closes, and the rate it grants.
          const window = latestUpdate(ws1).player.activePacts![0]
          expect(latestUpdate(ws2).opponent.pacts).toEqual(['p3'])
          expect(latestUpdate(ws2).opponent.pactWindows).toEqual([window])
          expect(latestUpdate(ws2).incomingAutoClicksPerSec).toBe(CLICKS_PER_SEC)
          // The signer receives nothing, and the partner holds nothing to reveal.
          expect(latestUpdate(ws1).incomingAutoClicksPerSec).toBeUndefined()
          expect(latestUpdate(ws1).opponent.pacts).toBeUndefined()
          // The signer gets nothing from it.
          expect(incomeOver(ws1)).toBeGreaterThan(0)

          vi.advanceTimersByTime(GIFT_WINDOW_SEC * 1000)
          expect(p2GainOver('r0')).toBeCloseTo(passive, 6)
          expect(latestUpdate(ws2).incomingAutoClicksPerSec).toBeUndefined()
          expect(latestUpdate(ws2).opponent.pactWindows).toBeUndefined()
        })
      })

      it('prepares before the window opens: nothing granted or revealed until it does', () => {
        const PREPARE_SEC = 2
        withDrums(
          () => {
            const m = enterPlaying()
            armSigner(m)
            vi.advanceTimersByTime(BROADCAST_INTERVAL_MS)
            const click = p2ClickWorth(m, 2)
            const passive = p2GainOver('r0')

            m.handleMessage('p1', activatePactMsg('p3', 3))
            vi.advanceTimersByTime(BROADCAST_INTERVAL_MS)
            const signer = latestUpdate(ws1).player
            const window = signer.activePacts![0]
            const gameSec = signer.meta.gameSec as number
            // Stamped at activation: opening after the preparation, the rest after the window.
            expect(window.opensAtSec).toBeGreaterThan(gameSec)
            expect(window.expiresAtSec - window.opensAtSec).toBe(GIFT_WINDOW_SEC)
            expect(signer.cooldowns).toEqual([
              { kind: 'pact', id: 'p3', untilSec: window.expiresAtSec + REST_SEC },
            ])
            // Preparing: no gift, and nothing reaches the partner yet.
            expect(p2GainOver('r0')).toBeCloseTo(passive, 6)
            expect(latestUpdate(ws2).incomingAutoClicksPerSec).toBeUndefined()
            expect(latestUpdate(ws2).opponent.pacts).toBeUndefined()
            expect(latestUpdate(ws2).opponent.pactWindows).toBeUndefined()

            vi.advanceTimersByTime(PREPARE_SEC * 1000)
            // Open: the gift flows and the partner sees the treaty.
            const gift = p2GainOver('r0') - passive
            expect(gift).toBeCloseTo(click * CLICKS_PER_SEC * (BROADCAST_INTERVAL_MS / 1000), 6)
            expect(latestUpdate(ws2).opponent.pacts).toEqual(['p3'])
            expect(latestUpdate(ws2).opponent.pactWindows).toEqual([window])
          },
          false,
          PREPARE_SEC,
        )
      })

      it('judges both gifts on the same instant, so simultaneous windows pay the same', () => {
        withDrums(() => {
          const m = enterPlaying()
          // Two identical players: both sign and open their windows in the
          // same instant. Each is the other's giver.
          for (const p of ['p1', 'p2'] as const) {
            m.grantResourcesForTest(p, priceOf(relationsUpgrade, signP3))
            m.handleMessage(p, buyMsg(relationsUpgrade.id, 1))
            m.handleMessage(p, buyMsg(signP3.id, 2))
            m.grantResourcesForTest(p, { r0: 100 })
          }
          vi.advanceTimersByTime(BROADCAST_INTERVAL_MS)
          const before = [ws1, ws2].map((ws) => latestUpdate(ws).player.resources.r0)
          m.handleMessage('p1', activatePactMsg('p3', 4))
          m.handleMessage('p2', activatePactMsg('p3', 4))
          vi.advanceTimersByTime(GIFT_WINDOW_SEC * 1000 + BROADCAST_INTERVAL_MS)
          const [p1Gain, p2Gain] = [ws1, ws2].map(
            (ws, i) => latestUpdate(ws).player.resources.r0 - before[i],
          )
          // Judged mid-tick, after one clock had moved, the window paid one
          // side a tick more than the other.
          expect(p1Gain).toBeCloseTo(p2Gain, 6)
        })
      })

      it('lands on what the partner last clicked on', () => {
        withDrums(() => {
          const m = enterPlaying()
          armSigner(m)
          m.handleMessage('p2', clickMsg(2, 'r1'))
          vi.advanceTimersByTime(BROADCAST_INTERVAL_MS)
          const r0Passive = p2GainOver('r0')
          const r1Passive = p2GainOver('r1')

          m.handleMessage('p1', activatePactMsg('p3', 3))
          vi.advanceTimersByTime(BROADCAST_INTERVAL_MS)
          expect(p2GainOver('r1')).toBeGreaterThan(r1Passive)
          expect(p2GainOver('r0')).toBeCloseTo(r0Passive, 6)
        })
      })

      it('gives nothing to a partner who cannot click', () => {
        withDrums(() => {
          const m = enterPlaying()
          armSigner(m)
          vi.advanceTimersByTime(BROADCAST_INTERVAL_MS)
          const passive = p2GainOver('r0')
          m.handleMessage('p1', activatePactMsg('p3', 3))
          vi.advanceTimersByTime(BROADCAST_INTERVAL_MS)
          expect(latestUpdate(ws1).player.activePacts).toHaveLength(1)
          expect(p2GainOver('r0')).toBeCloseTo(passive, 6)
          // No rate is advertised either — though the treaty itself is visible.
          expect(latestUpdate(ws2).incomingAutoClicksPerSec).toBeUndefined()
          expect(latestUpdate(ws2).opponent.pacts).toEqual(['p3'])
        }, true)
      })
    })

    it('freezes the window while paused', () => {
      withActivePactMode(() => {
        const m = enterPlayingVsBot()
        armSigner(m)
        m.handleMessage('p1', activatePactMsg('p3', 3))
        vi.advanceTimersByTime(BROADCAST_INTERVAL_MS)
        const window = latestUpdate(ws1).player.activePacts
        m.handleMessage('p1', pauseMsg())
        vi.advanceTimersByTime(WINDOW_SEC * 10 * 1000)
        m.handleMessage('p1', unpauseMsg())
        vi.advanceTimersByTime(BROADCAST_INTERVAL_MS)
        expect(latestUpdate(ws1).player.activePacts).toEqual(window)
      })
    })

    it('Harvest Festival pays both players 100 seconds of production in one second', () => {
      // The test tree as authored: a mutual ×100 on both resources for 1s.
      const signFestival = mode.upgrades.find((u) =>
        u.effects?.some(
          (e) => e.type === 'unlockPact' && (e as { pact?: string }).pact === 'harvest-festival',
        ),
      )!
      const m = enterPlaying()
      m.grantResourcesForTest('p1', priceOf(relationsUpgrade, signFestival))
      m.handleMessage('p1', buyMsg(relationsUpgrade.id, 1))
      m.handleMessage('p1', buyMsg(signFestival.id, 2))
      m.grantResourcesForTest('p1', { r0: 1500 })
      vi.advanceTimersByTime(BROADCAST_INTERVAL_MS)

      /** Score and Ale per second, over one broadcast interval. */
      const perSec = () =>
        [ws1, ws2].map((ws) => {
          const before = latestUpdate(ws).player
          const [score, ale] = [before.score, before.resources.r1]
          vi.advanceTimersByTime(BROADCAST_INTERVAL_MS)
          const after = latestUpdate(ws).player
          const sec = BROADCAST_INTERVAL_MS / 1000
          return { score: (after.score - score) / sec, ale: (after.resources.r1 - ale) / sec }
        })
      const rates = perSec()
      for (const r of rates) {
        expect(r.score).toBeGreaterThan(0)
        expect(r.ale).toBeGreaterThan(0)
      }

      const before = [ws1, ws2].map((ws) => latestUpdate(ws).player)
      m.handleMessage('p1', activatePactMsg('harvest-festival', 3))
      // The 1s window, then one more plain second.
      vi.advanceTimersByTime(2000)
      for (let i = 0; i < 2; i++) {
        const after = latestUpdate([ws1, ws2][i]).player
        // 1s at ×100 plus 1s at ×1: 101 seconds' worth — never 0 or 2 window ticks off.
        expect((after.score - before[i].score) / rates[i].score).toBeCloseTo(101, 6)
        expect((after.resources.r1 - before[i].resources.r1) / rates[i].ale).toBeCloseTo(101, 6)
      }
      // The window has closed and the pact rests.
      expect(latestUpdate(ws1).player.activePacts).toBeUndefined()
      expect(latestUpdate(ws1).player.cooldowns).toEqual([
        expect.objectContaining({ kind: 'pact', id: 'harvest-festival' }),
      ])
    })
  })

  // ── Match log ────────────────────────────────────────────────────

  describe('match log', () => {
    const mode = getModeDefinition('test')
    const attackPanel = mode.upgrades.find((u) =>
      u.effects?.some(
        (e) => e.type === 'panelUnlock' && (e as { panel?: string }).panel === 'attack',
      ),
    )!
    const a0Unlock = mode.upgrades.find((u) =>
      u.effects?.some(
        (e) => e.type === 'unlockAttack' && (e as { attack?: string }).attack === 'a0',
      ),
    )!

    function quitMsg() {
      return JSON.stringify({ type: 'QUIT' })
    }

    function activateMsg(attackId: string, seq: number) {
      return JSON.stringify({
        type: 'ACTION_BATCH',
        seq,
        actions: [{ type: 'activate_attack', timestamp: Date.now(), attackId }],
      })
    }

    function logOf(ws: WebSocket) {
      const [end] = sentOfType(ws, 'ROUND_END')
      expect(end.log).toBeDefined()
      return end.log!
    }

    it('ships the same log to both players, logging only what the server accepted', () => {
      const m = enterPlaying()
      m.handleMessage('p1', clickMsg(1))
      m.handleMessage('p1', clickMsg(2))
      // The trophy is far out of reach: rejected, so it never reaches the log.
      m.handleMessage('p1', buyMsg(TROPHY.id, 3))
      m.handleMessage('p1', buyMsg('sh-unlock', 4))
      vi.advanceTimersByTime(1000)
      m.handleMessage('p1', clickMsg(5))
      m.handleMessage('p2', quitMsg())

      const log = logOf(ws1)
      expect(logOf(ws2)).toEqual(log)
      expect(log).toMatchObject({
        version: 1,
        mode: 'test',
        result: { reason: 'quit', winner: 0 },
      })

      const p1 = log.players[0]
      expect(p1.actions).toEqual([{ t: 0, kind: 'buy', upgradeId: 'sh-unlock' }])
      // The two clicks of the first instant share one bucket; the third lands a second later.
      const [end] = sentOfType(ws1, 'ROUND_END')
      expect(p1.clicks).toEqual([
        { t: 0, resource: 'r0', count: 2 },
        { t: 1, resource: 'r0', count: 1 },
      ])
      expect(end.stats.totalClicks).toBe(3)
      // Sampled from the first instant to the last, ending on the decided score.
      expect(p1.samples[0].t).toBe(0)
      expect(p1.samples.at(-1)).toMatchObject({ t: 1, score: log.result.scores[0] })
    })

    // ── Cost options ──────────────────────────────────────────────
    // The test tree's `pay-any-way`: 400 r0, or 100 r0 + 100 r1, or 300 r1.

    function buyOptionMsg(costOption: unknown, seq: number) {
      return JSON.stringify({
        type: 'ACTION_BATCH',
        seq,
        actions: [{ type: 'buy', timestamp: Date.now(), upgradeId: 'pay-any-way', costOption }],
      })
    }

    it('charges the cost option a buy names, and logs it', () => {
      const m = enterPlaying()
      m.grantResourcesForTest('p1', { r1: 10_000 })
      m.handleMessage('p1', buyOptionMsg(2, 1))
      vi.advanceTimersByTime(BROADCAST_INTERVAL_MS)

      // Both players earn the same income, so p2 is p1 without the grant and the buy.
      const mine = latestUpdate(ws1).player
      const theirs = latestUpdate(ws2).player
      expect(mine.upgrades['pay-any-way']).toBe(1)
      expect(mine.resources.r0).toBeCloseTo(theirs.resources.r0, 5)
      expect(mine.resources.r1).toBeCloseTo(theirs.resources.r1 + 10_000 - 300, 5)

      m.handleMessage('p1', quitMsg())
      expect(logOf(ws1).players[0].actions).toEqual([
        { t: 0, kind: 'buy', upgradeId: 'pay-any-way', costOption: 2 },
      ])
    })

    it('refuses a named cost option the player cannot afford, though another is affordable', () => {
      const m = enterPlaying()
      m.grantResourcesForTest('p1', { r1: 10_000 }) // option 2 affordable, option 0 (400 r0) not
      m.handleMessage('p1', buyOptionMsg(0, 1))
      vi.advanceTimersByTime(BROADCAST_INTERVAL_MS)
      expect(latestUpdate(ws1).player.upgrades['pay-any-way']).toBe(0)
    })

    it('refuses a cost option the upgrade does not have', () => {
      const m = enterPlaying()
      m.grantResourcesForTest('p1', { r0: 10_000, r1: 10_000 })
      for (const [seq, costOption] of [3, -1, 0.5, 'x'].entries())
        m.handleMessage('p1', buyOptionMsg(costOption, seq + 1))
      vi.advanceTimersByTime(BROADCAST_INTERVAL_MS)
      expect(latestUpdate(ws1).player.upgrades['pay-any-way']).toBe(0)
    })

    it('pays the first option when a buy names none, logging no option', () => {
      const m = enterPlaying()
      m.grantResourcesForTest('p1', { r0: 10_000 })
      m.handleMessage('p1', buyMsg('pay-any-way', 1))
      m.handleMessage('p1', quitMsg())
      expect(logOf(ws1).players[0].actions).toEqual([
        { t: 0, kind: 'buy', upgradeId: 'pay-any-way' },
      ])
    })

    it('logs a strike with the power and holdings a replay needs to re-size it', () => {
      const m = enterPlaying()
      openTimeGates(m)
      m.grantResourcesForTest('p1', UNLOCK_FUNDS)
      m.handleMessage('p1', buyMsg(attackPanel.id, 1))
      m.handleMessage('p1', buyMsg(a0Unlock.id, 2))
      m.grantResourcesForTest('p1', { r0: 2000 })
      m.grantResourcesForTest('p2', { r0: 1000 })
      m.handleMessage('p1', activateMsg('a0', 3))
      vi.advanceTimersByTime(
        mode.attacks.find((a) => a.id === 'a0')!.prepareTimeSec! * 1000 + BROADCAST_INTERVAL_MS,
      )
      m.handleMessage('p1', quitMsg())

      const log = logOf(ws1)
      expect(log.players[0].actions.at(-1)).toMatchObject({
        kind: 'activate_attack',
        attackId: 'a0',
      })
      const [strike] = log.players[0].strikes
      expect(strike).toMatchObject({ attack: 'a0', power: 1 })
      const [steal] = attackSteals(
        mode.attacks.find((a) => a.id === 'a0')!,
        createInitialState(mode),
        mode,
      )
      expect(steal.kind).toBe('resourceSteal')
      if (steal.kind !== 'resourceSteal') return
      const held = strike.held.resources[steal.resource]
      expect(held).toBeGreaterThan(1000)
      // What moved is exactly what the logged power and holdings size it to.
      const [outgoing] = sentOfType(ws1, 'STATE_UPDATE')
        .flatMap((u) => u.attackEvents ?? [])
        .filter((e) => e.direction === 'outgoing' && e.kind === 'resource')
      expect(outgoing).toMatchObject({
        resource: steal.resource,
        amount: resourceStealAmount(steal, held, strike.power),
      })
      // The victim's side of the log carries no strikes of its own.
      expect(log.players[1].strikes).toEqual([])
    })

    it("logs the attacker's room under a limited generator, and tells them it blocked the steal", () => {
      const base = getModeDefinition('test')
      // g0 capped at one copy; the fixture steals one.
      const patched = withFixtureAttack({
        kind: 'active',
        prepareCost: { r0: { baseCost: 10 } },
        prepareTimeSec: 1,
        stealthPoints: 1,
        effects: [{ type: 'stealGenerator', generator: 'g0', count: 1 }],
      })
      const limited: ModeDefinition = {
        ...patched,
        generators: patched.generators.map((g) => (g.id === 'g0' ? { ...g, limit: 1 } : g)),
        // Perk grants count against the cap, so drop the copies they hand out.
        perks: patched.perks?.map((p) => ({ ...p, start: { ...p.start, generators: {} } })),
      }
      validateModeDefinition('test', limited)
      registerMode('test', limited)
      try {
        const m = enterPlaying()
        // Both at the cap: p2 has one to take, p1 no room to take it.
        for (const p of ['p1', 'p2']) {
          m.grantResourcesForTest(p, UNLOCK_FUNDS)
          m.handleMessage(p, buyMsg('g1-g2', 1))
          m.handleMessage(p, buyGenMsg('g0', 2))
        }
        m.handleMessage('p1', buyMsg('a-unlock', 3))
        m.handleMessage('p1', buyMsg(FIXTURE_UNLOCK, 4))
        vi.advanceTimersByTime(BROADCAST_INTERVAL_MS)
        expect(latestUpdate(ws1).player.generators.g0).toBe(1)
        expect(latestUpdate(ws2).player.generators.g0).toBe(1)

        m.handleMessage('p1', activateMsg(FIXTURE_ATTACK, 5))
        vi.advanceTimersByTime(1000 + BROADCAST_INTERVAL_MS)
        expect(latestUpdate(ws1).player.generators.g0).toBe(1)
        expect(latestUpdate(ws2).player.generators.g0).toBe(1)
        const outgoing = sentOfType(ws1, 'STATE_UPDATE')
          .flatMap((u) => u.attackEvents ?? [])
          .filter((e) => e.direction === 'outgoing')
        expect(outgoing).toEqual([
          expect.objectContaining({ kind: 'none', attack: FIXTURE_ATTACK, noRoom: ['g0'] }),
        ])
        m.handleMessage('p1', quitMsg())

        const [strike] = logOf(ws1).players[0].strikes
        expect(strike).toMatchObject({ attack: FIXTURE_ATTACK, room: { g0: 0 } })
      } finally {
        registerMode('test', base)
      }
    })

    it('logs no room for an unlimited generator', () => {
      const m = enterPlaying()
      openTimeGates(m)
      m.grantResourcesForTest('p1', UNLOCK_FUNDS)
      m.handleMessage('p1', buyMsg(attackPanel.id, 1))
      m.handleMessage('p1', buyMsg(a0Unlock.id, 2))
      m.grantResourcesForTest('p1', { r0: 2000 })
      m.handleMessage('p1', activateMsg('a0', 3))
      vi.advanceTimersByTime(
        mode.attacks.find((a) => a.id === 'a0')!.prepareTimeSec! * 1000 + BROADCAST_INTERVAL_MS,
      )
      m.handleMessage('p1', quitMsg())
      const [strike] = logOf(ws1).players[0].strikes
      expect(strike).not.toHaveProperty('room')
    })

    it('logs a debuff reaching a player when it starts, and nothing while it holds', () => {
      const base = getModeDefinition('test')
      const patched = withFixtureAttack({
        kind: 'passive',
        effects: [
          {
            type: 'enemyProductionModifier',
            stage: 'multiplicative',
            field: 'r0',
            value: 0.5,
          },
        ],
      })
      validateModeDefinition('test', patched)
      registerMode('test', patched)
      try {
        const m = enterPlaying()
        vi.advanceTimersByTime(TICK_INTERVAL_MS * 2)
        m.grantResourcesForTest('p1', UNLOCK_FUNDS)
        m.handleMessage('p1', buyMsg('a-unlock', 1))
        m.handleMessage('p1', buyMsg(FIXTURE_UNLOCK, 2))
        vi.advanceTimersByTime(TICK_INTERVAL_MS * 8)
        m.handleMessage('p1', quitMsg())

        const inbound = logOf(ws1).players[1].inbound
        // One change, the tick after p1 armed it; every later tick matched it.
        expect(inbound).toHaveLength(1)
        expect(inbound[0].t).toBeCloseTo((TICK_INTERVAL_MS * 2) / 1000, 9)
        expect(inbound[0].debuffs).toEqual([{ stage: 'multiplicative', field: 'r0', value: 0.5 }])
        // The attacker is never debuffed by its own attack.
        expect(logOf(ws1).players[0].inbound).toEqual([])
      } finally {
        registerMode('test', base)
      }
    })
  })
})
