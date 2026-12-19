# Header resource readout

## Status: Done (option 1; option 2 waits on player feedback) · 2026-12-19 · `fix/header-resource-readout` · [#199](https://github.com/yonisimian/incremental-game/pull/199)

---

## Problem

Players tap the wood and ale counts in the header, expecting them to earn
resources. Those counts are only a display. The click targets are the cards
in the Play panel just below.

```text
        YOU  vs  BOT
         2        40
      🪵 52   🍺 22          ← header readout (not clickable)

  ┌──────────┐ ┌──────────┐
  │    🪵    │ │    🍺    │   ← the real click targets
  │   WOOD   │ │   ALE    │
  └──────────┘ └──────────┘
```

- **Same icons, stacked.** The resource bar
  ([playing.ts](../../../client/src/ui/playing.ts), `renderResourceBar`) uses
  the same emoji as the click cards right below it, in the same left/right
  order, so it reads as a smaller copy of the buttons.
- **No container.** `.resource-bar` is bare bold emoji and numbers. Nothing
  separates it from the click cards, so it reads as part of the same group.
- **Genre habit.** In incremental games, the counter that ticks up is often
  the thing you tap.

## Options

1. **Make it look like a display.** Put the bar in a sunken tray (darker than
   the page, with an inset shadow, no border) instead of the raised, bordered
   style of the click cards. Make the emoji smaller than the number, and set
   `cursor: default` and `user-select: none` so nothing looks interactive.
   Mis-taps get less likely but can still happen. CSS plus one wrapper span.
2. **Turn a mis-tap into a hint.** Tapping a header resource switches to the
   Play tab (if needed) and pulses the matching click card. Players who tap the
   wrong place learn where the real target is right away, and nothing changes
   in the game itself. A click handler in `playing.ts` plus a CSS animation;
   `pulseClickButton` in `ui/vfx/` may already cover the pulse.
3. **Make the header a real click target.** It would work from every tab, so
   players could click while browsing the tree or other panels. That's a design
   and balance change, not a UI fix. Not recommended.
4. **Show amounts on the click cards and hide the header row on the Play tab.**
   Removes the repeated icons where the confusion happens. But the header
   shifts when switching tabs, and the header exists so amounts are visible
   everywhere. Not recommended.

Recommended: 1 now, then 2 if mis-taps continue. Option 2 overlaps with
[contextual hints](../future/contextual-hints.md); if that engine lands first,
add the hint there instead of a one-off handler.

Shipped alongside option 1, in
[#202](https://github.com/yonisimian/incremental-game/pull/202): each click's
`+N` popup flies from the card into the matching header counter, which bumps
on landing. It shows that the cards make resources and the header holds them.
Try it with players before reaching for option 2.

## Option 1: implementation

- [playing.ts](../../../client/src/ui/playing.ts): wrap each resource's emoji
  in `<span class="resource-icon">` so it can be sized apart from the number.
  The ids and `data-counter` attributes the counters and VFX use stay the same.
- [style.css](../../../client/src/style.css):
  - `.resource-bar`: a pill-shaped sunken tray (`rgba(0, 0, 0, 0.25)`
    background, inset shadow), `cursor: default`, `user-select: none`. It
    uses black with alpha rather than a theme variable, so it darkens whatever
    the mode's theme sets as the page color.
  - `.resource-icon`: smaller than the number, slightly faded.

No new fields, modules or coupling. `flashPurchase` still animates
`#resource-bar`'s text color, and the tray doesn't change that.

## Raised click cards

The other side of the same contrast: the click cards should look more like
buttons, so the sunken readout and the raised cards read as different things.

- [style.css](../../../client/src/style.css) `.click-card`: a lit top edge, a
  solid darker lip under the card (the accent mixed with black) and a soft
  drop shadow. `:active` pushes the card down onto its
  lip, replacing the old `scale(0.97)`.
- [vfx/index.ts](../../../client/src/ui/vfx/index.ts) `pulseClickButton`
  animates `box-shadow`, which would otherwise remove the lip for the length
  of every click pulse. The depth lives in the CSS variables
  `--click-card-depth` and `--click-card-depth-pressed`, and the keyframes put
  them under the glow; the press frame also sinks the card. The variables fall
  back to a transparent shadow for any other element the pulse might anchor
  to.

## Tests

Style changes don't have a unit test that can fail truthfully. The existing
`vfx.dom.test.ts` purchase-flash test and the e2e suites cover `#resource-bar`
and the counter ids. Check the result by eye with screenshots at phone and
desktop sizes.

## Open questions

- Is option 1 enough, with the #202 popup flight, or does option 2 also need
  to ship? Ask players after this lands.
