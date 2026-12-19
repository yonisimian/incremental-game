# Upgrades that raise another upgrade's level limit

## Status: WIP · `feat/meta-upgrade`

Grown from the board card "meta upgrade" in Monday ([Trello](https://trello.com/c/CbnSf2c6)), which this plan replaces: "upgrade to increase the limit of one or some other upgrades level, so I can buy more of these upgrades".

## Goal

Let a tree author write an upgrade that, when bought, lets the player buy more levels of a different upgrade. For example, "Deeper Mines (2 levels): +1 max level to Sharper Axes per level" turns Sharper Axes from 3 levels into up to 5.

Today each upgrade's `purchaseLimit` is fixed in the tree. `isMaxed(def, owned)` compares against it, and every purchase path (server validation, client prediction, the simulator and the bot) goes through `purchaseBlockReason` / `applyPurchase`, which call `isMaxed`.

## Decisions

- **A new effect, `upgradeLimit`,** with params `{ upgrade, value }`: the target upgrade id and the levels added per owned level of the raiser. It mirrors `attackSlots`: additive only, `value` a positive integer, and the owner's count scales it (`value × owned`). A multiplier on a small level count only raises rounding questions.
- **One target per ref.** "One or some other upgrades" is authored as several `upgradeLimit` refs on the same node. Effect params have no multi-select (see the board card "multi select in some effects"), and adding it just for this would be speculative.
- **Effective limit = base `purchaseLimit` + Σ `value × owned(raiser)`.** Upgrades are never sold or stolen, so the limit only grows and a player can never hold more levels than their limit.
- **The raise table is static.** The effect reads no state, so the list of raisers per target is built once per mode and cached in a WeakMap (like the flavor lookups). The runtime limit is then a short sum over that target's raisers, not a scan of the whole tree per check. Tree rendering checks every node, so this matters.
- **Upgrades only, not mode-level.** A mode-level raise would just be a different base, so boot validation rejects `upgradeLimit` in the mode's starting effects. Edit `purchaseLimit` instead.

## Approach

### 1. Effect (`shared/src/effects/seed/upgrade-limit.ts`)

- Zod schema `{ upgrade: z.string(), value: z.number().int().positive() }`, documented like `attackSlots`.
- `apply` echoes `{ kind: 'upgradeLimit', upgrade, value }`, a new `UpgradeLimitOutput` in `shared/src/effects/types.ts`.
- Registered in `shared/src/effects/index.ts`.

### 2. Rules (`shared/src/modes/index.ts`, next to `isMaxed`)

- `upgradeLimitRaises(mode)`: cached `Map<targetId, { raiser, value }[]>`, built from the upgrades' refs.
- `upgradeLimit(state, mode, def)`: the base limit plus the raises (`Infinity` stays `Infinity`).
- `isMaxed(def, owned)` becomes `isMaxed(state, mode, def)` and reads the owned count itself. Callers: `applyPurchase`, `purchaseBlockReason`, and the client's `formatUpgradeCost`, tree nodes and upgrade popup. `purchaseBlockReason` already has `mode`. The client callers have `state` and the mode in scope.

### 3. Boot validation (`validateModeDefinition`)

New rules for `upgradeLimit`:

- the target is a known upgrade id;
- the target is not unlimited (raising ∞ means nothing);
- the target is not the raiser itself;
- no cycles (A raises B and B raises A, directly or through others), since the reachable limit would be infinite;
- not used in the mode's starting effects.

A **reachable limit** per upgrade (the base plus every raiser bought to its own reachable limit; a `comingSoon` raiser adds nothing) replaces `purchaseLimit` in the three existing checks that assume the limit is final:

- a prerequisite's `minLevel` may now reach a level only a raise makes possible;
- the `attackStat` `add` zero-multiplier check has to see the extra copies, or a raise could slip a broken attack past boot;
- slot grants (`grantsOf(u.effects, u.purchaseLimit)`) count the extra levels too.

As in the slot check, the reachable limit is an upper estimate: choice groups are summed and prerequisites aren't walked, so it never rejects a valid mode.

### 4. Client

- The upgrade popup's level label (`owned/limit`) and the "Maxed" cost label use the effective limit. A maxed node becomes buyable again as soon as a raise is bought, with no extra code, because the tree re-renders from state.
- The read-only tree (About dialog) has no live player, so it keeps showing the base limit.
- Editor: the `upgrade` field gets a dropdown of the tree's node ids (`collectIds`), and `upgradeLimit` joins the "Unlocks" group in the add-effect menu.

### 5. Cleanup

- Delete `normalizeUpgrades` and `getMaxAffordableUpgradeLevels`, along with their tests. Only tests call them, and both read `purchaseLimit` directly, so keeping them means threading the effective limit through dead code.

No wire, server or simulator changes: they all reach the limit through `purchaseBlockReason` / `applyPurchase`.

## Tests

- **Shared, effect:** the schema rejects zero, negative and fractional `value`; `apply` echoes the output.
- **Shared, rules:**
  - the limit is the base plus `value × owned`, summed over several raisers;
  - an upgrade with no raisers keeps its base;
  - `purchaseBlockReason` returns `'maxed'` at the base, and `null` once a raise is bought;
  - `applyPurchase` buys the extra level.
- **Shared, boot validation:** rejects an unknown target, an unlimited target, a self-raise, a two-node cycle and a mode-level ref. Accepts a prerequisite `minLevel` above the base but within the reachable limit. The `attackStat` `add` check catches a zero multiplier that only the raised limit reaches.
- **Client DOM:** the popup shows `3/5` once a raise lifts a 3-level upgrade, and the cost label stops reading "Maxed".
- **Editor:** the `upgrade` field offers the tree's node ids.

## Implementation order

1. Effect, output type, registration and its tests.
2. Raise table, `upgradeLimit`, and the `isMaxed` signature change through shared and the client.
3. Boot validation and the reachable limit.
4. Client label and the editor dropdown.
5. Cleanup, then `pnpm verify`.

## Open questions

1. **Tree content.** Should this PR also add a raiser node to `shared/trees/idler.json`, and if so, which upgrade should it raise? Otherwise it ships the mechanic only, and you author nodes in the editor.
2. **Where the raise came from.** The popup will show `3/5`. Should it also say what raised it ("+2 from Deeper Mines")? I'd leave that out for now.
3. **Deleting the two test-only helpers** (`normalizeUpgrades`, `getMaxAffordableUpgradeLevels`): OK, or are they kept for something planned?
