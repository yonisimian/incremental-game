# Milestones

## Status: WIP · `feat/milestones`, then `feat/milestone-types` stacked on it · [#260](https://github.com/yonisimian/incremental-game/pull/260) · implemented, in review

Grown from the board card _Milestones_ (`gameplay/tree-design/`), which this plan replaces. The card pictured milestones as a tree; this plan makes them a flat list. It was built in two parts: the [base](#part-1-the-base) on `feat/milestones` (regular milestones with held effects), then [grants, counted conditions, race and timed milestones](#part-2-grants-counts-races-and-deadlines) on `feat/milestone-types`. What the card had that neither builds is in [Milestones, later](../future/milestones-later.md).

## Goal

A new **Milestones** tab with a list of cards. Each card has:

- a **condition**, such as "Earn 1,000 🪵" or "Own 50 generators";
- its **progress** toward it, such as `640 / 1,000`;
- a **reward**, which for now is one or more effects held for the rest of the round.

Once the condition is met, the player claims the reward with a button. Nothing is claimed automatically. Part 1 builds the card's "regular" type, which both players can claim; part 2 adds race and timed milestones, instant grants and counted conditions.

## Part 1: the base

### Today

- Perks ([Perks](../done/66-perks.md)) are the closest system: effects held all round at level 1. They reach every collector through one walk, `forEachHeldEffectSource` in [registry.ts](../../../shared/src/effects/registry.ts), and only effects whose `hosts` list `'perk'` may sit on one.
- Every resource a player earns passes through `creditResource` in [pipeline.ts](../../../shared/src/modifiers/pipeline.ts): clicks, production, the simulator and steals. It already keeps `score`, the lifetime total of the score resource. Nothing keeps a lifetime total for the other resources.
- Player actions (`ActionType` in [types.ts](../../../shared/src/types.ts)) are applied the same way on the server ([match.ts](../../../server/src/match.ts) `processActions`), in client prediction and replay ([game.ts](../../../client/src/game.ts)), and in the simulator. Each one is validated by a shared `isValid…` function and applied by a shared `apply…` function. `activate_pact` is the closest model.
- The tab grid ([mode-ui.ts](../../../client/src/ui/mode-ui.ts)) uses seven of its ten slots in the idler: Play, Upgrades, Generators, Attack, Relations, Espionage, Data. Settings is pinned to slot 9, so there is room for one more tab.

### Decisions

- **A list, not a tree.** Milestones have no prerequisites and no layout. The tree file gets a top-level `milestones` array, and the panel shows them in the authored order.
- **Conditions are judged on live state, at claim time.** No latch: a card is claimable while its condition holds. So every condition measures something that only goes down when the player chooses to (selling), never through ordinary spending:
  - `earned { resource, amount }`: total of a resource earned this round. It never drops. "Hold 1,000 wood" is not offered: buying anything would push a ready card back under its target.
  - `generators { generator?, count }`: generators owned now, one generator or all of them.
  - `upgrades { upgrade?, count }`: upgrade levels owned now, one upgrade or all of them.
- **A new `earned` total per resource, kept by `creditResource`.** `PlayerState.earned?: Record<string, number>` counts everything credited through it, so it includes stolen resources. It leaves out starting resources, perk grants and refunds, which aren't credited that way. That's one line in the one funnel, and the server, client prediction and simulator all keep it the same way. For the score resource it equals `score`; `score` stays as it is.
- **Claiming is a player action**, `claim_milestone { milestoneId }`. `isValidMilestoneClaim` checks that the id is known, not yet claimed and that its condition is met. `applyMilestoneClaim` adds the id to `PlayerState.milestones?: readonly string[]` (the claimed ids, in claim order). The client predicts it like a purchase and replays it on reconcile, so the reward starts at once.
- **A claimed milestone's effects are held like a perk's.** `forEachHeldEffectSource` visits each claimed milestone at level 1, after perks. Every collector that reads through the walk picks them up with no other change.
- **A new effect host, `'milestone'`.** It's added to exactly the effects that list `'perk'`, for the same reason: their collectors read through the walk. Boot rejects any other effect on a milestone. A separate host, rather than reusing `'perk'`, lets the two drift apart later; for example, a timed bonus fits a milestone but not a perk.
- **`reward` is an object: `{ effects: EffectRef[] }`.** The later reward kinds (instant resources or generators, "your next upgrade is free") become sibling fields, like a perk's `start` beside its `effects`, without reshaping the tree files. This is the one piece of shape added for later; it costs one level of nesting.
- **No `type` field in part 1.** Every milestone is regular. Part 2 adds the field, defaulting to regular, so existing files keep loading.
- **The tab is always unlocked** in a mode that has milestones, and absent in one that has none. It sits before Data, so Data moves from slot 6 to slot 7. Its attention hint (the blue dot) shows whenever a card is claimable and the tab isn't open ("something to claim"). Other tab hints stop for the match once their tab is opened; this one would then miss every card that becomes claimable later, so tab hints gained a `repeat` flag that keeps them showing whenever their condition holds. The panel joins `ALL_PANELS`, so a later tree can gate it with `panelUnlock` without code changes.
- **The opponent's milestones are hidden.** The opponent view of `STATE_UPDATE` is a projection that copies only what intel allows, so it doesn't carry them; nothing had to be redacted. Part 2 reveals them through espionage.
- **The bot claims last in its tick, after its clicks.** A replay credits a tick's recorded clicks before that tick's actions. A claim that boosts clicks must therefore land after the clicks on the server too, or the replay of a bot's round drifts (the match-log replay test caught this).

### Approach

#### 1. Data ([types.ts](../../../shared/src/types.ts), [tree/schema.ts](../../../shared/src/tree/schema.ts), [flavor.ts](../../../shared/src/flavor.ts))

```ts
type MilestoneCondition =
  | { type: 'earned'; resource: string; amount: number }
  | { type: 'generators'; generator?: string; count: number }
  | { type: 'upgrades'; upgrade?: string; count: number }

interface MilestoneDefinition {
  readonly id: string
  readonly condition: MilestoneCondition
  readonly reward: { readonly effects: readonly EffectRef[] }
}
```

- `ModeDefinition.milestones?: readonly MilestoneDefinition[]`. The tree file gets an optional `milestones` array that defaults to `[]`, so trees without it keep loading. The file `version` doesn't change, since the field is optional.
- Flavor: `milestones: { id, name, icon, description }[]`, where `description` describes the reward, like a perk's. The condition text is generated from the data (next section), so it can't drift from the numbers.
- `PlayerState.milestones?: readonly string[]` and `PlayerState.earned?: Record<string, number>`.
- `EffectHost` gains `'milestone'`.

#### 2. Rules (shared, new `shared/src/milestones.ts`)

- `milestoneProgress(state, milestone): { current, target }`: the one reading of a condition, used by the claim, the card and the bot.
- `milestoneBlockReason` (`unknown`, `claimed` or `unmet`), `isMilestoneClaimable`, `isValidMilestoneClaim`, `applyMilestoneClaim` and `claimableMilestones`.
- `creditResource` adds to `earned`.
- `forEachHeldEffectSource` walks the claimed milestones. `holdersOf` adds their effect lists to its per-type index.
- Boot validation in `validateModeDefinition`:
  - milestone ids are unique;
  - a condition names a known resource, generator or upgrade, and its `amount` or `count` is positive (a whole number for counts);
  - `reward.effects` is not empty, and each effect is allowed on `'milestone'`;
  - the flavor matches.

#### 3. Server

- `processActions` handles `claim_milestone`: it validates, applies and logs the claim. No mid-batch sync: a claim changes only the player's own held effects, which every collector reads fresh, the same as a purchase.
- Match log and replay: a `claim_milestone` entry.
- Bot: at the end of its tick, after its clicks, it claims every claimable milestone (see Decisions).

#### 4. Client

- `game.ts`: `doClaimMilestone(id)` predicts the claim, shows a toast and queues the action; the reconcile replay applies it again. The reconcile clone copies `milestones` and `earned`.
- New `client/src/ui/panels/milestones-panel.ts` (id `milestones`), with one card per milestone:
  - icon and name;
  - the condition text, generated from the data with the flavor's resource, generator and upgrade names ("Earn 1,000 🪵", "Own 50 generators", "Own 10 levels of ⚙️ First Generation");
  - a progress bar and `current / target`, refreshed in `update`;
  - the reward description;
  - a Claim button, enabled when claimable; a claimed card shows ✓ and dims.
- `mode-ui.ts` places the tab before Data when `mode.milestones` is not empty, with the claimable hint.

#### 5. Simulator and editor

- Simulator: a `claim_milestone` queue action, which waits (a transient `unmet` block) until the condition is met, plus a strategy flag `autoClaimMilestones: true` that claims each milestone as soon as it is reached, so balance runs don't have to list claims by hand. The Queue tab offers both: a "Claim milestone" action and an "Auto-claim milestones" checkbox.
- Editor: a Milestones view next to Perks, with id, name, icon, reward text, a condition picker (type, then the resource, generator or upgrade, or "any", then the number) and the effects editor limited to the `'milestone'` host. Renaming a resource, generator or upgrade updates the conditions that name it; a resource or generator a condition names counts as a reference when deleting it; removing an upgrade that a condition names drops the name, so the condition counts every upgrade.

#### 6. Content

A first set in [idler.json](../../../shared/trees/idler.json), with values to tune in the balance panel. The first one is reachable early (about 15 seconds of clicking), so the e2e journey can claim it in a normal round:

| Milestone   | Condition             | Reward                                              |
| ----------- | --------------------- | --------------------------------------------------- |
| Woodpile    | earn 250 `r0`         | `baseModifier` multiplicative `clickIncome` ×1.25   |
| Brewer      | earn 200 `r1`         | `baseModifier` multiplicative `b1` ×1.25            |
| Crew        | own 10 generators     | `baseModifier` multiplicative `allGenerators` ×1.1  |
| Industry    | own 50 generators     | `baseModifier` multiplicative `allGenerators` ×1.25 |
| Lumber camp | own 25 `g0`           | `baseModifier` multiplicative `g0` ×1.5             |
| Scholar     | own 10 upgrade levels | `generatorCost` `costFactor` 0.9 on `g0`            |

### Tests

- **Shared, rules:**
  - `earned` grows with every credit and never drops when spending;
  - `milestoneProgress` for each condition type, with and without a specific generator or upgrade;
  - a claim is refused when unknown, already claimed or not met, and accepted when met;
  - a claimed milestone's effects reach production, an unclaimed one's don't;
  - selling below a `generators` target makes an unclaimed card unclaimable again, and doesn't affect one already claimed.
- **Shared, validation:** a duplicate id, an unknown resource, generator or upgrade, a non-positive target, empty reward effects, an effect not allowed on `'milestone'`, and mismatched flavor are all rejected. Unit tests use the `test` tree, which gets a few milestones.
- **Server:** a valid claim applies and is logged; an invalid one is ignored; the bot claims what it can; a replay of a log with claims reaches the same state.
- **Client DOM:**
  - the panel renders one card per milestone with the condition text and progress;
  - Claim is disabled until the condition is met;
  - clicking it sends the action and shows the card as claimed at once;
  - the tab hint shows while a card is claimable.
- **e2e:** MIL-01 opens the Milestones tab, reaches Woodpile by clicking, sees the tab's dot, claims it, sees the card claimed and the claim in the server's next snapshot, and sees the dot gone. The e2e tests that opened Data by slot now use slot 7.

### Implementation order

1. Types, schema, flavor and validation; the `'milestone'` host.
2. `earned` in `creditResource`.
3. `milestones.ts` (progress, claim) and the walk over claimed milestones.
4. The `claim_milestone` action on the server, in the log and in the bot.
5. Client prediction, the panel and the tab.
6. Simulator and editor.
7. The milestones in `idler.json`; `pnpm static-checks` and the test suites.

One PR.

## Part 2: grants, counts, races and deadlines

Built on `feat/milestone-types`, after part 1.

### Decisions

- **A race is won by meeting the condition first, not by claiming first.** Claiming first would turn a close race into a test of who clicks Claim faster. The first player to meet the condition gets the milestone reserved, and still claims it by hand. A tie (both meet it at the same server check) goes to both.
- **A race won by claiming first** is left for [later](../future/milestones-later.md#races-won-by-the-first-claim), as a per-milestone option.
- **A timed milestone's deadline is in absolute round seconds** (`untilSec`, against `meta.gameSec`), the same in every goal. A round shorter than the deadline just never reaches it.
- **A granted score resource counts as score.** A grant is credited through `creditResource` like any income, so it adds to `score` and to `earned`. (A perk's starting grant doesn't, since it comes before the round.) So one milestone's grant can help reach an `earned` milestone; that is intended.

### 1. Instant grants

`reward.grant`: resources, generator copies and upgrade levels, applied once at the claim, beside the reward's `effects` (which now default to none). It has the shape of a perk's `start`, so the two share one type, `Grant` (it was `PerkStart`), one schema, and one boot check, `validateGrant` (known keys, positive amounts, whole counts, never a goal or coming-soon upgrade).

- Resources go through `creditResource`, so they count as score and as `earned` (see Decisions).
- Upgrade levels go through `grantUpgradeLevel` and are dated like a buy, then generators are added, as in a perk's start grant. Both stop at the player's limits (`isMaxed`, `generatorRoom`): a grant past a limit is capped there, since boot can't know what the player will own by then.
- `applyMilestoneClaim(state, id, mode)` applies it, so the server, client prediction and the simulator agree with no other change.
- The card shows the grant on its own line ("+40 🪵 · +1 Woodcutter · +1 level of Sharp Axe"). Boot's "rewards nothing" check accepts grants alone.

### 2. Counted conditions

Counts of things done, which never drop: one record, `PlayerState.counts?: Record<string, number>`, kept by [counts.ts](../../../shared/src/counts.ts). New condition types read it:

- `clicks`;
- `attacks` (attacks launched; the card's "attack 20 times");
- `generatorsBought { generator? }` (unlike `generators`, selling doesn't undo it, and grants don't count);
- `upgradesBought { upgrade? }`.

Keys are `clicks`, `attacks`, `generatorsBought:<id>` and `upgradesBought:<id>`; "any" sums the per-item keys. `applyPurchase`, `applyGeneratorPurchase` and `applyAttackActivation` keep their counters, so every side counts alike. Clicks have no shared apply function, so each place that credits a real click calls `countClicks`: the server's `applyClick`, client prediction and its replay, and the simulator's recorded click buckets and its background clicking (fractional there, as that clicking is). A pact's gifted clicks are not clicks and don't count.

Client replay of a buy used to repeat `applyPurchase`'s steps by hand, without dating the purchase; it now calls `applyPurchase`, so the counter (and the date) can't be missed there.

### 3. Race and timed milestones

`MilestoneDefinition.type?: 'regular' | 'race' | 'timed'`, absent meaning regular, so existing tree files load unchanged.

#### Race

- **The server settles it**, with `settleRaces(players, mode)` in [milestones.ts](../../../shared/src/milestones.ts): after each action batch, after the bot's actions, and on each tick after income and strikes. Every unsettled race whose condition holds for a player at that check is won by each player it holds for (both, on a tie) and lost by the other.
- **A server-stamped field ships the result**: `PlayerState.races?: { won; lost }`. It rides in the player's own snapshot and the client copies it through reconcile (`clonePlayerState`), but never predicts it. A reached race card reads "Checking…" until the next snapshot says won or lost.
- **A claim needs the reservation.** `milestoneBlockReason` gains `lost`, `not-reserved` and `expired`. A won race is claimable even if its condition no longer holds. In the simulator `not-reserved` waits, like `unmet`; `lost` and `expired` are permanent.
- **The card** tags an open race "🏁 Race", a won one "Won — claim it", and a lost one "Taken by the opponent" with ✗ in place of the button.
- **Replay:** each settlement is logged for both players as an inbound change carrying `races` (`InboundChangeSchema`), whole, at the round time it happened, and the simulator applies it like the other inbound changes. A strategy with no `incoming` (a hand-written one) has no opponent, so it wins every race it meets.
- **The bot** claims a won race like any claimable milestone.

#### Timed

- `untilSec`: the claim must happen while `meta.gameSec` is below it.
- The card tags an open timed milestone with the time left ("⏱ 25s left", a live `countdownSpan`), and once past the deadline "Expired" with ✗ and a dimmed card.
- Boot rejects a timed milestone without `untilSec`, a non-positive one, and `untilSec` on a regular or race milestone.

#### Editor

The milestones view gains a type select (regular, race, timed) with the deadline field when timed, the four counted condition kinds, and grant sections. The grant sections are the perks view's, moved to [grants.ts](../../../client/src/dev/editor/views/grants.ts) and driven by one owner-keyed model API (`setGrant`, `addGrant`, `setGrantKey` for a perk or a milestone). Renaming or removing a resource, generator or upgrade follows into milestone grants and bought-count conditions, as it does for perks.

### 4. Espionage

A new intel key, `milestones` (`ENEMY_DATA_MILESTONES_KEY`), for `accessEnemyData`, like `perks`: the server sends the opponent's claimed milestones (`OpponentView.milestones`) only to a player holding it, and the espionage panel lists them under "Enemy Milestones". A new node, **Trophy Ledger** (`e-se-ml`, under Dossier), grants it in the idler and the test tree.

### Content

- Idler: Quick start (timed, 30s: earn 100 🍺 → +150 🪵), Busy hands (1,000 clicks → clicks ×1.15), Land grab (race: own 15 generators → all generators ×1.15), Bulk buyer (buy 15 Brewers → +2 Brewers), Warmonger (launch 3 attacks → +300 🪵).
- Test tree: `click-grant`, `attack-once`, `buy-g0`, `buy-upgrade`, `race-clicks` and `timed-r0`. The match-log replay test's round claims a grant, a counted, a race and a timed milestone, and both players' logs carry a race result; the replay stays exact.

### Tests

- Shared: counters per action, grants (score, earned, holdings, the upgrade cap), race block reasons, settling with a winner and a tie, a won race kept after its condition lapses, the deadline, boot checks for grants, deadlines and counted conditions, and the simulator's solo and replayed races.
- Server: a race settled for the first player and logged for both, and milestone intel shown only once bought.
- Client: a predicted grant, predicted clicks replayed onto a snapshot, a race claimable only once settled; the card's counted text, grant line, race and timed states; the editor's type, deadline, grants and rename cascades.
