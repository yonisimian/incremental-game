# Perks

## Status: WIP · `feat/perks`

Grown from the board card [Perks](../../trello/ideas/perks.md) in Ideas ([Trello](https://trello.com/c/MiFUcBO8)). This plan covers the first, straightforward perks and the flow to pick them. The card keeps the later idea of "bonuses to bonuses" (perks that amplify a type or class of upgrade), which needs upgrade types the game doesn't have yet.

## Goal

Before a round starts, each player picks one or more **perks** from an offered pool. A perk is a small bonus that lasts the whole round, such as starting with extra wood or having stronger clicks. The round starts once both players have picked.

- **The tree** lists the perks that exist for its mode.
- **A separate config file** sets how a pick works: how many perks are offered and how many a player keeps.
- **The room lobby** lets the host choose the tree and one of these pick configs.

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
- **Perks get their own effect host, `'perk'`.** Each effect states where it may be placed. Production and cost effects allow `'perk'`; unlock, attack, pact and steal effects don't. Boot rejects the rest, so a perk can't carry an effect whose collector ignores perks.
- **One iterator for every held effect.** Several places each scan mode effects and then owned upgrades: `forEachHeldEffectOutput`, `collectRawModifiers`, slots and the time bonus. They switch to one `forEachHeldEffectSource(state, mode, visit)` that walks the mode, owned upgrades and the player's perks. This removes the copies rather than adding a third loop to each.
- **The chosen perks live on the player state** as `perks?: readonly string[]`. They're in every `STATE_UPDATE` snapshot, so client prediction, the server and the simulator all read the same list.
- **The pick config is a per-mode sidecar file:** `shared/perk-drafts/<mode>.json`, next to how [shared/balance/](../../../shared/balance/) works. The tree says _what_ perks exist; the sidecar says _how a match picks them_, which is a match setting. It holds named presets, and the lobby shows them like the goal picker:

  ```json
  {
    "version": 1,
    "mode": "idler",
    "drafts": [
      { "id": "none", "label": "No perks", "offered": 0, "pick": 0 },
      { "id": "classic", "label": "Pick 1 of 3", "offered": 3, "pick": 1, "default": true },
      { "id": "wide", "label": "Pick 2 of 5", "offered": 5, "pick": 2 }
    ]
  }
  ```

  Boot validates each preset against the tree: `0 ≤ pick ≤ offered ≤` the number of perks in the tree, `pick = 0` only together with `offered = 0`, unique ids, and exactly one `default`. A mode without a sidecar plays with no perks.

- **The offer is drawn at random from the tree's perks.** `offered = 0` skips the pick screen entirely, which is how "No perks" works.
- **A deadline, then an automatic pick.** A player who hasn't confirmed when time runs out gets random perks from their offer, so an idle player can't hold the round. A disconnect during the pick ends the match the same way a disconnect in the countdown does.
- **Quick match uses the mode's default preset.** The bot picks at random, instantly. A rematch keeps the preset; a room rematch lets the host change it again.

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
- New effect `upgradeCost { category, costFactor }` (hosts: mode, upgrade, perk). `upgradeCostFactors(state, mode, def)` folds it in and compounds it with the owned count, as `generatorCost` does. The new `mode` and `def` parameters change its 9 call sites.
- Boot validation:
  - perk ids are unique;
  - `start` names known resources, generators and upgrades, with positive integer counts;
  - a perk's effects are allowed on `'perk'`;
  - `upgradeCost` names a known category.

### 3. Pick configs (`shared/src/perk-drafts/`)

- A zod schema, a loader and a registry, the same shape as `shared/src/balance/`, plus `validatePerkDrafts(mode, file)`.
- [server/src/trees.ts](../../../server/src/trees.ts) loads `shared/perk-drafts/<mode>.json` beside each tree.

### 4. Server

- `Match` gains a `'drafting'` phase before `'countdown'`.
  - `start()` sends each player `PERK_OFFER { offer, pick, deadlineSec }`.
  - It accepts one `PERK_PICK { perks }` per player, which must be `pick` distinct ids from their own offer; anything else is ignored.
  - It tells each side when the other is ready (`PERK_READY`).
  - When both have picked (or at the deadline), it builds both initial states with their perks and sends `ROUND_START`.
- `ROUND_START` carries each player's perks so the round screen can show them.
- Rooms: `RoomSettings.perkDraft` (a preset id). `ROOM_UPDATE` can change it, and a rematch keeps it.
- Quick match and the bot: the default preset. The bot answers its own offer at once.
- Match log: each player's perks, so a replay starts from the same state.

### 5. Client

- A new screen, `'perks'`, between matching and `'countdown'`.
  - It shows the offered cards (icon, name, description).
  - The player selects up to `pick` of them and confirms.
  - It shows the deadline and whether the opponent is ready.
- The room lobby gets a perk preset picker next to the goal picker.
- During the round, the chosen perks show as a small row of icons with tooltips.
- `GameState` keeps the offer and the picks; `network.ts` sends `PERK_PICK`.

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
  - pick presets: `pick > offered`, `offered` above the tree's perk count, no default or two defaults are rejected.
- **Server:**
  - both picks start the round;
  - the deadline fills in random perks;
  - a pick outside the offer, or of the wrong size, is ignored;
  - the `none` preset skips the pick phase;
  - the bot picks at once;
  - the log records the perks;
  - a room preset change reaches the match, and a rematch keeps it.
- **Client DOM:**
  - the pick screen lets you select at most `pick` cards, confirm sends `PERK_PICK`, and the opponent-ready state shows;
  - the lobby picker sends `ROOM_UPDATE`.
- **Simulator:** a strategy with perks starts from the perked state; a log's perks carry into the strategy.

## Implementation order

1. Types, schema, flavor and validation for perks; the `'perk'` host.
2. `forEachHeldEffectSource`, and moving the existing scans onto it (no behavior change, existing tests stay green).
3. `createInitialState` with perks; the `upgradeCost` effect.
4. Pick-config sidecar, loader and validation.
5. Server drafting phase, messages, rooms, bot and log.
6. Client pick screen, lobby picker and in-round perk row.
7. Simulator and editor.
8. The seven perks in `idler.json` and the idler pick-config file; `pnpm verify` and the test suites.

This is large. It could ship as two PRs: steps 1–4 (perks work in the engine and simulator, with nothing to pick them yet) and steps 5–8.

## Open questions

1. **Same offer or separate offers?** Both players could be offered the same perks (fairer: neither gets a luckier draw), or each could get their own draw (more variety). I'd give both the same offer.
2. **Does the opponent see your perks?** Revealed to both at `ROUND_START`, or hidden (and later a target for espionage)? I'd reveal them. Knowing the opponent started with Workshop is part of reading the race.
3. **Pick deadline length.** I'd start with 20 seconds.
4. **Can both players take the same perk?** With a shared offer, yes by default. Fine for now?
5. **Content values.** The numbers in the table are starting guesses; tune them after a few simulated runs. Or do you already have values in mind?
6. **One PR or two?** See Implementation order.
