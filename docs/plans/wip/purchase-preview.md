# Purchase preview

## Status: In progress · feat/purchase-preview · [#197](https://github.com/yonisimian/incremental-game/pull/197)

Steps 1–3 are built. Where the build differs from the plan below:

- **Rows follow the layer the purchase moves.** After review, the popup
  stopped always showing Base + Total. Rows run from where the bonus lands
  down to Total, which is always the last row:
  - A **base** boost shows Base, then Total.
  - A **resource-wide** boost (global multiplier, highlight) shows Total only.
    Its share of base is noise.
  - A **generator** boost (or a generator buy) shows a row for each generator
    whose own output moves, then all generators together, then Total. The
    all-generators row is dropped when it would repeat a lone generator's row.
  - Detection compares the raw layers: the base-producer layer
    (`base.add · base.mult`) and each generator's own output. The figures
    shown are the delivered ones from `computeRateBreakdown`. That way a
    global multiplier isn't mistaken for a base boost, but the numbers still
    match the data panel.
- **The gains sit in the card's buy buttons.** After review, the gain moved
  from a `next:` figure on the rate line into the buttons:
  - Buy 1 shows what one copy adds (`+0.5 🪵/s`).
  - Buy max shows what all of its copies add together.
  - A button that can't buy (locked, attack-locked, or Buy max with fewer than
    two affordable) shows no gain, but keeps the blank line so the cards below
    don't shift when a lock lands.
  - A disabled button dims only its label, so the gain stays readable on a
    generator the player is saving for.
- **The cards use a batch helper.** `generatorGains` takes a list of
  (generator, count) queries and runs the "before" pipeline once for all of
  them. A test checks it against `previewPurchase`. The panel updates on every
  state change, so one full preview per button each time was wasteful.
- **Card figures are painted in place.** The markup the panel diffs leaves the
  rate and gain text blank. On update the live figures are written into the
  existing spans, so a rate that moves every tick (battery, time clocks)
  doesn't rebuild the buttons and swallow a tap. `render` puts the figures in
  its markup directly, so the first paint is right and there are no DOM
  lookups.
- **State is cloned with `structuredClone`.** `clonePlayerState` stays in the
  client, because the preview needs no special fields.
- **A previewed upgrade is dated like a real buy** (`recordPurchaseTime`). A
  time clock then previews as worth 0 right now, which is true but says
  little. The phase 2 rows can cover clocks too.
- **The percentage** shows on Total and Per click only, the figures that
  compare across upgrades. Every other row shows its plain delta (`+3`), taken
  from the figures as shown so it adds up with them. Both
  are green when the change helps and red when it hurts.
- **Rates keep two significant figures below 1** (`0.03`), so a small gain
  never reads as `+0`.
- **Generator cost cuts got their row early** (from phase 2): the price of the
  next 10 copies, before and after (`🪓 Woodcutter, next 10  520 → 468 🍺 -10%`).
  Ten copies, not one, because a curve-only cut leaves the next copy's price
  alone. Without the row, cost upgrades showed nothing next to production
  upgrades showing green figures.

---

## Problem

An upgrade's description says what it does ("×1.5 base production"), not what
it's worth to you right now. To compare two upgrades, or an upgrade with one
more generator, a player has to do the pipeline math in their head: whether a
×1.5 on base beats +2 per generator depends on how much of their income comes
from base and how much from generators. Nobody does that mid-race.

## Goal

When a player looks at something they could buy, show what it would change,
in their own current numbers:

```text
🪵 Base    10 → 15 /s
🪵 Total   40 → 45 /s
```

---

## Approach: what-if, not per-effect math

Don't teach each effect to describe its own delta. Instead, copy the player
state, grant the level (or the generator), run the same pipeline the header
runs, and diff it against the current figures.

- **It works for every effect.** Synergies, banks, time-scaling, owned-count
  compounding, `allResources`/`allGenerators` fan-out, and effects added later
  all work, because the preview is the real pipeline. Nothing per effect to
  keep in sync.
- **It matches the header.** Before and after both include
  `externalModifiers` (enemy debuffs + pact bonuses), so the "before" number
  is exactly what the header shows and the "after" is what it will show.
- **The building blocks exist.** `computeRateBreakdown` already splits each
  rate into `base` / `generators` / `total`. `grantUpgradeLevel` and the
  generator-grant path already mutate a state. `clonePlayerState` exists in
  the client.

### Shared helper

New `shared/src/purchase-preview.ts`:

```ts
type Purchase = { kind: 'upgrade'; id: string } | { kind: 'generator'; id: string; count?: number }

interface StatChange {
  before: number
  after: number
}

interface PurchasePreview {
  /** Per resource; only resources where something changed. */
  resources: Record<string, { base?: StatChange; total: StatChange }>
  /** Per-click income, when it changed and clicks are enabled. */
  click?: StatChange
}

function previewPurchase(
  state: Readonly<PlayerState>,
  mode: ModeDefinition,
  purchase: Purchase,
  external: readonly Modifier[] = [],
): PurchasePreview
```

- Clone the state, apply **the grant only**: `grantUpgradeLevel`, or add
  generator copies. **Don't deduct the cost.** The question is "what does
  this add", not "where will I be after paying". Deducting would also make a
  bank-style effect (which scales with the stockpile) show a misleading drop.
  This is a deliberate choice; see open questions.
- Run `computeRateBreakdown` and click income on both states, and keep only
  the stats whose value changed (a relative epsilon, so float noise doesn't
  show up as `40 → 40`).
- `base` is listed only when it changed. A generator buy or a generator
  multiplier moves only the total, so showing base would be noise.
- Pure and in shared, so the bot or the balance dev panel can use it later
  (for example, to rank upgrades by marginal income per cost).

`clonePlayerState` moves from `client/src/game.ts` to shared (or a slim clone
goes in the helper) so both sides clone state the same way.

---

## Where it shows

### 1. Upgrade detail popup (main target)

[upgrade-detail.ts](../../../client/src/ui/upgrade-detail.ts): add a small
"Effect" block between the description and the lock reason, one row per
changed stat:

```text
┌───────────────────────────────┐
│ 🪓  Sharper Axes              │
│ 🪵 120        1/3             │
│ ×1.5 base production          │
│ ───────────────────────────── │
│ 🪵 Base    10 → 15 /s         │
│ 🪵 Total   40 → 45 /s  +12%   │
│ ───────────────────────────── │
│        [ Buy ]  [ Cancel ]    │
└───────────────────────────────┘
```

- Shown whether or not the upgrade is affordable or unlocked: knowing what a
  locked upgrade is worth is part of planning. Hidden when it's maxed
  (nothing to add) and in the read-only pre-game tree reader (no live
  economy; the initial state would show meaningless zeros).
- Live: `updateUpgradeDetail` already runs every tick, so it recomputes the
  preview and patches the row text only when it changes (same no-flicker rule
  as the cost label). Two pipeline runs per tick for one open popup is cheap.
- No change → no block. A panel unlock or an attack unlock shows its
  description and nothing else. We don't print "no production change", which
  would read as "this upgrade is useless".
- Labels match the data panel: **Base**, **Total**, and **Click** for
  per-click income.

### 2. Generator cards

[generators-panel.ts](../../../client/src/ui/panels/generators-panel.ts): the
card's rate line shows `def.production.rate × owned`, the authored rate,
which ignores every bonus. Fix it and add the marginal figure:

```text
🌲 Lumber Mill                ×4
+38 🪵/s   next: +9.5 🪵/s
[ Buy 1 — 🪙 200 ]  [ Buy ×3 — 🪙 700 ]
```

- `next` is `total.after − total.before` from `previewPurchase` with
  `count: 1`. It's a delta, not a `→` pair, because the card is small and
  the header already shows the total.
- The current rate comes from `computeRateBreakdown().byGenerator`, which is
  already exact.
- Cost: the generators panel updates every tick, and a preview per card per
  tick is G × 2 pipeline runs. Fine for today's handful of generators.
  If profiling says otherwise, memoize on a cheap key (owned upgrades +
  generators + highlight + debuff identity).
- `GeneratorCardNums` gets an optional `nextRate`, so the dev editor's
  preview (which has no live state) keeps working without it.

### Out of scope for now

- **Hotkey buys**: no surface to show anything on.
- **Tree node hover tooltips**: mobile has no hover, and the popup is one tap
  away.
- **Attacks/pacts**: what an attack does to the _opponent_ needs their state,
  which only the server holds.

---

## Follow-up (phase 2): non-production stats

Some upgrades move a number that isn't income. The what-if pattern extends to
them by adding more `StatChange` fields, read from collectors that already
exist:

| Upgrade kind           | Row                   | Source                   |
| ---------------------- | --------------------- | ------------------------ |
| Highlight multiplier   | `Highlight ×2 → ×2.5` | `getHighlightMultiplier` |
| Battery (charge/drain) | `Battery 10s → 14s`   | `collectBatteryParams`   |
| Attack/pact slots      | `Attack slots 1 → 2`  | slot grants              |

Generator cost reductions were in this table; they shipped with phase 1.

Highlight matters most. If the player isn't highlighting the affected
resource right now, a highlight upgrade shows no income change, even though
it's one of the strongest buys. Phase 1 would show nothing for it. Phase 2
gives it its own row.

---

## Steps

1. **Shared helper + tests.** `previewPurchase` and the state clone, with unit
   tests in `shared/tests/purchase-preview.test.ts`:
   - the example from this doc: base 10, total 40, a ×1.5 base upgrade →
     base 10 → 15, total 40 → 45
   - a global (`r0`) multiplier moves base and total
   - a generator buy moves only the total, by the generator's effective
     output (bonuses included)
   - a click upgrade fills `click` only
   - a panel-unlock upgrade → empty preview
   - external debuffs apply to both sides (before = header figure)
   - cost isn't deducted: a stockpile-scaling effect doesn't drop
   - an `allGenerators` multiplier with no generators owned → empty
2. **Upgrade popup.** View model + markup + tick update; a
   `upgrade-detail.dom.test.ts` case for showing the block, the no-change
   hiding, and the read-only hiding.
3. **Generator cards.** Real current rate + `next:` delta; update the card
   test and the editor preview call site.
4. **Phase 2 rows** (separate PR): highlight first.

## Open questions

- **Percent next to the total?** `+12%` helps compare upgrades across a round
  where totals grow 100×. Proposed: show it on the Total row only.
- **Don't deduct the cost: right?** The alternative shows the real
  post-purchase state, but a stockpile-scaling effect would then preview
  negative. Proposed: grant only, as above.
- **Bulk buys.** Should "Buy ×N" also preview N copies? Cheap to add with
  `count`, but crowds the card. Proposed: no, not until someone asks.
