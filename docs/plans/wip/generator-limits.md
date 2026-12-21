# Generator limits

## Status: WIP · `feat/generator-limits` · [#211](https://github.com/yonisimian/incremental-game/pull/211)

Grown from the board card "generator limits" in Generator System ([Trello](https://trello.com/c/9uJwFuja)), which this plan replaces: "limit how many generators of each type you can buy. There will be upgrades that increase this limit. If you get to the limit, stealing a generator won't steal."

## Goal

Let a tree author cap how many copies of a generator a player can hold, and let upgrades raise that cap. For example, "Sawmill: at most 10" and "Bigger Yard (3 levels): +5 Sawmills per level". A player at the cap can't buy more, and an attack that would steal more than they have room for takes only what fits.

Today generators are unlimited. The only things that stop a purchase are the unlock, an enemy purchase lock and cost (`generatorBlockReason` in [purchase-validation.ts](../../../shared/src/purchase-validation.ts)). A steal takes as many copies as the victim owns (`generatorStealCount` in [attacks.ts](../../../shared/src/attacks.ts)).

## Decisions

- **The base cap is a field, `limit`, on the generator.** It is optional, and absent means unlimited, so every existing generator and tree keeps working unchanged. A positive integer when present.
- **Raises are a new upgrade effect, `generatorLimit`,** with params `{ generator, value }`: `value` more copies per owned level of the upgrade. It mirrors `attackSlots` and the `upgradeLimit` effect from [#209](https://github.com/yonisimian/incremental-game/pull/209): additive, `value` a positive integer, upgrades only (`hosts: ['upgrade']`), since on the mode it would just be a different base. One generator per ref; a node that raises several carries several refs.
- **Effective limit = `limit` + Σ `value × owned(raiser)`.** Upgrades are never lost, so the limit only grows. Copies can be sold, but that only frees room. So with buying and stealing both capped, a player can never hold more than their limit.
- **Room = limit − owned** is the one number every path reads: buying, Buy max, and the attacker's side of a steal. The victim's side is unaffected: losing copies is never blocked.
- **A steal takes `min(requested, victim's copies, attacker's room)`.** What doesn't fit stays with the victim, as the card asks. Copies the attacker never unlocked still count against the cap, since the cap is on holding, not on buying.
- **The block reason is `'maxed'`,** the same word upgrades use. It is permanent until a raise is bought, so the simulator classifies it as permanent, as it does for upgrades.
- **The mechanic only, no tree content.** No idler generator gets a limit here; limits and raises are authored in the editor.
- **The attacker is told when the cap blocked a steal.** A strike that moved nothing because the attacker had no room carries `noRoom` (the generators it couldn't take) on its existing `'none'` event, and the toast reads "no room for more 🪚 Sawmill" instead of "nothing to steal". A field on the existing event, not a new event kind, so every other reader of `'none'` (the round stats' miss count, the victim's "attack repelled") is unchanged.
- **`generatorLimit` and `upgradeLimit` stay two effects.** They share a shape, but two short effects read more simply than one with a target-kind switch.

## Approach

### 1. Data

- `GeneratorDefinition.limit?: number` in [types.ts](../../../shared/src/types.ts), and `limit: z.number().int().positive().optional()` in the tree's `GeneratorSchema` ([schema.ts](../../../shared/src/tree/schema.ts)). An optional field needs no tree `version` bump.
- The new effect, `shared/src/effects/seed/generator-limit.ts`, with a `GeneratorLimitOutput` (`{ kind: 'generatorLimit', generator, value }`), registered in [effects/index.ts](../../../shared/src/effects/index.ts).

### 2. Rules ([generators.ts](../../../shared/src/generators.ts))

- `generatorLimit(state, mode, def)`: the base plus the raises held, `Infinity` when the generator has no `limit`. The effect reads no state, so the raise table is built once per mode and cached, in `shared/src/limit-raises.ts`, which #209's `upgradeLimit` joins after this merges.
- `generatorRoom(state, mode, def)`: `generatorLimit − owned`, never below 0.
- `generatorBlockReason` returns `'maxed'` when the room is 0, after `'locked'` and before `'locked-by-attack'`, so a player who is capped and broke is told they are capped.
- `getMaxAffordableGeneratorCount` takes the room as a cap, so Buy max never quotes copies that don't fit.

### 3. Steals ([attacks.ts](../../../shared/src/attacks.ts))

- `generatorStealCount(out, owned, power, room = Infinity)` clamps to the room. It stays pure, so the server, the replay of your own strikes and the replay of incoming strikes all size a steal the same way.
- `resolveAttackStrike` passes the attacker's `generatorRoom`, and returns a `no-room` result when the cap alone stopped a steal. The server turns it into `noRoom` on the attacker's `'none'` event ([messages.ts](../../../shared/src/messages.ts)).
- **Match logs.** A replay of being robbed re-sizes the steal from the logged `power` and `held`. Under a limit, the attacker's room also decides the loss, and the replay can't know it. So `LoggedStrikeSchema` gains an optional `room` (generator → copies the attacker could still take), recorded by the server next to `held` ([match.ts](../../../server/src/match.ts)) for each limited steal target. The incoming-strike replay in [simulate.ts](../../../shared/src/simulation/simulate.ts) passes it. Absent means unlimited, so older logs still load.

### 4. Boot validation (`validateModeDefinition`)

- `limit`, when present, is a positive integer. The schema covers tree files; this check covers modes built in code.
- A `generatorLimit` ref names a known generator, and that generator has a `limit` (raising an unlimited one means nothing).

There are no cycles to check: upgrades raise generators, and generators raise nothing.

### 5. Client

- `doBuyGenerator` and `doBuyGeneratorMax` in [game.ts](../../../client/src/game.ts) currently repeat the server's checks by hand. They switch to `generatorBlockReason`, as `doBuy` already uses the upgrade rule, so the client can't predict a buy the server drops. Buy max stops at the room.
- The generator card ([generators-panel.ts](../../../client/src/ui/panels/generators-panel.ts)) shows the count against the limit (`×8/10`) when there is one. At the limit, both buy buttons read `Maxed` and are disabled. Selling stays available.
- The outgoing `'none'` toast names the generators in `noRoom`.
- The tree editor's Generators table gets a Limit field (blank = unlimited), and the editor's preview card shows it. The `generatorLimit` effect joins the Generators group of the add-effect menu, with a dropdown of the limited generators. Renaming a generator rewrites its raises, and a raise blocks deleting it.

## Tests

- **Shared, effect:** the schema rejects a zero, negative or fractional `value`; `apply` echoes the output.
- **Shared, rules:**
  - an unlimited generator stays unlimited;
  - the limit adds `value × owned` across several raisers;
  - `generatorBlockReason` says `'maxed'` at the limit and `null` after a raise;
  - Buy max stops at the room, even with the budget for more;
  - selling below the limit makes room again.
- **Shared, steals:**
  - `generatorStealCount` clamps to the room;
  - `resolveAttackStrike` moves only what fits, and the victim keeps the rest;
  - an attacker at the limit steals nothing, and the strike reports `no-room`.
- **Shared, replay:** an incoming strike with a logged `room` costs the replayed victim only what the attacker could take; a log without `room` behaves as today.
- **Shared, boot validation:** rejects a zero or fractional `limit`, a raise of an unknown generator, a raise of an unlimited one, and a raise on the mode.
- **Server:** the recorder logs `room` for a limited steal target and omits it for unlimited ones; the attacker's `'none'` event carries `noRoom`.
- **Client DOM:** the card shows `×8/10`; Buy max stops at the room; at the limit, both buy buttons read `Maxed` and are disabled, and Sell stays enabled.
- **Client toast:** an outgoing `'none'` with `noRoom` names the generator instead of "nothing to steal".
- **Editor:** the model sets and clears `limit`; the `generator` field of `generatorLimit` offers only limited generators; rename rewrites a raise and a raise blocks removal.

## Implementation order

1. Data field, schema and boot validation for `limit`.
2. `generatorLimit`, `generatorRoom`, the `'maxed'` reason and the Buy max cap.
3. The effect, its raise table and its validation.
4. Steals, the logged `room` and the replay.
5. Client prediction, card and editor.
6. `pnpm verify` and the test suites.
