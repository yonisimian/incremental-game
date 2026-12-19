# Better Code

Exported from the Trello board. [Back to the index](README.md).

## Check test coverage

[Trello card](https://trello.com/c/x5ysZFbz)

**Status (2026-12-19):** Partly done. Coverage is configured in every package (`pnpm test:coverage`), but CI doesn't run it and there are no thresholds.

## End to end tests

[Trello card](https://trello.com/c/7CNjCUh5)

**Status (2026-12-19):** The e2e suite shipped in #126. Slow-connection and repeated-disconnect tests are not done; the resilience tests cover single failures only.

Additionally tests that simulate slow connection and frequent disconnections

### TODO

- [ ] tests that simulate slow connection and frequent disconnections

## Tests

[Trello card](https://trello.com/c/c5RNtHK4)

**Status (2026-12-19):** Not done. All three packages' test setups load the live tree.

Some of the tests depend on the some live data. Like the idler.json.

Maybe better that the test will have mock idler.json?

## TypeScript 7

[Trello card](https://trello.com/c/6F6rg66F)

**Status (2026-12-19):** Not yet. All packages are on TypeScript ~6.0.3.

follow this: [https://github.com/weglot/translate-action/issues/66](https://github.com/weglot/translate-action/issues/66 '‌')

and this: [https://github.com/typescript-eslint/typescript-eslint/issues/10940](https://github.com/typescript-eslint/typescript-eslint/issues/10940 '‌')

## README.md

[Trello card](https://trello.com/c/PNrROy18)

**Status (2026-12-19):** Still out of date. About a dozen scripts are missing from its table, such as `verify`, `lint:links` and `check:balance`.

Need to either:

- update README.md to include new features (e.g. e2e tests)
- generate README.md automatically
- remove things that change (e.g. the entire scripts section)

## write doc for features flow

[Trello card](https://trello.com/c/AnGWsWGo)

**Status (2026-12-19):** Not done. DESIGN.md covers the architecture and pipeline but not attacks or pacts. Per-feature detail lives only in the done plans.

Write doc for how and where feature flows? Upgrades, production pipelines, attacks, pacts…

## Archived

### Add generators to the simulation

✅ Done (#96, #113) · [Trello card](https://trello.com/c/4ZEVP4fi)

### AI Agent

✅ Done (#73) · [Trello card](https://trello.com/c/xCj6yY05)

Claude Code needs Claude.md file
