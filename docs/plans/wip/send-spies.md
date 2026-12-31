# Send spies

## Status: WIP · `feat/send-spies` · [#275](https://github.com/yonisimian/incremental-game/pull/275)

From the board card "Send spies". Every decision below was made without review, at the user's request.

## Problem

Espionage is always on: once an upgrade unlocks a piece of enemy data, it is live for the rest of the round. Looking at the enemy costs nothing and needs no choice.

## Approach

A mode may carry a `spying` block. Without it, espionage works as it does today.

```json
"spying": { "cost": { "r0": 100 }, "travelSec": 8 }
```

With it, unlocked data stays hidden until the player sends a spy from the espionage panel. The spy costs resources, is away for `travelSec`, and comes back with a report: the enemy as they were at that moment. The report stays on screen, with its time, until the next one replaces it.

- The upgrades keep their role: they decide what a spy can learn. The spy decides when.
- The server holds the report and sends only that, so live data can't be read from the network traffic.
- The match log records each spy, so a replay pays for it too.

No tree is changed. Whether `idler` should use spies, and at what price, is a balance decision.

## Decisions (blocking, decided here)

1. **The whole mode uses one method**, set in the tree file.
   - Other option: per upgrade, so some data is live and some needs a spy. More flexible, but one panel would then mix live and old numbers.
   - Other option: a match setting in the room lobby.
2. **The report shows the moment the spy returns**, with the data unlocked by then.
   - Other option: the moment it was sent, so the news is already old when it arrives.
   - Other option: a window of live data for some seconds after it returns.
3. **One spy at a time, at a fixed price, with no rest between trips.** The trip already limits how often one can be sent.
   - Other option: a separate cooldown, a price that grows with each spy, or several spies at once.
4. **The purchase feed reports what was bought since the last report** (for the first spy, since it left), up to the latest 25.
   - Other option: keep the feed live and put only the numbers behind spies.
5. **Some things stay live**: the score, warnings of incoming attacks, and shared pacts. They are public, or have their own upgrades.
6. **A spy always succeeds, and the enemy isn't told.** Catching spies belongs to the "Counter Espionage system" card.
   - Other option: a chance to fail, or a warning to the enemy.

## Open questions (not blocking)

1. **Should upgrades improve spies** (cheaper, faster)? That would be a new effect, like `attackStat`.
2. **Should the bot send spies?** It doesn't use enemy data today, so it never sends one.
3. **Should old reports be kept**, to compare two of them? Only the last one is shown now.
4. **Should a spy be free to send in some modes?** An empty `cost` already allows it; the trip is then the only limit.

## Files

- `shared/src/spying.ts` — when a spy can be sent, and sending it.
- `shared/src/modes/`, `tree/`, `types.ts`, `messages.ts` — the block, the boot checks, the action and the report's time.
- `shared/src/match-log.ts`, `simulation/` — the log and the replay.
- `server/src/match.ts` — `collectIntel` (split out of the opponent view), `resolveSpies`, `deliverSpyReport`.
- `client/src/game.ts`, `client/src/ui/panels/espionage-panel.ts` — prediction, the button and the report.
- `client/src/dev/editor/` — the settings, below the resource table.

## Tests

Shared: price, trip, refusals, boot checks, simulator. Server: what is on the wire before, during and after a trip, the purchase feed, and a full round replayed from its log. Client: prediction, the panel's states, the button surviving re-renders, and the editor fields.
