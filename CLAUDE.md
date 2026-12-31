# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

A real-time, head-to-head competitive incremental game. Two players race to accumulate score within a time-limited round. pnpm monorepo: `shared/` (game logic + types), `server/` (authoritative WebSocket game server), `client/` (vanilla-TS browser UI).

## Commands

```bash
pnpm dev                 # build shared, then run shared(watch) + server + client concurrently
pnpm dev:server          # server only (tsx watch, port 10000)
pnpm dev:client          # client only (vite, http://localhost:5173)
pnpm build               # full production build (shared → client → server)

pnpm test                # all packages
pnpm test:e2e            # all Playwright projects (includes long extended tests)
pnpm test:e2e:desktop    # Chromium + Firefox + WebKit ordinary suites
pnpm test:e2e:mobile     # mobile Chromium
pnpm test:e2e:extended   # accelerated long-clock/capacity Chromium suite
pnpm --filter @game/shared test          # one package
pnpm --filter @game/shared exec vitest run tests/pipeline.test.ts   # single test file
pnpm --filter @game/shared exec vitest -t "name"                    # single test by name

pnpm typecheck           # builds shared, then tsc --noEmit across all three packages
pnpm lint                # eslint (also: lint:fix, lint:md, lint:css, lint:exports)
pnpm format              # oxfmt write (format:check for CI)
```

The client has a **DOM test tier**: files named `*.dom.test.ts` opt into happy-dom with `// @vitest-environment happy-dom` on line 1 and run under the normal `pnpm --filter client test`. Pick a tier with the "lowest tier that can fail truthfully" rule — see [.github/instructions/testing.instructions.md](.github/instructions/testing.instructions.md).

`pre-push` hook runs `pnpm static-checks` (typecheck, format, lint, CSS/instructions/Markdown lints; `lint:md` includes `lint:links`, which checks every relative Markdown link), one step at a time with each step's time (`pnpm static-checks:timed`) — run it before pushing or the push fails. Commits use [conventional commits](https://www.conventionalcommits.org/) and land directly on `main`.

## The shared-build dependency (most common gotcha)

`@game/shared` compiles to `shared/dist/`, and `server`/`client` import the **compiled output**, not the source. `pnpm dev`, `build`, and `typecheck` all build shared first. If you edit a file under `shared/src/` and then run server or client tests/typecheck directly, you'll be testing stale code — rebuild with `pnpm --filter @game/shared build` (or keep `pnpm dev:shared` running in watch mode). The dev server (`tsx watch`) is configured to also restart on changes to `shared/dist/**` and `shared/trees/**`.

All TS source uses ESM with explicit `.js` extensions in import paths (e.g. `import { x } from './types.js'`) even though the files are `.ts`. Match this.

## Architecture

### Networking: client-predicted, server-authoritative

The server owns all game state, the round timer, and the win decision. Clients track state **optimistically** for instant click/purchase feedback, batch timestamped actions to the server (~500ms), and reconcile on each `STATE_UPDATE`. Reconciliation uses `ackSeq`: the client re-applies any local actions with `seq > ackSeq` on top of the server snapshot, so optimistic clicks don't flicker. Wire message types live in [shared/src/messages.ts](shared/src/messages.ts). Server flow: [server/src/main.ts](server/src/main.ts) (HTTP health + WS), [matchmaking.ts](server/src/matchmaking.ts) (queue + rooms + TTL), [rematch.ts](server/src/rematch.ts) (rematch queue + window, seat-token pairing), [match.ts](server/src/match.ts) (countdown/tick/scoring), [validation.ts](server/src/validation.ts) (anti-cheat), [bot.ts](server/src/bot.ts).

**Score vs resources:** resources are spendable currencies that go down when you buy; _score_ is total `scoreResource` ever earned and never decreases — so buying upgrades never lowers your score. Highest score at round end wins; equal scores = draw.

### Flavor abstraction (mechanics ↔ display decoupling)

All mechanics use abstract IDs — resources `r0/r1`, upgrades `u0…`, generators `g0…`. The server never sees "Wood" or "🪵". Display data (names, icons, descriptions, theme) lives in a separate `ModeFlavor` attached to each `ModeDefinition`. Adding a mode = defining mechanics + a flavor; the client UI derives panels/hotkeys/cards automatically. `validateModeDefinition` runs at startup and **throws if flavor and mechanics disagree** (mismatched keys, missing/orphan entries) — the app won't start with an incomplete flavor. Cached lookups via WeakMap in [shared/src/flavor.ts](shared/src/flavor.ts); don't rebuild lookup tables per tick.

### Modifier pipeline + effects registry (how bonuses compose)

Every system that affects income funnels through one pipeline ([shared/src/modifiers/pipeline.ts](shared/src/modifiers/pipeline.ts)): base → mode starting effects → tiers (additive) → upgrades, perks and cards → prestige (multiplicative). A modifier is `additive` (flat, summed), `increased` (a fraction, summed per target into one `(1 + Σ)` bucket) or `multiplicative` (a factor that compounds); each target combines as `add × (1 + Σinc) × Πmult`. Adding a system means registering a modifier stage, not editing existing code. A source of held effects (the mode, owned upgrades, a player's perks and claimed milestones) is walked in one place, `forEachHeldEffectSource` in [shared/src/effects/registry.ts](shared/src/effects/registry.ts), so a new kind of source is added there rather than to each collector.

Cross-player systems keep effects pure and single-player: an attack or pact effect only _describes_ a debuff or buff, and a resolver that holds both states turns it into numbers — `collectEnemyDebuffs`/`collectEnemyCostFactors`/`collectEnemyRefundFactor` in [shared/src/modes/index.ts](shared/src/modes/index.ts) for attacks, [shared/src/pacts.ts](shared/src/pacts.ts) for pacts. Only the server has both states, so it resolves and ships results (`debuffs`, `pactBonuses`, the stamped `incomingCostFactors`/`incomingRefundFactor`/`pactCostFactors`).

Upgrade behavior is **data-driven via effects**. Effect implementations are registered by name in [shared/src/effects/registry.ts](shared/src/effects/registry.ts); the seed set (`highlightMultiplier`, `lowerTierBoost`, `generatorCost`, `panelUnlock`, etc.) lives in `shared/src/effects/seed/` and is registered at module load by importing the effects barrel. Mode/upgrade data references effects by `{type, params}` refs, validated and cached per-ref-identity at startup.

### The idler mode is authored as JSON

[shared/trees/idler.json](shared/trees/idler.json) is the single source of truth for the idler mode's upgrade tree, generators, and effect wiring. It's loaded at runtime, decoded by `shared/src/tree/codec.ts` against `schema.ts`, and flattened from a nested authoring tree (`offset`-relative layout) into the flat `UpgradeDefinition[]` the engine consumes (`flattenUpgradeTree` in [shared/src/modes/upgrade-tree.ts](shared/src/modes/upgrade-tree.ts)). **Layout children ≠ prerequisites** — gating lives entirely in each node's `prerequisites`. The top level is `categories` (`c0`…, names in the flavor): each holds top-level nodes, flattening stamps every upgrade with its `category`, and positions stay global across categories. The tree panel draws the tree as a map with each category as a separate, tinted and labelled island (color in the flavor), so boot validation rejects a prerequisite that crosses categories, and a tree-file test keeps islands a gutter apart; move an island in the editor's All view by dragging it. The file `version` is checked, not migrated: a format change converts the files in `shared/trees/` and `shared/test-trees/` instead. Every `<mode>.json` in `shared/trees/` is a mode, discovered at boot ([server/src/trees.ts](server/src/trees.ts)); the file name _is_ the mode id (trees carry no `id` field), and each one shows up in the room lobby's mode picker. Adding a mode = adding a file. There is a visual tree editor under `client/src/dev/editor/` (served at `/dev.html`). Unit tests don't use `idler`: they test mechanics on the test-only `test` mode, [shared/test-trees/test.json](shared/test-trees/test.json), which is never served (see [testing.instructions.md](.github/instructions/testing.instructions.md)).

### Client UI structure

Vanilla DOM, no framework. [client/src/game.ts](client/src/game.ts) = local state + prediction; [network.ts](client/src/network.ts) = WS/batching/reconciliation. UI is a screen router ([ui/index.ts](client/src/ui/index.ts)) over panels ([ui/panels.ts](client/src/ui/panels.ts) + `ui/panels/*`) whose layout is derived from the `ModeDefinition` via [ui/mode-ui.ts](client/src/ui/mode-ui.ts). VFX in `ui/vfx/`. A balance dev panel (`/dev.html`, `client/src/dev/`) runs strategy simulations and charts — useful for tuning. Vite enforces a bundle-size budget (warn 60 kB / fail 80 kB raw) via a custom plugin.

## Extending the game

**Add an effect:** create a file in `shared/src/effects/seed/` exporting an `EffectDef` — a zod `schema` (the param shape) plus a **pure** `apply(params, state, mode)` — then register it by name in [shared/src/effects/index.ts](shared/src/effects/index.ts) (registration happens once at module load; a duplicate name throws). `apply` returns `EffectOutput`(s) or `null`; the `kind` discriminant routes each output to a different subsystem — a `Modifier` to the production pipeline (`collectModifiers`), a `generatorCost` to `collectGeneratorCostFactors`, a `panelUnlock` to `isPanelUnlocked` — and every consumer ignores outputs it doesn't own. The zod schema is the single source of truth: it both validates raw refs at the trust boundary _and_ is introspected by the `/dev.html` editor to auto-generate the param form, so an effect with no schema has no editor form. An effect that can be the cost half of a trade-off upgrade takes an optional `drawback` flag, strict both ways: unflagged its value must help the holder, flagged it must hurt (see `guardHeldModifierValue`/`guardScaledStatValue`/`guardCostFactors` in [shared/src/modifiers/value-guard.ts](shared/src/modifiers/value-guard.ts)). If `apply` reads live player state (a bank scaling with the stockpile, a synergy tracking generator ownership), also set `dynamic: true` — nothing in the pipeline branches on it, but it's what puts the effect's current worth in the data panel's live-bonuses section (`collectDynamicBonuses`).

**Add a condition:** the `conditional` effect holds its `then` effects while a condition on the player's own state holds, and its `otherwise` effects while it doesn't. Conditions are one model shared with milestones, in [shared/src/conditions.ts](shared/src/conditions.ts): add the kind to `Condition`, its schema and `conditionProgress`. Only effects whose `hosts` list `'conditional'` may sit in a branch: those read through `forEachHeldEffectOutput` or `collectModifiers`.

**Add a panel:** implement the `Panel` interface (`render` + optional `update`/`bind`) in `client/src/ui/panels/`, then place it in the 10-slot (5×2) tab grid via `configurePanels` (driven per-mode by [ui/mode-ui.ts](client/src/ui/mode-ui.ts)). To gate a tab behind an upgrade, the panel's stable `id` must match the `panel` field of a `panelUnlock` effect — keep those two strings in sync, or the tab never unlocks (or unlocks unconditionally). Unlocks are monotonic (locked→unlocked, never back).

**Add a perk:** add an entry to the tree's `perks` and to its flavor's `perks`. A perk has a `start` grant (resources, generators, upgrade levels), applied once in `createInitialState`, and/or `effects` held all round as if it were an upgrade owned at level 1. Only effects whose `hosts` list `'perk'` may sit on a perk: those whose collector reads through `forEachHeldEffectSource`. Unlock, slot and time effects are read by walks over upgrades only, so boot validation rejects them on a perk rather than let them silently do nothing. To let an effect ride on perks, read it through that walk, then add `'perk'` to its `hosts`. Whether a match picks perks, and how many, is a match setting (`PerkPickSettings` in [shared/src/perk-pick.ts](shared/src/perk-pick.ts)), not part of the tree.

**Add a milestone:** add an entry to the tree's `milestones` and to its flavor's `milestones`. A milestone has a `condition` (`earned` a resource, own `generators` or `upgrades` levels, or a count of things done: `clicks`, `attacks`, `generatorsBought`, `upgradesBought`; judged live by `milestoneProgress` in [shared/src/milestones.ts](shared/src/milestones.ts)) and a `reward`: `effects` held from the claim on, at level 1, and/or a `grant` of resources, generators and upgrade levels given at the claim (shaped like a perk's `start`). The player claims it by hand (`claim_milestone`), so it shows in the Milestones tab and the action is predicted, validated and logged like a purchase. The same host rule as perks applies, with the `'milestone'` host. `earned` totals come from `creditResource`, so a new way to gain a resource should credit through it; counts come from [shared/src/counts.ts](shared/src/counts.ts), bumped by the shared apply functions and by every place that credits a real click. A `type: 'race'` milestone goes only to the first player to meet it: the server settles it (`settleRaces`), stamps `PlayerState.races` and logs the result as an inbound change so a replay agrees. A `type: 'timed'` one must be claimed before `untilSec`.

**Edit the idler tree:** prefer the visual editor at `/dev.html` over hand-editing [shared/trees/idler.json](shared/trees/idler.json) — it introspects effect schemas and writes valid JSON. After either, `validateModeDefinition` runs at startup and will refuse to boot on malformed data.

## Reference docs

- [docs/DESIGN.md](docs/DESIGN.md) — full architecture, game flow, deployment (Render), and the systems roadmap.
- [docs/BALANCE.md](docs/BALANCE.md) — balancing framework and formulas.
- [docs/board/](docs/board/README.md) — the task board: one folder per area, one file per card. Delete a card in the PR that finishes it.
- `docs/plans/` — feature plans: `future/` (unscheduled), `wip/` (open branch), `done/` (numbered, with merge date, branch and PR). Rules in [.github/prompts/plan.prompt.md](.github/prompts/plan.prompt.md).

## Notes

- `COUNTDOWN_SEC` in [shared/src/game-config.ts](shared/src/game-config.ts) is temporarily `0` for dev; restore to `3` before publishing.
- ESLint enforces `eqeqeq`, `prefer-template`, `no-floating-promises`, and `no-console` (warn; `warn`/`error`/`info` allowed) in non-test code. Test and script files relax these.
- Markdown: don't hard-wrap prose. Write each paragraph or list item as one line, so it reads the same in plain text, rendered views and diffs. oxfmt enforces this (`proseWrap: never`).
