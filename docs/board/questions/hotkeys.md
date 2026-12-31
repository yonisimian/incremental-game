# Hotkeys

**Status (2026-12-19):** Current design: every hotkey is global, so Space clicks from any panel.

How do we want the hotkeys to work?

Will we want the clicking hotkey in different panel (aka Grimoarie)

Two options:

- **Global:** every hotkey is unique and works from any panel (click or change highlight from the attack panel).
- **Per panel:** panels reuse the same keys, e.g. 1/2/3 buy generator tiers in the generators panel and upgrades in the tree panel.

Or a hybrid: some per panel, and some global, like click.

## Related

- Yonni saw the click effect work outside the Play panel, which is the "Space clicks from any panel" design. #159 removed the combo counter and the shockwave, which may have been what he saw, and the click VFX only show on the Play panel. From the card "Click effect".
- [Key map](../../plans/wip/key-map.md): tabs move to plain 1…0 (Ctrl+1…0 failed on macOS), so per-panel digit keys would need another key for tabs. Every hotkey becomes rebindable in the settings.
