# Perks

## Status: Done · 2026-12-22 · `feat/perks` · [#212](https://github.com/yonisimian/incremental-game/pull/212)

Grown from the board card [Perks](../../board/gameplay/tree-design/perks.md) in Ideas ([Trello](https://trello.com/c/MiFUcBO8)). This plan covers the first, straightforward perks and the flow to pick them. The card keeps the later idea of "bonuses to bonuses" (perks that amplify a type or class of upgrade), which needs upgrade types the game doesn't have yet.

## Goal

Before a round starts, each player picks one or more **perks** from an offered pool. A perk is a small bonus that lasts the whole round, such as starting with extra wood or having stronger clicks. The round starts once both players have picked.

- **The tree** lists the perks that exist for its mode.
- **The room lobby** lets the host choose the tree, turn perks on or off, and set how many perks are offered and how many a player keeps.

The first seven perks:

1. Start with more resources.
2. Start with generators.
3. Start with the highlight.
4. Stronger clicks.
5. Stronger generators.
6. Stronger base production.
7. Cheaper upgrades in one category.

## Today

- Nothing exists for perks. A match goes straight from pairing to `ROUND_START` and a countdown ([match.ts](../../../server/src/match.ts)), and every player starts from the same `createInitialState(mode)` ([modes/index.ts](../../../shared/src/modes/index.ts)).
- [DESIGN.md](../../DESIGN.md) already plans perks as a pre-match system, and the modifier pipeline keeps a multiplicative stage for them. Nothing uses that stage yet.
- Perks 4–6 are existing effects: a `baseModifier` on `clickIncome`, on `allGenerators`, or on the base producers `b0`/`b1`.
- Perks 1–3 are one-time grants at the start, not effects. Effects are pure functions of state, re-read every tick, so they can't grant something once.
- Perk 7 needs a new effect. Upgrades have no cost reduction of their own today; `upgradeCostFactors` in [upgrade-costs.ts](../../../shared/src/upgrade-costs.ts) only applies an opponent's inflation and pact discounts, and its comment already expects one.

## Decisions

- **A perk has two optional parts: a start grant and held effects.**
  - `start` is applied once to the initial state: extra `resources`, `generators` copies and owned `upgrades` (tree nodes).
  - `effects` are effect refs held for the whole round, as if the perk were an upgrade owned at level 1.
  - A perk must have at least one of the two.
- **"Start with generators" and "start with highlight" grant tree nodes, not unlock effects.**
  - Starting with Sawmills is useless while the Generators panel is locked, so that perk also grants the node that unlocks it (`g1-g2`).
  - "Start with highlight" grants `sh-unlock` itself. The tree then shows it as bought and its children become reachable, instead of leaving a node to buy that would do nothing.
  - So no perk needs an unlock effect, and perks don't touch the unlock-gate index.
- **Perks get their own effect host, `'perk'`.** Each effect states where it may be placed. The static production and cost effects allow `'perk'` (`baseModifier`, `highlightMultiplier`, `generatorCost`, `upgradeCost` and the battery stats); unlock, attack, pact and steal effects don't, and neither do dynamic effects, whose live worth the data panel reports per upgrade only. Boot rejects the rest, so a perk can't carry an effect whose collector ignores perks.
- **One iterator for every held effect.** `forEachHeldEffectOutput` and `collectRawModifiers` each scanned mode effects and then owned upgrades. They now share one `forEachHeldEffectSource(state, mode, visit)` that walks the mode, owned upgrades and the player's perks, rather than each gaining a third loop. Slots and the time bonus keep their own scans: they read effects a perk can't carry.
- **The chosen perks live on the player state** as `perks?: readonly string[]`. They're in every `STATE_UPDATE` snapshot, so client prediction, the server and the simulator all read the same list.
- **The pick is a match setting, set in the lobby, not a file.** The tree says _what_ perks exist; the room says _how a match picks them_: `perkPick: { on, pick, offered }`. The host sees an on/off toggle and "Pick [n] of [m]". A new room starts on pick 1 of 3. Both ends clamp the numbers to `1 ≤ pick ≤ offered ≤` the mode's perk count, so a mode with fewer perks (or a mode switch) never leaves an impossible pick; `pick = offered` is allowed and means "take every perk offered": there is nothing to choose, so the match skips the pick screen and each player holds the whole offer. A mode with no perks plays none and shows no perks row. (A first version kept named presets in a per-mode `shared/perk-drafts/<mode>.json` sidecar; three inputs turned out simpler than a file, a loader and a route for three numbers.)
- **One offer for both players,** drawn at random from the tree's perks, so neither gets a luckier draw. Both may take the same perk. With perks off, the match skips the pick screen entirely.
- **A 20-second deadline, then an automatic pick.** A player who hasn't confirmed when time runs out keeps what they have selected, topped up with random perks from the offer, so an idle player can't hold the round and what the screen shows is what they get. The client tells the server every change to the selection (`PERK_SELECT`) for that. A disconnect during the pick ends the match the same way a disconnect in the countdown does.
- **The opponent's perks are hidden; espionage reveals them.** A new intel key, `perks`, for the existing `accessEnemyData` effect. The server sends the opponent's perks only to a player holding it, like every other intel key, and a new Espionage node grants it.
- **Quick match: a choice, preselected.** Quick match is meant to be quick, and the pick is part of the game, so a quick match always offers pick 1 of 3 with a random perk already selected and Confirm enabled, on a 10-second deadline. A player who doesn't care confirms at once (or lets time run out and keeps the preselection); one who does can switch, and keeps the switch at the deadline even without confirming. The round starts as soon as both confirm. The bot takes its own preselection at once. A rematch keeps the settings; a room rematch lets the host change them again.
- **A rematch replays the offer.** A rematch is "same conditions, who's better?", so it offers the same perks again, each player's last pick preselected (and kept at the deadline). The pick stays open: the loser adapting is why they asked. A room drops the old offer once the host changes the mode or the perk pick, or a player leaves. A player who falls back to the bot keeps their own pick.

## Approach

### 1. Data ([types.ts](../../../shared/src/types.ts), [tree/schema.ts](../../../shared/src/tree/schema.ts), [flavor.ts](../../../shared/src/flavor.ts))

- `PerkDefinition { id; start?: { resources?; generators?; upgrades? }; effects?: EffectRef[] }`, and `ModeDefinition.perks: readonly PerkDefinition[]`. The tree file gains an optional `perks` array, so trees without it keep loading.
- Flavor: `perks: { id, name, icon, description }[]`. `validateModeDefinition` already refuses mismatched flavor and mechanics; perks join that check.
- `PlayerState.perks?: readonly string[]`.
- `EffectHost` gains `'perk'`.

### 2. Rules (shared)

- `createInitialState(mode, perks = [])` stores the perks and applies each `start`.
  - A granted generator still counts against a generator's `limit` once generator limits ([#211](https://github.com/yonisimian/incremental-game/pull/211)) merge.
  - A granted upgrade can't exceed its `purchaseLimit`.
- `forEachHeldEffectSource` replaces the scattered scans (see Decisions), with each perk counted as owned once.
- New effect `upgradeCost { category, costFactor }` (hosts: mode, upgrade, perk). `upgradeCostFactors(state, mode, upgradeId)` folds it in and compounds it with the owned count, as `generatorCost` does; it finds the upgrade's category from a cached index, so its call sites only gain `mode`.
- Boot validation:
  - perk ids are unique;
  - `start` names known resources, generators and upgrades, with positive integer counts;
  - a perk's effects are allowed on `'perk'`;
  - `upgradeCost` names a known category.

### 3. Pick settings ([perk-pick.ts](../../../shared/src/perk-pick.ts))

- `PerkPickSettings { on, pick, offered }`, `clampPerkPick` (holds it to the mode), `updatePerkPick` (applies an untrusted partial update from a client), `perkOfferSize` (0 = no pick screen) `DEFAULT_PERK_PICK` (a new room's) and `QUICK_PERK_PICK` (every quick match's) with `QUICK_PERK_PICK_SEC`, beside the offer and pick helpers.

### 4. Server

- `Match` gains a `'picking'` phase before `'countdown'`.
  - `start()` sends each player `PERK_OFFER { offer, pick, preselected, deadlineSec }`, with the seat token, so a player can resign during the pick.
  - It accepts one `PERK_PICK { perks }` per player, which must be `pick` distinct ids from their own offer; anything else is ignored.
  - Until a player confirms, it keeps their latest `PERK_SELECT { perks }` (up to `pick` distinct ids from the offer), and tops it up at random at the deadline.
  - It tells each side when the other is ready (`PERK_READY`).
  - When both have picked (or at the deadline), it builds both initial states with their perks and sends `ROUND_START`.
- `ROUND_START` carries the player's own perks. The opponent's perks go in the opponent view of `STATE_UPDATE`, only while the player holds the `perks` intel.
- Rooms: `RoomSettings.perkPick`. `ROOM_UPDATE` sends any of its fields; the server ignores fields of the wrong type and clamps the rest. A mode change re-clamps it, and a rematch keeps it.
- Quick match and the bot from the queue: `QUICK_PERK_PICK`, preselected, on the shorter deadline. A `Match` given none plays without perks. The bot answers its own offer at once.
- Match log: each player's perks, so a replay starts from the same state.

### 5. Client

- A new screen, `'perks'`, between matching and `'countdown'`.
  - It shows the offered cards (icon, name, description).
  - The player selects up to `pick` of them and confirms.
  - It shows the deadline and whether the opponent is ready, never what they picked.
- The room lobby gets a perks row under the goal: an on/off toggle and the two counts, greyed out while off. The joiner sees "Pick n of m" or "Off".
- During the round, your perks show as a small row of icons with tooltips. The espionage panel shows the opponent's once the intel is unlocked.
- `GameState` keeps the offer and the picks (`perkPick`, absent outside the pick); `network.ts` sends `PERK_SELECT` on each change and `PERK_PICK` on confirm.
- The e2e room journeys turn perks off, so every player starts from the same state; waiting for the round takes the first perks offered when a match has a pick.

### 6. Simulator and editor

- `QueueStrategy.perks?: string[]` starts a simulated run with those perks; `matchLogToStrategy` copies them from the log.
- The editor gets a Perks view: id, name, icon, description, start grants (resource, generator and upgrade pickers) and effects (the effects editor, limited to the `'perk'` host).

### 7. Content

The seven perks in [idler.json](../../../shared/trees/idler.json), with values to tune in the balance panel:

| # | Perk | Data |
| --- | --- | --- |
| 1 | Head start | `start.resources`: `{ r0: 200, r1: 50 }` |
| 2 | Workshop | `start.upgrades`: `{ "g1-g2": 1 }`, `start.generators`: `{ g0: 3 }` |
| 3 | Spotlight | `start.upgrades`: `{ "sh-unlock": 1 }` |
| 4 | Strong arm | `baseModifier` multiplicative `clickIncome` ×1.5 |
| 5 | Well oiled | `baseModifier` multiplicative `allGenerators` ×1.25 |
| 6 | Deep roots | `baseModifier` multiplicative on `b0` and `b1`, ×1.5 each |
| 7 | Specialist (per category) | `upgradeCost` on one category, ×0.75. One perk per chosen category, e.g. Generators and Click |

## Tests

- **Shared, rules:**
  - `createInitialState` applies each part of `start` and stores the perk ids;
  - a perk's effects reach production (click, generators, base) and stop when the perk isn't held;
  - `upgradeCost` lowers only its category's prices and compounds with `costFactor`;
  - `forEachHeldEffectSource` visits mode effects, owned upgrades and perks once each.
- **Shared, validation:**
  - a duplicate perk id, an unknown or over-limit `start` entry, and an effect not allowed on `'perk'` are rejected;
  - flavor must match;
  - perk pick settings: clamped to `1 ≤ pick ≤ offered ≤` the mode's perks, bad fields ignored, `pick = offered` allowed, and the quick-match pick held to the mode.
- **Server:**
  - both picks start the round;
  - the deadline keeps each unconfirmed selection (a quick match's preselection, or what the player switched to), topped up at random;
  - a pick outside the offer, or of the wrong size, is ignored;
  - perks off (or no perk pick at all) skips the pick phase, and so does `pick = offered`;
  - the bot picks at once;
  - the log records the perks;
  - the opponent's perks reach a player only with the `perks` intel;
  - a room's perk pick change is clamped and reaches the match, a mode switch re-clamps it, and a rematch keeps it;
  - a rematch's match replays the offer with each seat's last pick preselected and kept at the deadline; a room drops it on a settings change or a leave, not on a no-op.
- **e2e:** PERK-04, a room rematch offers the same perks with each player's own pick selected, and so does the guest's fallback to the bot.
- **Client DOM:**
  - the pick screen lets you select at most `pick` cards, confirm sends `PERK_PICK`, and the opponent-ready state shows;
  - the lobby toggle and counts send `ROOM_UPDATE`, clamped to their ranges, and the joiner sees the pick as text.
- **Simulator:** a strategy with perks starts from the perked state; a log's perks carry into the strategy.

## Implementation order

1. Types, schema, flavor and validation for perks; the `'perk'` host.
2. `forEachHeldEffectSource`, and moving the existing scans onto it (no behavior change, existing tests stay green).
3. `createInitialState` with perks; the `upgradeCost` effect.
4. Pick settings: clamping, updates and the quick-match pick.
5. Server pick phase, messages, rooms, bot and log.
6. Client pick screen, lobby perks row and in-round perk row.
7. Simulator and editor.
8. The `perks` intel key and its Espionage node.
9. The perks in `idler.json`; `pnpm verify` and the test suites.

One PR.
