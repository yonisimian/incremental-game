# Highlight UI

## Status: WIP · `feat/highlight-ui` · [#213](https://github.com/yonisimian/incremental-game/pull/213)

Grown from two board cards: [Fixed place for highlight and clicks](https://trello.com/c/IwFiWpWF) in Monday, and [Change the design](https://trello.com/c/122S49uP) in Highlight System. Both are deleted from the board; this plan holds them.

Three parts:

1. **Fixed order in the Play panel.** The click cards stay on top, and the highlight (with the battery) sits below them, whatever unlocks first. Small, and done first.
2. **A redesign of the highlight and the battery.** The two selector cards and the separate battery bar become one compact row under the click cards: a round button on the left showing what is highlighted, which switches on click, and the battery meter to its right. The header is not touched.
3. **One click button.** The two click cards become one click button for the chosen resource, with a small button per resource on its left to choose it.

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
   ╭────╮
   │ 🪵 │  ×2  ▰▰▰▰▰▰▰▰▰▰▰▱▱▱▱▱▱▱▱▱  🪔     ← highlight button, multiplier, battery meter
   ╰────╯
```

- **The button** is round, on the left, and shows the icon of the highlighted resource. Each click moves to the next of three modes: 🪵 Wood, 🍺 Ale, and released (nothing highlighted). That is the same cycle Tab already runs (each resource, then released), so the mouse and the key agree. The button carries the `Tab` hint on desktop, like the click cards' `Space`.
- **Released** dims the button. It shows 🔎 before the battery unlocks, and the lantern 🪔 after, since releasing is then what charges it.
- **The multiplier** sits between the button and the meter, e.g. `×2`: the same figure as the data panel's (the highlight's factor with the lantern's share, red when an incoming debuff holds it down), and a dimmed `×1` while released.
- **The battery meter** sits to the right of the button and fills the rest of the row, once the battery unlocks. It drains while something is highlighted and fills while nothing is. It turns red at the edge when empty. The time left (or to full) is its tooltip and its `meter` value, rather than text beside it. The extrapolating animation in [battery-bar.ts](../../../client/src/ui/panels/battery-bar.ts) is kept; only its markup changes.
- **Before the battery unlocks**, the row is just the button. **Before the highlight unlocks**, there is no row, as today.
- **Accessibility:** the button's label names the state and the action, e.g. "Highlighting Wood. Switch to Ale". A switch is announced through the label change.

The header stays exactly as it is.

### Why this shape

- One control instead of two cards: the highlight stops competing with the click cards for attention, which is what the card asks.
- It drops the balances the selector cards repeat from the header.
- The battery sits next to the thing that drains it, in one row, instead of a separate bar above.
- With more than two resources, the button keeps working (the cycle grows); only the number of clicks to reach one changes.

### Files

- [play-panel.ts](../../../client/src/ui/panels/play-panel.ts): the highlight slot renders the row (button + meter) instead of the selector cards and the bar; clicking the button calls a new `cycleHighlight()`.
- [game.ts](../../../client/src/game.ts): `cycleHighlight()`, the "next mode" step that Tab uses today, moved out of [hotkeys.ts](../../../client/src/ui/hotkeys.ts) so the key and the button share it.
- [battery-bar.ts](../../../client/src/ui/panels/battery-bar.ts): new markup for the meter (the 🪔 moves to its end, the number to its tooltip); the anchor, prediction and rAF loop stay.
- [style.css](../../../client/src/style.css): the row, the round button and its released state, the meter; `.currency-card*` and the old `.battery-bar*` layout go.
- e2e: ACT-04 checks `#card-r1` for the highlighted class; it moves to the button showing 🍺.

### Tests

- Unit: `cycleHighlight` steps r0 → r1 → released → r0, and is a no-op while the highlight is locked.
- DOM: the button shows the highlighted resource's icon, and the dimmed 🔎 when released; a click cycles; the meter appears with the battery and leaves without it.
- The battery's pure logic tests ([battery-bar.test.ts](../../../client/tests/battery-bar.test.ts)) stay as they are.
- e2e: ACT-04 on the button.

### Decisions

- Released shows a dimmed 🔎, and a dimmed 🪔 once the battery is unlocked.
- The multiplier sits between the button and the meter.
- Both parts ship in one PR.

## Part 3: one click button

### The idea

The two click cards become one row, built like the highlight row under it:

```text
 ╭────╮ ┌──────────────────────────┐
 │ 🪵 │ │            🪵            │  ← resource buttons (chosen one lit), click button
 │ 🍺 │ │           Wood           │
 ╰────╯ └──────────────────────────┘
 ╭────╮
 │ 🪵 │  ×2  ▰▰▰▰▰▰▰▰▰▰▱▱▱▱▱▱▱▱▱  🪔     ← highlight row (Part 2)
 ╰────╯
```

- **The click button** fills the row and clicks the chosen resource, showing its icon and name. It keeps the click cards' raised look, the `Space` hint and the click effects.
- **The resource buttons** are a small stack on its left, one per resource, as wide as the highlight button so the two rows line up. The chosen one is lit and the others dimmed. Choosing is the same client-only click target that Z already cycles, so the mouse and the key agree; the stack carries the `Z` hint.
- With a single resource there is nothing to choose, so the stack is left out.
- **Titles:** each row has a small dimmed title above it on the left, "Clicking" and "Highlight", which comes and goes with its row.

### Files

- [game.ts](../../../client/src/game.ts): `setClickTarget(resource)`, which `cycleClickTarget` (Z) now goes through; the click effects anchor to the one click button.
- [play-panel.ts](../../../client/src/ui/panels/play-panel.ts): the click slot renders the row; the button calls `doClick()`, the resource buttons `setClickTarget`.
- [style.css](../../../client/src/style.css): the row and the resource buttons; `.click-cards` goes.
- e2e: `#click-btn-r0` becomes `#click-btn` (the default target is Wood); ACT-02 also chooses with a resource button.

### Tests

- Unit: `setClickTarget` chooses directly and ignores an unknown resource or a locked click.
- DOM: the resource buttons sit left of the click button; the button shows the chosen resource and follows a new one in place; the button clicks and the resource buttons choose.
- e2e: ACT-02 checks a click after choosing Wood with its resource button.
