# Click button

## Status: WIP · `feat/click-button` · [#219](https://github.com/yonisimian/incremental-game/pull/219)

Split out of [Highlight UI](../done/65-highlight-ui.md), which keeps the two click cards. This plan joins them into one split key that reads like the highlight switch under it.

A first version put one big click button next to a stack of small resource buttons, sized to line up with a round highlight button. The highlight became a segmented switch before that landed, so the stack lined up with nothing and the panel had three visual languages. It was dropped for the split key.

## The idea

```text
CLICKING                       Z
┌──────────────┬──────────────┐
│ ⎵     🪵     │      🍺      │   ← one raised key, a face per resource;
│     WOOD     │      ALE     │     the lit face is what Space clicks
└──────────────┴──────────────┘
HIGHLIGHT                    Tab
( 🪵 Wood ×2 | 🍺 Ale | Off )
```

- **One key, a face per resource.** The click cards' raised look moves to the key as a whole, and the faces are flat parts of it, split by a seam. A click on a face clicks that resource, so the mouse never needs a separate step to choose.
- **The lit face is the Space target.** It is tinted and carries the `Space` hint; the other faces' icons are dimmed, as in the highlight switch. Clicking a face also makes it the target, so the mouse and the keyboard agree. `Z` still cycles the target, and its hint sits on the key's top edge, above the switch's `Tab`.
- **Feedback.** The whole key sinks and pulses on a click; the ripple and the popup come from the face that was clicked.
- With a single resource the key has one face.

## Files

- [game.ts](../../../client/src/game.ts): `setClickTarget(resource)`, which `cycleClickTarget` (Z) now goes through; the pulse anchors to the key, the ripple and popup to the clicked face.
- [play-panel.ts](../../../client/src/ui/panels/play-panel.ts): the click slot renders the key; a face calls `setClickTarget` and `doClick` with its resource, and the target face is repainted in place.
- [style.css](../../../client/src/style.css): `.click-card` becomes the key and gains `.click-face`; `.click-cards` goes.
- e2e: ACT-02 also clicks a face after `Z` and checks the next Space goes to that face's resource.

## Tests

- Unit: `setClickTarget` chooses directly and ignores an unknown resource or a locked click.
- DOM: one face per resource inside the key; the target face is lit and follows a new target in place; a face clicks its resource and becomes the target.
- e2e: ACT-02 checks the wire resources for a face click, `Z`, Space, a face click and Space.
