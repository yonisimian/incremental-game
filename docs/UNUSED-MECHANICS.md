# Unused mechanics

Mechanics that are built, validated and tested, but that no shipped tree in [shared/trees/](../shared/trees/) uses yet. The test-only [test tree](../shared/test-trees/test.json) doesn't count. Each one is ready for tree design to pick up: turning it on is authoring, not engineering, unless the row says otherwise.

Not here: ideas nobody has built (those are `kind: idea` cards in [the board](board/README.md)), and anything a player can already meet in a match (that belongs in the [player manual](MANUAL.md)).

## Keeping this list true

- A PR that builds a mechanic no shipped tree uses adds a row.
- A PR that puts a mechanic into a shipped tree deletes its row.
- [unused-mechanics.test.ts](../shared/tests/unused-mechanics.test.ts) checks the effects: the effect names in backticks in the Mechanic column must be exactly the registered effects that no tree in `shared/trees/` uses. So that column names an effect only when the row is about it.

Tree fields and effect params (`limit`, `slotCost`, `drawback`, …) have no such check: look for them in the tree when you review this list.

## The list

Checked against [idler.json](../shared/trees/idler.json) on 2026-12-31.

| Mechanic | What it does | To use it | Where it came from |
| --- | --- | --- | --- |
| Generator limits (`generatorLimit`) | A generator's `limit` caps how many copies a player may hold. The `generatorLimit` effect raises the cap per owned level. | Set `limit` on a generator, then put a `generatorLimit` effect on an upgrade. The effect does nothing on an uncapped generator. | [Plan](plans/done/63-generator-limits.md), [#211](https://github.com/yonisimian/incremental-game/pull/211) |
| Upgrade limit raise (`upgradeLimit`) | The `upgradeLimit` effect lets another upgrade be bought `value × owned` more times than its `purchaseLimit`. | Put an `upgradeLimit` effect on an upgrade. Open issue: [raising a one-shot upgrade](board/gameplay/effects/raising-a-one-shot-upgrade.md). | [Plan](plans/done/64-upgrade-limit-raise.md), [#209](https://github.com/yonisimian/incremental-game/pull/209) |
| Attack stat upgrades (`attackStat`) | The `attackStat` effect moves one of your attacks' `power`, `prepareCost`, `prepareTime`, `duration`, `cooldown` or `stealth` (its stealth points) with `add`, `mult` or `offset`. Stealth points and perception themselves are live; only raising them is not. | Put an `attackStat` effect on an upgrade. Open issue: [the additive issue](board/gameplay/effects/attack-stat-effect-the-additive-issue.md). | [Plan](plans/done/36-attack-stat-upgrades.md), [#137](https://github.com/yonisimian/incremental-game/pull/137); `stealth` stat: [plan](plans/done/77-perception-stealth-points.md), [#258](https://github.com/yonisimian/incremental-game/pull/258) |
| Enemy cost inflation (`enemyCostModifier`) | The `enemyCostModifier` effect on an attack makes the opponent's upgrades or generators cost more (`costFactor`) or scale faster (`scalingFactor`), while a passive attack is held or during an active attack's window. | Put an `enemyCostModifier` effect on an attack. | [Plan](plans/done/33-enemy-cost-inflation.md), [#143](https://github.com/yonisimian/incremental-game/pull/143) |
| Slot cost | An attack's or pact's `slotCost` is how many of its kind's slots it takes (default 1). | Set `slotCost` on an attack or pact. | [Plan](plans/done/50-slot-cost.md), [#169](https://github.com/yonisimian/incremental-game/pull/169) |
| Trade-off upgrades | The `drawback` flag lets an effect hurt its holder, so one upgrade can pair a gain with a cost. Accepted by `baseModifier`, `generatorCost`, `upgradeCost`, `batteryStat` and `attackStat`. | Add an upgrade with one helping effect and one flagged `drawback: true`. | [Plan](plans/done/76-allow-bad-upgrades.md), [#251](https://github.com/yonisimian/incremental-game/pull/251) |
| Multiple flavors | A mode's `flavors` is a list, and `getModeFlavor(mode, flavorId)` in [flavor.ts](../shared/src/flavor.ts) picks one, so two players could see different themes in one match. | Not authoring only: add a second flavor to a tree, **and** build a picker and pass its id, since nothing passes a `flavorId` today. | [Plan](plans/done/01-theme-flavor.md); list form in [#50](https://github.com/yonisimian/incremental-game/pull/50) |
| Choice labels | `choiceLabel` on an upgrade in a choice group. The editor writes it, but no game UI shows it. | Not authoring only: set it in the tree, **and** render it in the tree panel. | [Plan](plans/done/12-choice-upgrades.md), [#27](https://github.com/yonisimian/incremental-game/pull/27) |
