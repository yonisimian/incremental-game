# Conditional effects

## Status: WIP · `feat/conditional-modifier`, stacked on `feat/milestone-types` · [#267](https://github.com/yonisimian/incremental-game/pull/267)

Grows from the board card _Conditional Modifier_ (deleted in this branch): "if some condition happens, get a bonus; otherwise get another effect, good or bad". It reuses the condition model of [Milestones](milestones.md), so that branch merges first.

Every decision below was made without review, at the user's request. Each lists the options that were not taken, so it can be changed later.

## Problem

An upgrade's effects are always on. A designer can't write "with 100 generators, more ale" or "above 1,000 wood a second, more ale, otherwise less".

## Approach

One new effect, `conditional`, wraps ordinary effects:

```json
{
  "type": "conditional",
  "condition": { "type": "generators", "count": 100 },
  "then": [{ "type": "baseModifier", "stage": "additive", "field": "r1", "value": 5 }],
  "otherwise": [
    {
      "type": "baseModifier",
      "stage": "multiplicative",
      "field": "r1",
      "value": 0.5,
      "drawback": true
    }
  ]
}
```

- **The card's own suggestion.** The condition is its own thing (`shared/src/conditions.ts`), shared with milestones, and the effects inside are the regular ones, unchanged.
- **Conditions:** everything a milestone can ask for (earned, generators, upgrades, clicks, attacks, generators or upgrades bought), plus three live ones: `holding` a resource, `production` per second, and `peakCps`.
- **Live, both ways.** The branch in force is judged on the current state each time effects are read. It switches back the moment the condition stops holding.
- **Hosts:** the mode, an upgrade, a perk or a milestone's reward. A branch takes only effects whose collector looks inside a conditional (the `'conditional'` host) and that may sit on the outer host too. Boot validation rejects the rest rather than let them do nothing.
- **Validation** treats a branch effect as if it sat where the conditional sits: the same field checks, limits and `drawback` rule.
- **Data panel:** Live bonuses lists each conditional held, with what it asks for and whether that holds now.
- **Editor:** the effects editor gets a form with a condition row and one effects list per branch. The milestones view uses the same condition row. Renames and removals follow into conditions and branches.

`idler.json` doesn't use it: this adds the option, and placing it is a balance decision. The test tree gets an island, "Conditions", with five upgrades.

## Decisions (blocking, decided here)

1. **An effect that wraps effects, not a condition on every effect.**
   - Other options: an optional `condition` on any effect ref (shorter for the simple case, but "otherwise" needs a second, negated ref, and every collector must check it).
2. **No latch.** The bonus comes and goes with the condition.
   - Other options: once met, held for the round (that's a milestone); a grace period before it switches off.
3. **A `production` condition ignores every conditional's bonus.** While a rate is measured, all conditionals are switched off. So "above 1,000 wood, half the wood" can't flicker on and off, and two conditionals can't depend on each other's order.
   - Other options: count them and accept flicker; use last tick's rate (the client and server could disagree).
4. **`production` is the player's own rate**, before enemy debuffs and pact bonuses.
   - Other options: the rate actually paid. The client only learns those bonuses from the server, so its prediction would lag.
5. **"CPS higher than 12" reads the peak CPS**, the one click rate both sides already keep. Once reached it stays reached.
   - Other options: the live click rate. It needs a synced click window in the player state, and the bonus would blink with every pause.
6. **Milestones refuse the three live conditions** (`holding`, `production`, `peakCps`). For the first two, a ready card could turn unclaimable. `peakCps` never drops, so it could be allowed later.
7. **A branch can't bend a generator's cost curve** (`scalingFactor`). A curve change applies forward from a purchase, and a condition flips without one. `costFactor` is allowed.

## Open questions (not blocking)

- **Combined conditions** ("100 generators _and_ 12 CPS"). Options: nested `all` / `any` conditions; leave it, since two upgrades cover many cases.
- **"Below" conditions.** `otherwise` already covers them, but a conditional needs a `then` effect. Options: let `then` be empty when `otherwise` isn't; add a `below` flag.
- **Should the upgrade card show the live state?** Options: a met or not met mark on the card and in the detail popup; keep it in the data panel only.
- **Showing progress.** `collectHeldConditionals` returns it, but the panel only shows met or not met. Options: add "2 / 3"; leave it.

## Files

- `shared/src/conditions.ts` (new): schemas, progress, the branch in force. `shared/src/milestones.ts` reads through it.
- `shared/src/effects/seed/conditional.ts` (new), `effects/registry.ts`, `effects/types.ts`: the effect, the walk that looks inside it, and the `'conditional'` host on the effects that allow it.
- `shared/src/modes/index.ts`: validation, the production measure, `collectHeldConditionals`.
- `client/src/dev/editor/`: `effects-editor.ts`, `views/condition.ts` (new), `views/milestones.ts`, `model.ts`.
- `client/src/ui/condition-text.ts` (new): a condition in words, for the milestone cards and the data panel.

## Tests

- `shared/tests/conditions.test.ts` (new): every condition, both branches, no latch, the production measure, perks and milestones, the simulator, and each boot rejection.
- `client/tests/editor-conditional.dom.test.ts` (new): the form's edits and refusals.
- `client/tests/data-panel.dom.test.ts`: the live row.
