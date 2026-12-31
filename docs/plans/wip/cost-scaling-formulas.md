# Cost scaling formulas: power, logarithmic and price tables

## Status: WIP · `feat/cost-scaling-formulas` · [#265](https://github.com/yonisimian/incremental-game/pull/265)

Grows from the board card _Configure cost scaling 2_ (deleted in this branch). The card's first half shipped earlier: scaling per currency, the `linear` and `exponential` formulas, and editor validation. This plan covers the rest: a hand-set price list with no formula, and more formulas (`^` and `log`).

Every decision below was made without review, at the user's request. Each one lists the options that were not taken, so it can be changed later.

---

## Problem

A cost entry (`CostEntry`: `baseCost`, `scaleType`, `scaleFactor`) can only be flat, `linear` (`base + f·n`) or `exponential` (`base · fⁿ`). A designer can't:

- write down the exact price of each level ("10, 25, 60, 150") without finding a formula that hits them;
- pick a curve between linear and exponential (polynomial), or one that flattens out (logarithmic).

## Approach

`scaleType` gains three values. `CostEntry` gains one optional field, `table`. Older files load unchanged, so the tree `version` stays 7.

| `scaleType` | Price at level `n` | Reads |
| --- | --- | --- |
| `power` | `base · (1 + n)^f` | `scaleFactor` (the exponent) |
| `logarithmic` | `base · (1 + f·log₂(1 + n))` | `scaleFactor` (each doubling of `n` adds `f × base`) |
| `table` | `base` at 0, `table[n − 1]` for `1 ≤ n ≤ table.length`, then `table`'s last price | `table` |

```json
{ "r0": { "baseCost": 10, "scaleType": "table", "table": [25, 60, 150] } }
{ "r0": { "baseCost": 10, "scaleType": "power", "scaleFactor": 2 } }
```

`baseCost` stays the level-0 price on every curve, which keeps the 40-odd places that read it correct (attack and pact prepare costs, anchors, the editor, the canvas summary).

### One evaluator, one reshaper, one anchor

All pricing already goes through `scaledCost(entry, level)` and `applyCostFactors(entry, factors)` in [shared/src/cost.ts](../../../shared/src/cost.ts). Upgrade prices, generator prices, bulk cost, buy max, the purchase preview, the bot, the simulator, the data panel and the detail popup all read through those two, so none of them change. What changes:

- `scaledCost` evaluates the three new curves.
- `isFlatCost` knows them (a table is flat only if every price equals the base).
- `applyCostFactors` reshapes them. `costFactor` scales every price. `scalingFactor` scales the _growth_: the power's exponent, the log weight, and a table's rise above its base (`t'ᵢ = b·cf + (tᵢ − b)·cf·sf`). For linear and exponential nothing changes.
- New `rebaseCost(entry, base)`: moves the level-0 price and keeps the growth. For a formula it just swaps `baseCost`. For a table it shifts every price by the same amount. The generator anchor (`anchoredCostEntry`) uses it.
- New `anchoredBaseCost(entry, sf, level, price)`: solves "which base runs the bent curve through `price` at `level`". Every curve is affine in its base, so the multiplicative curves (exponential, power, log) divide and the additive ones (linear, table) subtract. `anchorGeneratorCurves` used to have the linear/exponential formula inline; it now calls this, so [forward-only scaling](../done/46-forward-only-cost-scaling.md) works on every curve.
- New `costEntryProblem(entry)`: the one shape rule, used by both the tree schema (files) and `validateModeDefinition` (modes built in code).

### Validation

`costEntryProblem` refuses:

- a formula with no `scaleFactor`, or one that also has a `table`;
- a `table` entry with a `scaleFactor`, or with no prices (`[]`);
- a `table` price that is not a positive number, or that is below the price before it (the first below `baseCost`): **a price never falls**;
- a flat entry that has a `scaleFactor` or a `table`.

The schema also requires `scaleFactor > 0` and every table price `> 0`. The one-shot rule (`purchaseLimit: 1` must not scale) now names `table` too.

Power and log with a positive factor never fall, so they need no extra check. Exponential with `0 < f < 1` (a falling curve) was allowed before and still is; see the open questions.

### Editor

The upgrade inspector's cost rows and the generators view share one new control, [client/src/dev/editor/cost-scaling.ts](../../../client/src/dev/editor/cost-scaling.ts):

- The scaling menu: Flat, Linear, Exponential, Power, Logarithmic, Table.
- One value box: the factor for a formula, or a text box of comma- or space-separated prices for a table. A tooltip explains what the value means for each curve.
- **Picking a curve seeds it.** A formula starts from its default factor (linear 1, exponential 1.15, power 2, log 1). It used to keep the old factor when switching between linear and exponential, which made no sense across formulas. A table starts with the prices the current curve gives levels 1–4, rounded and never falling. So switching a formula to a table pins the curve down rather than starting from nothing.
- **A malformed entry is never written.** Every edit (base, curve, factor, prices) rebuilds the whole entry and checks it with `costEntryProblem`, plus the base and factor being positive. A refusal shows under the row in the usual `ed-field-error` style, the box turns red, the typed text stays so it can be fixed, and the tree keeps its last sound entry. This is the slot-cost pattern. So export (which re-parses through the schema) can't hit these errors.
- The canvas cost summary shows the growth briefly: `+5`, `×1.15`, `^2`, `log1`, `→25/60/150`.
- The model replaces `GeneratorRow`'s `baseCost`/`scaleType`/`scaleFactor` with the whole `cost` entry. `setGeneratorField` takes `{ cost }` in place of the three cost keys.

### Test tree and idler

- [shared/test-trees/test.json](../../../shared/test-trees/test.json) gets three test-only upgrades in island c8, below the others: `curve-power` (10 r0, `^2`, unlimited), `curve-log` (100 r0, log weight 1, unlimited) and `curve-table` (10, 25, 60, 150 r0, limit 6, so levels 4 and 5 test the held last price). They have no effects, like `pay-any-way`.
- **[idler.json](../../../shared/trees/idler.json) doesn't use the new curves.** This branch adds a capability, not a balance pass. Moving a live upgrade to a new curve changes the balance, and that should be tuned in the balance dev panel on its own. Candidates for later: an exponential repeatable that hits a wall too early might fit `power`, and a cheap "keep buying" sink might fit `logarithmic`.

## Decisions (blocking, decided here)

1. **Power formula: `base · (1 + n)^f`.** It gives `base` at level 0, like every other curve, and `f = 2` is quadratic.
   - Other options: `base + f·nᵏ` (additive with two parameters, which needs a second field); `base · nᵏ` (0 at level 0, so it needs an offset).
2. **Log formula: multiplicative, base 2, `base · (1 + f·log₂(1 + n))`.** The factor has no units ("each doubling adds `f` bases"), and it scales with `costFactor` like exponential.
   - Other options: additive `base + f·log₂(1 + n)` (`f` in currency, like linear's step); natural log or log₁₀ (the same shape with a different `f`; base 2 is the easiest to reason about).
3. **Table shape: `table` lists levels 1, 2, …; `baseCost` stays level 0.** Nothing is stored twice, and `baseCost` means the same thing in every entry.
   - Other options: `table` lists every level from 0 with no `baseCost` (cleaner in the file, but `baseCost` would become optional in the runtime type, and every reader would need a fallback); `table` holds multipliers of `baseCost` (keeps anchoring trivial but is not "hand-set prices").
4. **Past the end of the table: the last price repeats.** It's predictable, and it's what "hand-set" suggests: write more entries if you want more growth.
   - Other options: carry on the last step's ratio (geometric) or difference (linear), which grows forever but invents prices nobody wrote; treat the end as a purchase cap, which overlaps with `purchaseLimit` / `generatorLimit` and their raises.
5. **No table length rule against `purchaseLimit`.** Upgrade limits can be raised (`upgradeLimit` effects), so prices past the authored limit are reachable. A short table holds its last price.
   - Other options: require `table.length === purchaseLimit − 1` for a finite limit (catches a forgotten table after raising the limit, but rejects legitimate tables on raisable upgrades); reject only a table longer than the limit allows with raises (needs to know every raise at boot).
6. **Tables and generators both.** `CostEntry` is shared, and so is the evaluator. Splitting them would add a rule, not take one away.
7. **`scalingFactor` bends a table: each price's rise above the base `× sf`.** A table authored as a straight line then behaves exactly like `linear` under every factor and anchor. Every reshaping effect, attack and pact keeps working on table-priced items, and the anchor is a subtraction.
   - Other options: bend the step ratios (`ρ'ᵢ = 1 + (ρᵢ − 1)·sf`, which matches exponential for a geometric table, but rebasing then needs the authored base kept separately); make `scalingFactor` a no-op on tables and refuse a `generatorCost` with `scalingFactor` that names a table-priced generator at boot (but an enemy's or pact's stamped `scalingFactor` would then silently do nothing to those items).
8. **A table price may not fall (non-decreasing, ties allowed).** A falling price under an enemy's `scalingFactor > 1` would bend below the base and could reach zero or less.
   - Other options: strictly increasing (refuses flat stretches someone may want: "10, 10, 25"); allow anything and clamp at read time.
9. **Picking a curve in the editor resets the factor to that curve's default.** Factors don't carry meaning across curves (5 is a sane linear step and a huge exponential ratio).

## Open questions (not blocking)

- **Should a falling exponential (`0 < f < 1`) be refused** for repeatables, as a falling table is? Options: refuse in `costEntryProblem` (a format tightening; `idler.json` and `test.json` would need checking); leave it (today's behavior).
- **Should the cost readout say which curve an item uses?** Players only see the next price (and the preview's next few). Options: a "price grows ×1.15/level" line in the detail popup or the data panel; leave it to the numbers.
- **Cross-engine float drift.** `**` and `Math.log2` are not guaranteed bit-identical across JS engines. The client predicts in the browser and the server is Node, so a price that lands exactly on an integer boundary could floor differently. This was already true of `exponential`. Options: round to a fixed precision before flooring; accept the rare mispredict, which reconciliation fixes.
- **Editor table length.** A seeded table has 4 prices. Options: seed up to `purchaseLimit − 1` when the limit is finite; leave it at 4.

## Files

- `shared/src/types.ts`: `CostScaleType`; `CostEntry.table`.
- `shared/src/cost.ts`: `scaledCost`, `isFlatCost`, `applyCostFactors` for the new curves; new `costEntryProblem`, `rebaseCost`, `anchoredBaseCost`.
- `shared/src/generators.ts`: the anchor goes through `rebaseCost` / `anchoredBaseCost`.
- `shared/src/tree/schema.ts`: the new `scaleType` values and `table`; the entry rule; the one-shot rule names `table`.
- `shared/src/modes/index.ts`: `validateModeDefinition` runs the entry rule on upgrade and generator costs.
- `client/src/dev/editor/cost-scaling.ts` (new), `inspector.ts`, `views/generators.ts`, `model.ts`, `canvas.ts`, `dev.css`.
- `shared/test-trees/test.json`: the three curve fixtures.
- `docs/BALANCE.md`: a "Cost Curves for Repeatable Purchases" section with when to use each curve.

## Tests

- `shared/tests/cost-curves.test.ts` (new): every curve's prices, flatness, the entry rule's refusals, cost factors on each curve, rebase and anchor round trips, the three test-tree fixtures priced through `getUpgradeNextCost` (with an opponent's inflation on the table), and the file and code-built validation paths.
- `shared/tests/generators.test.ts`: forward-only anchoring on power, log and table curves; a table-priced generator's price, bulk cost, buy max over the held tail, and purchase.
- `client/tests/editor-model.test.ts`: `withCostScaling` (seeding), `parseCostTable` / `formatCostTable`, the new `setGeneratorField({ cost })`.
- `client/tests/editor-cost-scaling.dom.test.ts` (new): the inspector's menu, the box swap, seeding, writing a table, refusing a falling table, an unreadable list, a base above the first price and a zero factor (each under the row, with the tree unchanged), the disabled one-shot row, and the same control in the generators view.
