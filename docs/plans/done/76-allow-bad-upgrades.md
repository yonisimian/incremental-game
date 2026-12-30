# Allow bad upgrades (trade-off upgrades)

## Status: Done · 2026-12-29 · `feat/allow-bad-upgrades` · [#251](https://github.com/yonisimian/incremental-game/pull/251)

Grew from the board card _Allow bad upgrades_ (`gameplay/effects/`), which this plan replaces.

## Problem

Validation guarantees that every upgrade-hosted effect helps its owner. `baseModifier` is guarded `guardModifierValue('bonus')`, and `attackStat` by a per-stat direction table (`guardScaledStatValue`, [39 — attack stat value validation](../done/39-attack-stat-value-validation.md)). That rules out the trade-off upgrade, a common incremental-game pattern:

- a much stronger attack that takes longer to prepare (`attackStat power mult 3` + `attackStat prepareTime offset +2`);
- weaker generators that cost much less (`baseModifier g0 multiplicative 0.7` + `generatorCost g0 costFactor 0.4`).

Plan 39 rejected trade-offs on purpose: a sign typo (`0.5` typed into a `power` field) would otherwise load as a silent self-nerf. It sketched the way out: an explicit opt-in on the ref. This plan builds that.

## Approach

### 1. A strict `drawback` flag on each ref

Five effects take an optional `drawback: boolean`: `baseModifier`, `attackStat`, `batteryStat`, `generatorCost`, `upgradeCost`. It marks the ref as the cost half of a trade-off, and it is **strict both ways**:

| `drawback`      | accepted                                      | rejected           |
| --------------- | --------------------------------------------- | ------------------ |
| unset (default) | a value that helps the holder (today's rules) | a value that hurts |
| `true`          | a value that hurts the holder                 | a value that helps |

No-ops and broken values are rejected under either setting: the neutral point (`add 0`, `mult 1`), `mult ≤ 0`, a multiplier-shaping `add ≤ -1`, `increased ≤ -1`, `|value| > 1e6`.

The flag is per ref, not per upgrade, so a trade-off upgrade has one unflagged ref (must help) and one flagged ref (must hurt), and a sign typo fails at boot on either side. Rejecting a flagged value that helps keeps the flag from going stale after a later edit. Each error says which way to move, and points at the flag when the value is a coherent move the other way ("— tick drawback for a value that hurts").

### Value or flag (decided: flag)

Deriving harm from the value alone (no flag) was the other option:

- By value: nothing to author and the marker can't disagree with the number, but a sign typo loads and plays. Only the editor's tint would show it, and hand-edited or agent-edited JSON never passes through the editor. In a diff, a trade-off and a typo look the same.
- By flag: keeps plan 39's guarantee at boot whatever edited the file, and the intent is visible in the JSON. The cost is one checkbox per trade-off (flipping a sign means ticking the box too), and the flag partly restates what the value says.

### 2. Guards

In [value-guard.ts](../../../shared/src/modifiers/value-guard.ts):

- **`guardHeldModifierValue(label)`** (`baseModifier`): intent `bonus`, or `debuff` when flagged. The `debuff` intent gains an `increased > -1` bound (`1 + Σ` reaches zero at `-1`), which holds for every other debuff caller too.
- **`guardScaledStatValue(label, directions, { rawAdd })`** (`attackStat`, `batteryStat`): reads `drawback` and flips the stat's direction. `rawAdd` judges an `add` by sign alone, for `batteryStat`, whose `add` lands in the stat's own unit: a `maxCharge add -5` drawback is legal, where the `add > -1` multiplier bound would reject it. `batteryStat` was unguarded until now; it gains `BATTERY_STAT_DIRECTION` (`factor`/`maxCharge`/`chargeRate` up, `drainRate` down).
- **`guardCostFactors(label, keys)`** (`generatorCost`, `upgradeCost`): each factor present must be `< 1`, or `> 1` when flagged, and at most `MAX_SCALED_STAT_VALUE`. Both accepted either side of `1` before, and now refuse `1` (a no-op), a self-markup without the flag, and a `generatorCost` that sets neither factor. The idler tree's refs are all discounts, so they still load. A ref whose factors point both ways gets a hint to split it into two refs, since no flag setting fits it.

The flag itself is one shared schema, `drawbackFlag`, so its doc lives in one place.

Left bonus-only: `pactProductionModifier` (a pact is a gift), the enemy-directed effects (a "harmful" debuff would buff the enemy), and the `gt(1)` multipliers. Each can take the flag later the same way.

### 3. Boot checks that meet new signs

In `validateModeDefinition` ([modes/index.ts](../../../shared/src/modes/index.ts)):

- The `attackStat` "negative `add` must not reach zero within the purchase limit" check already covers a shrinking `power` add.
- The offset floor check ("an offset at least as deep as the authored seconds floors them at one copy") covered `prepareTime` and `cooldown`. A drawback can now shorten `duration`, so the check is one table over all three.
- New: a drawback `increased` `baseModifier` must not zero its target within the purchase limit (`1 + value × limit ≤ 0`). `multiplicative` never reaches zero; `additive` subtracts from a rate that depends on live generator counts, so boot can't judge it.
- New: a `batteryStat` ref must not, on its own, clamp its stat to its floor within the purchase limit (one copy on a perk), judged against `BATTERY_DEFAULTS`. A negative `add` reaches any floor; a `mult` only reaches a floor above zero (`factor`'s `1`), since `maxCharge`'s epsilon floor is a divide-by-zero guard.
- New (`validateTradeOffs`): an upgrade or perk must not hold a bonus and a drawback on the same lever: the same effect type, the same non-numeric params (target, stat, `op` or `stage`) and the same numeric param. A lever is one arithmetic bucket: refs in it sum or compound, so the pair always nets to one ref (`+1` and `-1` on `r0` is nothing; `+2` and `-1` is a plain `+1`), and the trade-off is empty. A different op or stage is a different lever, since `(1 + a·n) × m^n` is no single ref; it's a real "more vs increased" trade-off that shifts with other sources. A real trade-off pulls a different lever: another op, stage, stat or factor.

Runtime was already safe: the pipeline floors each bucket and rate at `0`, and `collectAttackParams` / `collectBatteryParams` clamp to their floors.

Boot does **not** reject an upgrade whose effects are all drawbacks.

### 4. Editor

In [effects-editor.ts](../../../client/src/dev/editor/effects-editor.ts):

- The flag renders as a compact `Drawback` toggle in the block's header, not as a form row; it's hidden on effects that take no flag. Toggled on, it fills orange and so does the block's border. Hovering or focusing it explains the flag in one tooltip.
- Toggling mirrors the guarded numbers (a factor inverts, anything else negates: ×2 → ×0.5, +3 → -3), so the block keeps saving instead of erroring until the author redoes the sign. A mirror that is itself out of range (`increased +3` → `-3`, below the `-1` bound) is left as is, and the error line says why. It's the same `repairGuardedValue` the `attackStat` stat picker already uses.
- Toggled off, the flag is dropped, so `drawback: false` never lands in the tree file.

### 5. Game

`formatModifierValue` ([modifier-label.ts](../../../client/src/ui/modifier-label.ts)) hard-coded `+`, so a negative value read `+-3`; it's signed now. The upgrade popup's purchase preview already colors a worse row red, so a production drawback shows with no change.

## Decisions

- **Flag, strict both ways** (above).
- **No all-drawback check at boot.**
- **The `increased > -1` debuff bound applies to enemy debuffs too**, so `enemyProductionModifier` can no longer author a full production freeze as `increased -1`. No tree did.
- **No in-game trade-off marker** for now; revisit once a trade-off is authored and playtested. Until then the purchase preview shows production, click and generator-price drawbacks only, so an `attackStat`, `batteryStat` or `upgradeCost` drawback must be named in the upgrade's description. The editor's toggle tooltip says so.
- **`batteryStat` included.**
- **Bot and balance sim: nothing to do.** The bot follows fixed unlock chains and the sim strategies are authored queues, so a trade-off is bought only when listed or on one of those chains. The `C` buy-all hotkey was the one blind buyer, and [#250](https://github.com/yonisimian/incremental-game/pull/250) removes it.

## Tests

- [shared/tests/effects.test.ts](../../../shared/tests/effects.test.ts) — `drawback refs`: per effect, the flag takes the wrong direction and refuses the right one; no-ops and broken values fail either way (including a factor-less `generatorCost` and an implausible markup); every attack and battery stat flips; error hints point at the flag only for a coherent opposite, and a mixed-direction cost ref is told to split. Plus a drawback `baseModifier` compounding with the owned count.
- [shared/tests/flavor.test.ts](../../../shared/tests/flavor.test.ts) — a trade-off upgrade loads; a drawback `power` add, `duration` offset and `increased` modifier each throw past their limit and load inside it; a multiplicative drawback loads at any limit; a bonus and a drawback on one lever throw, on different levers (including one attack stat through `mult` and `add`) load; a `batteryStat` that clamps to its floor within the limit throws, and a `mult` decaying toward a zero floor loads unlimited.
- [shared/tests/highlight-battery.test.ts](../../../shared/tests/highlight-battery.test.ts) — the clamp cases now reach the floors through legal (flagged) refs, since `mult 0` and `mult -2` no longer parse.
- [client/tests/editor-effect-drawback.dom.test.ts](../../../client/tests/editor-effect-drawback.dom.test.ts) — the toggle and class, the toggle hidden where no flag applies, mirroring on and off, no `drawback: false` saved.
- [client/tests/editor-effect-fields.test.ts](../../../client/tests/editor-effect-fields.test.ts) — no effect's default params are a drawback.
- [client/tests/modifier-label.test.ts](../../../client/tests/modifier-label.test.ts) — signed formatting.
