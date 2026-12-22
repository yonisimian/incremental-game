# Highlight UI

## Status: Done · 2026-12-21 · `feat/highlight-ui` · [#213](https://github.com/yonisimian/incremental-game/pull/213)

Grown from two board cards: [Fixed place for highlight and clicks](https://trello.com/c/IwFiWpWF) in Monday, and [Change the design](https://trello.com/c/122S49uP) in Highlight System. Both are deleted from the board; this plan holds them.

Two parts:

1. **Fixed order in the Play panel.** The click cards stay on top, and the highlight (with the battery) sits below them, whatever unlocks first. Small, and done first.
2. **A redesign of the highlight and the battery.** The two selector cards and the separate battery bar become one compact row under the click cards: a segmented switch (one segment per resource, then Off) with the battery meter under it. The header is not touched.

The click cards themselves stay as they are; turning them into one click button is its own plan, [Click button](../wip/click-button.md).

## Today

- The Play panel ([play-panel.ts](../../../client/src/ui/panels/play-panel.ts)) holds three blocks, each injected when its gate opens:
  - the battery ("lantern") bar, once the battery unlocks ([battery-bar.ts](../../../client/src/ui/panels/battery-bar.ts));
  - the highlight selector cards, one per resource with its balance, once the highlight unlocks;
  - the click cards, once clicking unlocks.
- `update()` inserts each block relative to its neighbours: the battery at the start, the selector cards after the battery (or at the start), the click cards after the selector cards (or at the end). So the order is battery, highlight, clicks. A player who unlocks clicking first sees the click cards jump down when the highlight unlocks above them, which is what the Monday card complains about.
- The header resource bar ([playing.ts](../../../client/src/ui/playing.ts), `renderResourceBar`) shows each resource's amount and rate. It is visible from every tab and is not interactive.
- Tab cycles the highlight through each resource and then "released" ([hotkeys.ts](../../../client/src/ui/hotkeys.ts)); clicking the held card releases it. The battery charges while nothing is highlighted and drains while something is ([30-highlight-battery.md](../done/30-highlight-battery.md)).

## Part 1: fixed order

### Approach

`renderIdlerContent` always renders two fixed slots, in order, inside `#play-content`:

```html
<div class="play-content" id="play-content">
  <div class="play-slot" id="play-click-slot"><!-- click cards --></div>
  <div class="play-slot" id="play-highlight-slot"><!-- battery bar, then selector cards --></div>
</div>
```

`update()` then fills a slot when its gate opens and empties it when the gate closes, instead of inserting next to whichever neighbour happens to exist. The order lives in the markup, so the three anchor fallbacks go away. The battery bar stays with the highlight it belongs to, at the top of the highlight slot.

An empty slot takes no space (`.play-slot:empty { display: none }`), so the panel looks the same as today until something unlocks.

### Files

- [play-panel.ts](../../../client/src/ui/panels/play-panel.ts): the two slots in `renderIdlerContent`; `update()` fills and empties them. No change to the blocks themselves, the bindings or the battery's animation.
- [style.css](../../../client/src/style.css): `.play-slot` (a column with the panel's gap) and its `:empty` rule.

### Tests

A new DOM test, `client/tests/play-panel.dom.test.ts`:

- clicks unlocked first, then the highlight: the click cards stay first and the selector cards come after;
- the highlight unlocked first, then clicks: the same order;
- the battery unlocking puts its bar at the top of the highlight slot, still below the click cards;
- a gate closing removes only its own block.

## Part 2: redesign

### The idea

The card asks for the highlight UI to be "less appealing": less prominent than two big cards, each repeating a balance the header already shows. The highlight becomes one small control in the slot Part 1 gives it, under the click cards:

```text
 ┌───────────────┐ ┌───────────────┐
 │      🪵       │ │      🍺       │      ← click cards (unchanged)
 │     Wood      │ │      Ale      │
 └───────────────┘ └───────────────┘
 ╭─────────────┬─────────────┬─────────────╮
 │ 🪵 Wood ×2  │   🍺 Ale    │  🪔 Charge  │   ← segmented switch
 ╰─────────────┴─────────────┴─────────────╯
  ▰▰▰▰▰▰▰▰▰▰▰▰▰▰▰▰▰▱▱▱▱▱▱▱▱▱▱▱▱▱▱▱▱▱▱▱▱▱   ← lantern meter
```

- **The switch** has one segment per resource, then a release segment. A click on a segment selects it directly; Tab still steps through the same order (each resource, then released). The switch carries the `Tab` hint on desktop.
- **The release segment** reads "Off" before the battery unlocks and "🪔 Charge" after, since releasing is then what charges the lantern. That names the trade-off: boost now, or charge for ×3 later.
- **The multiplier** shows inside the held segment, e.g. `×2`: the same figure as the data panel's (the highlight's factor with the lantern's share, red when an incoming debuff holds it down). Nothing is shown while released.
- **The battery meter** is a thin bar under the switch, once the battery unlocks. It drains while a resource is held and fills while Charge is. It turns red at the edge when empty. The time left (or to full) is its tooltip and its `meter` value. The extrapolating animation in [battery-bar.ts](../../../client/src/ui/panels/battery-bar.ts) is kept; only its markup changes.
- **Before the battery unlocks**, the row is just the switch. **Before the highlight unlocks**, there is no row, as today.
- **Accessibility:** the switch is a labelled group of buttons with `aria-pressed`.
- **Titles:** each row has a small dimmed title above it on the left, "Clicking" and "Highlight", which comes and goes with its row.

The header stays exactly as it is.

### Why this shape

- One control instead of two cards: the highlight stops competing with the click cards for attention, which is what the card asks.
- It drops the balances the selector cards repeat from the header.
- Every choice is visible and one click away. A round button that cycled through the modes was tried first: it hid the options and made Ale → Wood two clicks through "released".
- The battery sits under the thing that drains it, in one row, instead of a separate bar above.
- With more than two resources, the switch gains a segment each; at two it fits a 360 px screen.

### Files

- [play-panel.ts](../../../client/src/ui/panels/play-panel.ts): the highlight slot renders the row (switch + meter) instead of the selector cards and the bar; a segment calls `setHighlight` with its resource, or `null`.
- [game.ts](../../../client/src/game.ts): `cycleHighlight()`, the "next mode" step that Tab uses, moved out of [hotkeys.ts](../../../client/src/ui/hotkeys.ts).
- [battery-bar.ts](../../../client/src/ui/panels/battery-bar.ts): new markup for the meter (no icon, the number in its tooltip); the anchor, prediction and rAF loop stay.
- [style.css](../../../client/src/style.css): the row, the switch and its segments, the meter; `.currency-card*` and the old `.battery-bar*` layout go.
- e2e: ACT-04 checks `#card-r1` for the highlighted class; it moves to the Ale segment being pressed.

### Tests

- Unit: `cycleHighlight` steps r0 → r1 → released → r0, and is a no-op while the highlight is locked.
- DOM: the held segment is pressed and shows its multiplier; released presses Off; Off becomes 🪔 Charge with the battery; a segment click sets that mode; the meter appears with the battery and leaves without it.
- The battery's pure logic tests ([battery-bar.test.ts](../../../client/tests/battery-bar.test.ts)) stay as they are.
- e2e: ACT-04 and INPUT-06 on the segments.

### Decisions

- A segmented switch, not a cycling button (see above).
- The release segment is "Off", then "🪔 Charge" once the battery unlocks.
- The multiplier sits inside the held segment.
- Both parts ship in one PR.
