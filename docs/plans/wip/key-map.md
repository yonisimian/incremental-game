# Key map

## Status: WIP · `feat/key-map` · [#261](https://github.com/yonisimian/incremental-game/pull/261) · both steps built

Grew from the board card _Panel hotkeys on macOS_ (`bugs/`), which this plan replaces.

## Problem

The tab hotkeys are Ctrl+1…0 and Ctrl+← / →, matched on `e.key` with Meta ignored ([hotkeys.ts](../../../client/src/ui/hotkeys.ts)):

- **macOS:** a Mac player reaches for Cmd+1, which the browser keeps for its own tab switching. Ctrl+← / → are the macOS shortcuts for moving between desktops (Spaces), and Ctrl+1…9 can be too, so on some Macs the game never sees them.
- **Non-US layouts:** the digit check is `e.key >= '0' && e.key <= '9'`. On AZERTY the top-row keys send `&é"'(…` without Shift, so Ctrl+1 never matches.
- **No way out:** every key is hardcoded. A player whose layout or habits clash with a default can't change it.

## Approach

Two steps, each its own PR on this branch or a follow-up:

1. **Defaults that work everywhere.** Plain 1…0 opens a tab, matched by physical key. A small fix that closes the bug on its own.
2. **A key map in the settings.** Every hotkey becomes an action with a default key that the player can rebind. Esc stays fixed.

---

## Step 1: plain 1…0

- **Tabs:** `Digit1`…`Digit9` → panels 0…8, `Digit0` → panel 9 (Settings). Matched on `e.code`, so AZERTY and other layouts work without Shift. Only with no Ctrl, Alt or Meta held, so Ctrl+1 / Cmd+1 pass through to the browser untouched. Shift is ignored (`Shift+1` still opens tab 1). Key repeat is ignored, like Space.
- **Previous / next tab:** plain ← / → instead of Ctrl+← / →, for the same macOS reason. They already skip the tab grid (`inTabGrid`), which uses arrows for its roving focus. They must also skip a focused range input, where arrows move the slider: today `isTextEntry` lets range inputs through so Space and Escape reach the hotkeys, so the arrow check needs its own guard.
- **Same guards as today:** only on the `playing` screen, never in a text input, never on a coarse pointer.
- **Docs and labels:** `HOTKEY_HELP` rows become `1…0` and `← →`. The comment on `SETTINGS_PANEL_INDEX` in [mode-ui.ts](../../../client/src/ui/mode-ui.ts) says `Ctrl+0`; it becomes `0`. [DESIGN.md](../../DESIGN.md) says "number keys for upgrades" in the roadmap and the file tree; both become "number keys for tabs".

Digits are now global, which partly answers [questions/hotkeys.md](../../board/questions/hotkeys.md): per-panel digit keys (1/2/3 buys generator tiers) would need another key for tabs. The key map in step 2 keeps that option open, since each action already records where it applies.

### Tests (step 1)

- [hotkeys.dom.test.ts](../../../client/tests/hotkeys.dom.test.ts): its `press` helper takes a `code` too.
  - `Digit4` opens panel 3; `Digit0` opens Settings (9).
  - AZERTY: `{ key: "'", code: 'Digit4' }` opens panel 3.
  - Ctrl+`Digit4` and Meta+`Digit4` do nothing and are not `defaultPrevented`.
  - A digit in a text input does nothing.
  - → switches to the next panel; → from a focused volume slider does not.
- e2e: [input-and-panels.spec.ts](../../../e2e/tests/input-and-panels.spec.ts) presses `4` and `ArrowRight` instead of `Control+4` / `Control+ArrowRight`. [mobile.spec.ts](../../../e2e/tests/mobile.spec.ts) presses `2` instead of `Control+2`.

---

## Step 2: the key map

### Actions

A new module, `client/src/ui/key-map.ts`, holds every rebindable action:

```ts
type ActionId =
  | 'click' // Space
  | 'clickTarget' // Z: change what Space clicks
  | 'highlight' // Tab: move the highlight
  | `tab${0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9}` // 1…0
  | 'prevTab' // ←
  | 'nextTab' // →
  | 'zoomOut' // Backspace
  | 'pause' // P, bot matches only
  | 'diagnostics' // F6

/** A physical key plus the modifiers that must be held, all others not. */
interface KeyBinding {
  code: string // KeyboardEvent.code, e.g. 'KeyZ', 'Digit1', 'Space'
  ctrl?: true
  alt?: true
  shift?: true
}

interface ActionDef {
  id: ActionId
  label: string // 'Click', 'Change what Space clicks', 'Tab 4', …
  defaultKey: KeyBinding
  botOnly?: true
}

export const ACTIONS: readonly ActionDef[]
export function actionFor(e: KeyboardEvent): ActionId | null
export function bindingOf(id: ActionId): KeyBinding | null // null = unbound
export function setBinding(id: ActionId, key: KeyBinding | null): void
export function resetBindings(): void
export function onKeyMapChange(listener: () => void): void
export function keyLabel(key: KeyBinding): string // 'Ctrl+Z', '1', '←'
```

- **One key per action**, and one action per key. Binding a key that another action holds leaves that other action unbound; the settings row shows it as _Unbound_. No second binding per action: nobody has asked for it.
- **Matching** is exact on `e.code` and on Ctrl, Alt and Shift: Shift+Z is not Z. `actionFor` looks the event up in a `Map` keyed by `ctrl+alt+shift+code`, rebuilt only when a binding changes.
- **Meta is never bindable.** On macOS Cmd belongs to the browser and the OS. Any event with Meta held is skipped, as today.
- **Fixed keys, not in the map:** Esc (the way out of every screen, and what cancels a rebind) and the global Tab focus block. When `highlight` is rebound off Tab, Tab still does nothing, rather than moving focus.
- **Context stays in the handler.** The map answers "which action is this key", and [hotkeys.ts](../../../client/src/ui/hotkeys.ts) keeps "does it apply now": the playing screen, click unlocked, not in the tab grid, not repeated. Its `if` chain becomes a `switch` on `actionFor(e)`, after the Escape and text-input checks.
- **F6 moves into the map.** The overlay's own keydown listener in [perf-overlay.ts](../../../client/src/ui/perf-overlay.ts) goes; the `diagnostics` action calls `setDiagnosticsOn(!isDiagnosticsOn())` from the shared handler. The settings' Diagnostics title shows the bound key instead of a hardcoded `F6`. F6 works on every screen today, so `diagnostics` is checked before the playing-screen gate.

### Storage

Stored in localStorage under `key-map`, read synchronously at load like [click-layout.ts](../../../client/src/ui/click-layout.ts). Only the player's changes are stored, `{ [id]: KeyBinding | null }`, so a later change to a default reaches every player who never rebound that action. Load drops unknown ids and malformed bindings, and resolves any key two actions would share (stale data): the player's changes win over defaults, and among changes the first action in the list wins. Bad JSON or no localStorage means defaults.

### Labels

`keyLabel` turns a code into what to print: `KeyZ` → `Z`, `Digit1` → `1`, `ArrowLeft` → `←`, `Space` → `Space`, the rest as their code. A layout that moves letters (AZERTY's `KeyZ` is the key printed W) would show the US letter. Where the browser offers `navigator.keyboard.getLayoutMap()` (Chromium), it's read once at startup and its characters are used instead; elsewhere the US label stays. A key the player binds themselves is labelled from that keydown's `e.key`, stored alongside as `label?: string`, so their own keys always read right. Not with Shift or Alt held, which change the character (Option+Z types Ω on a Mac). Binding an action back to its default key keeps the change stored when its label differs from the US one, so an AZERTY player who binds Z sees W.

### Settings

A **Keys** section, built in its own `settings-keys.ts` and placed by [settings-sections.ts](../../../client/src/ui/settings-sections.ts), so both the lobby's settings modal and the in-match Settings panel get it. Not rendered on a coarse pointer, where hotkeys are off.

- A `<details>` closed by default: 18 rows would push every other setting down.
- One row per action: its label, a key button showing `keyLabel`, and a clear (×) button. The bot-only Pause row is listed too, marked "(bot matches)".
- **Rebind:** clicking the key button arms it ("Press a key…"). The next keydown, caught by a `window` capture-phase listener that stops it from reaching any other handler, becomes the binding. Esc cancels. A lone modifier keydown waits for the key it modifies. Meta combinations are refused with a short note under the row. Clicking elsewhere cancels. Armed from the keyboard, focus comes back to the row's button once bound; armed by a pointer the button is blurred, so a later Space meant for the click hotkey can't re-arm it.
- **Reset to defaults** under the list.
- `onKeyMapChange` refreshes the rows in every open host, like `onDiagnosticsChange` does today.

### Keys rail

`HOTKEY_HELP` is replaced by rows built from the map, so the play screen's Keys rail ([playing.ts](../../../client/src/ui/playing.ts)) shows the player's own keys. The ten tab actions collapse into one row, `1…0 Open a tab`, while they are on their default digits; otherwise each bound tab gets its own row. Unbound actions are left out. Esc keeps its fixed row. The rail redraws on `onKeyMapChange`, since keys can change mid-match from the Settings panel.

### Other key hints

The click cards' `Space` badge, the `Z to switch` hint, the click picker's `Z`, and the how-to-play slide on clicking all show the bound keys, and drop a hint whose action is unbound.

### Behaviour changes

- Modifiers match exactly: Shift+Space no longer clicks, and Shift+Tab no longer moves the highlight.
- F6 goes through the shared handler, so it no longer works in a text input or on a coarse pointer. The settings toggle covers both.
- Holding P no longer toggles pause on every repeat.

### Tests (step 2)

- `key-map.test.ts` (unit tier, a stubbed `localStorage`): defaults with nothing stored; stored changes load and only changes are written; binding a held key unbinds the other action; reset clears storage; bad JSON and unknown ids fall back; `actionFor` matches modifiers exactly and never matches with Meta held; `keyLabel` for letters, digits, arrows and modifiers.
- `hotkeys.dom.test.ts`: a rebound tab key opens its tab and the old one doesn't; modifiers must match; an unbound action's old key does nothing; the Keys rail rows follow the map.
- `settings-keys.dom.test.ts`: arming a row and pressing a key rebinds it and the key doesn't also fire its old action; modifiers and a lone modifier; the layout's label; Esc cancels without closing the dialog; a press elsewhere cancels; Cmd is refused; focus after keyboard and pointer arming; × unbinds; a conflict shows _Unbound_ on the other row; reset restores defaults; the diagnostics hint follows; the section is absent on a coarse pointer; the Keys rail redraws.
- `settings-modal.dom.test.ts`: the diagnostics chips follow F6, now through the map.
- `play-panel.dom.test.ts`: the click badges show the bound keys and drop unbound ones.

---

## Files

| File | Step | Change |
| --- | --- | --- |
| `client/src/ui/hotkeys.ts` | 1, 2 | Plain digits and arrows by `e.code`; then a `switch` on `actionFor` |
| `client/src/ui/key-map.ts` | 2 | New: actions, bindings, storage, labels |
| `client/src/ui/settings-keys.ts` | 2 | New: the Keys section and rebind capture |
| `client/src/ui/settings-sections.ts` | 2 | Places the Keys section; Diagnostics label from the map |
| `client/src/ui/panels/play-panel.ts` | 2 | Click badges from the map |
| `client/src/ui/how-to-play/slides.ts` | 2 | Clicking slide from the map |
| `client/src/ui/index.ts` | 2 | Read the keyboard layout at startup |
| `client/src/ui/playing.ts` | 1, 2 | Keys rail rows; redraw on change |
| `client/src/ui/perf-overlay.ts` | 2 | Drop the F6 listener |
| `client/src/ui/mode-ui.ts` | 1 | Comment |
| `client/src/style.css` | 2 | Key rows, armed state |
| `docs/DESIGN.md` | 1, 2 | "number keys for tabs"; the new modules in the file tree |
| tests and e2e as above | 1, 2 |  |

## Complexity check

- **New module `key-map.ts`:** needed. The bindings must be shared by the handler, the settings and the Keys rail, and today they're spread across an `if` chain and a hand-kept help list that the code comment asks to "keep in step".
- **New stored field `label`:** small, and the only way to label a rebound key correctly on every browser.
- **`getLayoutMap`:** optional polish for default labels on non-US layouts in Chromium. It can be dropped if it costs more than a few lines; the cost is wrong default labels on AZERTY in every browser, as today.
- **Out of scope:** per-panel key contexts, more than one key per action, rebinding on touch devices, gamepad.

## Decisions

- Previous / next tab: plain ← / →.
- `0` keeps opening Settings, the 10th slot.
- The board card _Move F6 to settings_ was already done by [#254](https://github.com/yonisimian/incremental-game/pull/254), recorded in [77 — diagnostics setting](../done/77-diagnostics-setting.md). This plan only moves F6 into the key map.
