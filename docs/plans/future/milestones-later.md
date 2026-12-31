# Milestones, later

What the board card _Milestones_ asked for that [Milestones](../wip/milestones.md) doesn't build. That plan covers regular, race and timed milestones, held effects and instant grants, and live and counted conditions.

## Races won by the first claim

Today a race goes to the first player to meet its condition. An option, `wonBy: 'meet' | 'claim'` (absent = `meet`), would let a race go to the first player to claim it instead: a test of attention rather than of the economy. Built once on `feat/milestone-types` and reverted, to decide on later.

- **Maybe set once per tree.** Rather than on each race, `wonBy` could be configured once in the tree file (such as [idler.json](../../../shared/trees/idler.json)), so every race in the mode works the same way.
- **What it changes for players.** Noticing the card and clicking first wins, which with the tab's dot mostly means reaction speed. Close calls are decided by batch timing (actions go out about every 0.5 s) and latency. It also reveals less: an opponent who has met it but not claimed is invisible, where a first-meet race says "Taken by the opponent" as soon as they meet it.
- **Rules.** No reservation: the race is claimable like a regular milestone until the opponent claims it. `settleRaces` skips it; a new `settleClaimedRace` runs on the server right after it applies the claim, marks the race lost for the opponent and logs that for their replay, like a settled race. Claims are applied in arrival order, so there is no tie.
- **Client.** The claim is predicted. If the opponent's claim reached the server first, the next snapshot marks the race lost and the replay drops ours, so a reward the player saw land disappears; a toast ("<name> taken by the opponent", worth showing for any newly lost race) explains it. The card tags it "🏁 First to claim".
- **Editor.** Per milestone: a "Won by" select on a race; changing the type away from race drops the field, and boot rejects `wonBy` off a race.
- **Tests and content.** A first-to-claim race in the test tree, claimed by both sides in the replay test's round; an idler one such as "First haul" (earn 1,000 🪵 → +100 🍺).

## Timed milestones claimed after the deadline

Today a timed milestone must be _claimed_ before `untilSec`: meeting its condition in time but claiming after gets nothing ("Expired"). A flag could let a milestone met before the deadline be claimed any time after, so the deadline is about reaching the goal, not also clicking in time.

- **Where it is set: open.** Once per tree (such as [idler.json](../../../shared/trees/idler.json)), so every timed milestone in the mode works the same way, or on each timed milestone, so both kinds can sit side by side.
- **What it needs.** A record that the condition held in time, since it can lapse later (selling) or be met only after. One way: at the tick that reaches `untilSec`, each timed milestone whose condition holds and isn't claimed is kept as met (say in `PlayerState`), and stays claimable from then on. It depends only on the player's own state, so the server, client and simulator can each keep it at the same tick, with no logging, unlike a race.
- **Card.** Past the deadline, a kept one reads "Met in time — claim it" instead of "Expired".

## Espionage of the opponent's race progress

Today a race card shows only the player's own progress; the opponent's shows only once they win it ("Taken by the opponent"). An espionage upgrade could reveal how close the opponent is on each open race.

- **Intel.** A new `accessEnemyData` key, such as `milestoneProgress`, beside `milestones` (which lists the opponent's claims), granted by a new Espionage node.
- **Server.** For a viewer holding it, the opponent view carries the opponent's `milestoneProgress` on each open race (`{ id, current }`; the target is in the tree). Display only: nothing is predicted or replayed from it.
- **Card.** A second, thinner bar under the player's own on each race card, in the opponent's color, with their `current / target`.
- **Maybe more.** The same intel could cover every milestone, not only races, though only on a race does the opponent's progress change what the player should do.

## Temporary and one-shot rewards

New reward fields beside `effects` and `grant`, only if still wanted.

- **Temporary bonuses:** effects held for a window after the claim, using the same kind of window as active pacts (`ActivePact`), swept the same way. Medium effort.
- **One-shot bonuses:** "your next upgrade is free" and the like: a pending discount the next matching purchase uses up. Every price path reads it (`upgradeCostFactors`, the purchase preview, the card), and prediction and replay must consume it exactly as the server does. The most expensive item here.

## Ideas for later

Not scheduled; kept so the ideas aren't lost.

- **Milestones that unlock better milestones**, the original card's tree idea ("generators gen 2" gives "prizes gen 2"). Rather than a new `requires: string[]`, reuse the upgrades' prerequisite shape (`UpgradePrerequisites`) on milestones, with one new kind, "milestone claimed". That also covers a milestone row an upgrade unlocks, and time gates.
- **Upgrades that strengthen milestone rewards**, such as "milestone rewards are stronger". Claimed milestones are held at level 1 through `forEachHeldEffectSource`, and most effects already stack with level, so a "mastery" effect could raise the level they are held at. It strengthens every reward at once, not by an exact percentage.
