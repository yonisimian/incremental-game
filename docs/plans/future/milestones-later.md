# Milestones, later

## Status: Design (not scheduled)

Follows [Milestones](../wip/milestones.md), which builds a flat list of regular milestones: a live condition (`earned`, `generators`, `upgrades`), progress toward it, and a reward of held effects that the player claims by hand. This plan collects what the original board card asked for and the first version leaves out. Each section can ship on its own.

## 1. Milestone types

The first version has no `type` field: every milestone is regular, and both players can claim it. Adding types adds `type: 'regular' | 'race' | 'timed'`, defaulting to `regular`, so existing tree files keep loading.

- **Race:** only the first player to meet the condition gets the reward. Only the server sees both states, so it resolves the race: when a player claims, the server marks the milestone taken for the other side, and ships that as a server-stamped field like `pactCostFactors`. The client can't predict a loss, so a claim of a race milestone the opponent just took is refused on reconcile. Open: is the race won by _meeting_ the condition first or by _claiming_ first? Claiming first is simpler and keeps "collected manually" meaningful.
- **Timed:** both players can get the reward, but only before a time limit (`untilSec`, judged against `meta.gameSec`, like a cooldown). The card shows the time left and greys out after.

## 2. More reward kinds

`reward` is already an object, so each kind is a new sibling field beside `effects`:

- **Instant grants:** resources, generators or upgrade levels, applied once at claim, like a perk's `start` (`createInitialState`). Granted resources should not count as score or as `earned`, the same as a perk's.
- **Temporary bonuses:** effects held for a window after the claim (an `ActivePact`-like window on the player's state).
- **One-shot bonuses:** "your next upgrade is free" and the like: a pending discount consumed by the next matching purchase. Needs a new field read by every price path (`upgradeCostFactors`), predicted on the client like a purchase.

## 3. More conditions

Counts of things done, kept beside `earned` as monotonic counters incremented by the shared apply functions, so the server, client prediction and simulator agree:

- clicks;
- attacks launched (the card's "attack 20 times");
- generators bought (unlike "owned", selling doesn't undo it);
- upgrades bought.

## 4. Milestones that unlock better milestones

The card's tree idea ("generators gen 2" gives "prizes gen 2"). A flat list can do it with an optional `requires: string[]` of other milestone ids: a card stays hidden, or locked, until those are claimed. Boot rejects unknown ids and cycles.

## 5. Related upgrades

Upgrades that interact with milestones, such as "milestone rewards are 25% stronger" or "unlocks the second row of milestones". The first needs a way to scale a held source's effects; the second fits section 4 with an upgrade prerequisite.

## 6. Espionage

A new intel key, `milestones`, for `accessEnemyData`, like `perks`: the server sends the opponent's claimed milestones only to a player holding it, and the espionage panel lists them.
