# Generators that produce generators

## Status: WIP · `feat/generator-of-generators` · [#266](https://github.com/yonisimian/incremental-game/pull/266)

Grows from the board card _generator of generators_ (deleted in this branch): an extra, higher-tier generator whose output is copies of a first-tier generator.

Every decision below was made without review, at the user's request. Each lists the options that were not taken, so it can be changed later.

## Problem

A generator can only produce a resource, so growth from generators is linear in what you buy. There is no way to author one that keeps growing another.

## Approach

A generator's `production` is either `{ resource, rate }` (as today) or `{ generator, rate }`: a **meta generator**, each copy of which produces `rate` copies of the named generator per second. Existing tree files load unchanged, so the tree `version` stays the same.

- **Partial copies build up.** `PlayerState.generatorProgress` holds the fraction, and a whole copy moves into `generators` when it fills. `applyGeneratorYieldTick` does this once per tick, right after passive income, in both the server's match and the simulator. A produced copy starts earning on the next tick.
- **Produced copies are counted apart from bought ones** in `PlayerState.producedGenerators`. The next copy's price, Buy max, the bulk preview and the forward-only cost anchor all read the bought count (`boughtGeneratorCount`), so produced copies never raise a price.
- **Chains work** (`g5` produces `g4` produces `g0`). Each tick reads every rate before crediting any copy, so a chain moves one step a tick whatever the order in the file. Boot validation rejects a loop, a generator producing itself, an unknown target and a rate that isn't positive.
- **Client.** Copies arrive in the server's state updates; the client does not predict them. The generator card shows its output as copies (`+0.2 🪓/s`) and marks the produced ones it holds: `×12 (3 free)`.
- **Editor.** The generators view's Produces menu lists resources, then the other generators.
- **Bot.** Buys a meta generator like any other, cheapest first.

`idler.json` has no meta generator: this adds the mechanic, and using it is a balance decision. The test tree has `g4`, "Guild Hall": 300 r0, ×1.5 per copy, producing 0.2 `g0` per second.

## Decisions (blocking, decided here)

1. **Produced copies don't raise the price.** Otherwise a meta generator would price its owner out of buying the generator it feeds.
   - Other options: count every copy held (simpler, one number, but the meta generator punishes buying); a flag per generator.
2. **Produced copies can't be sold.** They cost nothing, and selling them would farm sell bonuses for free.
   - Other options: sell at a reduced refund; sell at the full refund of the last bought copy.
3. **Losing a copy takes bought ones first.** A steal then also lowers the victim's next price, as a steal does today. The attacker's stolen copies count as bought.
   - Other options: produced first (kinder to the victim's sell value); in proportion.
4. **A generator limit counts both kinds, and copies past it are lost.** No stockpile bursts out when a sale or a raised limit frees room.
   - Other options: exempt produced copies from the limit; pause production at the limit and keep the fraction.
5. **Mode-wide generator bonuses skip meta generators:** `allGenerators` production bonuses, `lowerTierBoost`, `dominantGenerator`, `balancedGenerators`. A bonus sized for resource output would be wildly off scale on a rate of copies. A modifier naming the meta generator does boost it. Cost effects on `allGenerators` still apply.
   - Other options: include them everywhere (fewer rules, but every existing bonus compounds); a flag per effect.
6. **Whole copies only.** Fractions are progress, never income.
   - Other options: fractional copies earning at once (smoother, but every count in the UI, prices and steals would need rounding rules).

## Open questions (not blocking)

- **Should `idler.json` get one, and where?** Options: behind a late generator upgrade, producing Woodcutters; a milestone reward; not at all.
- **Should the card show progress to the next copy?** `generatorProgress` reaches the client already. Options: a thin bar on the target's card; leave it at the rate.
- **Should the bot weigh a meta generator's value?** It buys the cheapest generator it can afford, so a cheap one can delay its first raid. Options: hold meta generators back until its plan is done; leave it.
- **Can a meta generator itself be stolen?** Today yes, like any generator, if an attack names it. Options: refuse it at boot; leave it to the author.

## Files

- `shared/src/types.ts`, `shared/src/tree/schema.ts`: the `production` union, the two state fields.
- `shared/src/generator-production.ts` (new): what a generator produces. `shared/src/generator-yield.ts` (new): rates and the tick.
- `shared/src/generators.ts`: bought and produced counts, `removeGeneratorCopies`, prices and sales by bought count.
- `shared/src/modes/index.ts`: validation, and meta generators left out of resource income.
- `server/src/match.ts`, `shared/src/simulation/simulate.ts`: the tick. `server/src/bot.ts`: prices by bought count.
- `client/src/ui/panels/generators-panel.ts`, `client/src/dev/editor/`: the card and the editor.

## Tests

- `shared/tests/generator-yield.test.ts` (new): crediting, chains, limits, prices, sales, losses, synergies, validation, the simulator.
- `server/tests/match.test.ts`: a match credits produced copies. `server/tests/match-log-replay.test.ts`: the simulator reproduces a match in which the bot bought a meta generator. Its round grew from 120 to 180 seconds, so the bot still has time to save for its raid beside the new generator.
- Editor model and generator card tests cover the new menu value and the card.
