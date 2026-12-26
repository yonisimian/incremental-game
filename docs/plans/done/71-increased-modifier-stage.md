# `increased` modifier stage: percent bonuses that add up within a target

## Status: Done · 2026-12-26 · `feat/increased-modifier-stage` · [#242](https://github.com/yonisimian/incremental-game/pull/242) · moving the tree's other per-level ×-bonuses to `increased` is left to a balance pass

Grows from the board card _Pipeline v2 add categories_ (deleted in this branch).

---

## Problem

The pipeline has two stages. `additive` adds a flat amount, and `multiplicative` multiplies a factor into every other factor. Every percent bonus is therefore a true multiplier: ten levels of g2-mf (×1.1 on g1) give 1.1¹⁰ = ×2.59, and each further ×-bonus on g1 compounds on top. Growth compounds faster than intended, and there is no way to author a percent bonus that doesn't.

## Approach

Add a third stage, `increased`. It is the "increased vs more" split from games like Path of Exile.

- Its `value` is a fraction: `0.1` means +10%.
- Every `increased` modifier on the same target is **summed** into one bucket, and the bucket applies as a single factor `(1 + Σ)`.
- Buckets on different targets multiply each other, as do `multiplicative` modifiers. The target is the category: the g1 bucket, the r1 bucket and the click bucket are separate, so "add within a category, multiply across categories" comes from existing targets without declaring categories anywhere.
- Owned-count compounding is linear, like `additive`: an upgrade at level _n_ adds `value × n` to its bucket, so 10 levels of `increased 0.1` give ×2.0.
- The bucket factor is floored at 0, so production can't go negative. Bonus-only authoring makes the floor defensive rather than reachable.

Every accumulator becomes `add × (1 + inc) × mult`:

```text
generator  = (rate + add) × owned × (1 + inc) × mult
base layer = base.add × (1 + base.inc) × base.mult
r rate     = (base layer + Σ generators + global.add) × (1 + global.inc) × global.mult
click      = own.add × (1 + own.inc) × own.mult × incoming.mult + incoming.add
```

**One upgrade moved.** g2-mf (⚙️ Efficient Brewers, on g1) goes from `multiplicative 1.1` to `increased 0.1`: +10% per level, summed, so 10 levels give ×2.0 instead of ×2.59. The tree's other `multiplicative` upgrades are unchanged, and moving them is a later balance pass.

### Out of scope: debuffs

Enemy debuffs stay `additive` or `multiplicative`. Debuff scaling (`scaleDebuffValue`), `debuffedHighlightFactor`, the incoming click track and the data panel's debuff rows all assume two stages, and an `increased` debuff (one that shrinks the victim's own bucket) is a design question of its own. `enemyProductionModifier` gets its own stage enum without `increased`, so the schema rejects one at the trust boundary.

The highlight factor stays multiplicative-only, as boot validation already enforces for pacts.

## Changes

### Shared

| File | Change |
| --- | --- |
| `modifiers/types.ts` | Add `'increased'` to `MODIFIER_STAGES`. Add `DEBUFF_STAGES = ['additive', 'multiplicative']` for debuff schemas. Add `inc` to `LayerAccumulator`, and update the doc comments on `Modifier.value`, `ResourceLayers` and `ClickLayers`. |
| `modifiers/pipeline.ts` | `computeIncome` routes `increased` to `layer.inc += value`. `finalizeRate` and `computeClickIncome` use the formula above. Add a `layerFactor` helper (`(1 + inc floored) × mult`) so the three call sites agree. |
| `modifiers/value-guard.ts` | `isMeaningfulModifierValue` and `constraintPhrase`: an `increased` bonus must be `> 0`. `scaleDebuffValue` keeps taking only debuff stages. |
| `modes/index.ts` | The per-generator `GeneratorAccumulator` is replaced by the pipeline's `LayerAccumulator`, filled by the same exported `accumulate` and read by `layerFactor`, so generators and resource layers share one stacking rule. `routeBaseModifier` compounds `increased` linearly. `GeneratorOutput` exposes `increased` and folds it into `effective`. `debuffedHighlightFactor` now treats only `multiplicative` as a factor. `getHighlightMultiplier` is unchanged: it only reads `multiplicative` outputs, and `highlightMultiplier` always emits that stage. |
| `effects/seed/time-scaled-modifier.ts`, `relative-modifier.ts` | Build the modifier with a new `bonusModifier` helper in `pipeline.ts` (`1 + bonus` for `multiplicative`, the bare bonus otherwise), so `increased` gets the bare fraction, as `additive` does. |
| `pacts.ts` (`resolveMirroredModifier`) | Same helper. |
| `effects/seed/enemy-production-modifier.ts` | Use `DEBUFF_STAGES`. |
| `match-log.ts` | Unchanged: `MODIFIER_STAGES` is a superset of what it logs. |

`baseModifier`, `pactProductionModifier` and `mirrorStatModifier` pick up `increased` from `MODIFIER_STAGES` with no code change. The editor's stage dropdown reads the zod enum, so it offers `increased` automatically.

### Client

| File | Change |
| --- | --- |
| `ui/panels/data-panel.ts` | `formatModifierValue` shows `increased` as `+10%`. `generatorDetail` adds an `inc +X%` part, shown only when non-zero so existing rows don't change. |
| `ui/pact-worth.ts` | `increased` reads as `+X%`. As written, the ternary would treat it as additive. |

### Docs

- `docs/DESIGN.md` › Modifier Pipeline: describe the three stages and the formula.
- `docs/BALANCE.md`: one note on `increased` vs `multiplicative` growth (linear vs compounding in levels).
- `CLAUDE.md`: the pipeline paragraph mentions additive and multiplicative stages; add `increased`.

## Complexity check

- **New stage:** the change itself. The stage list was designed to grow (`MODIFIER_STAGES` is the single source of truth), and every two-way ternary over `stage` is listed above. None is left to silently treat `increased` as multiplicative.
- **New `DEBUFF_STAGES` enum:** a second list next to the first, justified because the debuff paths are two-stage by design. The alternative, a superRefine rejecting `increased` on one schema, hides the constraint from the editor's dropdown.
- **No named groups:** targets already act as categories. An optional `group` field on top of `increased` stays possible later if one target needs two buckets (say, upgrades vs perks), and nothing here needs it now.

## Tests

- `shared/tests/pipeline.test.ts`:
  - `increased` modifiers on one target sum (`0.1 + 0.2` → ×1.3, not ×1.32).
  - An `increased` bucket and a `multiplicative` factor multiply.
  - Buckets on `bK`, `rK` and `clickIncome` are independent.
  - The floor at 0 holds.
- Modes / `collectModifiers` tests:
  - A generator-targeted `increased` baseModifier at owned _n_ adds `value × n`.
  - An `allGenerators` sentinel fans `increased` out per generator.
  - `collectGeneratorOutputs` reports `increased`, and `effective` reconciles with the parts.
- Effect tests: `timeScaledModifier`, `relativeModifier` and mirrored pact modifiers emit the bare fraction for `increased`. `baseModifier` rejects `increased ≤ 0`. `enemyProductionModifier` rejects `increased`.
- Client DOM tests: the data panel's live-bonus and generator rows, and `pactWorthText`, render `increased` as a percentage.

## Open questions

- **Name:** `increased` is used here, with fractional values. If it reads poorly in the editor, the rename is one string.
- **Rebalance:** which other tree upgrades move to `increased` (the remaining per-level ×-bonuses are the obvious candidates). That's a follow-up branch.
