# Sell upgrades

## Status: In progress · `feat/sell-upgrades` · [#243](https://github.com/yonisimian/incremental-game/pull/243) · parts 1–4 built, starter idler upgrades added; tuning, a churn strategy and the bot remain (see Remaining)

---

## Problem

Selling a generator ([sell generators](../done/26-sell-generators.md)) always refunds a fixed 50% (`GENERATOR_SELL_REFUND_RATE` in [game-config.ts](../../../shared/src/game-config.ts)), and nothing in the tree cares whether you sell. Selling is a pure escape hatch, never a strategy. Sell data tracking landed in #239 (`PlayerState.generatorSales`, `getGeneratorSalesTotals`, now in [generator-sales.ts](../../../shared/src/generator-sales.ts) so the effect sources can read it), and its card already anticipated upgrades reading that data. This plan adds four kinds of upgrade that make selling a build:

1. **Better refund**: raise the refund rate for one generator or all of them.
2. **Sell surge**: each sale opens a short timed bonus, e.g. +1 click power per generator sold, for 10 s.
3. **Refund-scaled bonus**: a lasting bonus proportional to what you got back, e.g. +1% wood per 100 ale refunded.
4. **Sold-count bonus**: like 3, but counts copies sold, not their value.

Replaces the "Sell upgrades" card (deleted in this branch).

## Order

Each part is independent and lands as its own commit, roughly smallest first: **4 → 3 → 1 → 2**. 3 and 4 are catalog work on an existing effect; 1 is a new effect on an existing path; 2 needs new state and UI.

---

## Parts 3 + 4: sell sources for `relativeModifier`

`relativeModifier` ([relative-modifier.ts](../../../shared/src/effects/seed/relative-modifier.ts)) already does "read a scalar from state, scale it, feed a pipeline field". `+1% wood per 100 ale refunded` is `{ source: 'sales:refunded:r1', field: 'r0', stage: 'multiplicative', factor: 0.0001 }`. What's missing is the sources: the catalog in [addressable.ts](../../../shared/src/effects/addressable.ts) offers only stockpiles and `meta:peakCps`, and its header already says more sources go there without touching the effect.

### New source keys

| Key                    | Reads                                                     |
| ---------------------- | --------------------------------------------------------- |
| `sales:sold`           | copies sold, all generators                               |
| `sales:sold:<gen>`     | copies of one generator sold                              |
| `sales:refunded:<res>` | total refunded in one resource, all generators paid in it |
| `sales:refunded:<gen>` | total refunded for one generator (in its cost currency)   |

Refunds are keyed per resource, never summed across resources: in idler g0–g2 refund ale (`r1`) and g3 refunds wood (`r0`). `getGeneratorSalesTotals` already does this split.

### Changes

- `addressableSourcesFor(resourceKeys, generatorIds)`: gains the generator ids and emits the keys above, labelled for the editor (`Sold (all generators)`, `g0 sold`, `r1 refunded`, `g0 refunded`). `addressableSources(mode)` passes `mode.generators`. The editor call in [effects-editor.ts](../../../client/src/dev/editor/effects-editor.ts) passes `tree.generators` ids.
- `readSourceValue(source, state, mode)`: gains `mode` (the effect's `apply` already receives it), needed to map a resource to the generators paid in it. A missing `generatorSales` entry reads as `0`, so the effect stays inert until the first sale, the same as a zero stockpile.
- Boot validation in [modes/index.ts](../../../shared/src/modes/index.ts) needs no change: it already checks `source` against `addressableSources(def)`.
- `relativeModifier` is already `dynamic: true`, so the live bonus shows in the data panel's Live bonuses with no extra work.

`sales:refunded:<x>` is a resource total when `x` is a resource key, otherwise one generator's. A new boot check rejects a generator id equal to a resource key, so the suffix is never ambiguous.

### Tests

- `readSourceValue` for each new key: before any sale (0), after sales of two generators in different currencies (per-resource totals stay apart), unknown generator/resource (null).
- `validateModeDefinition` rejects `sales:sold:gX` for a generator the mode doesn't have.
- `relativeModifier` end to end: sell N copies, the modifier's value is `1 + N × factor`.

---

## Part 1: refund-rate upgrade

### Effect `generatorRefund`

New seed effect in `shared/src/effects/seed/generator-refund.ts`:

```ts
const schema = z.strictObject({
  /** Generator id, or 'allGenerators' for every generator. */
  generator: z.string(),
  /** Added to the refund rate per level owned (0.1 = +10 percentage points). */
  add: z.number().gt(0).lt(1),
})
// apply → { kind: 'generatorRefund', generator, add }
```

Additive percentage points, not a multiplier: "+10% refund" reads the same on the card as it does in the math, and two upgrades stack by adding. Compounds with the owner's level like `generatorCost` does (`add × owned`).

### Collector and cap

The refund settings move into the tree: an optional mode-level `sellRefund: { rate, max }` (idler: `{ rate: 0.5, max: 0.8 }`). Absent, the rate is `GENERATOR_SELL_REFUND_RATE` and the max equals it, and boot validation rejects a `generatorRefund` effect in a mode whose max leaves it no room (the `generatorLimit` reasoning: an upgrade that can never do anything is an authoring error). Optional, so the tree `version` does not change.

`getGeneratorRefundRate(state, mode, generatorId)` in [generators.ts](../../../shared/src/generators.ts): the mode's `rate` + the sum of held `generatorRefund` outputs naming that generator or `'allGenerators'`, clamped to the mode's `max`. Walks `forEachHeldEffectSource`, so the effect may also sit on a perk (`hosts: ['upgrade', 'perk']`).

**The cap is a hard requirement, not a tuning knob.** A sold copy is rebought at exactly the price its refund is based on (see the money-pump analysis in [sell generators](../done/26-sell-generators.md)), so a rate ≥ 100% prints money. A refund is priced with the pacts' discounts folded in (purpose `'sell'`), so a pact discount can't open the gap either. Idler sets `max: 0.8`, and boot validation rejects a `max` of 1 or more.

### Wiring

- `getGeneratorSellRefund(def, owned, refundFactor)` keeps its shape. The rate becomes a parameter (`rate`) in place of the constant, required like `refundFactor` so no call site can quote the base rate while the sell credits the boosted one.
- Two call sites: `applyGeneratorSell` and the sell quote in [generators-panel.ts](../../../client/src/ui/panels/generators-panel.ts). The panel's `costChangeMarker` already compares against an unmodified refund; it compares against the base rate, so a boosted refund shows a green marker the way a refund cut shows a red one.
- The enemy refund cut (`incomingRefundFactor`) still multiplies after: `price × rate × refundFactor`.
- Editor: add `generatorRefund` to the Generators group, with `generator` as a generator-id picker.

### Tests

- Rate: base only, one upgrade at level 2, an all-generator plus a per-generator effect stacking, clamped at the max.
- Refund: the boosted rate times the enemy cut, floored.
- Panel (DOM tier): the quote matches `applyGeneratorSell`'s credit with a boosted rate.

---

## Part 2: sell surge

### Behavior

Each sale opens its own `durationSec` window. While a window is open, the effect contributes `perSold × (sales in open windows)` to `field`. Example: `{ field: 'clickIncome', stage: 'additive', perSold: 1, durationSec: 10 }`; selling 3 generators gives +3 click power, dropping by 1 as each sale's 10 s runs out.

### Effect `sellSurge`

```ts
const schema = z.strictObject({
  /** Count only this generator's sales, or 'allGenerators' for every generator's. */
  generator: z.string(),
  field: z.string(), // addressable target, validated at boot like relativeModifier
  stage: z.enum(MODIFIER_STAGES),
  perSold: z.number().gt(0),
  durationSec: z.number().gt(0),
  /** Most sales counted at once. Required: see Churn below. */
  maxStacks: z.number().int().positive(),
})
```

Additive: `perSold × n`. Multiplicative: `1 + perSold × n`, the same rule as `relativeModifier`. `dynamic: true`. Hosts: `upgrade` and `perk`.

### State: sell times

Sells have no timestamps today (`generatorSales` is just `{sold, refunded}`). Following the Flare approach (`highlight-surge.ts`, a pure function of history plus `meta.gameSec`), `applyGeneratorSell` records each sale's game second in `meta.sellTimes: Record<genId, number[]>`, through a reader and writer pair next to `readPurchaseTimes` in [game-clock.ts](../../../shared/src/game-clock.ts).

- In `meta`, so it rides the existing state broadcast with no wire change, and the opponent view (a whitelist) does not see it.
- Pruned on each write to the mode's longest `sellSurge` window and to its largest `maxStacks` per generator (`sellTimesRetention`, cached per mode in a WeakMap), so it holds only the times still counted. A mode with no `sellSurge` keeps nothing.
- The server, the client's prediction and reconcile replay, and the simulator all go through `applyGeneratorSell`, so they record the same sales.

### UI

A countdown line like Flare's in its own Play panel slot under the highlight row, e.g. `💸 per click +2 · 7.0s` (the bonus at the current stacks in the data panel's wording, then the time until the oldest open window closes). Driven by an `activeSellSurges(state, mode)` helper (the `activeHighlightSurges` equivalent).

### Tests

- Window: a sale at t opens `[t, t+duration)`; three sales stack; stacks drop off one by one; `maxStacks` caps; a per-generator surge ignores other generators.
- Pruning: old times are dropped on the next sale, nothing is stored without a `sellSurge` in the mode.
- Server: a click inside the window is credited the boosted click income.
- DOM: the countdown line appears, counts down, disappears.

---

## Churn: the main balance risk

Parts 2–4 reward selling, and the cheapest way to sell a lot is to buy the cheapest generator and sell it straight back. Each churn loses `price × (1 − rate)`.

- **Part 4 is the most exposed.** Selling one cheap g0 costs half of very little and adds +1 to the count forever. Author sold-count bonuses on the expensive generators (`sales:sold:g3`), not on `sales:sold`, or keep the factor tiny.
- **Part 3 prices itself.** At a 50% rate the loss equals the refund, so "+1% per 100 refunded" really means "buy +1% for 100 ale". That's a fair trade to tune.
- **Part 1 amplifies 3 and 4.** At an 80% rate a churn loses 20% and refunds 80%, so each unit lost buys 4× as much toward part 3. Tune them together; consider not placing both in the same island.
- **Part 2** is a click-power farm under churn, which is why `maxStacks` is required.

The dev balance panel's simulator should get a churn strategy (buy and sell the cheapest generator in a loop) to measure each new upgrade against.

## Content

The new upgrades go into [idler.json](../../../shared/trees/idler.json) through the `/dev.html` editor once each part's effect exists. Placement and numbers are part of the balance pass, not this plan; starting points: refund +10%/level (max 3); sell surge +1 click / 10 s / 5 stacks; +1% wood per 100 ale refunded; +2% ale per g3 sold.

## Complexity check

- **New state:** `meta.sellTimes` (part 2 only). Justified: a timed bonus needs event times, and `generatorSales` keeps none. Pruned, so bounded by `maxStacks`.
- **New effects:** `generatorRefund`, `sellSurge`. Parts 3 and 4 add no effect, only catalog keys.
- **"Every generator":** `generatorRefund` and `sellSurge` name every generator as `'allGenerators'`, the existing aggregate-target sentinel (`ALL_GENERATORS_FIELD`) that boot already rejects as a generator id, so `generator` is always set and a tree file says it outright.
- **New tree field:** `sellRefund` (optional).
- **New boot check:** a generator id may not equal a resource key, so `sales:refunded:<x>` is never ambiguous. The editor refuses such a rename.
- **Signature changes:** `readSourceValue` gains `mode`; `addressableSourcesFor` gains generator ids; `getGeneratorSellRefund` gains `rate`. All internal, few call sites.
- Not doing: a generic "event timeline" for every action kind, a refund-rate source for `relativeModifier`, sell bonuses that pay in score (a refund never touches score; that invariant from [sell generators](../done/26-sell-generators.md) stands).

## Remaining

- **Tuning.** Four starter upgrades are in the Generators island, under the doctrines: 💰 Haggling (`gs-refund`), then 💸 Clearance Sale (`gs-surge`), 🪙 Reinvestment (`gs-reinvest`) and 🍻 Tavern Flipping (`gs-flip`). Their numbers are the starting points under Content, untuned.
- **Churn strategy.** The simulator already runs `sell_generator` actions, so a churn queue can now be authored in the Queue Simulation tab to measure the starter upgrades.
- **Bot.** Not done: the bot has no way to judge when a sale is worth it, and its hand-picked upgrade plan leaves these upgrades out, so it never wastes money on them. A naive rule (sell while a surge is held) would lose it money.

## Decisions

1. **Surge timing:** each sale opens its own window.
2. **Refund cap:** set in the tree (`sellRefund.max`), not a global constant.
3. **Generator steals:** don't count. Only sales feed these upgrades.
4. **Bot:** teach it to sell only if that's easy.
5. **Steps or smooth:** smooth for now. Steps stay on the [Enhance Relative Modifier](../../trello/editor/enhance-relative-modifier.md) card.
