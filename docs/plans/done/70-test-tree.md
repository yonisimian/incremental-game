# Test-only mode tree

## Status: Done · 2026-12-26 · `test-tree` · [#241](https://github.com/yonisimian/incremental-game/pull/241)

## Problem

Unit tests run against the real idler tree ([shared/trees/idler.json](../../../shared/trees/idler.json), ~3.7k lines). Each package's `tests/setup.ts` loads it, and tests reach into it with `getModeDefinition('idler')` (~240 calls across ~80 files in `shared/`, `server/` and `client/`). Some find nodes by id or by effect (`sh-flare`, `upgrades.find(...)`, ~24 files). Some use named perks, attacks and pacts (`workshop`, `numb-hands`, `drum-accord`, ~11 files). Others check flavor text (~19 files).

So a balance pass or a tree-editor session breaks tests that have nothing to do with balance. A test's numbers also depend on a file the test doesn't show. [client/tests/\_stub-mode.ts](../../../client/tests/_stub-mode.ts) already works around this for the dev-tooling tests, but it still spreads the real idler mode.

## Approach

Add a tree that exists only for tests and register it as mode `test`. Tests that check engine mechanics use it. Tests that really are about the shipped content read `DEFAULT_MODE`.

1. **The file.** `shared/test-trees/test.json`, in the same format as the real trees, so `loadTree` and `validateModeDefinition` check it. It sits outside `shared/trees/`, so the server never finds it, serves it, or lists it in the lobby. `shared/package.json` exports `"./test-trees/*.json"` so server and client tests import it the way they import the real trees.
2. **Contents: a frozen, trimmed snapshot of idler.** Rewriting ~80 test files against a new economy would have meant re-deriving hundreds of expected numbers, with a real chance of tests that pass for the wrong reason. Instead the test tree starts as a copy of `idler` taken at this commit, pruned to the nodes the tests name plus everything those depend on (prerequisite chains, choice-group partners, nodes a kept effect, perk or attack names, one node per effect type, and the attack and pact unlocks). That keeps 69 of 86 upgrades; ids, numbers and flavor text stay as they were, so the tests' assertions hold unchanged. Its lobby name is `Test`. From now on it changes only when a test needs it, so `idler` can be rebalanced freely. It can shrink further as tests are touched.
3. **Registration.** Each package's `tests/setup.ts` loads `test` as well as the shipped trees, which stay loaded for content tests and for code that falls back to `DEFAULT_MODE`.
4. **Migration.** Every `'idler'` mode id and `idler.json` import in unit tests now points at `test`. Two places needed real changes: a second loaded mode makes the client show mode names and a picker, so the rooms-list test stubs `getAvailableModes` back to one mode, and the dev tree picker now sets its `<select>`'s value instead of each option's `selected` (happy-dom picked the wrong option among three). `matchmaking.test.ts` re-registers `test` after `vi.resetModules()`. [client/tests/\_stub-mode.ts](../../../client/tests/_stub-mode.ts) stays, as the tiny economy the simulator tests need, now spread from `test`.
5. **What stays on the shipped tree.** Tests about shipped content read `getModeDefinition(DEFAULT_MODE)`: the golden layout and island gutters, the 9 categories, the authored pacts, Flare, the time branch, the early-warning nodes, the slot caps, the bank upgrades, the shipped highlight shift, the tree reader (it opens on the default mode), [server/tests/tree-file.test.ts](../../../server/tests/tree-file.test.ts) and the dev tree picker. The codec parity tests run on both trees. The e2e suites use the shipped trees, because they run the real server.
6. **Guard.** An ESLint `no-restricted-syntax` rule rejects the literal `'idler'` in `{shared,server,client}/tests/**` (setup files excepted), pointing at `test` and `DEFAULT_MODE`.

## Files touched

- New: `shared/test-trees/test.json`.
- `shared/package.json` (export), `{shared,server,client}/tests/setup.ts` (load `test`).
- ~75 test files (mode-id swap; content tests to `DEFAULT_MODE`).
- `client/src/dev/ui.ts` (tree picker selects by value).
- `eslint.config.js` (guard), `CLAUDE.md`, `docs/DESIGN.md` and [.github/instructions/testing.instructions.md](../../../.github/instructions/testing.instructions.md) (which tree to use when).

## Complexity check

- New: one data file and one export path. No runtime code, no engine behavior change.
- The test tree is a copy, so for now it duplicates most of `idler`'s data. That's the price of not rewriting every test's expected numbers in one go; the decoupling holds either way.
- Risk: the test tree drifts behind the engine, for example a new effect only `idler` uses. That's fine: a feature's tests add what they need to `test.json`, as they would a fixture.
