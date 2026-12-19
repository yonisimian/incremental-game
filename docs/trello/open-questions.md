# Open Questions

Exported from the Trello board. [Back to the index](README.md).

## Balance

[Trello card](https://trello.com/c/9KNv19e8)

**Status (2026-12-19):** BALANCE.md exists but predates generators, attacks and pacts.

I still don`t know how to balance the game and my goals for all the branches.

## Hotkeys

[Trello card](https://trello.com/c/3h9RZdJY)

**Status (2026-12-19):** Current design: every hotkey is global, so Space clicks from any panel.

How do we want the hotkeys to work?

Will we want the clicking hotkey in different panel (aka Grimoarie)

## Lost connection

[Trello card](https://trello.com/c/oVi9YKzo)

**Status (2026-12-19):** Still the case. A disconnect forfeits at once; the grace period is a TODO in `server/src/match.ts`.

Now if we refresh the page in the middle of the game, we need to start a new game.

Need to change it, to give the player the opportunity to reconnect

## Unlock Attacks => Unlock Generators

[Trello card](https://trello.com/c/7KTQYtzL)

**Status (2026-12-19):** Unchanged. The attack-unlock nodes still also unlock the generators panel.

Yoni doesn’t like [PR 125](https://github.com/yonisimian/incremental-game/pull/125 '‌') (unlocking attacks also unlocks generators panel) and claims that it’s better to embed the unlocking of the generators panel inside the generators-stealing effect itself.
