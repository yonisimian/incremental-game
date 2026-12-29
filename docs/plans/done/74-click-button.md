# Click button

## Status: Done · 2026-12-28 · `feat/click-button` · [#219](https://github.com/yonisimian/incremental-game/pull/219)

Split out of [Highlight UI](65-highlight-ui.md), which keeps the two click cards. This plan adds a second click layout, one click button, as a player setting. The cards stay the default.

## The idea

The two click cards become one row, as wide as the highlight row under it:

```text
╭────╮┌──────────────────────────────────┐
│ 🪵 ││                🪵                │  ← resource buttons (chosen one lit), click button
│ 🍺 ││               Wood               │
╰────╯└──────────────────────────────────┘
(  🪵 Wood ×2  |  🍺 Ale  |  Off  )         ← highlight switch
 ▰▰▰▰▰▰▰▰▰▰▰▰▰▰▱▱▱▱▱▱▱▱▱▱▱▱▱▱▱▱  🪔         ← lantern meter
```

- **The click button** fills the row and clicks the chosen resource, showing its icon and name. It keeps the click cards' raised look, the `Space` hint and the click effects.
- **The resource buttons** are a narrow stack on its left, one per resource. The chosen one is lit and the others dimmed. Choosing is the same client-only click target that Z already cycles, so the mouse and the key agree; the stack carries the `Z` hint.
- With a single resource there is nothing to choose, so the stack is left out.

## The setting

A **Click Buttons** section in Settings (the lobby modal and the in-match Settings panel) picks the layout: **Cards** (one per resource, as before; the default) or **Button** (the row above). It is client-only and kept in `localStorage` (`click-layout`), like the upgrade tree visibility; a click action carries its resource either way, so the server never sees it. Changing it mid-match swaps the Play panel's click slot on its next update.

## Files

- [click-layout.ts](../../../client/src/ui/click-layout.ts): the setting, and `clickAnchorId(resource)`, the button the click effects (and a partner pact's automatic clicks) anchor to under the current layout.
- [settings-sections.ts](../../../client/src/ui/settings-sections.ts): the Click Buttons chips.
- [game.ts](../../../client/src/game.ts): `setClickTarget(resource)`, which `cycleClickTarget` (Z) now goes through.
- [play-panel.ts](../../../client/src/ui/panels/play-panel.ts): the click slot renders the cards or the row per the setting, and re-renders when it changes; the button calls `doClick()`, the resource buttons `setClickTarget`.
- [style.css](../../../client/src/style.css): the row and the resource buttons, next to `.click-cards`.

## Tests

- Unit: `setClickTarget` chooses directly and ignores an unknown resource or a locked click.
- DOM: cards by default; in the button layout the resource buttons sit left of the click button, the button shows the chosen resource and follows a new one in place, the button clicks and the resource buttons choose; a mid-match change swaps the layout. The settings modal selects Cards by default and stores the chosen layout.
- e2e (Chromium only): ACT-10 plays the button layout (seeded through `localStorage`): click, Z, Space, then choose Wood with its resource button and click again. The other suites keep the default cards.
