# Simulator

**Status (2026-12-20):** `generateStrategies` in `client/src/dev/strategies.ts` still enumerates every `2^n` subset and falls back to the baseline above `MAX_ENUM_UPGRADES`, so the idler tree gets no generated strategies. Its `UPGRADE_ABBR` table names ids that no longer exist.

- [ ] Replace the strategy checkboxes with simulate-all: run every strategy and show the top 5 by final score
- [ ] Function-based strategies: "buy whichever is affordable first" and other conditional logic
- [ ] Prerequisite-aware enumeration (or heuristic/beam search) that handles 50+ upgrades
- [ ] Purchase timeline table: what was bought at each second, with its description
- [ ] Derive strategy names from the flavor, or delete `UPGRADE_ABBR`
- [ ] Two strategies playing against each other. The simulator can already activate attacks and pacts, and since #198 it replays the strikes received in a recorded match (from the card "simulator vs support", [Trello](https://trello.com/c/bzomcKe3))
