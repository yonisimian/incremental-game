# Reference strategies

Git-tracked `QueueStrategy` documents, one JSON file per strategy, grouped by mode:

```text
shared/strategies/<mode>/<name>.json
```

Each file matches the `QueueStrategy` schema in [../src/simulation/strategy.ts](../src/simulation/strategy.ts) — `version`, `name`, `mode`, and an ordered `actions` queue (no timestamps). Author and edit them through the **Queue Simulation** tab at `/dev.html` (Save/Load buttons), which writes canonical, pretty-printed JSON via `serializeStrategy` so diffs stay clean.

The dev panel auto-discovers every file under `<current-mode>/` and lists it in the strategy picker alongside session strategies. A shared test checks that every file still parses and names only upgrades, generators and resources its mode has, so a tree edit that strands one fails `pnpm --filter @game/shared test`.

`match-<MM-DD-HH-MM>-p<seat>.json` files are real games: one side of a server match log each, converted with `matchLogToStrategy`. They carry the recorded `at` times, clicks, strike outcomes and incoming attacks, so they replay the round exactly under the `timestamps` timing — on the tree of the day they were recorded. A later tree edit changes the replay, and the test above only catches ids that no longer exist.
