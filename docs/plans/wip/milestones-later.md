# Milestones, later

## Status: WIP · `feat/milestone-types` (stacked on `feat/milestones`) · no PR yet · steps 1–3 implemented with espionage, awaiting review; step 4 not scheduled

Follows [Milestones](milestones.md), which builds a flat list of regular milestones: a live condition (`earned`, `generators`, `upgrades`), progress toward it, and a reward of held effects that the player claims by hand. This plan collects what the original board card asked for and the first version leaves out. Each step can ship on its own, in this order:

1. [Instant grants](#1-instant-grants), the cheapest reward kind and the most satisfying one.
2. [Counted conditions](#2-counted-conditions), such as "attack 20 times".
3. [Race and timed milestones](#3-race-and-timed-milestones), the competitive layer, with [espionage](#4-espionage) of the opponent's milestones.
4. [Temporary and one-shot rewards](#5-temporary-and-one-shot-rewards), only if still wanted.

[Ideas for later](#ideas-for-later) holds what is not scheduled at all.

## Decisions

- **A race is won by meeting the condition first, not by claiming first.** Claiming first would turn a close race into a test of who clicks Claim faster. The first player to meet the condition gets the milestone reserved, and still claims it by hand.
- **A tie goes to both players.** When both meet a race condition at the same server check, both get it.
- **A timed milestone's deadline is in absolute round seconds** (`untilSec`, against `meta.gameSec`), the same in every goal. A round shorter than the deadline just never reaches it.
- **A granted score resource counts as score.** A grant is credited through `creditResource` like any income, so it adds to `score` and to `earned`. (A perk's starting grant doesn't, since it comes before the round.) So one milestone's grant can help reach an `earned` milestone; that is intended.

## 1. Instant grants

`reward.grant`: resources, generator copies and upgrade levels, applied once at the claim, beside the reward's `effects` (which now default to none). It has the shape of a perk's `start`, so the two share one type, `Grant` (it was `PerkStart`), one schema, and one boot check, `validateGrant` (known keys, positive amounts, whole counts, never a goal or coming-soon upgrade).

- Resources go through `creditResource`, so they count as score and as `earned` (see Decisions).
- Upgrade levels go through `grantUpgradeLevel` and are dated like a buy, then generators are added, as in a perk's start grant. Both stop at the player's limits (`isMaxed`, `generatorRoom`): a grant past a limit is capped there, since boot can't know what the player will own by then.
- `applyMilestoneClaim(state, id, mode)` applies it, so the server, client prediction and the simulator agree with no other change.
- The card shows the grant on its own line ("+40 🪵 · +1 Woodcutter · +1 level of Sharp Axe"). Boot's "rewards nothing" check accepts grants alone.

## 2. Counted conditions

Counts of things done, which never drop: one record, `PlayerState.counts?: Record<string, number>`, kept by [counts.ts](../../../shared/src/counts.ts). New condition types read it:

- `clicks`;
- `attacks` (attacks launched; the card's "attack 20 times");
- `generatorsBought { generator? }` (unlike `generators`, selling doesn't undo it, and grants don't count);
- `upgradesBought { upgrade? }`.

Keys are `clicks`, `attacks`, `generatorsBought:<id>` and `upgradesBought:<id>`; "any" sums the per-item keys. `applyPurchase`, `applyGeneratorPurchase` and `applyAttackActivation` keep their counters, so every side counts alike. Clicks have no shared apply function, so each place that credits a real click calls `countClicks`: the server's `applyClick`, client prediction and its replay, and the simulator's recorded click buckets and its background clicking (fractional there, as that clicking is). A pact's gifted clicks are not clicks and don't count.

Client replay of a buy used to repeat `applyPurchase`'s steps by hand, without dating the purchase; it now calls `applyPurchase`, so the counter (and the date) can't be missed there.

## 3. Race and timed milestones

`MilestoneDefinition.type?: 'regular' | 'race' | 'timed'`, absent meaning regular, so existing tree files load unchanged.

### Race

- **The server settles it**, with `settleRaces(players, mode)` in [milestones.ts](../../../shared/src/milestones.ts): after each action batch, after the bot's actions, and on each tick after income and strikes. Every unsettled race whose condition holds for a player at that check is won by each player it holds for (both, on a tie) and lost by the other.
- **A server-stamped field ships the result**: `PlayerState.races?: { won; lost }`. It rides in the player's own snapshot and the client copies it through reconcile (`clonePlayerState`), but never predicts it. A reached race card reads "Checking…" until the next snapshot says won or lost.
- **A claim needs the reservation.** `milestoneBlockReason` gains `lost`, `not-reserved` and `expired`. A won race is claimable even if its condition no longer holds. In the simulator `not-reserved` waits, like `unmet`; `lost` and `expired` are permanent.
- **The card** tags an open race "🏁 Race", a won one "Won — claim it", and a lost one "Taken by the opponent" with ✗ in place of the button.
- **Replay:** each settlement is logged for both players as an inbound change carrying `races` (`InboundChangeSchema`), whole, at the round time it happened, and the simulator applies it like the other inbound changes. A strategy with no `incoming` (a hand-written one) has no opponent, so it wins every race it meets.
- **The bot** claims a won race like any claimable milestone.

### Timed

- `untilSec`: the claim must happen while `meta.gameSec` is below it.
- The card tags an open timed milestone with the time left ("⏱ 25s left", a live `countdownSpan`), and once past the deadline "Expired" with ✗ and a dimmed card.
- Boot rejects a timed milestone without `untilSec`, a non-positive one, and `untilSec` on a regular or race milestone.

### Editor

The milestones view gains a type select (regular, race, timed) with the deadline field when timed, the four counted condition kinds, and grant sections. The grant sections are the perks view's, moved to [grants.ts](../../../client/src/dev/editor/views/grants.ts) and driven by one owner-keyed model API (`setGrant`, `addGrant`, `setGrantKey` for a perk or a milestone). Renaming or removing a resource, generator or upgrade follows into milestone grants and bought-count conditions, as it does for perks.

## 4. Espionage

A new intel key, `milestones` (`ENEMY_DATA_MILESTONES_KEY`), for `accessEnemyData`, like `perks`: the server sends the opponent's claimed milestones (`OpponentView.milestones`) only to a player holding it, and the espionage panel lists them under "Enemy Milestones". A new node, **Trophy Ledger** (`e-se-ml`, under Dossier), grants it in the idler and the test tree.

## Content

- Idler: Quick start (timed, 30s: earn 100 🍺 → +150 🪵), Busy hands (1,000 clicks → clicks ×1.15), Land grab (race: own 15 generators → all generators ×1.15), Bulk buyer (buy 15 Brewers → +2 Brewers), Warmonger (launch 3 attacks → +300 🪵).
- Test tree: `click-grant`, `attack-once`, `buy-g0`, `buy-upgrade`, `race-clicks` and `timed-r0`. The match-log replay test's round claims a grant, a counted, a race and a timed milestone, and both players' logs carry a race result; the replay stays exact.

## Tests

- Shared: counters per action, grants (score, earned, holdings, the upgrade cap), race block reasons, settling with a winner and a tie, a won race kept after its condition lapses, the deadline, boot checks for grants, deadlines and counted conditions, and the simulator's solo and replayed races.
- Server: a race settled for the first player and logged for both, and milestone intel shown only once bought.
- Client: a predicted grant, predicted clicks replayed onto a snapshot, a race claimable only once settled; the card's counted text, grant line, race and timed states; the editor's type, deadline, grants and rename cascades.

## 5. Temporary and one-shot rewards

New reward fields beside `effects` and `grant`. Only if still wanted after the steps above.

- **Temporary bonuses:** effects held for a window after the claim, using the same kind of window as active pacts (`ActivePact`), swept the same way. Medium effort.
- **One-shot bonuses:** "your next upgrade is free" and the like: a pending discount the next matching purchase uses up. Every price path reads it (`upgradeCostFactors`, the purchase preview, the card), and prediction and replay must consume it exactly as the server does. The most expensive item here.

## Ideas for later

Not scheduled; kept so the ideas aren't lost.

- **Milestones that unlock better milestones**, the original card's tree idea ("generators gen 2" gives "prizes gen 2"). Rather than a new `requires: string[]`, reuse the upgrades' prerequisite shape (`UpgradePrerequisites`) on milestones, with one new kind, "milestone claimed". That also covers a milestone row an upgrade unlocks, and time gates.
- **Upgrades that strengthen milestone rewards**, such as "milestone rewards are stronger". Claimed milestones are held at level 1 through `forEachHeldEffectSource`, and most effects already stack with level, so a "mastery" effect could raise the level they are held at. It strengthens every reward at once, not by an exact percentage.
