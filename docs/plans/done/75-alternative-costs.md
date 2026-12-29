# Alternative costs: an upgrade payable more than one way

## Status: Done · 2026-12-29 · `feat/alternative-costs` · [#245](https://github.com/yonisimian/incremental-game/pull/245)

Grows from the board card _Or resource purchase_ (deleted in this branch).

---

## Problem

An upgrade has one cost. It may name several currencies (`{ r0: 100, r1: 100 }`), and then the player pays all of them. There is no way to say "400 wood, **or** 100 wood and 100 ale".

## Approach

An upgrade's `cost` becomes a list of **cost options**, each a currency map as `cost` is today. The player pays exactly one option in full. Most upgrades have one option.

```json
"cost": [
  { "r0": { "baseCost": 400 } },
  { "r0": { "baseCost": 100 }, "r1": { "baseCost": 100 } },
  { "r1": { "baseCost": 300 } }
]
```

One list rather than a `cost` plus an `altCosts` list: no option is stored apart from the others, so nothing needs a helper to put them back together, and the editor shows every option the same way. The price is a format change (see below) and an upgrade cost that no longer has the shape of a generator's, attack's or pact's cost, which stay single currency maps.

- **Every option scales with the upgrade's level.** Each currency in each option keeps its own `scaleType`/`scaleFactor`, as `cost` does today.
- **Cost factors apply to every option alike.** `upgradeCostFactors` (the player's discounts, the opponent's inflation, pact discounts) reshapes each option the same way.
- **Which option is charged travels with the buy.** The `buy` action gains `costOption?: number`, the option's index in `cost`. Absent means 0. The server charges exactly what the client predicted, and refuses the buy if that option isn't affordable, as it refuses any unaffordable buy today. An index past the last option is refused too.
- **The quick buy picks for the player.** The buy-all hotkey (`C`) pays the first affordable option, in list order, through one shared helper, `pickUpgradeCost(state, mode, def)`. The bot and the dev simulator use the same helper.
- **The detail popup lets the player choose.** An upgrade with several options shows each with its own Buy button, so a player can keep their wood by paying another way.

### Scope

Upgrades only. Generators stay single-currency: a sale refunds in the cost currency, and a copy bought one of several ways would need to remember how it was paid. Attack and pact activation costs could become option lists the same way later.

Two idler upgrades take options in this branch, so the mechanic shows up in play: Second Generation (`g3-g4`) costs 400 🪵 + 80 🍺 or 700 🪵, and Embargo (`unlock-embargo`) costs 150 🪵 + 50 🍺, 300 🪵 or 120 🍺. Each keeps its old price as the first option, so a quick buy pays what it did before whenever that is affordable. The tests stay on the test tree.

### Format change

The tree file `version` goes from 6 to 7, and every upgrade's `cost` in [shared/trees/](../../../shared/trees/) and [shared/test-trees/](../../../shared/test-trees/) is wrapped in a one-item list by a one-off script (not kept). Files are converted, not migrated, as for every format change.

## Changes

**shared**

- [types.ts](../../../shared/src/types.ts): `UpgradeDefinition.cost` becomes `readonly Readonly<Record<string, CostEntry>>[]`, at least one option. `PlayerAction.costOption?: number`, for `buy` only.
- [tree/schema.ts](../../../shared/src/tree/schema.ts): the upgrade node's `cost` becomes `z.array(CostSchema).min(1)`, and `CURRENT_TREE_VERSION` becomes 7. The one-shot rule (no scaling at `purchaseLimit: 1`) covers every option.
- [upgrade-costs.ts](../../../shared/src/upgrade-costs.ts):
  - `getUpgradeNextCost` gains a required `option: number`, so every caller says which option it prices (the same reasoning as its required `factors`).
  - New `pickUpgradeCost(state, mode, def, resources?)`: the index of the first affordable option, or `null` if none is. `resources` defaults to the player's stockpile; the bot passes the wallet it spends from within one turn.
  - `getCostCurrency` reads the first option, and its comment (which still says costs are single-currency) is corrected.
- [purchase-validation.ts](../../../shared/src/purchase-validation.ts): `purchaseBlockReason` takes an optional `option`. Given, it checks that option, and an index the upgrade doesn't have is `unknown`. Absent, it is `unaffordable` only when no option is affordable.
- [modes/index.ts](../../../shared/src/modes/index.ts):
  - `applyPurchase` takes the option and deducts it.
  - `validateModeDefinition` rejects an upgrade with no cost option (a mode built in code) and an option naming an unknown resource. Upgrade cost currencies weren't checked at all before. An empty option is allowed and free, as an empty cost was, since a new editor node starts with one.
- [match-log.ts](../../../shared/src/match-log.ts): the logged `buy` gains `costOption?: number`, so a replay charges the same option.
- [simulation/strategy.ts](../../../shared/src/simulation/strategy.ts) and [simulation/apply.ts](../../../shared/src/simulation/apply.ts): a strategy's `buy` gains the same optional `costOption`, because a replay turns logged actions straight into strategy actions. A buy that names an option pays it; one that doesn't pays through `pickUpgradeCost`. Existing strategy files stay valid.

**server**

- [match.ts](../../../server/src/match.ts): reads `action.costOption`, validates and applies with it, and logs it. Actions arrive unparsed, so anything but a non-negative integer is refused.
- [bot.ts](../../../server/src/bot.ts): buys through `pickUpgradeCost`.

**client**

- [game.ts](../../../client/src/game.ts): `doBuy(upgradeId, option?)`. Without an option it picks through `pickUpgradeCost`. The resolved option goes on the queued action (only when it isn't the first), on the predicted buy, and on the reconcile replay. The replay keeps its own deduction loop rather than calling `applyPurchase`, which also dates the purchase, a change this branch doesn't need.
- [ui/helpers.ts](../../../client/src/ui/helpers.ts): `formatUpgradeCost` lists every option, `400 🪵 or 100 🪵  100 🍺 or 300 🍺`, each with its own inflation/discount marker.
- [ui/upgrade-detail.ts](../../../client/src/ui/upgrade-detail.ts): with several options, one Buy button per option, its price above it, enabled when that option is affordable; the top line then drops the prices. A single option, a maxed or coming-soon upgrade and the read-only reader keep one price on the top line (and at most one plain Buy). The focus trap cycles through every button, and the button row wraps.
- [ui/hotkeys.ts](../../../client/src/ui/hotkeys.ts) and the dev strategies ([strategies.ts](../../../client/src/dev/strategies.ts)): sorting by price uses the first option.

**editor** ([inspector.ts](../../../client/src/dev/editor/inspector.ts), [model.ts](../../../client/src/dev/editor/model.ts))

- One block of cost rows (currency, cost, scaling, factor) per option. An "Add alternative cost" button appends a block, and every block but the last remaining one has a button to remove it. The one-shot normalization that strips scaling covers every block. A new node starts with one option.
- Renaming a resource renames it in every option, and `resourceReferences` still reports `upgrade '<id>' cost`.
- The canvas's node tooltip, which summarizes the cost, lists every option joined by "or".

## Tests

- shared:
  - `getUpgradeNextCost` prices each option with its own scaling and with cost factors.
  - `pickUpgradeCost` picks the first affordable option in order, and returns `null` when none is.
  - `purchaseBlockReason` with and without an option, and with an index the upgrade doesn't have.
  - `applyPurchase` deducts the chosen option.
  - Boot rejects an empty option or one naming an unknown resource. The schema rejects an empty `cost` list, a version-6 file, and scaling on a one-shot option.
  - A simulated buy pays the option it names, or the first affordable one when it names none, and waits on a named option the player can't afford.
  - The test tree ([test.json](../../../shared/test-trees/test.json)) gains `pay-any-way` in category `c8`, with three options: 400 r0 doubling per level, 100 r0 + 100 r1, and 300 r1 plus 50 per level. It stays out of `c0`, the trophy island, which UI tests expect to hold only the goal.
  - Every test that builds an upgrade inline wraps its cost in a list. The compiler finds them (about 40 files).
- server: a buy with `costOption` charges that option and is logged with it, an unaffordable or out-of-range option is refused, a buy naming no option pays the first and logs none, and the bot buys an upgrade it can only afford through an alternative. The match-log replay test buys `pay-any-way` through its second option, so a real match's log replays it exactly.
- client:
  - A quick buy pays the first affordable option and sends its index (none for the first); a named option is paid or refused; reconcile replays a `costOption` buy without flicker.
  - The popup's price label lists every option.
  - A DOM test of the detail popup: one Buy button per option, each enabled by its own affordability, each queueing the matching buy.
  - The editor adds, edits and removes alternative costs, and renaming a resource rewrites them.

## Decisions

- **Who chooses:** a quick buy pays the first affordable option, and the detail popup lets the player pick any.
- **How many:** a list, not a single alternative, and `cost` itself is the list rather than a `cost` plus an `altCosts` list.
- **Content:** the mechanic was planned to land without content, then two idler upgrades took options in this branch: `g3-g4` (two) and `unlock-embargo` (three). Other upgrades take them later in the editor.
