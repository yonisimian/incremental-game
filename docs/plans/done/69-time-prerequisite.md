# Time prerequisite

## Status: Done · 2026-12-26 · `feat/time-prerequisite` · [#237](https://github.com/yonisimian/incremental-game/pull/237)

## Goal

A new way to gate an upgrade: **enough game time has passed**. An author writes the bar in seconds (`30`, `300`, `3600`, `345600`…) and the node unlocks once the round's clock reaches it. Time spent paused does not count. The round's length is ignored: a gate past the round's end is allowed and simply never opens. While a node waits on time, its detail popup counts down the time left.

## What already exists

- **The clock.** `meta.gameSec` ([shared/src/game-clock.ts](../../../shared/src/game-clock.ts)) holds the round's elapsed _game_ seconds. Its only writer is `applyPassiveTick`, which runs on each server tick. The server's tick returns early while `paused` ([server/src/match.ts](../../../server/src/match.ts), `setInterval` in the round start), so a pause already stops the clock. The countdown before the round doesn't tick it either. The simulator calls the same `applyPassiveTick`, so it gets the same clock.
- **The `meta` prerequisite.** `{ type: 'meta', key, min }` passes once `state.meta[key] >= min` ([shared/src/prerequisites.ts](../../../shared/src/prerequisites.ts)). `key` comes from the whitelist `PREREQUISITE_META_KEYS` (today just `attacksSuffered`), which the tree schema turns into a `z.enum`. Validation requires `min` to be a positive integer, reachability checks treat `meta` as always reachable, and visibility modes 2 and 3 hide a node with an unmet `meta` gate, then show it and make it pulse once the gate is met ([51-tree-visibility-modes](51-tree-visibility-modes.md)).

So a time gate is just a `meta` gate on `gameSec`:

```json
"prerequisites": { "type": "meta", "key": "gameSec", "min": 300 }
```

## Approach: add `gameSec` to the meta whitelist

No new node type, no type or schema change: `PrerequisiteExpression`, `isPrerequisiteSatisfied`, validation, reachability, the zod schema and tree visibility already handle `meta`. Only the parts that assume the key names a **counter** need to change:

1. **Whitelist.** `PREREQUISITE_META_KEYS = ['attacksSuffered', 'gameSec']`. The whitelist names it as `GAME_SEC_KEY` from `game-clock.ts`, the key's only writer, so the clock and the gate share one spelling.
2. **Label.** `PREREQUISITE_META_LABELS` is a noun phrase with `×N` added for `min > 1`. That doesn't fit time ("game time ×300"). Turn it into a function per key, `(min) => string`:
   - `attacksSuffered`: `being hit by an enemy attack` plus `×N`, as today.
   - `gameSec`: `5m of game time`, using a short duration formatter `formatGameDuration(sec)`: the largest units, at most two, with zeros dropped: `30s`, `5m`, `1h 30m`, `4d`, `2d 6h`. It is exported from shared (in `game-clock.ts`) because both `formatPrerequisiteExpression` and the client's countdown use it. The client's `formatDuration` is `m:ss`, which reads badly for days.
3. **Editor** ([client/src/dev/editor/inspector.ts](../../../client/src/dev/editor/inspector.ts)). `isHitByAttack` deliberately ignores `key` ("when a second meta key exists, compare it"). That time is now: compare against `ATTACKS_SUFFERED_META_KEY`. Add `minGameSec?: number` to `SimplePrereq` beside `hitByAttack`, as a seconds number input ("Unlocks after N s of game time", empty = none), with the formatted value shown next to it (`300 → 5m`). Like the checkbox, it is ANDed onto the checklist. `asSimplePrereq` reads it back from the same `all` shapes it accepts for the checkbox: `[upgrades…, gates…]` and `[any(upgrades…), gates…]`, now with zero, one or two meta gates. Any other shape stays JSON-only, as today.
4. **Docs.** Update the `PrerequisiteExpression` comment in [shared/src/types.ts](../../../shared/src/types.ts), which says `meta` is "the only prerequisite kind that reads live state" in terms of strikes. Mention the time gate where 51-tree-visibility-modes's behaviour is described, if a live doc covers it (none found yet; DESIGN.md has no prerequisites section).

### Why not a dedicated `{ type: 'time', sec }` node

It would add a type variant, a schema branch, and cases in every switch over node types (`evaluate`, `getPrerequisiteUpgradeIds`, `format`, `validate`, `canSatisfy`, the editor model's prune/rename/edge walks, and the tree's visibility rules). All of that would only rebuild what `meta` already does. The one real difference is the label, and item 2 covers it.

## Time left in the upgrade popup

When a node is locked by its prerequisites and **time alone will unlock it**, the popup's lock line counts down: `Requires Sawmill and 5m of game time — unlocks in 4m 12s`.

**When does time alone unlock it?** A new shared function, `prerequisiteUnlockSec(prerequisites, state): number | null`, gives the game second at which the expression becomes true if nothing but the clock changes, or `null` if the clock can't open it:

- `upgrade` or `attacksSuffered`: already met → `-Infinity` (it doesn't hold anything back), unmet → `null`.
- `gameSec`: `min`.
- `all`: `null` if any item is `null`, else the latest item.
- `any`: the earliest item that isn't `null`, or `null` if all are.

This settles the `all`/`any` mix: `Sawmill and 5m` with Sawmill owned counts down, without Sawmill it shows the plain "Requires …" label (a countdown would promise an unlock that won't come), and `Sawmill or 5m` counts down either way.

**Painting.** The popup already counts down an attack's purchase lock: `buildDetailView` sets `lockCountdown: Countdown` (`{ template, untilSec }`), and the per-frame painter in [client/src/ui/counters.ts](../../../client/src/ui/counters.ts) rewrites every `[data-until][data-countdown]` element from the interpolated clock, which stops on a pause and never rewinds. The prerequisite case sets the same `lockCountdown`, with `untilSec` from `prerequisiteUnlockSec`. Nothing new is needed between server updates.

**Format.** `formatCountdown` fills `{}` with tenths (`4.0s`), which is right for a strike a few seconds away and wrong for `345600.0s`. A second placeholder, `{duration}`, fills in `formatGameDuration` of the time left, rounded up and never below `1s`: `42s`, `4m 12s`, `3d 23h`. Because it lives in the template, every painter and dataset writer already carries it: no new `Countdown` field and no new data attribute. Existing countdowns stay as they are. The read-only pre-game tree reader shows no countdown, since it has no round clock.

When the clock reaches `untilSec`, the next state update unlocks the node and the popup's normal unlocked view replaces the line. Between the two (≤ 0.5 s, see below) the countdown reads `1s`, because it rounds up and never says `0s`.

## Simulator

The strategy simulator counts every unmet prerequisite as a **permanent** block and gives up on the buy. That would drop a queued buy of a time-gated upgrade at once. In `applySimAction`'s `buy` case ([shared/src/simulation/apply.ts](../../../shared/src/simulation/apply.ts)), a `prerequisite` block whose `prerequisiteUnlockSec` isn't `null` is **transient** instead, like `unaffordable`: the queue waits on it, and reports `time-gated` if the round ends first. An unmet upgrade prerequisite stays a permanent `prerequisite`.

## Idler content: timed attack unlocks

Seven of the idler's eleven attack unlocks gain a time gate beside their `a-unlock` prerequisite (`all` of the two), so the cheap raids open first and the heavy attacks later in the round:

| Upgrade             | Attack          | Unlocks after |
| ------------------- | --------------- | ------------- |
| 🪓 Steal Wood       | `a0`            | 30s           |
| 🍺 Ale Heist        | `a1`            | 30s           |
| 🍄 Dry Rot          | `a2`            | 1m            |
| 🪓 Raid Woodcutters | `a4`            | 1m            |
| 🏗️ Poach Sawmill    | `a5`            | 1m 30s        |
| 🐛 Termite Swarm    | `termite-swarm` | 1m 30s        |
| 🚫 Embargo          | `embargo`       | 2m            |

Click Sabotage, Highlight Sabotage, Numb Hands and Fog of War stay ungated. The times are a first pass for playtesting, sized to the 2–10 minute rounds.

### The bot

The idler bot's plan includes one attack unlock (Steal Wood). `advancePlan` ([server/src/bot.ts](../../../server/src/bot.ts)) let any unmet prerequisite fall through to "the server's to judge": it emitted the buy, the server rejected it, and the plan had already moved past the step, so the bot never got its attack. Now a step only a time gate holds back (`prerequisiteUnlockSec` isn't `null`) **waits in place** while the plan goes on past it. A later step is bought only if nothing blocks it, and is cut out of the plan once bought; the waiting step is bought when its gate opens. Holding the whole plan instead would have stalled the pacts after it for 30 s. While a step waits, the bot farms the currency of the first step that doesn't.

### Tests that buy attacks at round start

Tests that use the real idler tree and buy attack unlocks at once now meet the gates. Client tests set `meta.gameSec` late in their fixture states. Server tests run real ticks in a 30 s round, so `Match` gains a test seam beside `grantResourcesForTest`: `advanceGameClockForTest(sec)` moves both players' clocks forward without paying income or touching the round timer.

## Client timing

The client doesn't advance `gameSec` itself. It takes the value from each `STATE_UPDATE` (every `BROADCAST_INTERVAL_MS` = 500 ms). So a time-gated node unlocks on the client up to half a second **after** the server, never before. An optimistic purchase can't be rejected for being early, and nothing needs reconciling. The upgrade tree re-renders on each state update, so the node unlocks without anything new on its side. Check this during implementation, especially in the map view.

## Tests

- `shared/tests/prerequisites.test.ts` (or the existing prerequisite test file):
  - A `gameSec` gate is locked at `gameSec` 299.9 and passes at 300. It is locked when `meta.gameSec` is missing.
  - It works inside an `all` or `any` group, together with an `upgrade` gate.
  - Labels: `30s`, `5m`, `1h 30m`, `4d`, `2d 6h`, and `attacksSuffered` still reads `×N`.
  - Validation rejects `min: 0` and `min: 1.5` for `gameSec`, the same rule as today.
- Schema/codec: a tree containing a `gameSec` gate decodes, and an unknown key is still rejected.
- Pause: a server match test shows that `gameSec` doesn't advance between `pause` and `resume`.
- Editor: round trips through `asSimplePrereq`/`fromSimplePrereq` for time only, time + checkbox, and time + an `any` checklist. A gate on another key is still not treated as `hitByAttack`.
- `prerequisiteUnlockSec`: each rule above, including `all` with an unmet upgrade → `null`, `any` of an unmet upgrade and a time gate → the gate's `min`, a nested mix, and the label still reads "Requires …" when the result is `null`.
- `formatGameDuration`: `0`, `42`, `60`, `252`, `3600`, `5400`, `345600`, `194400`.
- Popup (`upgrade-detail.dom.test.ts`): a time-locked node renders the lock line with `data-until` = the gate and the `{duration}` template; an `all` gate with an unmet upgrade renders no countdown until the upgrade is owned; at the gate the lock is gone. `formatCountdown` with `{duration}` reads `4m 12s`, rounds up and never reads `0s`.
- Simulation: a queued buy of a 12 s-gated upgrade fires at 12 s; with an unmet upgrade prerequisite too, it is given up at once; a gate past the round's end is reported as `time-gated`.
- Bot: in a real bot match, the plan signs its pacts while the raid's unlock waits on its gate, and the raid lands once the gate opens. A unit test shows it farms for the step after a waiting one.
- E2E: SYS-05 waits out Dry Rot's 1m gate, so it is tagged `@extended` and runs on the accelerated clock.

## Out of scope

- **A timer on the tree node itself.** The countdown lives in the detail popup, where lock reasons already are. The map node keeps its locked look.
- **Round length.** As asked, a gate longer than the round is neither warned about nor rejected.

## Decided

- Label: `5m of game time`.
- The editor input shows the formatted value next to the seconds.
- The idler gets timed attack unlocks in this PR (changed after the first review: it was out of scope at first).
