# Match logs and timed replay

## Status: In progress · feat/match-log-replay · [#198](https://github.com/yonisimian/incremental-game/pull/198)

Record every real match on the server, export it at round end, and replay either
player's side in the simulator, on the clock they actually played and under the
attacks and pacts they actually met. The goal is a balance loop: play many games,
then hand the logs and the replays to an AI agent and ask "what does this balance
change do to the games we actually played?"

Today the simulator can't do that:

- **No timing.** A strategy is an ordered queue with no timestamps
  ([plan 23](../done/23-timeline-strategy-simulation.md)): every action fires as
  soon as possible. A replay of a real game runs faster than the real game did.
- **No opponent.** [simulate.ts](../../../shared/src/simulation/simulate.ts) runs
  one player. Nothing fires an attack, and nothing steals from, debuffs, embargoes
  or gifts the simulated player.
- **Lossy export.** The client's recorder ([dev-recorder.ts](../../../client/src/dev-recorder.ts))
  keeps only the player's own queued actions, including ones the server rejected.
  `liveActionsToStrategy` (`live-export.ts`, removed by this plan) drops their
  timestamps, averages clicks into rate phases and ignores `activate_attack` and
  `activate_pact`. Strike outcomes and debuffs are never recorded.

This plan does **not** add a head-to-head (two-simulated-players) mode. The
opponent is replayed from the log as a script: what they did _to_ you, when,
and how much. See [Limits](#limits-of-a-scripted-opponent) for what that can't
answer.

---

## What already exists (verified)

- **The server sees everything exactly.** `Match` owns both states, applies only
  validated actions, and resolves every strike in `resolveDueAttacks`
  ([match.ts](../../../server/src/match.ts)). Actions are applied when their batch
  arrives, between ticks; the round clock is `meta.gameSec`, advanced by the
  250 ms tick (`TICK_INTERVAL_MS`).
- **Strike outcomes are already structured.** `AttackEvent`
  ([messages.ts](../../../shared/src/messages.ts)) carries the attack id, `t`, and
  what moved: `resource` + `amount`, `generator` + `count`, a debuff window's
  `durationSec`, or `none`. Stolen resources are credited score-free
  (`creditResource(attacker, r, amount, '')` in
  [attacks.ts](../../../shared/src/attacks.ts)).
- **Inbound effects are computed in one place.** `syncCostFactors` stamps
  `incomingCostFactors`, `incomingPurchaseLocks` and `pactCostFactors` onto
  `PlayerState`, and every price check reads them from there.
  `collectEnemyDebuffs` (passive attacks and open debuff windows) is broadcast
  **unresolved**, and `resolveEnemyDebuffs` resolves it against the victim's
  state. `pactBonuses` and `incomingAutoClicksPerSec` are cached per player.
- **The shared rules the sim needs are pure:** `applyAttackActivation`,
  `dueAttacks`, `getAttackPrepareTimeSec`, `applyPactActivation`,
  `resolveEnemyDebuffs`, `pactModifiers`, `computeClickIncome`.
- **The sim already treats `locked-by-attack` as a transient block**
  ([apply.ts](../../../shared/src/simulation/apply.ts)), so an embargoed buy
  waits instead of being dropped.
- **The end screen already exports a round,** from the bug-report modal
  ([report-modal.ts](../../../client/src/ui/report-modal.ts)), as a strategy
  file built from the client's recording.
- **`ROUND_END` goes to both players** at the moment the server's match state is
  final (`endRound` in [match.ts](../../../server/src/match.ts)).
- **The server has no persistent storage.** Everything lives in memory for the
  life of the match.

---

## 1. The match log (server)

A `MatchRecorder` owned by `Match` appends facts as they happen. It only
observes; it never changes what the match does.

```ts
// shared/src/match-log.ts — the type, its zod schema and parse/serialize.
interface MatchLog {
  version: 1
  mode: string
  matchId: string
  goal: Goal
  durationSec: number
  result: { winner: 0 | 1 | 'draw'; reason: RoundEndReason; scores: [number, number] }
  players: [PlayerLog, PlayerLog]
}

interface PlayerLog {
  bot: boolean
  /** Accepted actions only, stamped with the server's `meta.gameSec` when applied. */
  actions: LoggedAction[]
  /** Accepted clicks, one entry per (tick, resource) that had any. */
  clicks: { t: number; resource: string; count: number }[]
  /** Strikes this player launched, with what each moved. The victim's incoming strikes are the other player's list. */
  strikes: LoggedStrike[]
  /** Change log of what reaches this player from outside; one entry per change. */
  inbound: InboundChange[]
  /** Once per game second: score and resources, for the fidelity check and for the agent. */
  samples: { t: number; score: number; resources: Record<string, number> }[]
}

type LoggedAction =
  | { t: number; kind: 'buy'; upgradeId: string }
  | { t: number; kind: 'buy_generator' | 'sell_generator'; generatorId: string }
  | { t: number; kind: 'set_highlight'; highlight: string | null }
  | { t: number; kind: 'activate_attack'; attackId: string }
  | { t: number; kind: 'activate_pact'; pactId: string }

/** One strike as `resolveAttackStrike` resolved it. */
interface LoggedStrike {
  t: number
  attack: string
  /** The attacker's `power` (`collectAttackParams`) at strike time. */
  power: number
  /** What the victim held of each steal target just before the strike. */
  held: { resources: Record<string, number>; generators: Record<string, number> }
  results: LoggedStrikeResult[] // empty when nothing moved; one strike can steal and open a debuff window
}

type LoggedStrikeResult =
  | { kind: 'resource'; resource: string; amount: number }
  | { kind: 'generator'; generator: string; count: number }
  | { kind: 'debuff'; durationSec: number }

/** The full value from `t` on; absent fields are unchanged. */
interface InboundChange {
  t: number
  debuffs?: Modifier[] // unresolved, as broadcast
  pactBonuses?: PactBonus[] // unresolved
  incomingCostFactors?: EnemyCostFactor[]
  incomingPurchaseLocks?: PurchaseLock[]
  pactCostFactors?: PactCostFactor[]
  autoClicksPerSec?: number
}
```

Where it hooks in, in `match.ts`:

| Fact            | Hook                                                                                                                                                                                                       |
| --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| actions, clicks | `processActions` / `processBotActions`, after validation passes                                                                                                                                            |
| strikes         | `resolveDueAttacks`, beside the existing `attackEvents.push`. `power` is read with `collectAttackParams` and `held` with `attackSteals` (the victim's steal targets), both just before the strike resolves |
| inbound         | after `syncCostFactors` and `syncPactBonuses` in the tick; record only when a value differs from the last one                                                                                              |
| samples         | the start of the tick (before income), when `meta.gameSec` is on a new whole second; plus a final sample at round end                                                                                      |

Times are game seconds (`meta.gameSec`), never wall-clock. Countdown, pauses and
the ~500 ms action batching don't distort them. `durationSec` is the round
clock's final time too, which can be a tick short of the wall-clock length: the
tick that ends the round pays no income.

**Samples at tick start.** A batch that arrives at the same round time as a
tick boundary is applied after that tick's income, so a sample taken at tick
end would miss it while the sim (which applies actions within its tick) counts
it. Sampling at the start of the tick lines the two up exactly.

**Clicks per tick, not per second.** The server applies clicks between ticks, so
keying them by the tick they landed on replays exactly what the server did, with
no smoothing. Because batches arrive every ~500 ms, that's at most two entries a
second per resource.

**Size.** A long round is a few thousand small entries, tens of KB of JSON. It's
kept in memory only until the match is dropped.

### Export at round end

`ROUND_END` gains an optional `log?: MatchLog`. Both players get the **full log,
both sides**: the round is over, and for balance sessions both sides are the
point. The bug-report modal's export button downloads the log instead of the
client-built strategy, which makes bug reports better too.

The dev panel gains **Import match log**: pick a player and it builds that
player's replay (§2–§3).

### Deletions

- `liveActionsToStrategy` and its click-phase detection (`live-export.ts`) are
  replaced by `matchLogToStrategy`. `live-export.test.ts` goes with it.
- `DevRecorder`'s action buffer (`getRecordedRound`) goes. Its live-chart
  broadcast stays; the Live tab's "export to Queue" uses the round-end log.

---

## 2. Timed strategies and the timing option

### Strategy format

Two optional additions to `QueueStrategy`
([strategy.ts](../../../shared/src/simulation/strategy.ts)). Both are optional, so
the bundled strategies in `shared/strategies/` stay valid unchanged and
`version` stays `1`.

- **`at?: number` on every action**, in game seconds: the earliest time it may
  fire.
- **A top-level `clicks?` timeline** in the same per-tick shape as the log.
  Clicks are effort over time, not decisions, so they don't go in the action
  queue. `set_click_rate` stays for hand-written strategies.

### `SimulateOptions.timing: 'asap' | 'timestamps'`

Both run on the same 250 ms ticks; only the firing rule changes.

- **`asap`** (default, today's behavior): `at` is ignored.
- **`timestamps`:** an action blocks until `timeSec >= at`, then blocks as today
  until it can fire. The cursor still walks in order, so a late action holds
  back the ones behind it. That keeps dependencies (a prerequisite bought before
  its child) intact.

An action with no `at` fires as soon as possible in both modes.

**Lateness.** `SimEvent` gains `lateSec?: number`: fire time minus `at`, when
positive. That's the main signal for the agent: "this change delayed u7 by
11.8 s".

**Clicks run on the clock in both modes.** The player's hands clicked at those
times whatever they were buying, so in `asap` mode the buys move earlier and
the clicks don't. Each tick credits that tick's clicks at that tick's click
income, through the same path as `set_click_rate`. Clicks before clicking is
unlocked are dropped and counted in a new `SimResult.wastedClicks`, not
credited.

**Peak CPS** (`meta.peakCps`, read by `relativeModifier`) is derived as the
highest click count in any rolling one-second window of the timeline. The server
measures it from client timestamps, so this is an approximation; the fidelity
check (§4) shows whether it matters.

### Running both

The dev panel's run controls get a **Timing** choice (ASAP / Timestamps / Both).
Both runs the strategy twice and charts the pair. The score gap separates "this
build is weak" from "this player hesitated".

---

## 3. Attacks and pacts in the replay

### Your own activations

New actions `activate_attack { attackId }` and `activate_pact { pactId }`. They
block like `buy` (until affordable, unlocked, off cooldown, slots free) and apply
through `applyAttackActivation` / `applyPactActivation`, so costs, cooldowns and
slots match the game.

### Steal sizes are recomputed, not replayed

A steal's size depends on three things (`resolveAttackStrike` in
[attacks.ts](../../../shared/src/attacks.ts)):

```text
fraction steal:  held × min(MAX_STEAL_FRACTION, fraction × power)
flat steal:      min(held, amount × power)
(generators: the same, floored to whole copies)
```

`fraction` / `amount` come from the mode definition, which the sim has
(including the balance edit under test). The log supplies whichever of `power`
and `held` the sim can't compute itself. Each side of a strike recomputes its
steal from two of them:

| Side           | `fraction` / `amount` | `power`                 | `held`                  |
| -------------- | --------------------- | ----------------------- | ----------------------- |
| Incoming steal | sim's mode definition | **logged** (opponent's) | sim's own stockpile     |
| Outgoing steal | sim's mode definition | sim's own attack params | **logged** (opponent's) |

The arithmetic moves out of `resolveAttackStrike` into pure helpers
(`resourceStealAmount(out, held, power)` and `generatorStealCount`) that both the server
and the sim call, so they can't drift. With the balance unchanged and a
faithful replay, the recomputed steal equals the logged `amount` / `count`.
Those stay in the log as a reference and for the fidelity check.

This answers "what if this steal took 30%?" and "what if I'd held less wood when
they hit?". What it doesn't answer is in [the limits](#limits-of-a-scripted-opponent).

### What your strikes took (outgoing)

The strategy gains `outcomes?: StrikeOutcome[]`, taken from this player's
`strikes` in the log. An outcome is tied to the **activation**, not the clock:
the nth activation of an attack gets the nth recorded strike of that attack. The
sim lands it when `dueAttacks` says the activation's preparation has elapsed
(prepare time from the sim's own attack params), and credits the attacker side:

- **resource:** the recomputed steal, via `creditResource(state, resource, amount, '')`,
  score-free as in the game
- **generator:** add the recomputed count of copies
- **debuff / none:** nothing on your side

If an activation never fires, its outcome never lands and is reported under
not-reached. If it fires later, it lands later.

### What hit you (incoming)

The strategy gains `incoming?: { strikes; inbound }`, taken from the
**opponent's** `strikes` and this player's `inbound`. The opponent isn't
simulated, so these stay at their recorded times in both timing modes.

- **Incoming steals** are recomputed from the logged `power` and what the sim
  player holds at that tick, then subtracted. Generator steals remove copies the
  same way.
- **`inbound` changes** apply on the tick they're due:
  - `incomingCostFactors`, `incomingPurchaseLocks` and `pactCostFactors` are
    stamped onto the sim's `PlayerState`, exactly as `syncCostFactors` does. Cost
    inflation and embargo locks then work through the existing purchase checks.
  - `debuffs` and `pactBonuses` are resolved against the sim state with
    `resolveEnemyDebuffs` / `pactModifiers` and appended to `collectModifiers`,
    mirroring `incomeModifiersFor`. Because they're stored unresolved, a debuff
    on the highlighted resource lands on whatever the sim player highlights.
  - `autoClicksPerSec` is credited each tick like `applyAutoClicks`, to the last
    clicked resource.

### Limits of a scripted opponent

- **The opponent's attack strength is fixed.** Incoming steals use the logged
  `power`, incoming strikes land at their logged times, and incoming debuffs use
  their logged values. A change to the opponent's attack upgrades, or to an
  attack's prepare time or debuff strength, doesn't reach the replay.
- **The opponent doesn't react.** A change that makes you stronger doesn't make
  them attack sooner.
- **Your pact benefits stay on the recorded clock.** A pact's bonuses arrive via
  `inbound`. If your activation moves, the cost moves but the bonus doesn't.

A possible next step for the first limit: rebuild the opponent's upgrade
ownership from their side of the log (every buy is there), and recompute their
`power`, prepare times and debuffs under the new balance. That's a half-simulated
opponent with upgrades but no economy, so it isn't planned. All three limits go
away with a true head-to-head sim. The log holds both players' timed plans, so
it's the input that sim would need. It's out of scope here.

---

## 4. The fidelity check

Replay each side of a log in `timestamps` mode with the balance unchanged and
compare against the log's `samples`. The dev panel overlays the real and
replayed score curves and reports the largest gap.

Expected sources of drift: peak CPS (§2), and actions applied mid-tick on the
server but at a tick boundary in the sim. If a balance-unchanged replay doesn't
land within ~1% of the real score, the replay isn't trustworthy for that game,
and the report should say so before the agent reads anything into it.

---

## 5. Files

| File                                                      | Change                                                                                |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| `shared/src/match-log.ts` (new)                           | `MatchLog` types, zod schema, `parseMatchLog`                                         |
| `shared/src/simulation/match-log-import.ts` (new)         | `matchLogToStrategy(log, seat)`, `compareReplay` (the fidelity gap)                   |
| [strategy.ts](../../../shared/src/simulation/strategy.ts) | `at`, `clicks`, `outcomes`, `incoming`, two new action kinds; canonical serialization |
| [simulate.ts](../../../shared/src/simulation/simulate.ts) | `timing` option, click timeline, outcomes, inbound script, `lateSec`, `wastedClicks`  |
| [apply.ts](../../../shared/src/simulation/apply.ts)       | `activate_attack` / `activate_pact`                                                   |
| [attacks.ts](../../../shared/src/attacks.ts)              | steal arithmetic extracted into `resourceStealAmount` / `generatorStealCount`         |
| `shared/src/simulation/live-export.ts`                    | deleted                                                                               |
| [messages.ts](../../../shared/src/messages.ts)            | `ROUND_END.log?`                                                                      |
| `server/src/match-recorder.ts` (new)                      | `MatchRecorder`                                                                       |
| [match.ts](../../../server/src/match.ts)                  | recorder hooks (§1), log in `ROUND_END`                                               |
| [dev-recorder.ts](../../../client/src/dev-recorder.ts)    | action buffer removed                                                                 |
| [report-modal.ts](../../../client/src/ui/report-modal.ts) | export downloads the match log                                                        |
| [client/src/dev/](../../../client/src/dev/)               | import log, timing choice, lateness list, fidelity overlay                            |

---

## 6. Tests

- **shared, `simulation-replay.test.ts`:**
  - `at` holds an affordable action until its time, and `lateSec` reports a late one.
  - `asap` ignores `at`; an action with no `at` behaves the same in both modes.
  - The click timeline credits on its ticks in both modes, and drops and counts
    clicks before the unlock.
  - An outcome lands when its activation's preparation elapses, and doesn't
    land if the activation never fires.
  - An incoming fraction steal takes its share of the sim's stockpile with the
    logged `power`, and an edited `fraction` changes it. A flat steal is capped
    at the stockpile.
  - An outgoing fraction steal takes its share of the logged `held` with the
    sim's own `power`.
  - An embargo window blocks a buy until it closes.
  - A highlight debuff follows the sim's highlight.
- **shared, `simulation-replay.test.ts` (log import):** schema round-trip; `matchLogToStrategy` picks the right
  side, maps the opponent's strikes to `incoming`, and pairs nth activation with
  nth strike.
- **server, `match.test.ts` (fake timers):** a scripted match (a client sending clicks, buys and an
  attack; the bot on the other side) ends with a `ROUND_END.log` that contains
  only accepted actions, the strike with its amount, `power` and `held`, and an `inbound` change
  when the bot's attack opens a window.
- **The fidelity test (the one that matters), server `match-log-replay.test.ts`:** that same scripted match's log,
  replayed in `timestamps` mode for both players, lands within tolerance of the
  real final scores. It fails whenever the server and the sim drift apart.

---

## Complexity check

- **New: `MatchRecorder` and the log format.** Justified: it's the only place
  with both sides, exact timing and the inbound numbers. It replaces the client
  recorder's export and `live-export.ts` rather than sitting beside them.
- **New strategy fields (`at`, `clicks`, `outcomes`, `incoming`).** All optional;
  a hand-written strategy uses none of them. `incoming` is the largest addition,
  and it's the "attacked" half of the request.
- **New: `power` and `held` on each logged strike.** Two numbers per strike, and
  they turn steals from fixed replays into recomputed ones. The extracted steal
  helper means the server and the sim share the arithmetic rather than copy it.
- **Coupling: the sim mirrors server order** (`incomeModifiersFor`,
  `syncCostFactors`, `applyAutoClicks`). The fidelity test is what keeps them
  honest. Extracting a shared two-player tick is deliberately left out: it's
  only needed for a head-to-head sim.
- **Not included:** persistent log storage, match history, head-to-head
  simulation, and any agent tooling beyond the files themselves.

---

## Open questions

1. **Player-facing export.** Shipping the full log to both players reveals each
   player's whole plan after the round. Fine for now; a public release might send
   each player only their own side plus what they saw.
2. **Strict order in `timestamps` mode.** One late action holds back every
   action behind it, even independent ones. If that hides more than it shows,
   an alternative is to let actions with no dependency on the late one go ahead.
3. **Agent handoff.** Which bundle does the agent get: the logs, the replays
   under each proposed change, the lateness lists? That should be decided after
   a few real sessions, not up front.
