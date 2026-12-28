# `relativeModifier`: more sources, and steps

## Status: Done · 2026-12-28 · `feat/relative-modifier-steps` · [#244](https://github.com/yonisimian/incremental-game/pull/244) · no idler node uses the new sources or steps yet

Grows from the board card _Enhance Relative Modifier_ (deleted in this branch). The card's request for a friendlier editor form is dropped: it named nothing specific, and a new card will say what's wanted.

---

## Problem

`relativeModifier` reads one number from the player's state and turns it into a bonus: `source × factor`. Two gaps keep it from expressing "+10% for every 10 generators":

1. **It can't read generator counts or upgrade levels.** It reads resource stockpiles (`resource:r0`), peak CPS (`meta:peakCps`), and this round's sales (`sales:sold…`, `sales:refunded:…`). How many generators the player owns, and the level of an upgrade, aren't sources.
2. **It scales one unit at a time.** The bonus grows with every unit of the source. "Every 10 generators" needs it to jump once per full 10 and hold in between.

## Step 1: more sources

New source keys, added to `addressableSourcesFor` in [addressable.ts](../../../shared/src/effects/addressable.ts) and read by `readSourceValue`:

| Key              | Reads                                       | Label                    |
| ---------------- | ------------------------------------------- | ------------------------ |
| `generator:<id>` | copies of that generator owned now          | `g0 (owned)`             |
| `generators`     | copies of every generator owned now, summed | `Generators owned (all)` |
| `upgrade:<id>`   | that upgrade's level                        | `u3 (level)`             |

**Spelling.** These are the keys pacts already use for the same figures on the partner (`enemyStatKeysFor` in [enemy-stats.ts](../../../shared/src/effects/enemy-stats.ts)), which borrows them from the enemy-cost targets. One vocabulary per concept. `readEnemyStat` already counts them off a state through `parsePurchaseTarget`, so that counting moves into one helper in `addressable.ts` (`readEntityCount(state, key)`) that both readers call, rather than a second copy.

**Upgrade level and self-reference.** `upgrade:<id>` may name the upgrade that carries the effect. `relativeModifier` doesn't scale with the owning upgrade's level by itself, so `source: upgrade:<own id>` is how an author gets "+X per level" on a state-relative bonus. Nothing special is needed for it.

**Validation.** `validateModeDefinition` already checks `source` against `addressableSources(def)`, so new keys are accepted and typos rejected once the catalog lists them. `addressableSources` gains the mode's upgrade ids, and `addressableSourcesFor` gains an `upgradeIds` parameter.

**Editor** ([model.ts](../../../client/src/dev/editor/model.ts), [effects-editor.ts](../../../client/src/dev/editor/effects-editor.ts)):

- The source dropdown passes upgrade ids to `addressableSourcesFor`.
- `entityKeyParam` returns `'source'` for `relativeModifier`, so the existing entity-key code covers `upgrade:<id>` / `generator:<id>` sources: renaming an upgrade or generator rewrites them, deleting a generator is blocked while one names it, and deleting an upgrade drops the effect, as for every other effect that names an upgrade by key. `generatorReferences` and `renameGenerator` handle `relativeModifier` in their own branch, so that branch also calls the entity-key helpers.

## Step 2: steps

New param `step` (positive number). Like `factor`, it is required in the editor, which seeds it at `1`, and a ref that leaves it out parses as `1`:

```text
value = floor(source / step) × factor
```

`factor` becomes "per step": `source: generators, step: 10, factor: 0.1, stage: increased` is +10% for every 10 generators owned.

The source is always rounded down to whole steps, the default `1` included. Integer sources (counts, levels, copies sold) are unchanged. Fractional ones lose their fraction, which changes four idler upgrades slightly:

- The peak-CPS click upgrade pays +3 for a peak of 3.7, not +3.7.
- The two stockpile upgrades (`resource:r0` → `b0`, `resource:r1` → `b1`, `factor: 1e-5`) ignore the fraction of a unit held, which is too small to notice.
- The `sales:refunded:r1` upgrade ignores the fraction of a refund, which is also too small to notice.

The schema gets `step: z.number().gt(0).default(1)`, and `factor` changes from `.optional()` to `.default(1)` the same way, so the editor form shows both as required number fields without extra code and `apply` drops its `?? 1` fallback. The doc comment in [relative-modifier.ts](../../../shared/src/effects/seed/relative-modifier.ts) says what a step is and that the source is rounded down.

## Tests

Shared ([effects.test.ts](../../../shared/tests/effects.test.ts), on the `test` mode):

- Each new key reads the right number, and `generators` sums across generators.
- `upgrade:<own id>` grows with the carrying upgrade's level.
- `step` rounds down: 9 generators at `step: 10` give nothing, 10 give one step, 25 give two. An absent `step` behaves like `1` and drops a fractional source's fraction.
- Boot validation accepts each new key and rejects `upgrade:nope`.
- `readEnemyStat` still passes its tests after it moves onto the shared helper.

Client:

- [editor-effect-fields.test.ts](../../../client/tests/editor-effect-fields.test.ts): the source dropdown lists the new keys.
- [editor-effect-schema.test.ts](../../../client/tests/editor-effect-schema.test.ts): `factor` and `step` are required number fields seeded at `1`.
- [editor-model.test.ts](../../../client/tests/editor-model.test.ts): renaming an upgrade or generator rewrites `upgrade:` and `generator:` sources. Deleting a generator is blocked by one, and deleting an upgrade drops the effect.

## Out of scope

- **Purchased generators** (copies bought this round, sold ones included). Not needed now.
- **Whole-scope upgrade total (`upgrades`).** The key format and the counting already support it. It is left out until something needs it.
