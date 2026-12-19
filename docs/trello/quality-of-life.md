# Quality of Life

Exported from the Trello board. [Back to the index](README.md).

## Hotkeys

[Trello card](https://trello.com/c/HUZ0tMM3)

**Status (2026-12-19):** Current design: every hotkey is global, so Space clicks from any panel.

Think about 2 ways to implement hotkeys, All hotkeys unique and we can use them not matter in what panel we are. (click or change highlight from the attack panel) Hotkeys are per panel that way we can use the same hotkeys.

May be hybrid some hotkeys per panel and some global like click

## UX: "gathering results" interstitial

[Trello card](https://trello.com/c/Cj7ePraQ)

**Status (2026-12-19):** Not done.

a.k.a plan 18’s PR 3 — UX: "gathering results" interstitial (deferred / lower priority)

## Auto generate upgrade description

[Trello card](https://trello.com/c/e679ud7B)

**Status (2026-12-19):** Not done. The upgrade popup shows only the flavor text. #197 previews the production a purchase adds.

We think the code can generate the upgrade description through the effect.

We need two description, one for the effect itself which is not part of the flavor, and description as part of the flavor free text for funny things.

## UI

[Trello card](https://trello.com/c/gbZlRwzT)

**Status (2026-12-19):** The desktop layout is in PR #207, not merged yet. The toast time bar is not done.

### Checklist

- [ ] Desktop size page
- [x] "Quit" button should maybe be "Surrended" and/or relocated?
- [ ] Notification toasts -- add time bar (that slides down like a countdown)

## Cleanup before release

[Trello card](https://trello.com/c/uyyu9AnW)

**Status (2026-12-19):** Nothing done yet. All four are still in; PR #164's mode picker is hidden while there is one tree.

### Checklist

- [ ] LEGACY MIGRATION (local-storage stuff, added in PR 106)
- [ ] Rickroll link (PR 112)
- [ ] COUNTDOWN_SEC = 0
- [ ] Revert PR 164(?)

## Upgrade ux

[Trello card](https://trello.com/c/MEtNhl2m)

**Status (2026-12-19):** Not done. Buying always closes the popup.

When buying an upgrade with several levels, if I still have money to buy the second level dont exit the buying popup
