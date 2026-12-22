# Click button

## Status: WIP · `feat/click-button` · [#219](https://github.com/yonisimian/incremental-game/pull/219)

Split out of [Highlight UI](../done/65-highlight-ui.md), which keeps the two click cards. This plan turns them into one click button, built like the highlight row under it.

## The idea

The two click cards become one row, built like the highlight row under it:

```text
 ╭────╮ ┌──────────────────────────┐
 │ 🪵 │ │            🪵            │  ← resource buttons (chosen one lit), click button
 │ 🍺 │ │           Wood           │
 ╰────╯ └──────────────────────────┘
 ╭────╮
 │ 🪵 │  ×2  ▰▰▰▰▰▰▰▰▰▰▱▱▱▱▱▱▱▱▱  🪔     ← highlight row
 ╰────╯
```

- **The click button** fills the row and clicks the chosen resource, showing its icon and name. It keeps the click cards' raised look, the `Space` hint and the click effects.
- **The resource buttons** are a small stack on its left, one per resource, as wide as the highlight button so the two rows line up. The chosen one is lit and the others dimmed. Choosing is the same client-only click target that Z already cycles, so the mouse and the key agree; the stack carries the `Z` hint.
- With a single resource there is nothing to choose, so the stack is left out.

## Files

- [game.ts](../../../client/src/game.ts): `setClickTarget(resource)`, which `cycleClickTarget` (Z) now goes through; the click effects anchor to the one click button.
- [play-panel.ts](../../../client/src/ui/panels/play-panel.ts): the click slot renders the row; the button calls `doClick()`, the resource buttons `setClickTarget`.
- [style.css](../../../client/src/style.css): the row and the resource buttons; `.click-cards` goes.
- e2e: `#click-btn-r0` becomes `#click-btn` (the default target is Wood); ACT-02 also chooses with a resource button.

## Tests

- Unit: `setClickTarget` chooses directly and ignores an unknown resource or a locked click.
- DOM: the resource buttons sit left of the click button; the button shows the chosen resource and follows a new one in place; the button clicks and the resource buttons choose.
- e2e: ACT-02 checks a click after choosing Wood with its resource button.
