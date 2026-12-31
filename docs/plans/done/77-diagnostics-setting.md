# Diagnostics setting

## Status: Done · 2026-12-29 · `feat/diagnostics-setting` · [#254](https://github.com/yonisimian/incremental-game/pull/254)

Grew from the board card _Move F6 to settings_ (`client-ux/`), which this plan replaces. Written after the fact, to record that the card is done.

## Problem

F6 was the only way to show the diagnostics overlay (FPS and server load, [perf-overlay.ts](../../../client/src/ui/perf-overlay.ts)). Nothing in the game said so, and the choice was lost on reload.

## What was built

- A **Diagnostics** section (Off / On chips, with an `F6` hint) in the shared [settings-sections.ts](../../../client/src/ui/settings-sections.ts), so it shows in both the lobby's settings modal and the in-match Settings panel.
- F6 still toggles the overlay and drives the same setting. Pressing it while the settings are open updates the chips (`onDiagnosticsChange`).
- The choice is stored in localStorage (`diagnostics-overlay`). The default stays off.

## Tests

- [settings-modal.dom.test.ts](../../../client/tests/settings-modal.dom.test.ts): off by default, clicking On shows the overlay and stores the choice, the chips follow F6.
- [perf-overlay.dom.test.ts](../../../client/tests/perf-overlay.dom.test.ts): the stored setting is restored on load.

## Follow-up

F6 becomes a rebindable action in the [key map](../wip/key-map.md).
