# Highlight UI

## Status: WIP · `feat/highlight-ui`

Grown from two board cards: [Fixed place for highlight and clicks](https://trello.com/c/IwFiWpWF) in Monday, and [Change the design](https://trello.com/c/122S49uP) in Highlight System. Both are deleted from the board; this plan holds them.

Two parts:

1. **Fixed order in the Play panel.** The click cards stay on top, and the highlight (with the battery) sits below them, whatever unlocks first. Small, and done first.
2. **A redesign of the highlight and the battery.** Move highlight selection out of the panel and onto the resources in the header, with the battery as a thin lantern meter on the header. This part is a design to agree on before building; its open questions are at the end.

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

## Part 2: redesign (to agree on)

### The idea

The card asks for the highlight UI to be "less appealing": less prominent than two big cards in the main panel. The highlight is a choice about a _resource_, and the resources already live in the header, so the choice moves there.

```text
 ┌────────────────────────────────────────┐
 │   🔎🪵 1,234          🍺 456            │   ← each resource is a button once the
 │   +12.0/s             +3.0/s           │     highlight unlocks; 🔎 marks the held one
 │ ▰▰▰▰▰▰▰▰▰▰▰▰▰▰▱▱▱▱▱▱▱▱▱▱▱▱▱▱▱▱▱  🪔     │   ← lantern meter, once the battery unlocks
 └────────────────────────────────────────┘
```

- **Before the highlight unlocks** the header is exactly as today, and not clickable.
- **Once it unlocks**, each header resource becomes a toggle button (`aria-pressed`). The held resource gets a 🔎 on its icon and an accent ring. Clicking or tapping a resource highlights it; clicking the held one releases it, as the cards do today. Tab keeps cycling, and a small `Tab` hint sits on the pill on desktop, like the panel's other hotkey hints.
- **The battery becomes a thin meter along the bottom of the header pill**, shown once the battery unlocks. It drains while something is highlighted and fills while nothing is. It is lit while charged (the battery factor applies) and dim when empty. The exact number moves to its tooltip and its `meter` role. The extrapolating animation in `battery-bar.ts` is kept as is; only where it mounts changes.
- **The Play panel keeps only the click cards.** With Part 1 in place, the highlight slot is simply removed.

### Why the header

- It is visible from every tab, so switching the highlight no longer needs the Play tab. The battery drains in the background, so seeing it from anywhere matters.
- The highlight multiplies a resource's production, and that resource's rate is right there. The effect of a switch shows where you clicked.
- It removes the duplicate balance: the selector cards repeat the header's amounts.

### Alternatives considered

- **A meter under the highlighted resource only.** It ties the battery to what it powers, but when nothing is highlighted (the battery is charging) the meter has nowhere to be. Rejected.
- **Keep the battery in the Play panel and move only the highlight.** The header stays cleaner, but the highlight would be split across two places, and the drain can't be watched from other tabs.

### Files

- [playing.ts](../../../client/src/ui/playing.ts): the resource bar moves to its own module, `client/src/ui/resource-bar.ts`, with render, bind and in-place update. Today it has no bindings and is only repainted by the counters, so the highlighted state, the click handlers and the meter all need a home.
- [battery-bar.ts](../../../client/src/ui/panels/battery-bar.ts): moves out of `panels/` (it is no longer a panel part). Its markup becomes the header meter; the anchor, prediction and rAF loop stay.
- [play-panel.ts](../../../client/src/ui/panels/play-panel.ts): loses the selector cards and the battery.
- [style.css](../../../client/src/style.css): the interactive resource items, the 🔎 marker, the meter; `.currency-card*` and `.battery-bar*` go.
- [hotkeys.ts](../../../client/src/ui/hotkeys.ts): no change; Tab already calls `toggleHighlight`.
- e2e: ACT-04 selects `#card-r1`; it moves to the header item.

### Tests

- DOM: header items are plain before the unlock and buttons after it; a click sends `toggleHighlight`; the held item is marked; the meter appears with the battery and leaves without it.
- The battery's pure logic tests (`battery-bar.test.ts`) move with the module, unchanged.
- e2e: ACT-04 on the new selector; the accessibility check already covers the playing screen.

### Open questions

1. **Battery placement:** the meter on the header pill (recommended), or keep it in the Play panel?
2. **The highlight factor:** show it (e.g. `×2`) next to the held resource's rate, or leave the rate to speak for itself? The rate already includes it.
3. **Touch:** the header items need a tap target of about 44 px. Grow the pill on touch screens, or accept a slightly taller header everywhere?
4. **Shipping:** Part 1 as its own small PR now, and Part 2 once this design is agreed? Or both in one PR?
