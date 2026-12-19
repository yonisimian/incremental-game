# Espionage

Exported from the Trello board. [Back to the index](README.md).

## Flavor thingy

[Trello card](https://trello.com/c/F7CWLYRE)

**Status (2026-12-19):** Still hard-coded, in both the espionage panel ("Max CPS") and the Data panel ("Peak CPS").

Does “Pick CPS” supposed to be flavor-dependent? Or a hard-coded string that applies to all flavors? Currently it’s hard-coded; if we want to make it a flavor, there’s already a [commit](https://github.com/yonisimian/incremental-game/commit/d4588ad7bec0d23cb9d8375ae754afbd9ad2a954 '‌') that does that.

## Show in header

[Trello card](https://trello.com/c/8eAVw1GW)

**Status (2026-12-19):** Not done. The header shows only the opponent's score.

Maybe add affect or toggle or something, so we can confugrate that some espionage upgrade will show the data in the header or other places and not only in the espionage panel

## Archived

### Espionage upgrades

✅ Done · [Trello card](https://trello.com/c/dG8WLgJ9)

Just make the first upgrades branch that give you data about the enemy, Needs a new panel, maybe move the upgrades there to open the new data for more interactive way

### Visibility

✅ Done · [Trello card](https://trello.com/c/DcDRi7MK)

From Claude: The opponent's full `PlayerState` (`score`, `resources`, `upgrades`, `generators`, `meta`) is broadcast **every tick** in `STATE_UPDATE` and sits in `state.opponent`. So `accessEnemyData` isn't really _fetching_ or _granting_ data — it's **gating what the espionage panel renders**. The effect produces a "this player may see X" flag (just like `panelUnlock` produces a boolean), and the panel reads the granted set.

That leads to a real anti-cheat question: a flag-based gate hides data in the UI, but the bytes are still in the client. A motivated player can read them in devtools. The alternative is gating server-side (server strips fields from the opponent payload unless the viewer owns the unlock) — more secure, but a bigger change to the state-broadcast path.
